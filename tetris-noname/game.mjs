export const SHAPES = [
  [[-1, 0], [0, 0], [1, 0], [0, -1]],
  [[0, -1], [0, 0], [1, 0], [0, 1]],
  [[-1, 0], [0, 0], [1, 0], [0, 1]],
  [[0, -1], [-1, 0], [0, 0], [0, 1]],
  [[0, -1], [0, 0], [-1, 1], [0, 1]],
  [[-1, -1], [-1, 0], [0, 0], [1, 0]],
  [[0, -1], [1, -1], [0, 0], [0, 1]],
  [[-1, 0], [0, 0], [1, 0], [1, 1]],
  [[-1, 0], [0, 0], [0, 1], [1, 1]],
  [[1, -1], [0, 0], [1, 0], [0, 1]],
  [[-1, 0], [0, 0], [-1, 1], [0, 1]],
  [[0, 0], [1, 0], [-1, 1], [0, 1]],
  [[0, -1], [0, 0], [1, 0], [1, 1]],
  [[0, -1], [0, 0], [0, 1], [1, 1]],
  [[-1, 0], [0, 0], [1, 0], [-1, 1]],
  [[-1, -1], [0, -1], [0, 0], [0, 1]],
  [[1, -1], [-1, 0], [0, 0], [1, 0]],
  [[0, -2], [0, -1], [0, 0], [0, 1]],
  [[-2, 0], [-1, 0], [0, 0], [1, 0]],
];

const ROTATIONS = [
  [3, 1], [0, 2], [1, 3], [2, 0],
  [7, 5], [4, 6], [5, 7], [6, 4],
  [9, 9], [8, 8], [10, 10], [12, 12], [11, 11],
  [16, 14], [13, 15], [14, 16], [15, 13],
  [18, 18], [17, 17],
];
export const SPAWNS = [2, 7, 8, 10, 11, 14, 18];
const TYPES = ['T', 'J', 'Z', 'O', 'S', 'L', 'I'];
const GRAVITY = [48, 43, 38, 33, 28, 23, 18, 13, 8, 6, 5, 5, 5, 4, 4, 4, 3, 3, 3, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1];
const POINTS = [0, 40, 100, 300, 1200];

export function nextRandom(value) {
  return (((value >> 1) ^ (value >> 9)) & 1) << 15 | value >> 1;
}

export function gravity(level) {
  return GRAVITY[Math.min(level, 29)];
}

export function transitionLines(startLevel) {
  return Math.min(startLevel * 10 + 10, Math.max(100, startLevel * 10 - 50));
}

export function addSoftDropScore(score, points) {
  score = BigInt(score);
  if (points < 2) return score;
  const toBcd = value => Math.floor(value / 10) * 16 + value % 10;
  const fromBcd = value => (value >> 4) * 10 + (value & 15);
  let millions = score / 1000000n;
  let low = (toBcd(Number(score % 100n)) - 1 + points) & 255;
  let mid = toBcd(Number(score / 100n % 100n));
  let high = toBcd(Number(score / 10000n % 100n));
  if ((low & 15) >= 10) low = (low + 6) & 255;
  if ((low & 0xf0) >= 0xa0) {
    low = ((low & 0xf0) + 0x60) & 255;
    mid++;
  }
  if ((mid & 15) >= 10) mid += 6;
  if ((mid & 0xf0) >= 0xa0) {
    mid = (mid + 0x60) & 255;
    high++;
  }
  if ((high & 15) >= 10) high += 6;
  if ((high & 0xf0) >= 0xa0) {
    high = ((high & 0xf0) + 0x60) & 255;
    millions++;
  }
  return millions * 1000000n + BigInt(fromBcd(low) + fromBcd(mid) * 100 + fromBcd(high) * 10000);
}

export class Game {
  constructor({ startLevel = 0, seed = 0x8988, legacyScoring = false } = {}) {
    if (!Number.isInteger(startLevel) || startLevel < 0 || startLevel > 19) {
      throw new RangeError('起始等级必须在 0 到 19 之间');
    }
    if (!Number.isInteger(seed) || seed < 1 || seed > 0xffff) {
      throw new RangeError('随机种子必须在 1 到 65535 之间');
    }
    this.startLevel = startLevel;
    this.level = startLevel;
    this.seed = seed;
    this.random = seed;
    this.spawnCount = 0;
    this.previousSpawn = 0;
    this.board = Array.from({ length: 20 }, () => Array(10).fill(null));
    Object.defineProperty(this, 'legacyScoring', { value: legacyScoring });
    this.score = 0n;
    this.lines = 0;
    this.statistics = Object.fromEntries(TYPES.map(type => [type, 0]));
    this.frame = 0;
    this.previousInput = {};
    this.das = 0;
    this.fallTimer = 0;
    this.softTimer = -96;
    this.softPoints = 0;
    this.phase = 'active';
    this.remaining = 0;
    this.clearRows = [];
    this.clearStep = 0;
    this.next = this.pick();
    this.random = nextRandom(this.random);
    this.spawn(true);
  }

