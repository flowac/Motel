import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HEX_CODES,
  MATRIX_SIZE,
  SEQUENCE_LENGTH,
  BUFFER_SIZE,
  createBreachPuzzle,
  createBreachState,
  isCellSelectable,
  selectCell,
  expireBreach,
  hasContiguousMatch,
  getMatchedPrefixLength,
  parseHiddenIds,
  serializeHiddenIds,
} from '../public/js/breach.js';

function makeSeededRng(seed = 42) {
  let s = seed >>> 0;
  return () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

test('createBreachPuzzle generates 5x5 matrix, 3-byte sequence, distinct solutionPath, always solvable across 50 puzzles', () => {
  const rng = makeSeededRng(2077);
  for (let i = 0; i < 50; i += 1) {
    const puzzle = createBreachPuzzle({ rng });
    assert.equal(puzzle.matrix.length, MATRIX_SIZE);
    for (const row of puzzle.matrix) {
      assert.equal(row.length, MATRIX_SIZE);
      for (const code of row) {
        assert.ok(HEX_CODES.includes(code));
      }
    }
    assert.equal(puzzle.sequence.length, SEQUENCE_LENGTH);
    assert.equal(puzzle.solutionPath.length, SEQUENCE_LENGTH);
    assert.equal(puzzle.bufferSize, BUFFER_SIZE);

    const uniqueKeys = new Set(puzzle.solutionPath.map((p) => `${p.row},${p.col}`));
    assert.equal(uniqueKeys.size, SEQUENCE_LENGTH);
    assert.equal(puzzle.solutionPath[0].row, 0);

    let state = createBreachState(puzzle);
    for (const step of puzzle.solutionPath) {
      assert.equal(isCellSelectable(state, step.row, step.col), true);
      const res = selectCell(state, step.row, step.col);
      assert.equal(res.ok, true);
      state = res.state;
    }
    assert.equal(state.status, 'won');
    assert.equal(state.reason, 'MATCHED');
  }
});

test('selectCell enforces alternating Row -> Col -> Row rules and rejects off-axis & spent cells', () => {
  const puzzle = {
    matrix: [
      ['1C', '55', 'BD', 'E9', '7A'],
      ['FF', '1C', '55', 'BD', 'E9'],
      ['7A', 'FF', '1C', '55', 'BD'],
      ['E9', '7A', 'FF', '1C', '55'],
      ['BD', 'E9', '7A', 'FF', '1C'],
    ],
    sequence: ['BD', '7A', 'FF'],
    solutionPath: [
      { row: 0, col: 2 },
      { row: 4, col: 2 },
      { row: 4, col: 3 },
    ],
    bufferSize: 5,
  };

  let state = createBreachState(puzzle);
  const offAxis = selectCell(state, 1, 0);
  assert.equal(offAxis.ok, false);
  assert.equal(offAxis.code, 'WRONG_AXIS');

  let r = selectCell(state, 0, 0);
  assert.equal(r.ok, true);
  state = r.state;
  assert.equal(state.axis, 'col');
  assert.equal(state.activeIndex, 0);

  const spent = selectCell(state, 0, 0);
  assert.equal(spent.ok, false);
  assert.equal(spent.code, 'CELL_SPENT');

  const wrongCol = selectCell(state, 1, 2);
  assert.equal(wrongCol.ok, false);
  assert.equal(wrongCol.code, 'WRONG_AXIS');
});

test('contiguous subsequence wins at buffer offsets 0, 1, and 2, while non-contiguous does not', () => {
  assert.equal(hasContiguousMatch(['BD', '1C', '55'], ['BD', '1C', '55']), true);
  assert.equal(hasContiguousMatch(['7A', 'BD', '1C', '55'], ['BD', '1C', '55']), true);
  assert.equal(hasContiguousMatch(['7A', 'FF', 'BD', '1C', '55'], ['BD', '1C', '55']), true);
  assert.equal(hasContiguousMatch(['BD', '7A', '1C', '55', 'FF'], ['BD', '1C', '55']), false);

  const puzzle = {
    matrix: [
      ['7A', 'FF', 'BD', 'E9', '1C'],
      ['FF', '1C', '55', 'BD', 'E9'],
      ['BD', '1C', '55', 'E9', '7A'],
      ['E9', '7A', 'FF', '1C', '55'],
      ['1C', '55', '7A', 'FF', 'BD'],
    ],
    sequence: ['BD', '1C', '55'],
    solutionPath: [],
    bufferSize: 5,
  };
  let state = createBreachState(puzzle);
  for (const [row, col] of [[0, 0], [1, 0], [1, 3], [3, 3], [3, 4]]) {
    const res = selectCell(state, row, col);
    assert.equal(res.ok, true);
    state = res.state;
  }
  assert.equal(state.status, 'won');
  assert.equal(state.buffer.length, 5);
});

test('buffer full without match and timeout transition to lost and reject subsequent clicks', () => {
  const puzzle = {
    matrix: Array.from({ length: 5 }, () => Array(5).fill('1C')),
    sequence: ['BD', '55', 'FF'],
    solutionPath: [],
    bufferSize: 5,
  };

  let state = createBreachState(puzzle);
  for (const [row, col] of [[0, 0], [1, 0], [1, 1], [2, 1], [2, 2]]) {
    const res = selectCell(state, row, col);
    assert.equal(res.ok, true);
    state = res.state;
  }
  assert.equal(state.status, 'lost');
  assert.equal(state.reason, 'BUFFER_FULL');

  const afterLoss = selectCell(state, 3, 2);
  assert.equal(afterLoss.ok, false);
  assert.equal(afterLoss.code, 'TERMINAL');

  const fresh = createBreachState(puzzle);
  const timedOut = expireBreach(fresh);
  assert.equal(timedOut.status, 'lost');
  assert.equal(timedOut.reason, 'TIMEOUT');
  assert.equal(selectCell(timedOut, 0, 0).code, 'TERMINAL');
});

test('getMatchedPrefixLength tracks live trailing progress accurately', () => {
  const seq = ['BD', '1C', '55'];
  assert.equal(getMatchedPrefixLength([], seq), 0);
  assert.equal(getMatchedPrefixLength(['7A'], seq), 0);
  assert.equal(getMatchedPrefixLength(['7A', 'BD'], seq), 1);
  assert.equal(getMatchedPrefixLength(['7A', 'BD', '1C'], seq), 2);
  assert.equal(getMatchedPrefixLength(['7A', 'BD', '1C', 'BD'], seq), 1);
  assert.equal(getMatchedPrefixLength(['7A', 'BD', '1C', '55'], seq), 3);
});

test('parseHiddenIds and serializeHiddenIds handle corrupt JSON and invalid IDs safely', () => {
  assert.deepEqual([...parseHiddenIds(null)], []);
  assert.deepEqual([...parseHiddenIds('{corrupt')], []);
  assert.deepEqual([...parseHiddenIds('{"a":1}')], []);
  assert.deepEqual([...parseHiddenIds('[3, -1, 0, "5", 2.5, 1, 3]')], [3, 1]);
  assert.equal(serializeHiddenIds(new Set([10, 2, -5, 2, 'bad', 7])), '[2,7,10]');
});
