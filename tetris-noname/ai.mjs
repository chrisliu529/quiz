import { Game, nextRandom } from './game.mjs';

const INPUTS = [
  {},
  { left: true },
  { right: true },
  { down: true },
  { cw: true },
  { ccw: true },
  { left: true, cw: true },
  { right: true, cw: true },
  { left: true, ccw: true },
  { right: true, ccw: true },
];
const ROTATION_PLANS = [[], [4], [5], [4, 4]];
const STRATEGIES = ['greedy', 'balanced', 'lookahead'];
const MAX_PLACEMENT_FRAMES = 2048;
const LOOKAHEAD_WEIGHTS = Object.freeze({
  holes: 10, wellDepth: 3, readyRows: 4, wellHeight: 2, single: -2, tetris: 120,
});
const NEW_HOLE_PENALTY = 10;
const HIGH_STACK_PENALTY = 0.25;
const EXCESS_WELL_DEPTH_PENALTY = 6;
const NARROW_WELL_PENALTY = 1;
const STEEP_STEP_PENALTY = 0.25;
const SURVIVAL_HEIGHT = 15;
const SURVIVAL_HEIGHT_PENALTY = 10;
const NES_RANDOM_STATES = new Set();
for (let state = 0x8988; !NES_RANDOM_STATES.has(state); state = nextRandom(state)) {
  NES_RANDOM_STATES.add(state);
}

export function inputForAction(code) {
  if (!Number.isInteger(code) || !INPUTS[code]) throw new RangeError('无效的 AI 操作');
  return { ...INPUTS[code] };
}

function copyGame(game) {
  const copy = Object.create(Game.prototype);
  Object.assign(copy, game);
  Object.defineProperty(copy, 'legacyScoring', { value: game.legacyScoring });
  copy.board = game.board.map(row => row.slice());
  copy.active = game.active && { ...game.active };
  copy.previousInput = { ...game.previousInput };
  copy.statistics = { ...game.statistics };
  copy.clearRows = game.clearRows.slice();
  return copy;
}

function advance(plan, code) {
  if (plan.inputs.length >= MAX_PLACEMENT_FRAMES) {
    throw new Error('候选落点模拟超出帧数上限');
  }
  plan.game.step(INPUTS[code]);
  if (plan.game.phase === 'clear') plan.clearedRows = plan.game.clearRows.slice();
  plan.inputs.push(code);
}

function finishPlacement(plan, source, terminal) {
  const { game, inputs } = plan;
  while (game.phase === 'active') advance(plan, 3);
  while (game.phase !== 'active' && game.phase !== 'gameover') {
    if (terminal && game.phase === 'entry' && game.remaining <= 1) break;
    advance(plan, 0);
  }
  return { game, inputs, lines: game.lines - source.lines, score: game.score - source.score,
    clearedRows: plan.clearedRows };
}

function simulatePlacement(source, targetX, rotations, order, terminal, slides) {
  const plan = { game: copyGame(source), inputs: [], clearedRows: [] };
  const { game } = plan;
  const pulse = code => {
    if (Object.keys(INPUTS[code]).some(key => game.previousInput[key])) advance(plan, 0);
    if (game.phase === 'active') advance(plan, code);
  };
  const rotate = (codes = rotations) => {
    for (const code of codes) {
      if (game.phase !== 'active') break;
      const before = game.active.orientation;
      pulse(code);
      if (game.phase === 'active' && game.active.orientation === before) break;
    }
  };
  const move = () => {
    for (let attempts = 0; attempts < 10 && game.phase === 'active'; attempts++) {
      const x = game.active.x;
      if (x === targetX) break;
      pulse(targetX < x ? 1 : 2);
      if (game.phase === 'active' && game.active.x === x) break;
    }
  };

  if (order === 'move') {
    move();
    rotate();
  } else if (order === 'combined') {
    const left = targetX < game.active.x;
    pulse(rotations[0] === 4 ? (left ? 6 : 7) : (left ? 8 : 9));
    if (game.phase === 'active') rotate(rotations.slice(1));
    move();
  } else {
    rotate();
    move();
  }
  const addSlides = () => {
    if (game.active.y < 1) return;
    for (const [dx, code] of [[-1, 1], [1, 2]]) {
      const target = { ...game.active, x: game.active.x + dx };
      if (!game.valid(target) || game.valid({ ...target, y: target.y - 1 })) continue;
      const slide = { game: copyGame(game), inputs: plan.inputs.slice(), clearedRows: plan.clearedRows.slice() };
      for (let steps = 0; steps < 9 && slide.game.phase === 'active'; steps++) {
        const x = slide.game.active.x;
        if (Object.keys(INPUTS[code]).some(key => slide.game.previousInput[key])) advance(slide, 0);
        if (slide.game.phase !== 'active') break;
        advance(slide, code);
        if (slide.game.phase === 'active' && slide.game.active.x === x) break;
        const branch = { game: copyGame(slide.game), inputs: slide.inputs.slice(), clearedRows: slide.clearedRows.slice() };
        slides.push(finishPlacement(branch, source, terminal));
      }
    }
  };
  if (game.phase === 'active') addSlides();
  let lastY = game.active?.y;
  if (game.phase === 'active' && game.previousInput.down) {
    advance(plan, 0);
    if (game.phase === 'active' && game.active.y !== lastY) {
      lastY = game.active.y;
      addSlides();
    }
  }
  while (game.phase === 'active') {
    advance(plan, 3);
    if (game.phase !== 'active' || game.active.y === lastY) continue;
    lastY = game.active.y;
    addSlides();
  }
  return finishPlacement(plan, source, terminal);
}

