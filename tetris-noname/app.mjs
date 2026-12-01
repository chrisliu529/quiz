import { Game, SHAPES, SPAWNS, nextRandom } from './game.mjs';
import { RECORDING_PREFIX, newRecording, recordDecision, recordInput, replayFrames, updateFinalState } from './recording.mjs';

const canvas = document.querySelector('#screen');
const ctx = canvas.getContext('2d');
const levelSelect = document.querySelector('#level');
const startButton = document.querySelector('#start');
const pauseButton = document.querySelector('#pause');
const autoplayButton = document.querySelector('#autoplay');
const status = document.querySelector('#status');
const recordReview = document.querySelector('#record-review');
const recordError = document.querySelector('#record-error');
const recordingsSelect = document.querySelector('#recordings');
const reviewButton = document.querySelector('#review');
const exportButton = document.querySelector('#export');
const previousStepButton = document.querySelector('#previous-step');
const nextStepButton = document.querySelector('#next-step');
const exitReviewButton = document.querySelector('#exit-review');
const recordStatus = document.querySelector('#record-status');
const decisionNumber = document.querySelector('#decision-number');
const goDecisionButton = document.querySelector('#go-decision');

for (let level = 0; level <= 19; level++) {
  const option = document.createElement('option');
  option.value = String(level);
  option.textContent = `LEVEL ${String(level).padStart(2, '0')}`;
  levelSelect.append(option);
}

const nesColors = {
  0x00: [0x1d, 0x1d, 0x1d], 0x05: [0x2a, 0x00, 0x04],
  0x12: [0x08, 0x0e, 0x3b], 0x13: [0x20, 0x00, 0x3c],
  0x14: [0x2f, 0x00, 0x2f], 0x15: [0x39, 0x00, 0x16],
  0x16: [0x36, 0x0a, 0x00], 0x1a: [0x00, 0x2a, 0x00],
  0x21: [0x0f, 0x2f, 0x3f], 0x22: [0x17, 0x25, 0x3f],
  0x24: [0x3d, 0x1e, 0x3f], 0x27: [0x3f, 0x26, 0x0e],
  0x29: [0x20, 0x34, 0x04], 0x2a: [0x13, 0x37, 0x12],
  0x2b: [0x16, 0x3e, 0x26],
};
const palettes = [
  [0x21, 0x12], [0x29, 0x1a], [0x24, 0x14], [0x2a, 0x12], [0x2b, 0x15],
  [0x22, 0x2b], [0x00, 0x16], [0x05, 0x13], [0x16, 0x12], [0x27, 0x16],
].map(palette => palette.map(index => {
  const rgb = nesColors[index].map(value => value << 2 | value >> 4);
  return `rgb(${rgb.join(',')})`;
}));
const names = ['T', 'J', 'Z', 'O', 'S', 'L', 'I'];
const keyMap = { ArrowLeft: 'left', ArrowRight: 'right', ArrowDown: 'down', KeyX: 'cw', KeyZ: 'ccw' };
const aiKeys = new Set(['left', 'right', 'down', 'cw', 'ccw']);
const frameDuration = 1000 / 60.0988;
const linesLabel = { text: 'LINES', x: 190, y: 33, size: 18 };
const held = {};
let linesClicks = [];
let game = null;
let paused = false;
let lastTime = null;
let accumulator = 0;
let autoplay = false;
let worker = null;
let requestId = 0;
let planning = false;
let plan = [];
let planIndex = 0;
let recording = null;
let recordingDirty = false;
let recordingExported = false;
let lastRecordingSave = 0;
let review = null;

function text(value, x, y, size = 17, color = '#f6f7f5', align = 'left') {
  ctx.fillStyle = color;
  ctx.font = `bold ${size}px monospace`;
  ctx.textAlign = align;
  ctx.fillText(value, x, y);
}

function block(x, y, type, size = 21, level = 0) {
  const [light, dark] = palettes[level % 10];
  const kind = [0, 2, 1, 0, 2, 1, 0][type];
  ctx.fillStyle = kind === 0 ? '#f6f7f5' : kind === 1 ? light : dark;
  ctx.fillRect(x, y, size - 1, size - 1);
  ctx.fillStyle = kind === 0 ? light : kind === 1 ? dark : '#f6f7f5';
  ctx.fillRect(x + 3, y + 3, size - 7, size - 7);
  ctx.fillStyle = kind === 2 ? dark : '#f6f7f5';
  ctx.fillRect(x + 3, y + 3, Math.max(2, size - 14), 3);
}

