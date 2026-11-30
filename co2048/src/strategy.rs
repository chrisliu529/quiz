use crate::game::{Board, Direction};
use crate::ntuple::{LearnedStrategy, Model};
use std::num::NonZeroUsize;
use std::path::Path;

mod expectimax;
mod heuristic;
mod mcts;

pub trait Strategy {
    fn choose(&self, board: &Board) -> Option<Direction>;
}

pub struct Greedy;

impl Strategy for Greedy {
    fn choose(&self, board: &Board) -> Option<Direction> {
        let mut best = None;
        for direction in Direction::ALL {
            if let Some(next) = board.moved(direction) {
                let empty = next.empty_count();
                if best.is_none_or(|(_, best_empty)| empty > best_empty) {
                    best = Some((direction, empty));
                }
            }
        }
        best.map(|(direction, _)| direction)
    }
}

pub fn create(
    name: &str,
    model_path: Option<&Path>,
    simulations: NonZeroUsize,
) -> Result<Box<dyn Strategy>, String> {
    match name {
        "greedy" => Ok(Box::new(Greedy)),
        "heuristic" => Ok(Box::new(heuristic::Heuristic)),
        "expectimax" => Ok(Box::new(expectimax::Expectimax::new(false, false))),
        "expectimax-snake" => Ok(Box::new(expectimax::Expectimax::new(true, false))),
        "expectimax-merge" => Ok(Box::new(expectimax::Expectimax::new(false, true))),
        "expectimax-combined" => Ok(Box::new(expectimax::Expectimax::new(true, true))),
        "ntuple" | "ntuple-search" | "ntuple-mcts" => {
            let path = model_path.ok_or("ntuple strategy requires --model PATH")?;
            let model = Model::load(path)
                .map_err(|error| format!("cannot load model {}: {error}", path.display()))?;
            if name == "ntuple-mcts" {
                Ok(Box::new(mcts::Mcts::new(model, simulations)))
            } else {
                Ok(Box::new(LearnedStrategy {
                    model,
                    search: name == "ntuple-search",
                }))
            }
        }
        _ => Err(format!("unknown strategy: {name}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::game::Game;
    use rand::{rngs::StdRng, SeedableRng};

    #[test]
    fn chooses_legal_move_with_maximum_empty_cells() {
        let mut game = Game::new(StdRng::seed_from_u64(123));
        while !game.board().is_over() {
            let board = game.board();
            let chosen = Greedy.choose(board).unwrap();
            let chosen_empty = board.moved(chosen).unwrap().empty_count();
            let mut first_best = None;
            for direction in Direction::ALL {
                if let Some(next) = board.moved(direction) {
                    assert!(chosen_empty >= next.empty_count());
                    if next.empty_count() == chosen_empty && first_best.is_none() {
                        first_best = Some(direction);
                    }
                }
            }
            assert_eq!(Some(chosen), first_best);
            assert!(game.play(chosen));
        }
        assert_eq!(Greedy.choose(game.board()), None);
    }
}
