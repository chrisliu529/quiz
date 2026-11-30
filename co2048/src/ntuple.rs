use crate::game::{Board, Direction};
use crate::strategy::Strategy;
use std::fs::File;
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::path::Path;

const PATTERNS: [[(usize, usize); 5]; 8] = [
    [(0, 0), (0, 1), (0, 2), (0, 3), (1, 3)],
    [(0, 0), (0, 1), (0, 2), (1, 0), (1, 2)],
    [(0, 0), (0, 1), (1, 0), (1, 1), (2, 0)],
    [(0, 0), (0, 1), (1, 1), (1, 2), (2, 2)],
    [(0, 0), (0, 1), (0, 2), (1, 0), (1, 3)],
    [(0, 0), (0, 1), (0, 2), (1, 1), (2, 1)],
    [(0, 0), (0, 1), (1, 1), (1, 2), (1, 3)],
    [(0, 0), (0, 1), (1, 1), (2, 1), (2, 2)],
];
const SYMMETRIES: usize = 8;
const TABLE_SIZE: usize = 1 << 20;
const MAGIC_FOUR: &[u8; 8] = b"NTUPLE01";
const MAGIC_EIGHT: &[u8; 8] = b"NTUPLE02";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ModelSize {
    Four,
    Eight,
}

impl ModelSize {
    fn count(self) -> usize {
        match self {
            Self::Four => 4,
            Self::Eight => 8,
        }
    }

    fn magic(self) -> &'static [u8; 8] {
        match self {
            Self::Four => MAGIC_FOUR,
            Self::Eight => MAGIC_EIGHT,
        }
    }

    fn patterns(self) -> &'static [[(usize, usize); 5]] {
        match self {
            Self::Four => &PATTERNS[..4],
            Self::Eight => &PATTERNS,
        }
    }
}

type Features = [[usize; SYMMETRIES]; PATTERNS.len()];

fn features(board: &Board, size: ModelSize) -> Features {
    let cells = board.cells();
    let ranks = cells.map(|row| {
        row.map(|value| {
            if value == 0 {
                0
            } else {
                value.ilog2().min(15) as usize
            }
        })
    });
    let mut result = [[0; SYMMETRIES]; PATTERNS.len()];
    for (pattern, positions) in size.patterns().iter().enumerate() {
        for (symmetry, result_index) in result[pattern].iter_mut().enumerate() {
            let mut index = 0;
            for &(row, col) in positions {
                let r = if symmetry & 1 != 0 { 3 - row } else { row };
                let c = if symmetry & 2 != 0 { 3 - col } else { col };
                let rank = if symmetry & 4 != 0 {
                    ranks[c][r]
                } else {
                    ranks[r][c]
                };
                index = (index << 4) | rank;
            }
            *result_index = index;
        }
    }
    result
}

pub struct Model {
    weights: Vec<f32>,
    size: ModelSize,
}

impl Model {
    #[cfg(test)]
    pub fn new() -> Self {
        Self::with_size(ModelSize::Four)
    }

    pub fn with_size(size: ModelSize) -> Self {
        Self {
            weights: vec![0.0; size.count() * TABLE_SIZE],
            size,
        }
    }

    fn value_for(&self, indices: &Features) -> f64 {
        let mut sum = 0.0;
        for (pattern, row) in indices.iter().take(self.size.count()).enumerate() {
            for &index in row {
                sum += f64::from(self.weights[pattern * TABLE_SIZE + index]);
            }
        }
        sum / (self.size.count() * SYMMETRIES) as f64
    }

    pub fn value(&self, board: &Board) -> f64 {
        self.value_for(&features(board, self.size))
    }

    pub fn best_move(&self, board: &Board) -> Option<(Direction, Board)> {
        let mut best = None;
        let mut best_value = f64::NEG_INFINITY;
        for direction in Direction::ALL {
            if let Some(afterstate) = board.moved(direction) {
                let value = self.value(&afterstate);
                if value > best_value {
                    best = Some((direction, afterstate));
                    best_value = value;
                }
            }
        }
        best
    }