function drawPiece(type, orientation, centerX, centerY, cellSize, level) {
  for (const [dx, dy] of SHAPES[orientation]) {
    block(centerX + dx * cellSize, centerY + dy * cellSize, type, cellSize, level);
  }
}

function draw(gameToDraw = review?.states[review.index] ?? game) {
  const game = gameToDraw;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const primary = palettes[(game?.level ?? 0) % 10][0];
  text(linesLabel.text, linesLabel.x, linesLabel.y, linesLabel.size);
  text(String(game?.lines ?? 0).padStart(3, '0'), 322, 33, 18, '#fff', 'right');

  const x = 170, y = 55, size = 22;
  ctx.strokeStyle = primary;
  ctx.lineWidth = 5;
  ctx.strokeRect(x - 5, y - 5, size * 10 + 10, size * 20 + 10);
  ctx.strokeStyle = '#f6f7f5';
  ctx.lineWidth = 2;
  ctx.strokeRect(x - 10, y - 10, size * 10 + 20, size * 20 + 20);
  text('STATISTICS', 14, 80, 14);
  for (let type = 0; type < names.length; type++) {
    const py = 119 + type * 48;
    drawPiece(type, SPAWNS[type], 39, py, 12, game?.level ?? 0);
    text(String(game?.statistics[names[type]] ?? 0).padStart(3, '0'), 132, py + 10, 15, '#fff', 'right');
  }

  text('SCORE', 412, 90, 16);
  const displayedScore = game && game.score > 999999n ? 999999n : game?.score ?? 0n;
  text(String(displayedScore).padStart(6, '0'), 412, 115, 16);
  text('NEXT', 412, 173, 16);
  ctx.strokeStyle = primary;
  ctx.lineWidth = 2;
  ctx.strokeRect(409, 184, 96, 65);
  if (game) drawPiece(game.next, SPAWNS[game.next], 455, 205, 15, game.level);
  text('LEVEL', 412, 305, 16);
  text(String(game?.level ?? Number(levelSelect.value)).padStart(2, '0'), 412, 330, 16);

  if (game) {
    for (let row = 0; row < 20; row++) {
      for (let col = 0; col < 10; col++) {
        const type = game.board[row][col];
        const erased = game.phase === 'clear' && game.clearRows.includes(row) &&
          col >= 5 - game.clearStep && col < 5 + game.clearStep;
        if (type !== null && !erased) block(x + col * size, y + row * size, type, size, game.level);
      }
    }
    if (game.active && game.phase === 'active') {
      for (const [dx, dy] of SHAPES[game.active.orientation]) {
        const row = game.active.y + dy;
        if (row >= 0) block(x + (game.active.x + dx) * size, y + row * size, game.active.type, size, game.level);
      }
    }
  }
  if (!game || (!review && paused) || game.phase === 'gameover') {
    ctx.fillStyle = '#000d';
    ctx.fillRect(x, y + 165, size * 10, 80);
    text(!game ? 'READY' : !review && paused ? 'PAUSED' : 'GAME OVER', x + size * 5, y + 212, 19, '#fff', 'center');
  }
}

function clearInput() {
  for (const key of Object.keys(held)) delete held[key];
}

function reportRecordingError(message) {
  recordStatus.textContent = message;
  if (recordReview.hidden) {
    recordError.textContent = `${message} 3 秒内点击 LINES 标签 5 次可显示对局回顾。`;
    recordError.hidden = false;
  }
}

function addRecordingOption(id, createdAt) {
  const option = document.createElement('option');
  option.value = id;
  option.textContent = new Date(createdAt).toLocaleString();
  recordingsSelect.append(option);
}

function loadRecordingList() {
  try {
    const records = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key.startsWith(RECORDING_PREFIX)) continue;
      const item = JSON.parse(localStorage.getItem(key));
      if (item?.id !== key.slice(RECORDING_PREFIX.length) || !Number.isFinite(item.createdAt)) {
        throw new Error('本地记录的标识或时间无效');
      }
      records.push(item);
    }
    records.sort((a, b) => b.createdAt - a.createdAt);
    for (const item of records) addRecordingOption(item.id, item.createdAt);
    recordStatus.textContent = records.length ? '选择记录后查看或导出。' : '开始游戏后自动记录。';
  } catch (error) {
    console.error('读取对局记录失败:', error);
    reportRecordingError(`读取对局记录失败：${error.message}`);
  }
}

