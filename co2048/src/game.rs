use rand::Rng;
use std::fmt;

const SIZE: usize = 4;
const SPAWN_VALUES: [u64; 2] = [2, 4];

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Direction {
    Left,
    Down,
    Right,
    Up,
}

impl Direction {
    pub const ALL: [Self; 4] = [Self::Left, Self::Down, Self::Right, Self::Up];
}

impl fmt::Display for Direction {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{self:?}")
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Board {
    cells: [[u64; SIZE]; SIZE],
}

impl Board {
    fn empty() -> Self {
        Self {
            cells: [[0; SIZE]; SIZE],
        }
    }

    fn coordinate(direction: Direction, line: usize, offset: usize) -> (usize, usize) {
        match direction {
            Direction::Left => (line, offset),
            Direction::Right => (line, SIZE - 1 - offset),
            Direction::Up => (offset, line),
            Direction::Down => (SIZE - 1 - offset, line),
        }
    }

    /// Returns the board after sliding and merging, before spawning a tile.
    pub fn moved(&self, direction: Direction) -> Option<Self> {
        let mut next = Self::empty();
        for line in 0..SIZE {
            let mut values = [0; SIZE];
            let mut len = 0;
            for offset in 0..SIZE {
                let (row, col) = Self::coordinate(direction, line, offset);
                let value = self.cells[row][col];
                if value != 0 {
                    values[len] = value;
                    len += 1;
                }
            }

            let mut source = 0;
            let mut target = 0;
            let mut merged = false;
            while source < len {
                let mut value = values[source];
                if !merged && source + 1 < len && value == values[source + 1] {
                    value = value.checked_mul(2).expect("tile value overflow");
                    source += 1;
                    merged = true;
                }
                let (row, col) = Self::coordinate(direction, line, target);
                next.cells[row][col] = value;
                source += 1;
                target += 1;
            }
        }
        (next != *self).then_some(next)
    }

    pub fn empty_count(&self) -> usize {
        self.cells
            .iter()
            .flatten()
            .filter(|&&value| value == 0)
            .count()
    }

    pub fn cells(&self) -> &[[u64; SIZE]; SIZE] {
        &self.cells
    }

    pub fn spawn_outcomes(&self) -> impl Iterator<Item = Self> + '_ {
        self.cells
            .iter()
            .flatten()
            .enumerate()
            .filter(|&(_, &value)| value == 0)
            .flat_map(move |(index, _)| {
                SPAWN_VALUES.into_iter().map(move |value| {
                    let mut board = *self;
                    board.cells[index / SIZE][index % SIZE] = value;
                    board
                })
            })
    }

    #[cfg(test)]
    pub(crate) fn from_cells(cells: [[u64; SIZE]; SIZE]) -> Self {
        Self { cells }
    }

    pub fn score(&self) -> u64 {
        self.cells
            .iter()
            .flatten()
            .try_fold(0_u64, |sum, &value| sum.checked_add(value))
            .expect("board score overflow")
    }

    pub fn max_tile(&self) -> u64 {
        self.cells.iter().flatten().copied().max().unwrap_or(0)
    }

    pub fn is_over(&self) -> bool {
        Direction::ALL
            .iter()
            .all(|&direction| self.moved(direction).is_none())
    }

    fn spawn<R: Rng + ?Sized>(&mut self, rng: &mut R, value: u64) {
        let count = self.empty_count();
        assert!(count > 0, "cannot spawn on a full board");
        let chosen = rng.gen_range(0..count);
        let cell = self
            .cells
            .iter_mut()
            .flatten()
            .filter(|cell| **cell == 0)
            .nth(chosen)
            .expect("chosen empty cell must exist");
        *cell = value;
    }
}

impl fmt::Display for Board {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        for row in self.cells {
            for value in row {
                if value == 0 {
                    write!(f, "{:>7}", ".")?;
                } else {
                    write!(f, "{value:>7}")?;
                }
            }
            writeln!(f)?;
        }
        Ok(())
    }
}

pub struct Game<R> {
    board: Board,
    rng: R,
}

impl<R: Rng> Game<R> {
    pub fn new(mut rng: R) -> Self {
        let mut board = Board::empty();
        for _ in 0..3 {
            board.spawn(&mut rng, 2);
        }
        Self { board, rng }
    }

    pub fn board(&self) -> &Board {
        &self.board
    }