  pick() {
    this.spawnCount = (this.spawnCount + 1) & 255;
    let index = ((this.random >> 8) + this.spawnCount) & 7;
    if (index === 7 || SPAWNS[index] === this.previousSpawn) {
      this.random = nextRandom(this.random);
      index = (((this.random >> 8) & 7) + this.previousSpawn) % 7;
    }
    this.previousSpawn = SPAWNS[index];
    return index;
  }

  spawn(first = false) {
    const type = this.next;
    this.active = { type, orientation: SPAWNS[type], x: 5, y: 0 };
    this.next = this.pick();
    this.fallTimer = 0;
    this.softTimer = first ? -96 : 0;
    this.softPoints = 0;
    this.statistics[TYPES[type]]++;
    this.phase = this.valid(this.active) ? 'active' : 'gameover';
  }

  valid(piece) {
    return SHAPES[piece.orientation].every(([dx, dy]) => {
      const x = piece.x + dx;
      const y = piece.y + dy;
      return x >= 0 && x < 10 && y >= -2 && y < 20 &&
        (y < 0 || this.board[y][x] === null);
    });
  }

  move(dx, dy, orientation = this.active.orientation) {
    const candidate = { ...this.active, x: this.active.x + dx, y: this.active.y + dy, orientation };
    if (!this.valid(candidate)) return false;
    this.active = candidate;
    return true;
  }

  lock() {
    const { type, orientation, x, y } = this.active;
    for (const [dx, dy] of SHAPES[orientation]) {
      if (y + dy >= 0) this.board[y + dy][x + dx] = type;
    }
    this.clearRows = [];
    for (let row = 0; row < 20; row++) {
      if (this.board[row].every(cell => cell !== null)) this.clearRows.push(row);
    }
    this.score = addSoftDropScore(this.score, this.softPoints);
    if (this.legacyScoring && this.score > 999999n) this.score = 999999n;
    this.active = null;
    const bottom = Math.max(...SHAPES[orientation].map(([, dy]) => y + dy));
    this.remaining = 10 + 2 * Math.min(4, Math.max(0, Math.floor((21 - bottom) / 4)));
    if (this.clearRows.length) {
      this.phase = 'clear';
      this.clearStep = 0;
    } else {
      this.phase = 'entry';
    }
  }

  finishClear() {
    const count = this.clearRows.length;
    this.board = this.board.filter((_, row) => !this.clearRows.includes(row));
    while (this.board.length < 20) this.board.unshift(Array(10).fill(null));
    this.lines += count;
    const threshold = transitionLines(this.startLevel);
    this.level = this.startLevel + (this.lines >= threshold ? 1 + Math.floor((this.lines - threshold) / 10) : 0);
    if (!Number.isSafeInteger(this.level + 1)) throw new RangeError('等级超出精确整数范围');
    this.score += BigInt(POINTS[count]) * BigInt(this.level + 1);
    if (this.legacyScoring && this.score > 999999n) this.score = 999999n;
    this.clearRows = [];
    this.phase = 'entry';
  }

  step(input = {}) {
    if (this.phase === 'gameover') return;
    this.frame++;
    this.random = nextRandom(this.random);
    const pressed = key => Boolean(input[key] && !this.previousInput[key]);

    if (this.phase === 'clear') {
      if (this.frame % 4 === 0 && ++this.clearStep === 5) this.finishClear();
    } else if (this.phase === 'entry') {
      if (--this.remaining <= 0) this.spawn();
    } else {
      this.fallTimer++;
      if (!input.down) {
        const horizontalPressed = pressed('left') || pressed('right');
        let shift = horizontalPressed;
        if (horizontalPressed) this.das = 0;
        else if (input.left || input.right) {
          this.das++;
          if (this.das >= 16) {
            this.das = 10;
            shift = true;
          }
        }
        if (shift && !this.move(input.right ? 1 : -1, 0)) this.das = 16;
      }

      if (pressed('cw')) this.move(0, 0, ROTATIONS[this.active.orientation][1]);
      else if (pressed('ccw')) this.move(0, 0, ROTATIONS[this.active.orientation][0]);

      let softDrop = false;
      if (this.softTimer < 0) {
        if (pressed('down')) this.softTimer = input.left || input.right || input.up ? 0 : 1;
        else {
          this.softTimer++;
          this.previousInput = { ...input };
          return;
        }
      } else if (this.softTimer === 0) {
        if (pressed('down') && !input.left && !input.right && !input.up) this.softTimer = 1;
      } else if (!input.down || input.left || input.right || input.up) {
        this.softTimer = 0;
        this.softPoints = 0;
      } else if (++this.softTimer >= 3) {
        this.softTimer = 1;
        this.softPoints++;
        softDrop = true;
      }

      if (this.softTimer >= 0 && (softDrop || this.fallTimer >= gravity(this.level))) {
        this.fallTimer = 0;
        if (!this.move(0, 1)) this.lock();
      }
    }
    this.previousInput = { ...input };
  }
}
