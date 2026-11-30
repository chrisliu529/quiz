use crate::game::{Board, Direction, Game};
use crate::ntuple::{Model, ModelSize};
use rand::{rngs::StdRng, Rng, SeedableRng};
use std::time::Instant;

fn target(model: &Model, reward: u64, next: Option<&(Direction, Board)>) -> f64 {
    reward as f64 + next.map_or(0.0, |(_, board)| model.value(board))
}

fn select(
    model: &Model,
    board: &Board,
    rng: &mut StdRng,
    epsilon: f64,
) -> Option<(Direction, Board)> {
    if rng.gen_bool(epsilon) {
        let moves: Vec<_> = Direction::ALL
            .into_iter()
            .filter_map(|direction| board.moved(direction).map(|next| (direction, next)))
            .collect();
        if moves.is_empty() {
            None
        } else {
            Some(moves[rng.gen_range(0..moves.len())])
        }
    } else {
        model.best_move(board)
    }
}

pub fn train(
    games: usize,
    seed: u64,
    rate: f64,
    epsilon: f64,
    size: ModelSize,
) -> Result<Model, String> {
    let mut model = Model::with_size(size);
    let mut exploration = StdRng::seed_from_u64(seed ^ 0x9e3779b97f4a7c15);
    let started = Instant::now();
    let mut moves = 0_u64;
    let mut total_score = 0_u128;
    for i in 0..games {
        let mut game = Game::new(StdRng::seed_from_u64(seed.wrapping_add(i as u64)));
        let mut action = select(&model, game.board(), &mut exploration, epsilon)
            .ok_or("initial board has no legal moves")?;
        loop {
            let previous_score = game.board().score();
            if !game.play(action.0) {
                return Err("training selected an invalid move".to_owned());
            }
            moves += 1;
            let reward = game.board().score() - previous_score;
            let next_action = select(&model, game.board(), &mut exploration, epsilon);
            model.update(
                &action.1,
                target(&model, reward, next_action.as_ref()),
                rate,
            )?;
            match next_action {
                Some(next) => action = next,
                None => break,
            }
        }
        total_score += u128::from(game.board().score());
    }
    println!("Training: games={games}, seed={seed}, learning rate={rate}, epsilon={epsilon}, model={size:?}");
    println!(
        "Training mean score: {:.2}, moves: {moves}, elapsed: {:.2}s",
        total_score as f64 / games as f64,
        started.elapsed().as_secs_f64()
    );
    Ok(model)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terminal_target_contains_only_spawn_reward() {
        let board = Board::from_cells([[2, 0, 0, 0], [0; 4], [0; 4], [0; 4]]);
        let mut model = Model::new();
        model.update(&board, 10.0, 1.0).unwrap();
        assert_eq!(target(&model, 4, None), 4.0);
        assert!((target(&model, 2, Some(&(Direction::Left, board))) - 12.0).abs() < 1e-5);
    }

    #[test]
    fn training_is_reproducible_and_updates_model() {
        let first = train(3, 900_000, 0.1, 0.1, ModelSize::Four).unwrap();
        let second = train(3, 900_000, 0.1, 0.1, ModelSize::Four).unwrap();
        let game = Game::new(StdRng::seed_from_u64(900_000));
        let initial = game.board().moved(Direction::Left).unwrap();
        assert!(first.value(&initial) > 0.0);
        assert_eq!(first.value(&initial), second.value(&initial));
    }
}
