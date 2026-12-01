import { Game, SPAWNS } from '../game.mjs';
import { choosePlacement, inputForAction, lineGuidance, lookaheadBoardGuidance,
  placements, runExperiment, runGame, verifyReplay } from '../ai.mjs';

function assert(value, message) {
  if (!value) throw new Error(message);
}

function run(name, fn) {
  fn();
  console.log(`PASS ${name}`);
}

const stateJSON = game => JSON.stringify(game, (_, value) => typeof value === 'bigint' ? value.toString() : value);

function countHoles(board) {
  let holes = 0;
  for (let x = 0; x < 10; x++) {
    let covered = false;
    for (let y = 0; y < 20; y++) {
      if (board[y][x] !== null) covered = true;
      else if (covered) holes++;
    }
  }
  return holes;
}

run('worker actions use the same validated inputs as simulation', () => {
  const game = new Game({ seed: 123 });
  const candidate = choosePlacement(game, 'balanced');
  for (const code of candidate.inputs) game.step(inputForAction(code));
  assert(stateJSON(game) === stateJSON(candidate.game), 'decoded actions must reproduce the plan');
  let failed = false;
  try { inputForAction(100); } catch { failed = true; }
  assert(failed, 'invalid action must throw');
});

run('candidate inputs replay exactly through the game engine', () => {
  const game = new Game({ seed: 123, startLevel: 19 });
  const candidates = placements(game);
  assert(candidates.length > 1, 'expected multiple reachable placements');
  const inputs = [
    {}, { left: true }, { right: true }, { down: true }, { cw: true }, { ccw: true },
    { left: true, cw: true }, { right: true, cw: true },
    { left: true, ccw: true }, { right: true, ccw: true },
  ];
  for (const candidate of candidates) {
    const replay = new Game({ seed: 123, startLevel: 19 });
    for (const input of candidate.inputs) replay.step(inputs[input]);
    assert(stateJSON(replay) === stateJSON(candidate.game), 'candidate state must match replay');
  }
  assert(game.frame === 0, 'search must not mutate source game');
});

run('terminal lookahead stops before revealing an unknown piece', () => {
  const game = new Game({ seed: 123 });
  const candidates = placements(game, { terminal: true });
  assert(candidates.every(candidate => candidate.game.phase === 'entry'), 'must stop before next spawn');
  assert(candidates.every(candidate => candidate.game.next === game.next), 'preview remains unchanged');
});

run('candidates can slide beneath an overhang and replay the line clear', () => {
  for (const [column, direction, level] of [[6, 2, 0], [4, 1, 0], [6, 2, 29]]) {
    const game = new Game({ seed: 0x8988 });
    game.level = level;
    game.board[14][column] = 0;
    game.board[19] = Array.from({ length: 10 }, (_, x) => x === column ? null : 0);
    game.active = { type: 6, orientation: 17, x: 5, y: 0 };
    game.softTimer = 0;
    const candidate = placements(game, { terminal: true }).find(item => item.lines === 1);
    assert(candidate, 'a legal tuck must reach the bottom row');
    const firstDown = candidate.inputs.indexOf(3);
    assert(candidate.inputs.slice(firstDown + 1).includes(direction), 'the tuck must move after dropping');
    assert(choosePlacement(game, 'lookahead').lines === 1, 'lookahead must be able to choose the tuck');
    for (const code of candidate.inputs) game.step(inputForAction(code));
    assert(stateJSON(game) === stateJSON(candidate.game), 'the tuck must replay exactly');
  }
});

run('lookahead decisions do not depend on hidden random state', () => {
  const first = new Game({ seed: 123 });
  const second = new Game({ seed: 123 });
  second.random = 0x8988;
  const a = choosePlacement(first, 'lookahead');
  const b = choosePlacement(second, 'lookahead');
  assert(JSON.stringify(a.inputs) === JSON.stringify(b.inputs), 'hidden RNG must not affect choice');
});

