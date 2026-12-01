import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Game } from '../game.mjs';
import { newRecording, recordDecision, recordInput, replayFrames, updateFinalState } from '../recording.mjs';

test('recorded inputs reconstruct decision states and the final board', () => {
  const game = new Game({ seed: 0x8988 });
  const record = newRecording(game.seed, game.startLevel, 'sample', 0);
  recordDecision(record, game);
  for (const input of [{ left: true, cw: true }, {}, { down: true }, { down: true }, { right: true, down: true }]) {
    game.step(input);
    recordInput(record, input);
  }
  recordDecision(record, game);
  updateFinalState(record, game);
  const [start, end] = replayFrames(JSON.parse(JSON.stringify(record)), [0, record.frames]);
  assert.equal(start.frame, 0);
  assert.deepEqual(end.board, game.board);
  assert.deepEqual(end.active, game.active);
  assert.deepEqual(end.previousInput, game.previousInput);
  assert.equal(end.score, game.score);
  assert.equal(record.decisions[1].frame, 5);
  assert.ok(record.runs.some(([, count]) => count === 2), 'repeated inputs are compressed');
});

test('replay rejects damaged input and incompatible final states', () => {
  const game = new Game();
  const record = newRecording(game.seed, game.startLevel, 'sample', 0);
  game.step({});
  recordInput(record, {});
  updateFinalState(record, game);
  assert.throws(() => replayFrames({ ...record, runs: [[32, 1]] }, [0]), /输入无效/);
  assert.throws(() => replayFrames({ ...record, frames: 2 }, [0]), /帧数不一致/);
  assert.throws(() => replayFrames({ ...record, finalState: { ...record.finalState, score: '99' } }, [0]), /状态不匹配/);
  assert.throws(() => replayFrames(record, [1, 0]), /格式无效/);
});