function saveRecording() {
  if (!recording || !recordingDirty) return true;
  updateFinalState(recording, game);
  try {
    localStorage.setItem(RECORDING_PREFIX + recording.id, JSON.stringify(recording));
    recordingDirty = false;
    recordError.hidden = true;
    lastRecordingSave = performance.now();
    const last = recording.decisions.at(-1);
    if (!review) recordStatus.textContent = last
      ? `本局已保存 · 自动决策 ${recording.decisions.length} · 第 ${last.piece} 块 · 第 ${last.frame} 帧`
      : '本局已保存至本地。';
    return true;
  } catch (error) {
    console.error('保存对局记录失败:', error);
    lastRecordingSave = performance.now();
    reportRecordingError(`本地保存失败：${error.message}。请立即导出当前记录。`);
    return false;
  }
}

function selectedRecording() {
  const id = recordingsSelect.value;
  if (recording?.id === id) return recording;
  const stored = localStorage.getItem(RECORDING_PREFIX + id);
  if (!id || stored === null) throw new Error('请选择已有记录');
  return JSON.parse(stored);
}

function showReviewStep() {
  const step = review.steps[review.index];
  if (review.index > 0 && review.index < review.steps.length - 1) {
    decisionNumber.value = String(review.index);
  }
  previousStepButton.disabled = review.index === 0;
  nextStepButton.disabled = review.index === review.steps.length - 1;
  recordStatus.textContent = `${step.label} · 第 ${step.frame} 帧`;
  draw();
}

function openReview() {
  try {
    const item = selectedRecording();
    if (game && game.phase !== 'gameover') setPaused(true);
    saveRecording();
    const steps = [
      { frame: 0, label: '对局开始' },
      ...item.decisions.map((decision, index) => ({
        frame: decision.frame, label: `自动决策 ${index + 1} · 第 ${decision.piece} 块`,
      })),
      { frame: item.frames, label: '记录结束' },
    ];
    if (item.decisions.some(decision => !Number.isSafeInteger(decision.piece) || decision.piece < 1)) {
      throw new Error('对局记录中的方块编号无效');
    }
    const states = replayFrames(item, steps.map(step => step.frame));
    review = { steps, states, index: 0 };
    startButton.disabled = true;
    pauseButton.disabled = true;
    autoplayButton.disabled = true;
    exitReviewButton.disabled = false;
    decisionNumber.disabled = item.decisions.length === 0;
    decisionNumber.max = String(item.decisions.length);
    decisionNumber.value = item.decisions.length ? '1' : '';
    goDecisionButton.disabled = decisionNumber.disabled;
    showReviewStep();
  } catch (error) {
    console.error('回顾对局失败:', error);
    reportRecordingError(`回顾对局失败：${error.message}`);
  }
}

function closeReview() {
  review = null;
  startButton.disabled = false;
  pauseButton.disabled = !game || game.phase === 'gameover';
  autoplayButton.disabled = false;
  previousStepButton.disabled = true;
  nextStepButton.disabled = true;
  exitReviewButton.disabled = true;
  decisionNumber.disabled = true;
  goDecisionButton.disabled = true;
  recordStatus.textContent = game ? '已返回当前游戏；如需继续请取消暂停。' : '选择记录后查看或导出。';
  draw();
}

