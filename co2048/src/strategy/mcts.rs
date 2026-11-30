use crate::game::{Board, Direction};
use crate::ntuple::Model;
use crate::strategy::Strategy;
use rand::{rngs::StdRng, Rng, SeedableRng};
use std::num::NonZeroUsize;

const MAX_DEPTH: usize = 8;
const EXPLORATION: f64 = 100.0;

struct Edge {
    direction: Direction,
    afterstate: Board,
    visits: usize,
    total: f64,
    children: Vec<(Board, usize)>,
}

struct Node {
    edges: Vec<Edge>,
    visits: usize,
}

impl Node {
    fn new(board: &Board) -> Self {
        let edges = Direction::ALL
            .into_iter()
            .filter_map(|direction| {
                board.moved(direction).map(|afterstate| Edge {
                    direction,
                    afterstate,
                    visits: 0,
                    total: 0.0,
                    children: Vec::new(),
                })
            })
            .collect();
        Self { edges, visits: 0 }
    }

    fn select(&self) -> usize {
        if let Some(index) = self.edges.iter().position(|edge| edge.visits == 0) {
            return index;
        }
        let log_visits = (self.visits as f64).ln();
        self.edges
            .iter()
            .enumerate()
            .map(|(index, edge)| {
                let score = edge.total / edge.visits as f64
                    + EXPLORATION * (log_visits / edge.visits as f64).sqrt();
                (index, score)
            })
            .reduce(|best, candidate| {
                if candidate.1 > best.1 {
                    candidate
                } else {
                    best
                }
            })
            .expect("select requires a nonterminal node")
            .0
    }
}

pub struct Mcts {
    model: Model,
    simulations: NonZeroUsize,
}

impl Mcts {
    pub fn new(model: Model, simulations: NonZeroUsize) -> Self {
        Self { model, simulations }
    }

    fn leaf_value(&self, board: &Board) -> f64 {
        self.model
            .best_move(board)
            .map_or(0.0, |(_, afterstate)| self.model.value(&afterstate))
    }

    fn simulate(&self, nodes: &mut Vec<Node>, rng: &mut StdRng) {
        let mut path = Vec::new();
        let mut node_index = 0;
        let mut depth = 0;
        let value = loop {
            let edge_index = nodes[node_index].select();
            let afterstate = nodes[node_index].edges[edge_index].afterstate;
            let outcomes = afterstate.empty_count() * 2;
            assert!(outcomes > 0, "a valid move must leave an empty cell");
            let next = afterstate
                .spawn_outcomes()
                .nth(rng.gen_range(0..outcomes))
                .expect("sampled spawn must exist");
            let reward = (next.score() - afterstate.score()) as f64;
            path.push((node_index, edge_index, reward));
            depth += 1;

            if depth == MAX_DEPTH {
                break self.leaf_value(&next);
            }
            let child = nodes[node_index].edges[edge_index]
                .children
                .iter()
                .find(|(board, _)| *board == next)
                .map(|(_, index)| *index);
            match child {
                Some(index) if nodes[index].edges.is_empty() => break 0.0,
                Some(index) => node_index = index,
                None => {
                    let value = self.leaf_value(&next);
                    let index = nodes.len();
                    nodes.push(Node::new(&next));
                    nodes[node_index].edges[edge_index]
                        .children
                        .push((next, index));
                    break value;
                }
            }
        };
        let mut value = value;
        for (node_index, edge_index, reward) in path.into_iter().rev() {
            value += reward;
            let node = &mut nodes[node_index];
            node.visits += 1;
            let edge = &mut node.edges[edge_index];
            edge.visits += 1;
            edge.total += value;
        }
    }
}

