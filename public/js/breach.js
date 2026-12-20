// Pure ESM Cyberpunk 2077 Breach Protocol engine + local hidden-ID helpers.
// Zero DOM/Node globals; fully unit-testable.

export const HEX_CODES = ['BD', '1C', '55', 'E9', '7A', 'FF'];
export const MATRIX_SIZE = 5;
export const SEQUENCE_LENGTH = 3;
export const BUFFER_SIZE = 5;
export const BREACH_DURATION_MS = 30000;

function pickIndex(limit, rng) {
  const raw = Math.floor(rng() * limit);
  if (!Number.isFinite(raw) || raw < 0) return 0;
  return raw >= limit ? limit - 1 : raw;
}

export function createBreachPuzzle({ rng = Math.random } = {}) {
  const matrix = Array.from({ length: MATRIX_SIZE }, () =>
    Array.from({ length: MATRIX_SIZE }, () => HEX_CODES[pickIndex(HEX_CODES.length, rng)]),
  );

  // Guaranteed solvable alternating path starting on Row 0 with distinct cells:
  // (0, c0) -> (r1, c0) -> (r1, c2)
  const c0 = pickIndex(MATRIX_SIZE, rng);
  const r1 = 1 + pickIndex(MATRIX_SIZE - 1, rng);
  const candidateCols = [];
  for (let c = 0; c < MATRIX_SIZE; c += 1) {
    if (c !== c0) candidateCols.push(c);
  }
  const c2 = candidateCols[pickIndex(candidateCols.length, rng)];

  const solutionPath = [
    { row: 0, col: c0 },
    { row: r1, col: c0 },
    { row: r1, col: c2 },
  ];
  const sequence = solutionPath.map(({ row, col }) => matrix[row][col]);

  return {
    matrix,
    sequence,
    solutionPath,
    bufferSize: BUFFER_SIZE,
    durationMs: BREACH_DURATION_MS,
  };
}

export function hasContiguousMatch(buffer, sequence) {
  if (!Array.isArray(buffer) || !Array.isArray(sequence) || sequence.length === 0) {
    return false;
  }
  if (buffer.length < sequence.length) return false;

  for (let start = 0; start <= buffer.length - sequence.length; start += 1) {
    let matched = true;
    for (let i = 0; i < sequence.length; i += 1) {
      if (buffer[start + i] !== sequence[i]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}

export function getMatchedPrefixLength(buffer, sequence) {
  if (!Array.isArray(buffer) || !Array.isArray(sequence) || sequence.length === 0) {
    return 0;
  }
  if (hasContiguousMatch(buffer, sequence)) {
    return sequence.length;
  }

  const maxPrefix = Math.min(buffer.length, sequence.length - 1);
  for (let len = maxPrefix; len >= 1; len -= 1) {
    let ok = true;
    for (let i = 0; i < len; i += 1) {
      if (buffer[buffer.length - len + i] !== sequence[i]) {
        ok = false;
        break;
      }
    }
    if (ok) return len;
  }
  return 0;
}

export function createBreachState(puzzle) {
  return {
    matrix: puzzle.matrix,
    sequence: puzzle.sequence,
    solutionPath: puzzle.solutionPath,
    bufferSize: puzzle.bufferSize ?? BUFFER_SIZE,
    durationMs: puzzle.durationMs ?? BREACH_DURATION_MS,
    status: 'ready',
    reason: null,
    axis: 'row',
    activeIndex: 0,
    buffer: [],
    visited: [],
  };
}

export function isCellVisited(state, row, col) {
  return state.visited.some((cell) => cell.row === row && cell.col === col);
}

export function isCellSelectable(state, row, col) {
  if (state.status !== 'ready' && state.status !== 'active') return false;
  const rows = state.matrix.length;
  const cols = rows > 0 ? state.matrix[0].length : 0;
  if (row < 0 || row >= rows || col < 0 || col >= cols) return false;
  if (isCellVisited(state, row, col)) return false;
  return state.axis === 'row' ? row === state.activeIndex : col === state.activeIndex;
}

function hasAnySelectableCell(state) {
  const rows = state.matrix.length;
  const cols = rows > 0 ? state.matrix[0].length : 0;
  if (state.axis === 'row') {
    for (let c = 0; c < cols; c += 1) {
      if (!isCellVisited(state, state.activeIndex, c)) return true;
    }
    return false;
  }
  for (let r = 0; r < rows; r += 1) {
    if (!isCellVisited(state, r, state.activeIndex)) return true;
  }
  return false;
}

export function selectCell(state, row, col) {
  if (state.status === 'won' || state.status === 'lost') {
    return { ok: false, code: 'TERMINAL', state };
  }

  const rows = state.matrix.length;
  const cols = rows > 0 ? state.matrix[0].length : 0;
  if (row < 0 || row >= rows || col < 0 || col >= cols) {
    return { ok: false, code: 'OUT_OF_BOUNDS', state };
  }

  if (isCellVisited(state, row, col)) {
    return { ok: false, code: 'CELL_SPENT', state };
  }

  const onAxis = state.axis === 'row' ? row === state.activeIndex : col === state.activeIndex;
  if (!onAxis) {
    return { ok: false, code: 'WRONG_AXIS', state };
  }

  const nextBuffer = [...state.buffer, state.matrix[row][col]];
  const nextVisited = [...state.visited, { row, col }];
  const nextAxis = state.axis === 'row' ? 'col' : 'row';
  const nextActiveIndex = state.axis === 'row' ? col : row;

  const baseNext = {
    ...state,
    axis: nextAxis,
    activeIndex: nextActiveIndex,
    buffer: nextBuffer,
    visited: nextVisited,
  };

  if (hasContiguousMatch(nextBuffer, state.sequence)) {
    return {
      ok: true,
      code: null,
      state: { ...baseNext, status: 'won', reason: 'MATCHED' },
    };
  }

  if (nextBuffer.length >= state.bufferSize) {
    return {
      ok: true,
      code: null,
      state: { ...baseNext, status: 'lost', reason: 'BUFFER_FULL' },
    };
  }

  if (!hasAnySelectableCell(baseNext)) {
    return {
      ok: true,
      code: null,
      state: { ...baseNext, status: 'lost', reason: 'NO_MOVES' },
    };
  }

  return {
    ok: true,
    code: null,
    state: { ...baseNext, status: 'active', reason: null },
  };
}

export function expireBreach(state) {
  if (state.status === 'won' || state.status === 'lost') {
    return state;
  }
  return { ...state, status: 'lost', reason: 'TIMEOUT' };
}

export function parseHiddenIds(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return new Set();
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    const out = new Set();
    for (const item of parsed) {
      if (typeof item === 'number' && Number.isSafeInteger(item) && item > 0) {
        out.add(item);
      }
    }
    return out;
  } catch {
    return new Set();
  }
}

export function serializeHiddenIds(ids) {
  const unique = new Set();
  if (ids && typeof ids[Symbol.iterator] === 'function') {
    for (const item of ids) {
      if (typeof item === 'number' && Number.isSafeInteger(item) && item > 0) {
        unique.add(item);
      }
    }
  }
  const sorted = Array.from(unique).sort((a, b) => a - b);
  return JSON.stringify(sorted);
}