run('lookahead evaluates candidates outside the first five', () => {
  const game = new Game({ seed: 20526 });
  const heights = [2, 3, 8, 9, 7, 6, 5, 7, 4, 0];
  heights.forEach((height, x) => {
    for (let y = 20 - height; y < 20; y++) game.board[y][x] = 0;
  });
  game.active = { type: 0, orientation: SPAWNS[0], x: 5, y: 0 };
  game.next = 5;
  game.softTimer = 0;
  const candidates = placements(game);
  const immediate = candidate => lineGuidance(candidate.lines, game.board) +
    lookaheadBoardGuidance(candidate.game.board) -
    10 * countHoles(candidate.game.board);
  candidates.sort((a, b) => immediate(b) - immediate(a) || a.inputs.length - b.inputs.length);
  const selected = choosePlacement(game, 'lookahead');
  const rank = candidates.findIndex(candidate => JSON.stringify(candidate.inputs) === JSON.stringify(selected.inputs));
  assert(rank >= 5, 'the best two-ply candidate must not be restricted to the first five');
  for (const code of selected.inputs) game.step(inputForAction(code));
  assert(stateJSON(game) === stateJSON(selected.game), 'full-search choice must replay');
});

run('lookahead avoids creating a hole in a low stack', () => {
  const game = new Game({ seed: 20526 });
  const rows = [
    [null, null, null, null, null, 2, null, null, null, null],
    [null, null, null, null, 2, 2, 2, null, null, null],
    [4, 0, 0, 0, 2, 2, 2, 3, 3, null],
    [4, 4, 0, 2, 2, 2, 1, 3, 3, null],
    [1, 4, 2, 2, 2, 2, 1, 1, 1, null],
    [1, 1, 1, 2, 2, 6, 6, 6, 6, null],
  ];
  rows.forEach((row, i) => { game.board[14 + i] = row; });
  game.active = { type: 1, orientation: SPAWNS[1], x: 5, y: 0 };
  game.next = 5;
  game.frame = 520;
  game.softTimer = 0;
  assert(countHoles(game.board) === 0, 'fixture must start without holes');
  const candidate = choosePlacement(game, 'lookahead');
  assert(countHoles(candidate.game.board) === 0, 'the choice must not create a hole');
  for (const code of candidate.inputs) game.step(inputForAction(code));
  assert(stateJSON(game) === stateJSON(candidate.game), 'hole-avoiding choice must replay');
});

run('well guidance uses full weight below nine and disables it at nine', () => {
  for (const [height, expected] of [[6, -8.3], [7, -10.45], [8, -12.6], [9, -34], [8, -12.6]]) {
    const game = new Game();
    for (let x = 0; x < 9; x++) {
      const columnHeight = x === 0 ? height : 4;
      for (let y = 20 - columnHeight; y < 20; y++) game.board[y][x] = 0;
    }
    game.board[19][9] = 0;
    assert(Math.abs(lookaheadBoardGuidance(game.board) - expected) < 1e-9,
      'well guidance must use 100% below nine and 0% at nine');
  }
});

run('lookahead avoids the recorded hole when the left placement is available', () => {
  const game = new Game({ seed: 22837 });
  const rows = [
    [2, 2, null, null, null, null, null, null, null, null],
    [1, 2, 2, null, null, null, null, 4, null, null],
    [1, 1, 1, 2, 1, 5, null, 4, 4, null],
    [5, 5, 2, 2, 1, 5, null, 4, 4, null],
    [6, 5, 2, 1, 1, 5, 5, 4, 4, null],
    [6, 5, 0, 6, 6, 6, 6, 0, 4, null],
  ];
  rows.forEach((row, i) => { game.board[14 + i] = row; });
  game.active = { type: 1, orientation: SPAWNS[1], x: 5, y: 0 };
  game.next = 5;
  game.frame = 854;
  game.softTimer = 0;
  const chosen = choosePlacement(game, 'lookahead');
  assert(countHoles(chosen.game.board) === 0, 'should avoid the recorded new hole');
  assert(chosen.game.board[13].slice(0, 3).every(cell => cell === 1), 'should use the left placement');
  for (const code of chosen.inputs) game.step(inputForAction(code));
  assert(stateJSON(game) === stateJSON(chosen.game), 'recorded-case choice must replay');
});

