use crate::game::{Board, Direction};
use crate::strategy::{heuristic::Heuristic, Strategy};

pub struct Expectimax {
    snake: bool,
    merge: bool,
}

// Two player moves, including the root move; each is followed by a spawn.
const DEPTH: usize = 2;
const TERMINAL_PENALTY: f64 = 100_000.0;

impl Expectimax {
    pub fn new(snake: bool, merge: bool) -> Self {
        Self { snake, merge }
    }

    fn evaluate(&self, board: &Board) -> f64 {
        let mut score = Heuristic::evaluate(board) as f64;
        if self.snake {
            score += 200.0 * snake_score(board);
        }
        if self.merge {
            score += 40.0 * max_merges(board) as f64;
        }
        score
    }

    fn player_value(&self, board: &Board, depth: usize) -> f64 {
        if depth == 0 {
            let score = self.evaluate(board);
            return if board.is_over() {
                score - TERMINAL_PENALTY
            } else {
                score
            };
        }
        let best = Direction::ALL
            .into_iter()
            .filter_map(|direction| board.moved(direction))
            .map(|next| self.chance_value(&next, depth - 1))
            .reduce(f64::max);
        best.unwrap_or_else(|| self.evaluate(board) - TERMINAL_PENALTY)
    }

    fn chance_value(&self, board: &Board, depth: usize) -> f64 {
        let count = board.empty_count() * 2;
        assert!(count > 0, "a valid move must leave an empty cell");
        board
            .spawn_outcomes()
            .map(|next| self.player_value(&next, depth))
            .sum::<f64>()
            / count as f64
    }
}

impl Strategy for Expectimax {
    fn choose(&self, board: &Board) -> Option<Direction> {
        let mut best = None;
        for direction in Direction::ALL {
            if let Some(next) = board.moved(direction) {
                let value = self.chance_value(&next, DEPTH - 1);
                if best.is_none_or(|(_, best_value)| value > best_value) {
                    best = Some((direction, value));
                }
            }
        }
        best.map(|(direction, _)| direction)
    }
}

fn snake_score(board: &Board) -> f64 {
    const WEIGHTS: [[u32; 4]; 4] = [
        [16, 15, 14, 13],
        [9, 10, 11, 12],
        [8, 7, 6, 5],
        [1, 2, 3, 4],
    ];
    let max = board.max_tile();
    if max == 0 {
        return 0.0;
    }
    let cells = board.cells();
    let mut best = 0;
    for transpose in [false, true] {
        for flip_row in [false, true] {
            for flip_col in [false, true] {
                let mut sum = 0;
                for (row, weights) in WEIGHTS.iter().enumerate() {
                    for (col, &weight) in weights.iter().enumerate() {
                        let r = if flip_row { 3 - row } else { row };
                        let c = if flip_col { 3 - col } else { col };
                        let value = if transpose { cells[c][r] } else { cells[r][c] };
                        if value != 0 {
                            sum += value.ilog2() * weight;
                        }
                    }
                }
                best = best.max(sum);
            }
        }
    }
    f64::from(best) / (136.0 * f64::from(max.ilog2()))
}

