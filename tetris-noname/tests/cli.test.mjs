import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../ai-cli.mjs', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

test('experiment output can be replayed and is not overwritten', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tetris-ai-'));
  const file = join(dir, 'results.json');
  try {
    const experiment = run('--games', '1', '--max-frames', '200', '--strategies', 'balanced', '--output', file);
    assert.equal(experiment.status, 0, experiment.stderr);
    const data = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(data.results[0].games[0].status, 'truncated');

    const replay = run('--replay', file, '--strategy', 'balanced');
    assert.equal(replay.status, 0, replay.stderr);
    assert.equal(JSON.parse(replay.stdout)[0].verified, true);

    const overwrite = run('--games', '1', '--max-frames', '1', '--output', file);
    assert.notEqual(overwrite.status, 0);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), data);
  } finally {
    try { unlinkSync(file); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    rmdirSync(dir);
  }
});

test('invalid options fail explicitly and JSON arguments still work', () => {
  assert.notEqual(run('--games', '1.5').status, 0);
  assert.notEqual(run('--strategy', 'balanced').status, 0);
  assert.notEqual(run('--unknown').status, 0);
  const legacy = run('{"games":1,"maxFrames":1,"strategies":["greedy"]}');
  assert.equal(legacy.status, 0, legacy.stderr);
  assert.equal(JSON.parse(legacy.stdout).results[0].games[0].frames, 1);
});
