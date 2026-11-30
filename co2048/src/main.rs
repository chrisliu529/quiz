mod game;
mod ntuple;
mod strategy;
mod train;

use game::Game;
use rand::{rngs::StdRng, SeedableRng};
use std::{env, fs::OpenOptions, num::NonZeroUsize, path::PathBuf, process};
use strategy::Strategy;

const USAGE: &str = "\
Usage:
  co2048 text [--seed N] [--strategy NAME] [--model PATH] [--simulations N]
  co2048 batch [--games N] [--seed N] [--strategy NAME] [--model PATH] [--simulations N]
  co2048 train --model PATH [--games N] [--seed N] [--learning-rate N] [--epsilon N] [--tuples 4|8]

Defaults: batch, 10 games, seed 0, strategy greedy.
Training defaults: learning rate 0.1, epsilon 0.1, tuples 4.
MCTS default: 128 simulations per move.
Strategies: greedy, heuristic, expectimax, expectimax-snake, expectimax-merge, expectimax-combined,
            ntuple, ntuple-search, ntuple-mcts (ntuple strategies require --model).
Batch game i uses seed N+i (wrapping on u64 overflow).";

#[derive(PartialEq)]
enum Mode {
    Text,
    Batch,
    Train,
}

struct Config {
    mode: Mode,
    games: usize,
    seed: u64,
    strategy: String,
    model: Option<PathBuf>,
    learning_rate: f64,
    epsilon: f64,
    simulations: NonZeroUsize,
    model_size: ntuple::ModelSize,
}

fn parse_args(args: impl IntoIterator<Item = String>) -> Result<Option<Config>, String> {
    let mut args = args.into_iter();
    let mut config = Config {
        mode: Mode::Batch,
        games: 10,
        seed: 0,
        strategy: "greedy".to_owned(),
        model: None,
        learning_rate: 0.1,
        epsilon: 0.1,
        simulations: NonZeroUsize::new(128).expect("default simulations must be positive"),
        model_size: ntuple::ModelSize::Four,
    };
    let mut games_specified = false;
    let mut mode_specified = false;
    let mut strategy_specified = false;
    let mut training_options_specified = false;
    let mut simulations_specified = false;
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "-h" | "--help" => return Ok(None),
            "text" | "batch" | "train" if !mode_specified => {
                config.mode = match arg.as_str() {
                    "text" => Mode::Text,
                    "train" => Mode::Train,
                    _ => Mode::Batch,
                };
                mode_specified = true;
            }
            "--games" => {
                let value = args.next().ok_or("--games requires a value")?;
                config.games = value
                    .parse()
                    .map_err(|_| format!("invalid game count: {value}"))?;
                if config.games == 0 {
                    return Err("--games must be greater than zero".to_owned());
                }
                games_specified = true;
            }
            "--seed" => {
                let value = args.next().ok_or("--seed requires a value")?;
                config.seed = value
                    .parse()
                    .map_err(|_| format!("invalid seed: {value}"))?;
            }
            "--strategy" => {
                config.strategy = args.next().ok_or("--strategy requires a value")?;
                strategy_specified = true;
            }
            "--model" => {
                let path = args.next().ok_or("--model requires a path")?;
                if path.is_empty() {
                    return Err("--model path must not be empty".to_owned());
                }
                config.model = Some(PathBuf::from(path));
            }
            "--simulations" => {
                let value = args.next().ok_or("--simulations requires a value")?;
                config.simulations = value
                    .parse()
                    .map_err(|_| format!("invalid simulation count: {value}"))?;
                simulations_specified = true;
            }
            "--tuples" => {
                let value = args.next().ok_or("--tuples requires a value")?;
                config.model_size = match value.as_str() {
                    "4" => ntuple::ModelSize::Four,
                    "8" => ntuple::ModelSize::Eight,
                    _ => return Err(format!("invalid tuple layout: {value} (expected 4 or 8)")),
                };
                training_options_specified = true;
            }
            "--learning-rate" | "--epsilon" => {
                let value = args
                    .next()
                    .ok_or_else(|| format!("{arg} requires a value"))?;
                let number: f64 = value
                    .parse()
                    .map_err(|_| format!("invalid {arg}: {value}"))?;
                if !number.is_finite()
                    || !(0.0..=1.0).contains(&number)
                    || (arg == "--learning-rate" && number == 0.0)
                {
                    return Err(format!("invalid {arg}: {value}"));
                }
                if arg == "--learning-rate" {
                    config.learning_rate = number;
                } else {
                    config.epsilon = number;
                }
                training_options_specified = true;
            }
            _ => return Err(format!("unknown argument: {arg}")),
        }
    }
    if config.mode == Mode::Text && games_specified {
        return Err("--games is only available in batch or train mode".to_owned());
    }
    if config.mode == Mode::Train {
        if simulations_specified {
            return Err("--simulations is only available with ntuple-mcts".to_owned());
        }
        if strategy_specified {
            return Err("--strategy is not available in train mode".to_owned());
        }
        if config.model.is_none() {
            return Err("train requires --model PATH".to_owned());
        }
    } else {
        if training_options_specified {
            return Err(
                "--learning-rate, --epsilon and --tuples are only available in train mode"
                    .to_owned(),
            );
        }
        let needs_model = matches!(
            config.strategy.as_str(),
            "ntuple" | "ntuple-search" | "ntuple-mcts"
        );
        if needs_model && config.model.is_none() {
            return Err(format!(
                "strategy {} requires --model PATH",
                config.strategy
            ));
        }
        if !needs_model && config.model.is_some() {
            return Err("--model is only available with ntuple strategies".to_owned());
        }
        if simulations_specified && config.strategy != "ntuple-mcts" {
            return Err("--simulations is only available with ntuple-mcts".to_owned());
        }
    }
    Ok(Some(config))
}