export function placements(game, { terminal = false } = {}) {
  if (game.phase !== 'active' || !game.active) throw new Error('只能从活动方块状态搜索落点');
  const found = new Map();
  const slides = [];
  const add = candidate => {
    const key = JSON.stringify([candidate.game.board, candidate.lines, candidate.game.phase]);
    const existing = found.get(key);
    if (!existing || candidate.inputs.length < existing.inputs.length) found.set(key, candidate);
  };
  for (const rotations of ROTATION_PLANS) {
    for (let x = 0; x < 10; x++) {
      const orders = rotations.length && x !== game.active.x
        ? ['rotate', 'move', 'combined'] : ['rotate', 'move'];
      for (const order of orders) {
        add(simulatePlacement(game, x, rotations, order, terminal, slides));
      }
    }
  }
  const originalKeys = new Set(found.keys());
  for (const candidate of slides) {
    const key = JSON.stringify([candidate.game.board, candidate.lines, candidate.game.phase]);
    if (!originalKeys.has(key)) add(candidate);
  }
  return [...found.values()];
}

function boardStats(board) {
  const heights = [];
  let holes = 0;
  const holePositions = new Set();
  for (let x = 0; x < 10; x++) {
    let first = 20;
    for (let y = 0; y < 20; y++) {
      if (board[y][x] !== null && first === 20) first = y;
      if (board[y][x] === null && first < 20) {
        holes++;
        holePositions.add(y * 10 + x);
      }
    }
    heights.push(20 - first);
  }
  let bumps = 0;
  for (let x = 1; x < 10; x++) bumps += Math.abs(heights[x] - heights[x - 1]);
  return { heights, holes, holePositions, bumps, maximumHeight: Math.max(...heights) };
}

function newHoles(before, after, clearedRows) {
  let existing = before.holePositions;
  if (clearedRows.length) {
    // Match old holes after the cleared rows shift the board downward.
    existing = new Set();
    for (const position of before.holePositions) {
      const y = Math.floor(position / 10);
      if (!clearedRows.includes(y)) {
        const shift = clearedRows.filter(row => row > y).length;
        existing.add(position + shift * 10);
      }
    }
  }
  let count = 0;
  for (const position of after.holePositions) if (!existing.has(position)) count++;
  return count;
}

function boardValue(board, preserveWell = false, stats = boardStats(board)) {
  const { heights, holes, bumps, maximumHeight } = stats;
  const value = -0.5 * heights.reduce((a, b) => a + b, 0) - (preserveWell ? LOOKAHEAD_WEIGHTS.holes : 7) * holes -
    0.6 * bumps - 0.8 * maximumHeight -
    (preserveWell ? HIGH_STACK_PENALTY * Math.max(0, maximumHeight - 8) ** 2 : 0);
  if (!preserveWell) return value;
  const floors = heights.map((_, x) => {
    let floor = 0;
    while (floor < 20 && board[19 - floor][x] !== null) floor++;
    return floor;
  });
  const openWells = heights.map((height, x) => height === floors[x] ? x : -1).filter(x => x >= 0);
  const lowestHeight = openWells.length ? Math.min(...openWells.map(x => heights[x])) : 0;
  // With no unobstructed column, evaluate all depressions without a reserved well.
  const wells = openWells.length ? openWells.filter(x => heights[x] === lowestHeight) : [-1];
  let bestWellValue = -Infinity;
  for (const well of wells) {
    const otherHeights = heights.filter((_, x) => x !== well);
    const wellDepth = well < 0 ? 0 : Math.min(4, Math.max(0, Math.min(...otherHeights) - heights[well]));
    const wellFloor = well < 0 ? Math.min(...floors) : floors[well];
    const averageWellDepth = otherHeights.reduce((sum, height) =>
      sum + Math.max(0, height - wellFloor), 0) / otherHeights.length;
    let narrowWellRisk = 0;
    let steepStepRisk = 0;
    for (let x = 0; x < 10; x++) {
      if (x !== well) {
        const left = x === 0 ? 20 : heights[x - 1];
        const right = x === 9 ? 20 : heights[x + 1];
        narrowWellRisk += Math.max(0, Math.min(left, right) - heights[x] - 2);
      }
      if (x > 0 && x !== well && x - 1 !== well) {
        steepStepRisk += Math.max(0, Math.abs(heights[x] - heights[x - 1]) - 2);
      }
    }
    const readyRows = well < 0 ? 0 : Math.min(4, board.filter(row =>
      row[well] === null && row.every((cell, x) => x === well || cell !== null)).length);
    const wellBonus = well >= 0 && maximumHeight < 9
      ? LOOKAHEAD_WEIGHTS.wellDepth * wellDepth + LOOKAHEAD_WEIGHTS.readyRows * readyRows -
        LOOKAHEAD_WEIGHTS.wellHeight * heights[well] : 0;
    const wellValue = wellBonus - EXCESS_WELL_DEPTH_PENALTY * Math.max(0, averageWellDepth - 4) -
      NARROW_WELL_PENALTY * narrowWellRisk - STEEP_STEP_PENALTY * steepStepRisk;
    bestWellValue = Math.max(bestWellValue, wellValue);
  }
  return value + bestWellValue;
}