    pub fn update(&mut self, board: &Board, target: f64, rate: f64) -> Result<(), String> {
        let indices = features(board, self.size);
        let delta = target - self.value_for(&indices);
        let mut squared_counts = 0;
        for row in indices.iter().take(self.size.count()) {
            for &index in row {
                squared_counts += row.iter().filter(|&&other| other == index).count();
            }
        }
        // Normalize for repeated symmetric features so the prediction changes by rate * delta.
        let step = rate * delta * (self.size.count() * SYMMETRIES) as f64 / squared_counts as f64;
        if !step.is_finite() {
            return Err("non-finite TD update".to_owned());
        }
        for (pattern, row) in indices.iter().take(self.size.count()).enumerate() {
            for &index in row {
                let weight = &mut self.weights[pattern * TABLE_SIZE + index];
                let updated = f64::from(*weight) + step;
                if !updated.is_finite() || updated.abs() > f64::from(f32::MAX) {
                    return Err("TD update exceeds model range".to_owned());
                }
                *weight = updated as f32;
            }
        }
        Ok(())
    }

    fn write_to(&self, mut writer: impl Write) -> io::Result<()> {
        writer.write_all(self.size.magic())?;
        for weight in &self.weights {
            writer.write_all(&weight.to_le_bytes())?;
        }
        writer.flush()
    }

    fn read_from(mut reader: impl Read) -> io::Result<Self> {
        let mut magic = [0; 8];
        reader.read_exact(&mut magic)?;
        let size = match &magic {
            MAGIC_FOUR => ModelSize::Four,
            MAGIC_EIGHT => ModelSize::Eight,
            _ => {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "invalid model header or version",
                ))
            }
        };
        let mut weights = Vec::with_capacity(size.count() * TABLE_SIZE);
        for _ in 0..size.count() * TABLE_SIZE {
            let mut bytes = [0; 4];
            reader.read_exact(&mut bytes)?;
            let value = f32::from_le_bytes(bytes);
            if !value.is_finite() {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "model contains non-finite weight",
                ));
            }
            weights.push(value);
        }
        let mut extra = [0; 1];
        if reader.read(&mut extra)? != 0 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "model has trailing data",
            ));
        }
        Ok(Self { weights, size })
    }

    pub fn save(&self, file: File) -> io::Result<()> {
        self.write_to(BufWriter::new(file))
    }

    pub fn load(path: &Path) -> io::Result<Self> {
        Self::read_from(BufReader::new(File::open(path)?))
    }
}

pub struct LearnedStrategy {
    pub model: Model,
    pub search: bool,
}

impl LearnedStrategy {
    fn chance_value(&self, board: &Board) -> f64 {
        let count = board.empty_count() * 2;
        assert!(count > 0, "a valid move must leave an empty cell");
        let before = board.score();
        board
            .spawn_outcomes()
            .map(|next| {
                let reward = (next.score() - before) as f64;
                let future = self
                    .model
                    .best_move(&next)
                    .map_or(0.0, |(_, afterstate)| self.model.value(&afterstate));
                reward + future
            })
            .sum::<f64>()
            / count as f64
    }
}