struct Outcome {
    score: u64,
    max_tile: u64,
    moves: u64,
}

const MILESTONES: [u64; 3] = [2048, 4096, 8192];

fn record_milestones(outcome: &Outcome, counts: &mut [usize; MILESTONES.len()]) {
    for (count, threshold) in counts.iter_mut().zip(MILESTONES) {
        *count += usize::from(outcome.max_tile >= threshold);
    }
}

fn run_game(seed: u64, strategy: &dyn Strategy, text: bool) -> Result<Outcome, String> {
    let mut game = Game::new(StdRng::seed_from_u64(seed));
    let mut moves = 0;
    if text {
        println!("Seed: {seed}\nInitial board:\n{}", game.board());
    }
    while !game.board().is_over() {
        let direction = strategy
            .choose(game.board())
            .ok_or("strategy returned no move while legal moves exist")?;
        if !game.play(direction) {
            return Err(format!("strategy chose an invalid move: {direction}"));
        }
        moves += 1;
        if text {
            println!("Move {moves}: {direction}\n{}", game.board());
        }
    }
    Ok(Outcome {
        score: game.board().score(),
        max_tile: game.board().max_tile(),
        moves,
    })
}

fn run(config: Config) -> Result<(), String> {
    if config.mode == Mode::Train {
        let path = config.model.as_ref().ok_or("train requires --model PATH")?;
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path)
            .map_err(|error| format!("cannot create model {}: {error}", path.display()))?;
        let model = train::train(
            config.games,
            config.seed,
            config.learning_rate,
            config.epsilon,
            config.model_size,
        )
        .map_err(|error| format!("{error}; incomplete model file: {}", path.display()))?;
        model.save(file).map_err(|error| {
            format!(
                "cannot save model {}: {error}; file may be incomplete",
                path.display()
            )
        })?;
        println!("Saved model: {}", path.display());
        return Ok(());
    }
    let strategy = strategy::create(
        &config.strategy,
        config.model.as_deref(),
        config.simulations,
    )?;
    if config.mode == Mode::Text {
        let result = run_game(config.seed, strategy.as_ref(), true)?;
        println!(
            "Game over: score={}, max tile={}, moves={}",
            result.score, result.max_tile, result.moves
        );
    } else {
        let mut scores = Vec::with_capacity(config.games);
        let mut total_score = 0_u128;
        let mut total_moves = 0_u128;
        let mut reached = [0; MILESTONES.len()];
        for i in 0..config.games {
            let seed = config.seed.wrapping_add(i as u64);
            let result = run_game(seed, strategy.as_ref(), false)?;
            scores.push(result.score);
            total_score += u128::from(result.score);
            total_moves += u128::from(result.moves);
            record_milestones(&result, &mut reached);
        }
        scores.sort_unstable();
        let median = if scores.len() % 2 == 0 {
            (scores[scores.len() / 2 - 1] as f64 + scores[scores.len() / 2] as f64) / 2.0
        } else {
            scores[scores.len() / 2] as f64
        };
        println!(
            "Strategy: {}, games: {}, starting seed: {}",
            config.strategy, config.games, config.seed
        );
        if config.strategy == "ntuple-mcts" {
            println!("Simulations per move: {}", config.simulations);
        }
        println!(
            "Score: mean={:.2}, median={median:.2}, min={}, max={}",
            total_score as f64 / config.games as f64,
            scores[0],
            scores[scores.len() - 1]
        );
        println!(
            "Mean moves: {:.2}",
            total_moves as f64 / config.games as f64
        );
        for (threshold, count) in MILESTONES.into_iter().zip(reached) {
            println!(
                "Reached {threshold}: {count}/{} ({:.2}%)",
                config.games,
                count as f64 * 100.0 / config.games as f64
            );
        }
    }
    Ok(())
}