function recordedRiskGame() {
  const game = new Game({ seed: 44173 });
  const rows = [
    [null, null, 4, null, null, null, null, null, null, null],
    [null, null, 4, 4, null, 0, null, null, null, null],
    [6, 3, 3, 4, null, 0, 0, null, null, null],
    [6, 3, 3, 2, 2, 0, 4, 2, 2, null],
    [6, 2, 2, 1, 4, 2, 2, 4, 4, null],
  ];
  rows.forEach((row, i) => { game.board[15 + i] = row; });
  Object.assign(game, {
    level: 14, lines: 148, frame: 20103, random: 57907, spawnCount: 123, previousSpawn: 18,
    active: { type: 6, orientation: SPAWNS[6], x: 5, y: 0 }, next: 6,
  });
  return game;
}

run('lookahead does not reward danger created by the current placement', () => {
  const game = recordedRiskGame();
  const chosen = choosePlacement(game, 'lookahead');
  assert(chosen.game.board.slice(0, 13).every(row => row.every(cell => cell === null)),
    'should not raise the recorded safe stack above seven rows');
  assert(countHoles(chosen.game.board) === 0, 'should not create holes instead');
  for (const code of chosen.inputs) game.step(inputForAction(code));
  assert(stateJSON(game) === stateJSON(chosen.game), 'recorded-case choice must replay');
});

run('preview retains danger scoring when the actual stack remains dangerous', () => {
  const game = recordedRiskGame();
  for (let y = 11; y < 15; y++) game.board[y][2] = 6;
  Object.assign(game, { frame: 20146, random: 26097, spawnCount: 124, previousSpawn: 7, next: 1 });
  const chosen = choosePlacement(game, 'lookahead');
  assert(chosen.lines === 0 && countHoles(chosen.game.board) === 0, 'expected a hole-free placement');
  const preview = placements(chosen.game, { terminal: true }).filter(item => item.game.phase !== 'gameover');
  const value = board => Math.max(...preview.map(item =>
    lineGuidance(item.lines, board) + lookaheadBoardGuidance(item.game.board) -
      10 * countHoles(item.game.board)));
  const dangerousValue = value(chosen.game.board);
  const safeValue = value(new Game().board);
  assert(Math.abs(chosen.value - dangerousValue) < 1e-9, 'preview should use danger scoring');
  assert(dangerousValue > safeValue, 'danger scoring should affect the preview in this position');
});

run('preview restores normal scoring after the stack recovers', () => {
  const game = new Game({ seed: 0x8988 });
  for (let x = 0; x < 9; x++) {
    for (let y = 20 - (x === 0 ? 9 : 6); y < 20; y++) game.board[y][x] = 0;
  }
  game.active = { type: 6, orientation: SPAWNS[6], x: 5, y: 0 };
  game.next = 6;
  const chosen = choosePlacement(game, 'lookahead');
  assert(chosen.lines === 4 && countHoles(chosen.game.board) === 0, 'expected a hole-free Tetris');
  const preview = placements(chosen.game, { terminal: true }).filter(item => item.game.phase !== 'gameover');
  const value = board => Math.max(...preview.map(item =>
    lineGuidance(item.lines, board) + lookaheadBoardGuidance(item.game.board) -
      10 * countHoles(item.game.board)));
  const recoveredValue = value(chosen.game.board);
  const frozenDangerValue = value(game.board);
  assert(Math.abs(chosen.value - lineGuidance(chosen.lines, game.board) - recoveredValue) < 1e-9,
    'preview should use normal scoring after recovery');
  assert(frozenDangerValue > recoveredValue, 'the fixture must distinguish a frozen danger bonus');
});

run('lookahead clears the recorded right well rather than preserving both deep sides', () => {
  const game = new Game({ seed: 44300 });
  const rows = [
    '..33......',
    '..33......',
    '.334...4..',
    '.3344.444.',
    '11264.444.',
    '1226.5546.',
    '122633516.',
  ];
  rows.forEach((row, i) => { game.board[13 + i] = [...row].map(cell => cell === '.' ? null : Number(cell)); });
  Object.assign(game, {
    level: 4, lines: 40, frame: 6028, random: 24588, spawnCount: 112, previousSpawn: 2,
    active: { type: 6, orientation: SPAWNS[6], x: 5, y: 0 }, next: 0,
  });
  const holes = countHoles(game.board);
  const chosen = choosePlacement(game, 'lookahead');
  assert(chosen.lines === 1 && chosen.clearedRows[0] === 19, 'should clear the right-side bottom row');
  assert(countHoles(chosen.game.board) <= holes, 'the clear must not introduce holes');
  for (const code of chosen.inputs) game.step(inputForAction(code));
  assert(stateJSON(game) === stateJSON(chosen.game), 'recorded-case choice must replay');
});

