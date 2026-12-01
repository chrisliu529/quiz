import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { runExperiment, verifyReplay } from './ai.mjs';

const args = process.argv.slice(2);
let options;
let output;
if (args.length === 1 && args[0].startsWith('{')) {
  options = JSON.parse(args[0]);
} else {
  const { values } = parseArgs({
    args,
    options: {
      seed: { type: 'string' },
      games: { type: 'string' },
      'start-level': { type: 'string' },
      'max-frames': { type: 'string' },
      strategies: { type: 'string' },
      replay: { type: 'string' },
      strategy: { type: 'string' },
      output: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log('用法: node ai-cli.mjs [--seed N] [--games N] [--start-level N] [--max-frames N] [--strategies a,b] [--output FILE]');
    console.log('回放: node ai-cli.mjs --replay FILE [--strategy NAME]');
    process.exit(0);
  }
  const integer = (name, value) => {
    if (!/^\d+$/.test(value)) throw new Error(`${name} 必须是非负整数`);
    return Number(value);
  };
  options = {};
  if (values.seed !== undefined) options.seed = integer('--seed', values.seed);
  if (values.games !== undefined) options.games = integer('--games', values.games);
  if (values['start-level'] !== undefined) options.startLevel = integer('--start-level', values['start-level']);
  if (values['max-frames'] !== undefined) options.maxFrames = integer('--max-frames', values['max-frames']);
  if (values.strategies !== undefined) options.strategies = values.strategies.split(',');
  if (values.replay !== undefined) options.replayFile = values.replay;
  if (values.strategy !== undefined) options.strategy = values.strategy;
  output = values.output;
}

let result;
if (options.replayFile !== undefined) {
  if (typeof options.replayFile !== 'string' || !options.replayFile ||
      Object.keys(options).some(key => !['replayFile', 'strategy'].includes(key))) {
    throw new Error('回放只接受文件路径和可选的策略名称');
  }
  const experiment = JSON.parse(readFileSync(options.replayFile, 'utf8'));
  if (!Array.isArray(experiment.results) || !experiment.results.length) throw new Error('实验文件没有结果');
  const results = experiment.results
    .filter(item => options.strategy === undefined || item.strategy === options.strategy);
  if (!results.length) throw new Error('实验文件中没有指定策略');
  result = results.map(item => ({
    strategy: item.strategy,
    seed: item.best.seed,
    score: item.best.score,
    frames: item.best.frames,
    verified: verifyReplay(item.best),
  }));
} else {
  if (options.strategy !== undefined) throw new Error('--strategy 只能用于回放');
  result = runExperiment(options);
}
const json = `${JSON.stringify(result, null, 2)}\n`;
if (output !== undefined) {
  writeFileSync(output, json, { encoding: 'utf8', flag: 'wx' });
  console.error(`结果已写入 ${output}`);
} else {
  process.stdout.write(json);
}