function lineValue(lines, board, preserveWell = false, allowDanger = true) {
  if (!preserveWell) return [0, 5, 16, 34, 100][lines];
  const danger = allowDanger && board.slice(0, 12).some(row => row.some(cell => cell !== null));
  return (danger ? [0, 5, 16, 34, LOOKAHEAD_WEIGHTS.tetris] :
    [0, LOOKAHEAD_WEIGHTS.single, 4, 16, LOOKAHEAD_WEIGHTS.tetris])[lines];
}

export function lookaheadBoardGuidance(board) {
  return boardValue(board, true);
}

export function lineGuidance(lines, board) {
  return lineValue(lines, board, true);
}

function candidateValue(candidate, strategy, sourceBoard, sourceStats, allowDanger = true) {
  if (candidate.game.phase === 'gameover') return -1e9;
  if (strategy === 'greedy') {
    const score = Number(candidate.score);
    if (!Number.isSafeInteger(score)) throw new RangeError('候选得分超出精确计算范围');
    return candidate.lines * 1000 + score + boardValue(candidate.game.board) * 0.01;
  }
  const preserveWell = strategy === 'lookahead';
  const stats = boardStats(candidate.game.board);
  const newHolePenalty = preserveWell ? NEW_HOLE_PENALTY * newHoles(sourceStats, stats, candidate.clearedRows) : 0;
  return lineValue(candidate.lines, sourceBoard, preserveWell, allowDanger) +
    boardValue(candidate.game.board, preserveWell, stats) - newHolePenalty;
}

export function choosePlacement(game, strategy = 'balanced', weights = undefined) {
  if (!STRATEGIES.includes(strategy)) throw new Error(`未知策略: ${strategy}`);
  if (weights !== undefined) throw new Error('不支持自定义 lookahead 权重');
  const candidates = placements(game);
  if (candidates.length === 0) throw new Error('没有生成候选落点');
  const sourceStats = boardStats(game.board);
  for (const candidate of candidates) candidate.value = candidateValue(candidate, strategy, game.board, sourceStats);
  candidates.sort((a, b) => b.value - a.value || a.inputs.length - b.inputs.length);
  if (strategy !== 'lookahead') return candidates[0];

  // A simulated height increase must not create an emergency reward.
  const allowDanger = sourceStats.maximumHeight >= 9;
  let best = null;
  for (const candidate of candidates) {
    let value = candidate.value;
    if (candidate.game.phase !== 'gameover') {
      const next = placements(candidate.game, { terminal: true });
      const currentStats = boardStats(candidate.game.board);
      value = lineValue(candidate.lines, game.board, true) -
        NEW_HOLE_PENALTY * newHoles(sourceStats, currentStats, candidate.clearedRows) +
        Math.max(...next.map(item => candidateValue(item, 'lookahead', candidate.game.board, currentStats,
          allowDanger)));
      if (sourceStats.maximumHeight >= SURVIVAL_HEIGHT) {
        value -= SURVIVAL_HEIGHT_PENALTY * currentStats.maximumHeight;
      }
    }
    if (!best || value > best.value) best = { ...candidate, value };
  }
  return best;
}

function appendRun(replay, code) {
  const last = replay[replay.length - 1];
  if (last && last[0] === code) last[1]++;
  else replay.push([code, 1]);
}

