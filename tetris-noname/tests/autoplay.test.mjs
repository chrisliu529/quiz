import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { RECORDING_PREFIX, replayFrames } from '../recording.mjs';

class Element {
  constructor(value = '') {
    this.value = value;
    this.textContent = '';
    this.disabled = false;
    this.attributes = {};
    this.listeners = {};
  }
  addEventListener(type, handler) { this.listeners[type] = handler; }
  setAttribute(name, value) { this.attributes[name] = value; }
  getAttribute(name) { return this.attributes[name]; }
  append(option) { if (!this.value) this.value = option.value; }
  click(event = {}) { this.listeners.click?.({ detail: 0, currentTarget: this, ...event }); }
}

test('autoplay toggles, plans without advancing, and rejects stale worker results', async () => {
  const elements = Object.fromEntries(
    ['screen', 'level', 'start', 'pause', 'autoplay', 'status', 'recordings', 'review', 'export',
      'previous-step', 'next-step', 'exit-review', 'record-status', 'decision-number', 'go-decision',
      'record-review', 'record-error']
      .map(name => [name, new Element(name === 'level' ? '0' : '')]),
  );
  elements['record-review'].hidden = true;
  elements['record-error'].hidden = true;
  for (const name of ['start', 'pause', 'autoplay']) {
    elements[name].matches = selector => selector.split(',').map(part => part.trim()).includes('button');
    elements[name].blur = () => { elements[name].blurred = true; };
  }
  elements.screen.width = 520;
  elements.screen.height = 560;
  let screenRect = { left: 30, top: 40, width: 260, height: 280 };
  elements.screen.getBoundingClientRect = () => screenRect;
  elements.screen.getContext = () => ({
    fillRect() {}, strokeRect() {}, fillText() {}, save() {}, restore() {},
    measureText: () => ({ width: 54 }),
  });
  const windowListeners = {};
  globalThis.window = { addEventListener: (type, handler) => { windowListeners[type] = handler; } };
  globalThis.document = {
    hidden: false,
    querySelector: selector => elements[selector.slice(1)],
    createElement: () => new Element(),
    addEventListener() {},
  };
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: { getRandomValues: array => array, randomUUID: () => `game-${workers.length}` },
  });
  const storage = new Map();
  globalThis.localStorage = {
    get length() { return storage.size; },
    key: index => [...storage.keys()][index],
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  };
  let nextFrame;
  globalThis.requestAnimationFrame = callback => { nextFrame = callback; };
  const workers = [];
  globalThis.Worker = class {
    constructor() { this.messages = []; workers.push(this); }
    postMessage(message) { this.messages.push(structuredClone(message)); }
    terminate() { this.terminated = true; }
  };
  let time = 0;
  const frame = () => { time += 20; nextFrame(time); };
  const key = type => {
    let prevented = false;
    windowListeners[type]({
      code: 'ArrowRight', target: elements.autoplay, preventDefault() { prevented = true; },
    });
    assert.equal(prevented, true, 'game keys work while a button has keyboard focus');
  };

  await import('../app.mjs');
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /<section id="record-review" hidden>/);
  assert.match(html, /<p id="record-error"[^>]* hidden>/);
  assert.equal(elements['record-review'].hidden, true);

  const setItem = localStorage.setItem;
  localStorage.setItem = () => { throw new Error('存储已满'); };
  elements.autoplay.click({ detail: 1 });
  assert.equal(elements.autoplay.blurred, true, 'pointer activation releases game control focus');
  assert.equal(elements['record-review'].hidden, true);
  assert.equal(elements['record-error'].hidden, false);
  assert.match(elements['record-error'].textContent, /存储已满.*LINES.*5 次/);
  localStorage.setItem = setItem;
  elements.pause.click({ detail: 1 });
  assert.equal(elements.pause.blurred, true);
  assert.equal(elements['record-error'].hidden, true, 'a successful save clears the warning');
  elements.pause.click();

  const clickLines = (timeStamp, clientX = 130, clientY = 52.5) => {
    elements.screen.click({ timeStamp, clientX, clientY });
  };
  for (const timeStamp of [0, 500, 1000, 1500]) clickLines(timeStamp);
  clickLines(1600, 200, 52.5);
  assert.equal(elements['record-review'].hidden, true, 'four clicks and an outside click do not unlock');
  screenRect = { left: 30, top: 40, width: 780, height: 560 };
  clickLines(3001, 360, 65);
  assert.equal(elements['record-review'].hidden, true, 'a click older than three seconds expires');
  clickLines(3500, 360, 65);
  assert.equal(elements['record-review'].hidden, false, 'five clicks within three seconds unlock');

  assert.equal(elements.autoplay.getAttribute('aria-pressed'), 'true');
  assert.equal(elements.pause.disabled, false);
  let buttonEnterPrevented = false;
  windowListeners.keydown({
    code: 'Enter', target: elements.start, preventDefault() { buttonEnterPrevented = true; },
  });
  assert.equal(buttonEnterPrevented, false, 'Enter retains native button behavior');
  assert.equal(elements.pause.textContent, '暂停');
  for (const code of ['ArrowDown', 'ArrowLeft', 'Enter']) {
    let prevented = false;
    windowListeners.keydown({ code, target: elements.level, preventDefault() { prevented = true; } });
    assert.equal(prevented, false, `${code} must retain its native select behavior`);
    assert.equal(elements.pause.textContent, '暂停', 'select interaction must not pause the game');
  }
  let releasePrevented = false;
  windowListeners.keyup({ code: 'ArrowDown', target: elements.level, preventDefault() { releasePrevented = true; } });
  assert.equal(releasePrevented, false, 'select key release must retain native behavior');
  frame();
  frame();
  const first = workers[0];
  const initial = first.messages[0];
  assert.equal(initial.state.frame, 0);
  for (let i = 0; i < 10; i++) frame();
  assert.equal(first.messages.length, 1, 'no frames or new requests while planning');

  first.onmessage({ data: { id: initial.id, inputs: [{ left: true }] } });
  frame();
  frame();
  frame();
  const secondRequest = first.messages[1];
  assert.equal(secondRequest.state.frame, 1);
  assert.equal(secondRequest.state.active.x, initial.state.active.x - 1);

  elements.autoplay.click();
  assert.equal(first.terminated, true);
  assert.equal(elements.autoplay.getAttribute('aria-pressed'), 'false');
  first.onmessage({ data: { id: secondRequest.id, inputs: [{ left: true }] } });
  assert.match(elements.status.textContent, /手动/);
  key('keydown');
  frame();
  frame();
  key('keyup');
  frame();

  elements.autoplay.click();
  frame();
  frame();
  const second = workers[1];
  const manualState = second.messages[0];
  assert.equal(manualState.state.active.x, initial.state.active.x, 'manual input controls the same game');

  elements.pause.click();
  const saved = JSON.parse(storage.get(RECORDING_PREFIX + elements.recordings.value));
  assert.ok(saved.frames > 0 && saved.decisions.length > 0);
  assert.equal(replayFrames(saved, [saved.frames])[0].frame, saved.frames, 'saved inputs replay through manual mode');
  second.onmessage({ data: { id: manualState.id, inputs: [{ left: true }] } });
  assert.match(elements.status.textContent, /暂停/);
  for (let i = 0; i < 3; i++) frame();
  elements.pause.click();
  frame();
  frame();
  frame();
  assert.equal(second.messages[1].state.active.x, initial.state.active.x - 1);

  elements.review.click();
  assert.equal(elements.pause.disabled, true);
  assert.match(elements['record-status'].textContent, /对局开始/);
  const reviewKey = (code, target) => {
    let prevented = false;
    windowListeners.keydown({ code, target, preventDefault() { prevented = true; } });
    return prevented;
  };
  assert.equal(reviewKey('ArrowLeft'), true);
  assert.match(elements['record-status'].textContent, /对局开始/, 'left at the beginning stays in bounds');
  assert.equal(reviewKey('ArrowRight'), true);
  assert.match(elements['record-status'].textContent, /自动决策 1/);
  assert.equal(reviewKey('ArrowLeft'), true);
  assert.match(elements['record-status'].textContent, /对局开始/);
  assert.equal(reviewKey('ArrowRight', elements['decision-number']), false, 'input keeps its arrow keys');
  assert.match(elements['record-status'].textContent, /对局开始/);
  elements['next-step'].click();
  elements['decision-number'].value = '1';
  elements['go-decision'].click();
  assert.match(elements['record-status'].textContent, /自动决策 1/);
  elements['decision-number'].value = '999';
  elements['go-decision'].click();
  assert.match(elements['record-status'].textContent, /请输入/);
  while (!elements['next-step'].disabled) reviewKey('ArrowRight');
  assert.match(elements['record-status'].textContent, /记录结束/);
  assert.equal(reviewKey('ArrowRight'), true);
  assert.match(elements['record-status'].textContent, /记录结束/, 'right at the end stays in bounds');
  elements['exit-review'].click();
  assert.equal(elements.pause.textContent, '继续', 'review leaves the live game paused');

  elements.start.click({ detail: 1 });
  assert.equal(elements.start.blurred, true);
  assert.equal(second.terminated, true);
  frame();
  frame();
  const third = workers[2];
  assert.equal(third.messages[0].state.frame, 0, 'restart discards old plan');
  third.onerror({ message: 'worker unavailable', preventDefault() {} });
  assert.equal(elements.autoplay.getAttribute('aria-pressed'), 'false');
  assert.match(elements.status.textContent, /worker unavailable/);
  frame();
  frame();
  localStorage.setItem = () => { throw new Error('存储已满'); };
  elements.start.click();
  assert.match(elements['record-status'].textContent, /无法重新开始/);
  assert.equal(elements.recordings.value, 'game-2', 'failed storage must not discard the current game');
});