    /// An invalid move leaves the board and random generator unchanged.
    pub fn play(&mut self, direction: Direction) -> bool {
        let Some(mut board) = self.board.moved(direction) else {
            return false;
        };
        let value = if self.rng.gen_bool(0.5) {
            SPAWN_VALUES[0]
        } else {
            SPAWN_VALUES[1]
        };
        board.spawn(&mut self.rng, value);
        self.board = board;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rand::{rngs::StdRng, SeedableRng};

    fn board(cells: [[u64; SIZE]; SIZE]) -> Board {
        Board { cells }
    }

    #[test]
    fn challenge_example_moves_in_all_directions() {
        let start = board([[0, 0, 0, 0], [0, 2, 0, 0], [0, 0, 0, 0], [2, 0, 2, 0]]);
        assert_eq!(
            start.moved(Direction::Up),
            Some(board([[2, 2, 2, 0], [0; 4], [0; 4], [0; 4]]))
        );
        assert_eq!(
            start.moved(Direction::Down),
            Some(board([[0; 4], [0; 4], [0; 4], [2, 2, 2, 0]]))
        );
        assert_eq!(
            start.moved(Direction::Left),
            Some(board([[0; 4], [2, 0, 0, 0], [0; 4], [4, 0, 0, 0]]))
        );
        assert_eq!(
            start.moved(Direction::Right),
            Some(board([[0; 4], [0, 0, 0, 2], [0; 4], [0, 0, 0, 4]]))
        );
    }

    #[test]
    fn merges_only_once_per_line_from_the_movement_side() {
        let start = board([[2, 2, 2, 2], [2, 0, 2, 0], [0, 0, 4, 0], [0; 4]]);
        assert_eq!(
            start.moved(Direction::Left),
            Some(board([[4, 2, 2, 0], [4, 0, 0, 0], [4, 0, 0, 0], [0; 4]]))
        );
        assert_eq!(
            start.moved(Direction::Right),
            Some(board([[0, 2, 2, 4], [0, 0, 0, 4], [0, 0, 0, 4], [0; 4]]))
        );
        let start = board([[2, 2, 4, 4], [0; 4], [0; 4], [0; 4]]);
        assert_eq!(start.moved(Direction::Left).unwrap().cells[0], [4, 4, 4, 0]);
        let vertical = board([[2, 0, 0, 0], [2, 0, 0, 0], [2, 0, 0, 0], [2, 0, 0, 0]]);
        assert_eq!(
            vertical.moved(Direction::Up),
            Some(board([[4, 0, 0, 0], [2, 0, 0, 0], [2, 0, 0, 0], [0; 4]]))
        );
        assert_eq!(
            vertical.moved(Direction::Down),
            Some(board([[0; 4], [2, 0, 0, 0], [2, 0, 0, 0], [4, 0, 0, 0]]))
        );
    }

    #[test]
    fn terminal_and_full_but_playable_boards() {
        let terminal = board([
            [4, 16, 4, 2],
            [2, 4, 16, 32],
            [4, 8, 4, 64],
            [8, 16, 64, 128],
        ]);
        assert!(terminal.is_over());
        assert_eq!(terminal.score(), 376);
        let playable = board([
            [2, 2, 4, 8],
            [4, 8, 16, 32],
            [8, 16, 32, 64],
            [16, 32, 64, 128],
        ]);
        assert!(!playable.is_over());
    }

    #[test]
    fn initialization_and_play_follow_spawn_rules() {
        let mut game = Game::new(StdRng::seed_from_u64(42));
        assert_eq!(game.board().empty_count(), 13);
        assert_eq!(game.board().score(), 6);
        let before = *game.board();
        let direction = Direction::ALL
            .into_iter()
            .find(|&d| before.moved(d).is_some())
            .unwrap();
        let moved = before.moved(direction).unwrap();
        assert_eq!(moved.score(), before.score());
        assert!(game.play(direction));
        assert_eq!(game.board().empty_count() + 1, moved.empty_count());
        assert!(matches!(game.board().score() - before.score(), 2 | 4));
        let mut changes = 0;
        for (&before, &after) in moved
            .cells
            .iter()
            .flatten()
            .zip(game.board().cells.iter().flatten())
        {
            if before != after {
                assert_eq!(before, 0);
                assert!(matches!(after, 2 | 4));
                changes += 1;
            }
        }
        assert_eq!(changes, 1);
    }

    #[test]
    fn invalid_moves_do_not_consume_randomness() {
        let cells = board([[2, 0, 0, 0], [0; 4], [0; 4], [0; 4]]);
        let mut a = Game {
            board: cells,
            rng: StdRng::seed_from_u64(7),
        };
        let mut b = Game {
            board: cells,
            rng: StdRng::seed_from_u64(7),
        };
        assert!(!a.play(Direction::Left));
        assert_eq!(*a.board(), cells);
        assert!(a.play(Direction::Right));
        assert!(b.play(Direction::Right));
        assert_eq!(a.board(), b.board());
    }
}
