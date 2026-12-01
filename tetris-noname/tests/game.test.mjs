import { Game, SPAWNS, addSoftDropScore, gravity, nextRandom, transitionLines } from '../game.mjs';

function equal(actual, expected, message) {
  if (actual !== expected) throw new Error(`${message}: expected ${expected}, got ${actual}`);
}

function ok(value, message) {
  if (!value) throw new Error(message);
}

function run(name, fn) {
  fn();
  console.log(`PASS ${name}`);
}

run('PRNG and initial spawn selection', () => {
  equal(nextRandom(0x8988), 0x44c4, 'LFSR');
  const game = new Game({ seed: 0x8988 });
  equal(game.active.type, 2, 'first piece');
  equal(game.next, 6, 'next piece after initialization RNG advance');
});

run('duplicate piece reroll uses previous orientation ID', () => {
  const game = new Game();
  game.previousSpawn = SPAWNS[0];
  game.spawnCount = 0;
  game.random = 0x0700;
  const rerolledRandom = nextRandom(game.random);
  equal(game.pick(), (((rerolledRandom >> 8) & 7) + SPAWNS[0]) % 7, 'reroll');
  equal(game.random, rerolledRandom, 'reroll advances LFSR');
});

run('gravity and starting level transitions', () => {
  equal(gravity(0), 48, 'level 0');
  equal(gravity(19), 2, 'level 19');
  equal(gravity(29), 1, 'level 29');
  equal(transitionLines(0), 10, 'start 0');
  equal(transitionLines(12), 100, 'start 12');
  equal(transitionLines(16), 110, 'start 16');
});

run('movement, DAS, and no wall kicks', () => {
  const game = new Game();
  const initialX = game.active.x;
  game.step({ left: true });
  equal(game.active.x, initialX - 1, 'first shift');
  for (let i = 0; i < 15; i++) game.step({ left: true });
  equal(game.active.x, initialX - 1, 'DAS delay');
  game.step({ left: true });
  equal(game.active.x, initialX - 2, 'DAS repeat');
  game.active = { type: 6, orientation: 17, x: 0, y: 3 };
  game.step({ cw: true });
  equal(game.active.orientation, 17, 'rotation blocked at wall');
});

run('soft drop must be repressed after spawn', () => {
  const game = new Game();
  game.softTimer = 0;
  game.active = { type: 3, orientation: 10, x: 5, y: 18 };
  game.step({ down: true });
  game.step({ down: true });
  game.step({ down: true });
  equal(game.phase, 'entry', 'piece locked');
  equal(game.score, 0n, 'failed soft drop does not score a cell');
  while (game.phase === 'entry') game.step({ down: true });
  const y = game.active.y;
  for (let i = 0; i < 5; i++) game.step({ down: true });
  equal(game.active.y, y, 'held down does not retrigger');
  game.step({});
  for (let i = 0; i < 3; i++) game.step({ down: true });
  equal(game.active.y, y + 1, 'repressed down');
});

run('soft-drop score follows original packed-decimal behavior', () => {
  equal(addSoftDropScore(0n, 1), 0n, 'no successful drop');
  equal(addSoftDropScore(0n, 11), 10n, 'ten successful drops');
  equal(addSoftDropScore(0n, 19), 12n, 'original binary-to-BCD quirk');
  equal(addSoftDropScore(99n, 3), 100n, 'original carry quirk');
  equal(addSoftDropScore(999999n, 2), 1000000n, 'carry beyond former cap');
  equal(addSoftDropScore(1999999n, 2), 2000000n, 'carry beyond second million');
  equal(addSoftDropScore(9007199254999999n, 2), 9007199255000000n, 'carry beyond safe integer');
});

run('line clear uses level after transition', () => {
  const game = new Game();
  game.lines = 9;
  game.board[19] = Array(10).fill(0);
  game.board[19][4] = null;
  game.board[19][5] = null;
  game.active = { type: 3, orientation: 10, x: 5, y: 18 };
  game.lock();
  equal(game.phase, 'clear', 'clear animation');
  while (game.phase === 'clear') game.step();
  equal(game.lines, 10, 'line count');
  equal(game.level, 1, 'level transition');
  equal(game.score, 80n, 'transition line score');
  equal(game.board[19][4], 3, 'rows collapse');
});

run('double, triple, and tetris scoring', () => {
  for (const [count, expected] of [[2, 1000], [3, 3000], [4, 12000]]) {
    const game = new Game({ startLevel: 9 });
    for (let row = 20 - count; row < 20; row++) {
      game.board[row] = Array(10).fill(0);
      game.board[row][5] = null;
    }
    game.active = { type: 6, orientation: 17, x: 5, y: 18 };
    game.lock();
    while (game.phase === 'clear') game.step();
    equal(game.score, BigInt(expected), `${count} lines`);
    equal(game.lines, count, `${count} line count`);
  }
});

run('line scoring continues across the former cap', () => {
  for (const [count, points] of [[1, 40n], [2, 100n], [3, 300n], [4, 1200n]]) {
    const game = new Game();
    game.score = 999999n;
    game.clearRows = Array.from({ length: count }, (_, index) => 19 - index);
    game.finishClear();
    equal(game.score, 999999n + points, `${count} lines beyond cap`);
    game.clearRows = [19];
    game.finishClear();
    equal(game.score, 999999n + points + 40n, 'subsequent clear continues scoring');
  }
});

run('replay is deterministic and ends on blocked spawn', () => {
  const a = new Game({ seed: 1234 });
  const b = new Game({ seed: 1234 });
  for (let frame = 0; frame < 500; frame++) {
    const input = { down: frame % 50 < 30, left: frame % 80 < 5, cw: frame % 23 === 0 };
    a.step(input);
    b.step(input);
  }
  equal(JSON.stringify(a, (_, value) => typeof value === 'bigint' ? value.toString() : value),
    JSON.stringify(b, (_, value) => typeof value === 'bigint' ? value.toString() : value), 'replay state');
  const blocked = new Game();
  blocked.board[0].fill(0);
  blocked.board[1].fill(0);
  blocked.spawn();
  equal(blocked.phase, 'gameover', 'spawn collision');
  ok(blocked.active !== null, 'blocked piece retained');
});