run('dynamic well guidance treats reflected boards symmetrically', () => {
  const game = new Game();
  [2, 5, 6, 6, 6, 6, 6, 6, 6, 6].forEach((height, x) => {
    for (let y = 20 - height; y < 20; y++) game.board[y][x] = 0;
  });
  const reflected = game.board.map(row => row.slice().reverse());
  assert(Math.abs(lookaheadBoardGuidance(game.board) - lookaheadBoardGuidance(reflected)) < 1e-9,
    'left and right wells must receive the same guidance');
});

run('a blocked low column is not rewarded as a usable well', () => {
  const game = new Game();
  for (let y = 16; y < 20; y++) for (let x = 0; x < 10; x++) game.board[y][x] = 0;
  game.board[16][4] = null;
  game.board[17][4] = null;
  const openValue = lookaheadBoardGuidance(game.board);
  game.board[19][4] = null;
  assert(openValue - lookaheadBoardGuidance(game.board) > 20,
    'a column with a hole below its top must not retain an open-well reward');
});

run('well guidance handles a board with no unblocked column', () => {
  const game = new Game();
  for (let x = 0; x < 10; x++) game.board[x % 2 ? 17 : 18][x] = 0;
  const blockedValue = lookaheadBoardGuidance(game.board);
  game.board[18][4] = null;
  assert(Number.isFinite(blockedValue) && blockedValue < lookaheadBoardGuidance(game.board),
    'a board with every column blocked must remain evaluable and prefer opening a column');
});

run('well risk counts widespread overstacking despite one low column', () => {
  const game = new Game();
  for (let x = 0; x < 9; x++) {
    const height = x === 0 ? 4 : 8;
    for (let y = 20 - height; y < 20; y++) game.board[y][x] = 0;
  }
  assert(Math.abs(lookaheadBoardGuidance(game.board) - (-22.1 - 6 * 32 / 9)) < 1e-9,
    'one low column must not hide an overstacked well');
  const openValue = lookaheadBoardGuidance(game.board);
  game.board[15][9] = 0;
  assert(lookaheadBoardGuidance(game.board) < openValue - 30,
    'a blocked well must not avoid the cost of the resulting holes');
});

run('surface guidance distinguishes deep narrow wells from shallow steps', () => {
  const value = heights => {
    const game = new Game();
    heights.forEach((height, x) => {
      for (let y = 20 - height; y < 20; y++) game.board[y][x] = 0;
    });
    return lookaheadBoardGuidance(game.board);
  };
  const deepWell = value([9, 9, 9, 6, 9, 9, 9, 9, 9, 0]);
  const shallowSteps = value([9, 8, 9, 8, 9, 8, 9, 9, 9, 0]);
  assert(Math.abs(shallowSteps - deepWell - 1.5) < 1e-9,
    'a deep narrow well and its steep sides must incur extra risk');
  const steep = value([9, 9, 9, 6, 6, 6, 9, 9, 9, 0]);
  const gradual = value([9, 8, 7, 6, 7, 8, 9, 9, 9, 0]);
  assert(Math.abs(gradual - steep - 0.5) < 1e-9,
    'steep steps must incur extra risk even without a narrow well');
  const edgeWell = value([6, 9, 9, 9, 9, 9, 9, 9, 9, 0]);
  assert(Math.abs(edgeWell - (-53.65 - 6 * 14 / 3 - 1.25)) < 1e-9,
    'a narrow well at the left wall must be penalized');
  assert(Math.abs(value([4, 4, 4, 4, 4, 4, 4, 4, 4, 0]) - 4.4) < 1e-9,
    'the intentional right-side Tetris well must not incur extra surface risk');
});