fn main() {
    let result = match parse_args(env::args().skip(1)) {
        Ok(Some(config)) => run(config),
        Ok(None) => {
            println!("{USAGE}");
            return;
        }
        Err(error) => Err(error),
    };
    if let Err(error) = result {
        eprintln!("Error: {error}\n\n{USAGE}");
        process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(args: &[&str]) -> Result<Option<Config>, String> {
        parse_args(args.iter().map(|arg| (*arg).to_owned()))
    }

    #[test]
    fn validates_arguments() {
        assert!(parse(&["batch", "--games", "0"]).is_err());
        assert!(parse(&["text", "--games", "1"]).is_err());
        assert!(parse(&["--seed", "bad"]).is_err());
        assert!(parse(&["--unknown"]).is_err());
        assert!(parse(&["train"]).is_err());
        assert!(parse(&["train", "--model", "model.ntuple", "--epsilon", "NaN"]).is_err());
        assert!(parse(&["train", "--model", "model.ntuple", "--learning-rate", "0"]).is_err());
        assert!(parse(&["--strategy", "ntuple"]).is_err());
        assert!(parse(&["--model", "model.ntuple"]).is_err());
        assert!(parse(&["batch", "--epsilon", "0.1"]).is_err());
        assert!(parse(&["batch", "--tuples", "8"]).is_err());
        assert!(parse(&["train", "--model", "model.ntuple", "--tuples", "5"]).is_err());
        assert!(parse(&["train", "--model", "model.ntuple", "--tuples", "8-spread"]).is_err());
        assert!(parse(&[
            "--strategy",
            "ntuple-mcts",
            "--model",
            "model.ntuple",
            "--exploration",
            "100"
        ])
        .is_err());
        assert_eq!(
            parse(&["train", "--model", "model.ntuple", "--tuples", "8"])
                .unwrap()
                .unwrap()
                .model_size,
            ntuple::ModelSize::Eight
        );
        assert!(parse(&["train", "--model", "model.ntuple", "--strategy", "greedy"]).is_err());
        assert!(parse(&["--strategy", "ntuple-mcts"]).is_err());
        assert!(parse(&[
            "--strategy",
            "ntuple-mcts",
            "--model",
            "model.ntuple",
            "--simulations",
            "0"
        ])
        .is_err());
        assert!(parse(&[
            "--strategy",
            "ntuple-search",
            "--model",
            "model.ntuple",
            "--simulations",
            "10"
        ])
        .is_err());
        assert!(parse(&["train", "--model", "model.ntuple", "--simulations", "10"]).is_err());
        assert!(strategy::create("missing", None, NonZeroUsize::new(1).unwrap()).is_err());
    }

    #[test]
    fn training_reserves_output_before_running_and_never_overwrites() {
        let missing_parent = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("Cargo.toml")
            .join("model.ntuple");
        let config = parse(&[
            "train",
            "--games",
            "1",
            "--model",
            missing_parent.to_str().unwrap(),
        ])
        .unwrap()
        .unwrap();
        assert!(run(config).unwrap_err().contains("cannot create model"));

        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = env::temp_dir().join(format!("co2048-test-{}-{nonce}.ntuple", process::id()));
        let args = ["train", "--games", "1", "--model", path.to_str().unwrap()];
        run(parse(&args).unwrap().unwrap()).unwrap();
        ntuple::Model::load(&path).unwrap();
        let before = std::fs::read(&path).unwrap();
        assert!(run(parse(&args).unwrap().unwrap())
            .unwrap_err()
            .contains("cannot create model"));
        assert_eq!(std::fs::read(&path).unwrap(), before);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn batch_defaults_to_ten_games_and_accepts_explicit_count() {
        assert_eq!(parse(&[]).unwrap().unwrap().games, 10);
        assert_eq!(
            parse(&["batch", "--games", "1000"]).unwrap().unwrap().games,
            1000
        );
    }

    #[test]
    fn seeded_games_are_reproducible() {
        let first = run_game(17, &strategy::Greedy, false).unwrap();
        let second = run_game(17, &strategy::Greedy, false).unwrap();
        assert_eq!(
            (first.score, first.max_tile, first.moves),
            (second.score, second.max_tile, second.moves)
        );
    }

    #[test]
    fn milestones_count_max_tile_not_total_score() {
        let mut counts = [0; MILESTONES.len()];
        for (score, max_tile) in [(16384, 4096), (8192, 8192), (16384, 16384)] {
            record_milestones(
                &Outcome {
                    score,
                    max_tile,
                    moves: 0,
                },
                &mut counts,
            );
        }
        assert_eq!(counts, [3, 3, 2]);
    }
}
