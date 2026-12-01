import { Game } from './game.mjs';

const KEYS = ['left', 'right', 'down', 'cw', 'ccw'];
export const RECORDING_PREFIX = 'tetris-recording-v1:';

export function newRecording(seed, startLevel, id, createdAt) {
  return { version: 1, id, createdAt, seed, startLevel, frames: 0, runs: [], decisions: [] };
}

export function recordDecision(recording, game) {
  recording.decisions.push({
    frame: recording.frames,
    piece: Object.values(game.statistics).reduce((sum, count) => sum + count, 0),
  });
}

export function recordInput(recording, input) {
  const mask = KEYS.reduce((value, key, index) => value | (input[key] ? 1 << index : 0), 0);
  const last = recording.runs.at(-1);
  if (last && last[0] === mask) last[1]++;
  else recording.runs.push([mask, 1]);
  recording.frames++;
}

export function updateFinalState(recording, game) {
  recording.finalState = JSON.parse(JSON.stringify(game, (_, value) =>
    typeof value === 'bigint' ? value.toString() : value));
}

export function replayFrames(recording, targetFrames) {
  if (recording?.version !== 1 || !Array.isArray(recording.runs) ||
      !Array.isArray(recording.decisions) || !Number.isSafeInteger(recording.frames) || recording.frames < 0 ||
      !Array.isArray(targetFrames) ||
      targetFrames.some((frame, i) => !Number.isSafeInteger(frame) || frame < 0 ||
        frame > recording.frames || (i > 0 && frame < targetFrames[i - 1]))) {
    throw new Error('对局记录格式无效');
  }
  const game = new Game({ seed: recording.seed, startLevel: recording.startLevel });
  const snapshots = [];
  let target = 0;
  const capture = () => {
    while (target < targetFrames.length && targetFrames[target] === game.frame) {
      snapshots.push(structuredClone(game));
      target++;
    }
  };
  capture();
  for (const run of recording.runs) {
    if (!Array.isArray(run) || run.length !== 2 || !Number.isInteger(run[0]) ||
        run[0] < 0 || run[0] >= 1 << KEYS.length || !Number.isSafeInteger(run[1]) || run[1] < 1 ||
        game.frame + run[1] > recording.frames) {
      throw new Error('对局记录中的输入无效');
    }
    const input = Object.fromEntries(KEYS.filter((_, index) => run[0] & (1 << index)).map(key => [key, true]));
    for (let i = 0; i < run[1]; i++) {
      if (game.phase === 'gameover') throw new Error('对局结束后仍有记录输入');
      game.step(input);
      capture();
    }
  }
  if (game.frame !== recording.frames || target !== targetFrames.length) {
    throw new Error('对局记录帧数不一致');
  }
  const actual = JSON.stringify(game, (_, value) => typeof value === 'bigint' ? value.toString() : value);
  if (!recording.finalState || JSON.stringify(recording.finalState) !== actual) {
    throw new Error('回放状态不匹配，记录可能损坏或游戏规则已改变');
  }
  return snapshots;
}