export function runGame({ seed, startLevel, strategy, maxFrames, weights }) {
  if (!STRATEGIES.includes(strategy) || !Number.isInteger(maxFrames) || maxFrames < 1) {
    throw new RangeError('游戏需要有效策略及正整数帧数上限');
  }
  if (weights !== undefined) {
    throw new Error('不支持自定义 lookahead 权重');
  }
  const game = new Game({ seed, startLevel });
  const replay = [];
  const clearCounts = [0, 0, 0, 0, 0];
  while (game.phase !== 'gameover' && game.frame < maxFrames) {
    const chosen = choosePlacement(game, strategy);
    for (const code of chosen.inputs) {
      if (game.frame >= maxFrames || game.phase === 'gameover') break;
      const previousLines = game.lines;
      game.step(INPUTS[code]);
      if (game.lines > previousLines) clearCounts[game.lines - previousLines]++;
      appendRun(replay, code);
    }
  }
  return {
    version: 2, seed, startLevel, strategy, maxFrames,
    status: game.phase === 'gameover' ? 'gameover' : 'truncated',
    score: game.score.toString(), lines: game.lines, level: game.level, frames: game.frame, clearCounts,
    replay, finalState: snapshot(game),
  };
}

function snapshot(game, legacy = false) {
  return JSON.parse(JSON.stringify(game, (key, value) =>
    typeof value === 'bigint' ? (legacy ? Number(value) : value.toString()) : value));
}

export function verifyReplay(record) {
  if (record.version !== undefined && record.version !== 2) throw new Error('不支持的回放版本');
  const legacy = record.version === undefined;
  const game = new Game({ seed: record.seed, startLevel: record.startLevel, legacyScoring: legacy });
  const clearCounts = [0, 0, 0, 0, 0];
  for (const entry of record.replay) {
    if (!Array.isArray(entry) || entry.length !== 2 ||
        !Number.isInteger(entry[0]) || !INPUTS[entry[0]] ||
        !Number.isInteger(entry[1]) || entry[1] < 1) {
      throw new Error('无效的回放输入');
    }
    for (let i = 0; i < entry[1]; i++) {
      if (game.phase === 'gameover') throw new Error('回放在游戏结束后仍有输入');
      const previousLines = game.lines;
      game.step(INPUTS[entry[0]]);
      if (game.lines > previousLines) clearCounts[game.lines - previousLines]++;
    }
  }
  if (JSON.stringify(snapshot(game, legacy)) !== JSON.stringify(record.finalState) ||
      (legacy ? Number(game.score) : game.score.toString()) !== record.score || game.lines !== record.lines ||
      game.frame !== record.frames || game.level !== record.level ||
      (record.clearCounts !== undefined && JSON.stringify(record.clearCounts) !== JSON.stringify(clearCounts)) ||
      record.status !== (game.phase === 'gameover' ? 'gameover' : legacy && game.score === 999999n ? 'maxout' : 'truncated')) {
    throw new Error('回放与记录的最终状态不一致');
  }
  return true;
}

export function runExperiment(options = {}) {
  const { seed = 0x8988, games = 3, startLevel = 0, maxFrames = 20000,
    strategies = STRATEGIES } = options;
  const allowed = ['seed', 'games', 'startLevel', 'maxFrames', 'strategies'];
  if (!Number.isInteger(seed) || !NES_RANDOM_STATES.has(seed) ||
      !Number.isInteger(games) || games < 1 || games > 32767 ||
      !Number.isInteger(startLevel) || startLevel < 0 || startLevel > 19 ||
      !Number.isInteger(maxFrames) || maxFrames < 1 ||
      !Array.isArray(strategies) || strategies.length === 0 ||
      new Set(strategies).size !== strategies.length ||
      strategies.some(strategy => !STRATEGIES.includes(strategy)) ||
      Object.keys(options).some(key => !allowed.includes(key))) {
    throw new RangeError('实验参数无效：检查种子、局数、起始等级、帧数和策略');
  }
  const seeds = [seed];
  const seen = new Set(seeds);
  for (let index = 1; index < games; index++) {
    let next = seeds[index - 1];
    for (let step = 0; step < 1024; step++) next = nextRandom(next);
    if (seen.has(next)) throw new RangeError('随机状态序列重复，请更换种子');
    seeds.push(next);
    seen.add(next);
  }
  const results = [];
  for (const strategy of strategies) {
    const summaries = [];
    let best = null;
    for (let index = 0; index < games; index++) {
      const record = runGame({ seed: seeds[index], startLevel, strategy, maxFrames });
      verifyReplay(record);
      summaries.push({
        seed: record.seed, status: record.status, score: record.score,
        lines: record.lines, level: record.level, frames: record.frames, clearCounts: record.clearCounts,
      });
      if (!best || BigInt(record.score) > BigInt(best.score)) best = record;
    }
    results.push({ strategy, games: summaries, best });
  }
  return { version: 2, options: { seed, games, startLevel, maxFrames, strategies }, results };
}