run('surface guidance does not fill a valley by creating an avoidable hole', () => {
  const game = new Game({ seed: 64770 });
  [3, 9, 7, 6, 3, 6, 9, 8, 5, 0].forEach((height, x) => {
    for (let y = 20 - height; y < 20; y++) game.board[y][x] = 0;
  });
  game.active = { type: 5, orientation: SPAWNS[5], x: 5, y: 0 };
  game.next = 3;
  game.softTimer = 0;
  const chosen = choosePlacement(game, 'lookahead');
  assert(countHoles(chosen.game.board) === 0, 'surface risk must not favor creating a hole here');
  for (const code of chosen.inputs) game.step(inputForAction(code));
  assert(stateJSON(game) === stateJSON(chosen.game), 'hole-free choice must replay');
});

run('well guidance discourages accumulating beyond one Tetris', () => {
  const value = height => {
    const game = new Game();
    for (let x = 0; x < 9; x++) {
      for (let y = 20 - height; y < 20; y++) game.board[y][x] = 0;
    }
    return lookaheadBoardGuidance(game.board);
  };
  assert(value(4) - value(5) >= 6.5, 'the fifth prepared row must incur the excess-well penalty');
  assert(value(4) > value(8), 'one prepared Tetris must be preferred to two');
});

run('height increases become more costly near the ceiling', () => {
  const value = height => {
    const game = new Game();
    for (let x = 0; x < 9; x++) {
      for (let y = 20 - height; y < 20; y++) game.board[y][x] = 0;
    }
    return lookaheadBoardGuidance(game.board);
  };
  assert(value(20) - value(19) < value(10) - value(9),
    'a high stack must incur a larger marginal height penalty');
});

run('lookahead preserves a well when a single clear is unnecessary', () => {
  const game = new Game({ seed: 0x8988 });
  game.board[19] = Array.from({ length: 10 }, (_, x) => x < 8 ? 0 : null);
  game.active = { type: 3, orientation: SPAWNS[3], x: 5, y: 0 };
  game.next = 0;
  game.softTimer = 0;
  const candidate = choosePlacement(game, 'lookahead');
  assert(candidate.lines === 0, 'should not immediately clear the safe bottom row');
  for (const code of candidate.inputs) game.step(inputForAction(code));
  assert(stateJSON(game) === stateJSON(candidate.game), 'well-preserving placement must replay');
});

run('lookahead takes a reachable Tetris in any column', () => {
  for (const well of [0, 4, 9]) {
    const game = new Game({ seed: 0x8988 });
    for (let y = 16; y < 20; y++) {
      for (let x = 0; x < 10; x++) if (x !== well) game.board[y][x] = 0;
    }
    game.active = { type: 6, orientation: SPAWNS[6], x: 5, y: 0 };
    game.next = 0;
    game.softTimer = 0;
    const candidate = choosePlacement(game, 'lookahead');
    assert(candidate.lines === 4, `should fill the four-line well in column ${well + 1}`);
    assert(JSON.stringify(candidate.clearedRows) === JSON.stringify([16, 17, 18, 19]),
      'the cleared rows must be retained for hole tracking');
    for (const code of candidate.inputs) game.step(inputForAction(code));
    assert(stateJSON(game) === stateJSON(candidate.game), 'Tetris placement must replay');
  }
});

run('lookahead clears lines when the stack is dangerous', () => {
  const game = new Game({ seed: 0x8988 });
  game.board[19] = Array.from({ length: 10 }, (_, x) => x < 8 ? 0 : null);
  for (let y = 6; y < 19; y++) game.board[y][0] = 0;
  game.active = { type: 3, orientation: SPAWNS[3], x: 5, y: 0 };
  game.next = 6;
  game.softTimer = 0;
  const candidate = choosePlacement(game, 'lookahead');
  assert(candidate.lines === 1 && candidate.game.phase !== 'gameover', 'should downstack safely');
});