impl Strategy for Mcts {
    fn choose(&self, board: &Board) -> Option<Direction> {
        let mut nodes = vec![Node::new(board)];
        if nodes[0].edges.is_empty() {
            return None;
        }
        let seed = board
            .cells()
            .iter()
            .flatten()
            .fold(0xcbf29ce484222325_u64, |hash, &value| {
                (hash ^ value).wrapping_mul(0x100000001b3)
            });
        let mut rng = StdRng::seed_from_u64(seed);
        for _ in 0..self.simulations.get() {
            self.simulate(&mut nodes, &mut rng);
        }
        let mut best = &nodes[0].edges[0];
        for edge in &nodes[0].edges[1..] {
            if edge.visits > best.visits
                || (edge.visits == best.visits
                    && edge.visits > 0
                    && edge.total / edge.visits as f64 > best.total / best.visits as f64)
            {
                best = edge;
            }
        }
        Some(best.direction)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::game::Game;

    #[test]
    fn simulation_backpropagates_the_spawn_reward() {
        let board = Board::from_cells([
            [2, 2, 4, 8],
            [4, 8, 16, 32],
            [8, 16, 32, 64],
            [16, 32, 64, 128],
        ]);
        let strategy = Mcts::new(Model::new(), NonZeroUsize::new(1).unwrap());
        let mut nodes = vec![Node::new(&board)];
        strategy.simulate(&mut nodes, &mut StdRng::seed_from_u64(42));
        assert_eq!(nodes[0].visits, 1);
        assert_eq!(nodes[0].edges[0].visits, 1);
        assert!([2.0, 4.0].contains(&nodes[0].edges[0].total));
        assert_eq!(nodes[0].edges[0].children.len(), 1);
    }

    #[test]
    fn simulation_adds_leaf_value_without_double_counting_reward() {
        let board = Board::from_cells([
            [2, 2, 4, 8],
            [4, 8, 16, 32],
            [8, 16, 32, 64],
            [16, 32, 64, 128],
        ]);
        let afterstate = board.moved(Direction::Left).unwrap();
        let mut rng = StdRng::seed_from_u64(42);
        let next = afterstate
            .spawn_outcomes()
            .nth(rng.gen_range(0..afterstate.empty_count() * 2))
            .unwrap();
        let mut model = Model::new();
        let next_afterstate = model.best_move(&next).unwrap().1;
        model.update(&next_afterstate, 100.0, 1.0).unwrap();
        let expected = (next.score() - afterstate.score()) as f64
            + model.value(&model.best_move(&next).unwrap().1);
        let strategy = Mcts::new(model, NonZeroUsize::new(1).unwrap());
        let mut nodes = vec![Node::new(&board)];
        strategy.simulate(&mut nodes, &mut StdRng::seed_from_u64(42));
        assert!((nodes[0].edges[0].total - expected).abs() < 1e-8);
    }

    #[test]
    fn simulations_accumulate_visits_and_expand_beyond_the_root() {
        let board = Board::from_cells([
            [2, 2, 4, 8],
            [4, 8, 16, 32],
            [8, 16, 32, 64],
            [16, 32, 64, 128],
        ]);
        let strategy = Mcts::new(Model::new(), NonZeroUsize::new(1).unwrap());
        let mut nodes = vec![Node::new(&board)];
        let mut rng = StdRng::seed_from_u64(42);
        for _ in 0..128 {
            strategy.simulate(&mut nodes, &mut rng);
        }
        assert_eq!(nodes[0].visits, 128);
        assert_eq!(
            nodes[0].edges.iter().map(|edge| edge.visits).sum::<usize>(),
            128
        );
        assert!(nodes.iter().skip(1).any(|node| node.visits > 0));
        for edge in &nodes[0].edges {
            assert!(edge.total >= edge.visits as f64 * 2.0);
        }
    }

    #[test]
    fn returns_legal_reproducible_moves_and_stops_at_terminal() {
        let strategy = Mcts::new(Model::new(), NonZeroUsize::new(16).unwrap());
        let mut game = Game::new(StdRng::seed_from_u64(42));
        for _ in 0..20 {
            let direction = strategy.choose(game.board()).unwrap();
            assert_eq!(strategy.choose(game.board()), Some(direction));
            assert!(game.play(direction));
        }
        let terminal = Board::from_cells([
            [4, 16, 4, 2],
            [2, 4, 16, 32],
            [4, 8, 4, 64],
            [8, 16, 64, 128],
        ]);
        assert_eq!(strategy.choose(&terminal), None);
    }
}