function exportRecording() {
  try {
    if (recordingDirty) saveRecording();
    const item = selectedRecording();
    const blob = new Blob([`${JSON.stringify(item, null, 2)}\n`], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `tetris-${item.id}.json`;
    link.click();
    URL.revokeObjectURL(url);
    if (item === recording) recordingExported = true;
    recordStatus.textContent = '已导出对局记录。';
  } catch (error) {
    console.error('导出对局记录失败:', error);
    reportRecordingError(`导出对局记录失败：${error.message}`);
  }
}

function resetPlanner() {
  requestId++;
  worker?.terminate();
  worker = null;
  planning = false;
  plan = [];
  planIndex = 0;
}

function failAutoplay(message) {
  console.error('自动游玩失败:', message);
  resetPlanner();
  autoplay = false;
  autoplayButton.setAttribute('aria-pressed', 'false');
  clearInput();
  lastTime = null;
  accumulator = 0;
  status.textContent = `自动游玩失败：${message}。已切换到手动模式。`;
}

function requestPlan() {
  if (!worker) {
    try {
      worker = new Worker(new URL('./ai-worker.mjs', import.meta.url), { type: 'module' });
    } catch (error) {
      failAutoplay(error instanceof Error ? error.message : String(error));
      return;
    }
    const activeWorker = worker;
    worker.onmessage = ({ data }) => {
      if (worker !== activeWorker || !autoplay) return;
      if (!data || !Number.isInteger(data.id)) {
        failAutoplay('AI 返回了无效响应');
        return;
      }
      if (data.id !== requestId) return;
      if (!Array.isArray(data.inputs) || data.inputs.length === 0 ||
          !data.inputs.every(input => input && typeof input === 'object' && !Array.isArray(input) &&
            Object.entries(input).every(([key, value]) => aiKeys.has(key) && value === true))) {
        failAutoplay('AI 返回了无效操作');
        return;
      }
      plan = data.inputs;
      planIndex = 0;
      planning = false;
      lastTime = null;
      accumulator = 0;
      if (!paused) status.textContent = '自动游玩中。';
    };
    worker.onerror = event => {
      if (worker !== activeWorker) return;
      event.preventDefault();
      failAutoplay(event.message || 'AI 工作线程发生错误');
    };
    worker.onmessageerror = () => {
      if (worker === activeWorker) failAutoplay('无法读取 AI 操作');
    };
  }
  planning = true;
  status.textContent = '自动游玩：正在计算下一步。';
  try {
    worker.postMessage({ id: ++requestId, state: game });
  } catch (error) {
    failAutoplay(error instanceof Error ? error.message : String(error));
  }
}

function toggleAutoplay() {
  autoplay = !autoplay;
  resetPlanner();
  clearInput();
  lastTime = null;
  accumulator = 0;
  autoplayButton.setAttribute('aria-pressed', String(autoplay));
  if (autoplay && (!game || game.phase === 'gameover')) {
    start();
  } else if (paused) {
    status.textContent = autoplay ? '游戏已暂停，自动游玩已开启。' : '游戏已暂停，已切换到手动模式。';
  } else if (game && game.phase !== 'gameover') {
    status.textContent = autoplay ? '自动游玩中。' : '已切换到手动模式。';
  } else {
    status.textContent = '游戏结束。选择等级后可重新开始。';
  }
  draw();
}

function setPaused(value) {
  if (!game || game.phase === 'gameover') return;
  paused = value;
  if (paused) saveRecording();
  clearInput();
  lastTime = null;
  accumulator = 0;
  pauseButton.textContent = paused ? '继续' : '暂停';
  status.textContent = paused ? '游戏已暂停。' : autoplay ? '自动游玩中。' : '游戏进行中。';
  draw();
}

function start() {
  if (!saveRecording() && !recordingExported) {
    reportRecordingError('本地保存失败，无法重新开始；请先导出当前记录。');
    return;
  }
  resetPlanner();
  let seed = 0x8988;
  const entropy = new Uint16Array(1);
  crypto.getRandomValues(entropy);
  for (let i = 0; i < entropy[0]; i++) seed = nextRandom(seed);
  game = new Game({ startLevel: Number(levelSelect.value), seed });
  recording = newRecording(seed, game.startLevel, crypto.randomUUID(), Date.now());
  recordingDirty = true;
  recordingExported = false;
  addRecordingOption(recording.id, recording.createdAt);
  recordingsSelect.value = recording.id;
  saveRecording();
  paused = false;
  clearInput();
  accumulator = 0;
  lastTime = null;
  pauseButton.disabled = false;
  pauseButton.textContent = '暂停';
  startButton.textContent = '重新开始';
  status.textContent = autoplay ? '自动游玩中。' : '游戏进行中。';
  draw();
}

function loop(time) {
  if (lastTime !== null && game && !paused && game.phase !== 'gameover') {
    accumulator = planning ? 0 : accumulator + Math.min(time - lastTime, 250);
    while (accumulator >= frameDuration && game.phase !== 'gameover') {
      if (autoplay && planIndex >= plan.length && game.phase === 'active') {
        requestPlan();
        accumulator = 0;
        break;
      }
      if (autoplay && planIndex === 0 && plan.length && game.phase === 'active') {
        recordDecision(recording, game);
      }
      const input = autoplay ? plan[planIndex++] ?? {} : held;
      game.step(input);
      recordInput(recording, input);
      recordingDirty = true;
      recordingExported = false;
      accumulator -= frameDuration;
    }
    if (recordingDirty && time - lastRecordingSave >= 1000) saveRecording();
    if (game.phase === 'gameover') {
      saveRecording();
      resetPlanner();
      pauseButton.disabled = true;
      status.textContent = '游戏结束。选择等级后可重新开始。';
    }
    draw();
  }
  lastTime = time;
  requestAnimationFrame(loop);
}

canvas.addEventListener('click', event => {
  if (!recordReview.hidden) return;
  const rect = canvas.getBoundingClientRect();
  const scale = Math.min(rect.width / canvas.width, rect.height / canvas.height);
  const x = (event.clientX - rect.left - (rect.width - canvas.width * scale) / 2) / scale;
  const y = (event.clientY - rect.top - (rect.height - canvas.height * scale) / 2) / scale;
  ctx.save();
  ctx.font = `bold ${linesLabel.size}px monospace`;
  const width = ctx.measureText(linesLabel.text).width;
  ctx.restore();
  if (x < linesLabel.x || x > linesLabel.x + width ||
      y < linesLabel.y - linesLabel.size || y > linesLabel.y + 2) return;
  linesClicks = linesClicks.filter(time => event.timeStamp - time <= 3000);
  linesClicks.push(event.timeStamp);
  if (linesClicks.length >= 5) {
    recordReview.hidden = false;
    recordError.hidden = true;
    linesClicks = [];
  }
});

function releasePointerFocus(event) {
  if (event.detail > 0) event.currentTarget.blur();
}

startButton.addEventListener('click', event => {
  start();
  releasePointerFocus(event);
});
pauseButton.addEventListener('click', event => {
  setPaused(!paused);
  releasePointerFocus(event);
});
autoplayButton.addEventListener('click', event => {
  toggleAutoplay();
  releasePointerFocus(event);
});
reviewButton.addEventListener('click', openReview);
exportButton.addEventListener('click', exportRecording);
previousStepButton.addEventListener('click', () => { review.index--; showReviewStep(); });
nextStepButton.addEventListener('click', () => { review.index++; showReviewStep(); });
goDecisionButton.addEventListener('click', () => {
  const index = Number(decisionNumber.value);
  if (!Number.isInteger(index) || index < 1 || index >= review.steps.length - 1) {
    recordStatus.textContent = `请输入 1 至 ${review.steps.length - 2} 的决策编号。`;
    return;
  }
  review.index = index;
  showReviewStep();
});
exitReviewButton.addEventListener('click', closeReview);
levelSelect.addEventListener('change', () => draw());
window.addEventListener('keydown', event => {
  if (review) {
    if ((event.code === 'ArrowLeft' || event.code === 'ArrowRight') &&
        event.target !== levelSelect && event.target !== recordingsSelect && event.target !== decisionNumber &&
        !event.target?.matches?.('input, select, textarea, [contenteditable="true"]')) {
      event.preventDefault();
      const direction = event.code === 'ArrowLeft' ? -1 : 1;
      const index = Math.max(0, Math.min(review.steps.length - 1, review.index + direction));
      if (index !== review.index) {
        review.index = index;
        showReviewStep();
      }
    }
    return;
  }
  if (event.target === levelSelect || event.target === recordingsSelect ||
      event.target?.matches?.('select, input')) return;
  if (event.code === 'Enter' && !event.repeat && game) {
    if (event.target?.matches?.('button')) return;
    event.preventDefault();
    setPaused(!paused);
  } else if (keyMap[event.code]) {
    event.preventDefault();
    if (game && !paused && !autoplay) held[keyMap[event.code]] = true;
  }
});
window.addEventListener('keyup', event => {
  if (keyMap[event.code]) {
    if (event.target !== levelSelect && event.target !== recordingsSelect &&
        !event.target?.matches?.('select, input')) event.preventDefault();
    delete held[keyMap[event.code]];
  }
});
window.addEventListener('blur', () => setPaused(true));
window.addEventListener('pagehide', saveRecording);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    setPaused(true);
    saveRecording();
  }
});
loadRecordingList();
draw();
requestAnimationFrame(loop);