run('lookahead strengthens survival when fewer than six rows remain above the stack', () => {
  for (const [height, expectedLines] of [[14, 0], [15, 1], [16, 1], [14, 0]]) {
    const game = new Game({ seed: 0x8988 });
    game.board[19] = Array.from({ length: 10 }, (_, x) => x < 8 ? 0 : null);
    for (let y = 20 - height; y < 19; y++) game.board[y][0] = 0;
    game.active = { type: 3, orientation: SPAWNS[3], x: 5, y: 0 };
    game.next = 2;
    game.softTimer = 0;
    const chosen = choosePlacement(game, 'lookahead');
    assert(chosen.lines === expectedLines, `unexpected survival decision at height ${height}`);
    for (const code of chosen.inputs) game.step(inputForAction(code));
    assert(stateJSON(game) === stateJSON(chosen.game), 'survival decision must replay');
  }
});

run('emergency scoring still takes a reachable Tetris', () => {
  const game = new Game({ seed: 0x8988 });
  for (let y = 16; y < 20; y++) for (let x = 0; x < 9; x++) game.board[y][x] = 0;
  for (let y = 5; y < 16; y++) game.board[y][0] = 0;
  game.active = { type: 6, orientation: SPAWNS[6], x: 5, y: 0 };
  game.next = 0;
  game.softTimer = 0;
  const chosen = choosePlacement(game, 'lookahead');
  assert(chosen.lines === 4 && chosen.game.phase !== 'gameover', 'should prefer a safe Tetris');
  for (const code of chosen.inputs) game.step(inputForAction(code));
  assert(stateJSON(game) === stateJSON(chosen.game), 'emergency Tetris must replay');
});

run('batch results replay and distinguish incomplete games', () => {
  const result = runExperiment({ seed: 50, games: 2, maxFrames: 200, strategies: ['greedy', 'balanced'] });
  assert(result.results.length === 2, 'expected both strategies');
  for (const item of result.results) {
    assert(item.games.length === 2, 'expected both seeds');
    assert(item.games.every(game => game.status === 'truncated'), 'frame limit must be explicit');
    assert(verifyReplay(item.best), 'best result must replay');
    assert(item.best.clearCounts.reduce((sum, count, lines) => sum + count * lines, 0) === item.best.lines,
      'clear distribution must add up to the total lines');
    const oldRecord = { ...item.best };
    delete oldRecord.clearCounts;
    assert(verifyReplay(oldRecord), 'older records without clear counts must still replay');
    const wrongCounts = { ...item.best, clearCounts: [0, 1, 0, 0, 0] };
    wrongCounts.clearCounts[1] = item.best.clearCounts[1] + 1;
    let countsFailed = false;
    try { verifyReplay(wrongCounts); } catch { countsFailed = true; }
    assert(countsFailed, 'incorrect clear counts must fail replay verification');
    const damaged = { ...item.best, score: (BigInt(item.best.score) + 1n).toString() };
    let failed = false;
    try { verifyReplay(damaged); } catch { failed = true; }
    assert(failed, 'incorrect scores must fail replay verification');
  }
});

run('invalid strategy and experiment parameters fail', () => {
  for (const fn of [
    () => choosePlacement(new Game(), 'unknown'),
    () => choosePlacement(new Game(), 'lookahead', {}),
    () => runExperiment({ maxFrames: 0 }),
    () => runExperiment({ seed: 0 }),
    () => runExperiment({ seed: 1 }),
    () => runExperiment({ games: 32768 }),
    () => runGame({ seed: 1, startLevel: 0, strategy: 'balanced', maxFrames: 0 }),
    () => runGame({ seed: 1, startLevel: 0, strategy: 'lookahead', maxFrames: 1, weights: {} }),
  ]) {
    let failed = false;
    try { fn(); } catch { failed = true; }
    assert(failed, 'invalid input must throw');
  }
});

run('single game is deterministic', () => {
  const options = { seed: 15, startLevel: 0, maxFrames: 600, strategy: 'balanced' };
  assert(JSON.stringify(runGame(options)) === JSON.stringify(runGame(options)), 'runs must be reproducible');
});

run('experiment continues beyond the former score cap', () => {
  const record = runGame({ seed: 5814, startLevel: 0, maxFrames: 70000, strategy: 'lookahead' });
  assert(BigInt(record.score) > 999999n, 'score must continue beyond the former cap');
  assert(record.status !== 'maxout', 'score cap must not terminate the experiment');
  assert(verifyReplay(record), 'uncapped replay must verify');
});