impl Strategy for LearnedStrategy {
    fn choose(&self, board: &Board) -> Option<Direction> {
        if !self.search {
            return self.model.best_move(board).map(|(direction, _)| direction);
        }
        let mut best = None;
        let mut best_value = f64::NEG_INFINITY;
        for direction in Direction::ALL {
            if let Some(afterstate) = board.moved(direction) {
                let value = self.chance_value(&afterstate);
                if value > best_value {
                    best = Some(direction);
                    best_value = value;
                }
            }
        }
        best
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encoding_and_symmetry_are_consistent() {
        let board = Board::from_cells([[2, 4, 0, 8], [0, 0, 0, 4], [0; 4], [0; 4]]);
        assert_eq!(features(&board, ModelSize::Four)[0][0], 0x12032);
        let reflected = Board::from_cells([[8, 0, 4, 2], [4, 0, 0, 0], [0; 4], [0; 4]]);
        let mut model = Model::new();
        model.update(&board, 80.0, 0.5).unwrap();
        assert!((model.value(&board) - 40.0).abs() < 1e-5);
        assert!((model.value(&board) - model.value(&reflected)).abs() < 1e-5);
    }

    #[test]
    fn duplicate_features_update_prediction_at_requested_rate() {
        let board = Board::from_cells([[0; 4]; 4]);
        let mut model = Model::new();
        model.update(&board, 100.0, 0.25).unwrap();
        assert_eq!(model.value(&board), 25.0);
    }

    #[test]
    fn eight_tuple_features_have_distinct_shapes() {
        for (i, pattern) in PATTERNS.iter().enumerate() {
            for other in &PATTERNS[..i] {
                for symmetry in 0..SYMMETRIES {
                    let mut transformed = pattern.map(|(row, col)| {
                        let r = if symmetry & 1 != 0 { 3 - row } else { row };
                        let c = if symmetry & 2 != 0 { 3 - col } else { col };
                        if symmetry & 4 != 0 {
                            (c, r)
                        } else {
                            (r, c)
                        }
                    });
                    let mut expected = *other;
                    transformed.sort_unstable();
                    expected.sort_unstable();
                    assert_ne!(transformed, expected);
                }
            }
        }
    }

    #[test]
    fn eight_tuple_roundtrip_and_updates_all_tables() {
        let board = Board::from_cells([[2, 4, 0, 8], [0, 0, 0, 4], [0; 4], [0; 4]]);
        let reflected = Board::from_cells([[8, 0, 4, 2], [4, 0, 0, 0], [0; 4], [0; 4]]);
        let mut model = Model::with_size(ModelSize::Eight);
        model.update(&board, 80.0, 0.5).unwrap();
        assert!((model.value(&board) - 40.0).abs() < 1e-5);
        assert!((model.value(&board) - model.value(&reflected)).abs() < 1e-5);
        assert!(model.weights[4 * TABLE_SIZE..]
            .iter()
            .any(|&value| value != 0.0));
        let mut bytes = Vec::new();
        model.write_to(&mut bytes).unwrap();
        assert_eq!(&bytes[..8], MAGIC_EIGHT);
        let loaded = Model::read_from(&bytes[..]).unwrap();
        assert_eq!(loaded.size, ModelSize::Eight);
        assert_eq!(model.value(&board), loaded.value(&board));
        assert!(Model::read_from(&bytes[..bytes.len() - 4]).is_err());
    }

    #[test]
    fn model_roundtrip_and_invalid_data() {
        let board = Board::from_cells([[2, 4, 0, 8], [0, 0, 0, 4], [0; 4], [0; 4]]);
        let mut model = Model::new();
        model.update(&board, 100.0, 0.5).unwrap();
        let mut bytes = Vec::new();
        model.write_to(&mut bytes).unwrap();
        let loaded = Model::read_from(&bytes[..]).unwrap();
        assert_eq!(model.value(&board), loaded.value(&board));
        assert!(Model::read_from(&bytes[..100]).is_err());
        let mut invalid_header = bytes.clone();
        invalid_header[0] = 0;
        assert!(Model::read_from(&invalid_header[..]).is_err());
        assert!(Model::read_from(&b"NTUPLE03"[..]).is_err());
        let mut non_finite = bytes.clone();
        non_finite[8..12].copy_from_slice(&f32::NAN.to_le_bytes());
        assert!(Model::read_from(&non_finite[..]).is_err());
        bytes.extend_from_slice(&[0]);
        assert!(Model::read_from(&bytes[..]).is_err());
    }

    #[test]
    fn zero_model_search_accounts_for_random_reward_and_terminal() {
        let strategy = LearnedStrategy {
            model: Model::new(),
            search: true,
        };
        let board = Board::from_cells([
            [0, 2, 4, 8],
            [8, 16, 32, 64],
            [16, 32, 64, 128],
            [32, 64, 128, 256],
        ]);
        assert_eq!(strategy.chance_value(&board), 3.0);
        let terminal = Board::from_cells([
            [4, 2, 4, 8],
            [8, 16, 32, 64],
            [16, 32, 64, 128],
            [32, 64, 128, 256],
        ]);
        assert_eq!(strategy.choose(&terminal), None);
    }

    #[test]
    fn learned_search_bootstraps_only_nonterminal_spawn() {
        let before = Board::from_cells([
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
        let mut model = Model::new();
        let afterstate = playable.moved(Direction::Left).unwrap();
        model.update(&afterstate, 100.0, 1.0).unwrap();
        let next = model.best_move(&playable).unwrap().1;
        let expected = 3.0 + model.value(&next) / 2.0;
        let strategy = LearnedStrategy {
            model,
            search: true,
        };
        assert!((strategy.chance_value(&before) - expected).abs() < 1e-5);
    }

    #[test]
    fn learned_model_selects_the_more_valuable_legal_afterstate() {
        let board = Board::from_cells([[0; 4], [8, 0, 0, 0], [0, 2, 0, 0], [0; 4]]);
        let afterstate = board.moved(Direction::Down).unwrap();
        let mut model = Model::new();
        model.update(&afterstate, 100.0, 1.0).unwrap();
        let strategy = LearnedStrategy {
            model,
            search: false,
        };
        assert_eq!(strategy.choose(&board), Some(Direction::Down));
    }
}