fn max_merges(board: &Board) -> usize {
    let before = board.empty_count();
    Direction::ALL
        .into_iter()
        .filter_map(|direction| board.moved(direction))
        .map(|next| next.empty_count() - before)
        .max()
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::game::Game;
    use rand::{rngs::StdRng, SeedableRng};

    #[test]
    fn chance_node_averages_every_empty_cell_and_both_tile_values() {
        let board = Board::from_cells([
            [0, 0, 4, 8],
            [4, 8, 16, 32],
            [8, 16, 32, 64],
            [16, 32, 64, 128],
        ]);
        let outcomes = [
            [
                [2, 0, 4, 8],
                [4, 8, 16, 32],
                [8, 16, 32, 64],
                [16, 32, 64, 128],
            ],
            [
                [4, 0, 4, 8],
                [4, 8, 16, 32],
                [8, 16, 32, 64],
                [16, 32, 64, 128],
            ],
            [
                [0, 2, 4, 8],
                [4, 8, 16, 32],
                [8, 16, 32, 64],
                [16, 32, 64, 128],
            ],
            [
                [0, 4, 4, 8],
                [4, 8, 16, 32],
                [8, 16, 32, 64],
                [16, 32, 64, 128],
            ],
        ];
        let expected = outcomes
            .map(|cells| Heuristic::evaluate(&Board::from_cells(cells)) as f64)
            .iter()
            .sum::<f64>()
            / 4.0;
        assert_eq!(
            Expectimax::new(false, false).chance_value(&board, 0),
            expected
        );
    }

    #[test]
    fn terminal_nodes_are_penalized_even_at_depth_limit() {
        let terminal = Board::from_cells([
            [4, 16, 4, 2],
            [2, 4, 16, 32],
            [4, 8, 4, 64],
            [8, 16, 64, 128],
        ]);
        assert_eq!(
            Expectimax::new(false, false).player_value(&terminal, 0),
            Heuristic::evaluate(&terminal) as f64 - TERMINAL_PENALTY
        );
        for (snake, merge) in [(false, false), (true, false), (false, true), (true, true)] {
            assert_eq!(Expectimax::new(snake, merge).choose(&terminal), None);
        }
    }

    #[test]
    fn chance_node_accounts_for_terminal_spawn() {
        let board = Board::from_cells([
            [0, 2, 4, 8],
            [8, 16, 32, 64],
            [16, 32, 64, 128],
            [32, 64, 128, 256],
        ]);
        let playable = Board::from_cells([
            [2, 2, 4, 8],
            [8, 16, 32, 64],
            [16, 32, 64, 128],
            [32, 64, 128, 256],
        ]);
        let terminal = Board::from_cells([
            [4, 2, 4, 8],
            [8, 16, 32, 64],
            [16, 32, 64, 128],
            [32, 64, 128, 256],
        ]);
        assert!(!playable.is_over());
        assert!(terminal.is_over());
        let expected = (Heuristic::evaluate(&playable) as f64
            + Heuristic::evaluate(&terminal) as f64
            - TERMINAL_PENALTY)
            / 2.0;
        assert_eq!(
            Expectimax::new(false, false).chance_value(&board, 0),
            expected
        );
    }

    #[test]
    fn player_node_maximizes_expected_value() {
        let board = Board::from_cells([
            [4, 16, 4, 2],
            [2, 4, 16, 32],
            [4, 8, 4, 64],
            [8, 16, 0, 128],
        ]);
        let values: Vec<_> = Direction::ALL
            .iter()
            .filter_map(|&direction| {
                board.moved(direction).map(|next| {
                    (
                        direction,
                        Expectimax::new(false, false).chance_value(&next, 0),
                    )
                })
            })
            .collect();
        let expected = values
            .iter()
            .map(|(_, value)| *value)
            .fold(f64::NEG_INFINITY, f64::max);
        assert_eq!(
            Expectimax::new(false, false).player_value(&board, 1),
            expected
        );
    }

    #[test]
    fn snake_rewards_ordered_layout_and_is_symmetric() {
        let ordered =
            Board::from_cells([[1024, 512, 256, 128], [8, 16, 32, 64], [4, 2, 0, 0], [0; 4]]);
        let disordered =
            Board::from_cells([[1024, 2, 8, 128], [256, 4, 32, 64], [512, 16, 0, 0], [0; 4]]);
        let reflected =
            Board::from_cells([[128, 256, 512, 1024], [64, 32, 16, 8], [0, 0, 2, 4], [0; 4]]);
        let transposed = Board::from_cells([
            [1024, 8, 4, 0],
            [512, 16, 2, 0],
            [256, 32, 0, 0],
            [128, 64, 0, 0],
        ]);
        assert!(snake_score(&ordered) > snake_score(&disordered));
        assert_eq!(snake_score(&ordered), snake_score(&reflected));
        assert_eq!(snake_score(&ordered), snake_score(&transposed));
        assert_eq!(snake_score(&Board::from_cells([[0; 4]; 4])), 0.0);
    }

    #[test]
    fn merge_potential_follows_one_merge_per_line_rule() {
        let board = Board::from_cells([[2, 2, 2, 2], [4, 4, 0, 0], [0; 4], [0; 4]]);
        assert_eq!(max_merges(&board), 2);
        let terminal = Board::from_cells([
            [4, 16, 4, 2],
            [2, 4, 16, 32],
            [4, 8, 4, 64],
            [8, 16, 64, 128],
        ]);
        assert_eq!(max_merges(&terminal), 0);
    }

    #[test]
    fn variants_add_only_their_selected_features() {
        let board = Board::from_cells([[2, 2, 2, 2], [4, 4, 0, 0], [0; 4], [0; 4]]);
        let baseline = Expectimax::new(false, false).evaluate(&board);
        let snake = Expectimax::new(true, false).evaluate(&board);
        let merge = Expectimax::new(false, true).evaluate(&board);
        let both = Expectimax::new(true, true).evaluate(&board);
        assert_eq!(baseline, Heuristic::evaluate(&board) as f64);
        assert!(snake > baseline);
        assert_eq!(merge - baseline, 80.0);
        assert!((both - snake - (merge - baseline)).abs() < 1e-9);
    }

    #[test]
    fn selects_only_legal_moves_in_complete_games() {
        let mut game = Game::new(StdRng::seed_from_u64(42));
        let strategy = Expectimax::new(false, false);
        while !game.board().is_over() {
            assert!(game.play(strategy.choose(game.board()).unwrap()));
        }
        assert_eq!(strategy.choose(game.board()), None);
    }
}
