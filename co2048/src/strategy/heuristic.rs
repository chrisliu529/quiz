use crate::game::{Board, Direction};
use crate::strategy::Strategy;

pub struct Heuristic;

impl Heuristic {
    pub(super) fn evaluate(board: &Board) -> i64 {
        let cells = board.cells();
        let mut score = board.empty_count() as i64 * 100;
        let max_tile = board.max_tile();
        if max_tile > 0 && [cells[0][0], cells[0][3], cells[3][0], cells[3][3]].contains(&max_tile)
        {
            score += i64::from(max_tile.ilog2()) * 30;
        }

        for line in 0..4 {
            for vertical in [false, true] {
                let mut previous: Option<u64> = None;
                for offset in 0..4 {
                    let value = if vertical {
                        cells[offset][line]
                    } else {
                        cells[line][offset]
                    };
                    if value == 0 {
                        continue;
                    }
                    if let Some(last) = previous {
                        let last_rank = i64::from(last.ilog2());
                        let rank = i64::from(value.ilog2());
                        score -= (last_rank - rank).abs() * 4;
                        if last == value {
                            score += rank * 8;
                        }
                    }
                    previous = Some(value);
                }
            }
        }
        score
    }
}

impl Strategy for Heuristic {
    fn choose(&self, board: &Board) -> Option<Direction> {
        let mut best = None;
        for direction in Direction::ALL {
            if let Some(next) = board.moved(direction) {
                let score = Self::evaluate(&next);
                if best.is_none_or(|(_, best_score)| score > best_score) {
                    best = Some((direction, score));
                }
            }
        }
        best.map(|(direction, _)| direction)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::game::Game;
    use rand::{rngs::StdRng, SeedableRng};

    #[test]
    fn prefers_a_corner_when_empty_counts_are_equal() {
        let board = Board::from_cells([[0, 0, 0, 0], [0, 0, 8, 0], [0, 0, 0, 0], [0, 0, 0, 0]]);
        let corner = board.moved(Direction::Up).unwrap();
        let non_corner = board.moved(Direction::Left).unwrap();
        assert_eq!(corner.empty_count(), non_corner.empty_count());
        // A single move from the interior cannot reach a corner.
        let corner = corner.moved(Direction::Left).unwrap();
        assert!(Heuristic::evaluate(&corner) > Heuristic::evaluate(&non_corner));
    }

    #[test]
    fn favors_merge_potential_and_smoothness() {
        let mergeable = Board::from_cells([[2, 2, 4, 8], [0; 4], [0; 4], [0; 4]]);
        let scattered = Board::from_cells([[2, 8, 2, 4], [0; 4], [0; 4], [0; 4]]);
        assert!(Heuristic::evaluate(&mergeable) > Heuristic::evaluate(&scattered));
    }

    #[test]
    fn chooses_corner_over_first_legal_move() {
        let board = Board::from_cells([[0; 4], [8, 0, 0, 0], [0, 2, 0, 0], [0; 4]]);
        assert_eq!(
            crate::strategy::Greedy.choose(&board),
            Some(Direction::Left)
        );
        assert_eq!(Heuristic.choose(&board), Some(Direction::Down));
    }

    #[test]
    fn chooses_only_legal_moves_and_stops_at_terminal() {
        for seed in 0..10 {
            let mut game = Game::new(StdRng::seed_from_u64(seed));
            while !game.board().is_over() {
                let direction = Heuristic.choose(game.board()).unwrap();
                assert!(game.play(direction));
            }
            assert_eq!(Heuristic.choose(game.board()), None);
        }
    }
}
