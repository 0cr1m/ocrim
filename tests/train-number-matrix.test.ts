/** 1–10000 车次编号点阵构建与坐标映射测试。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { TrainRecord } from '../core/index.ts';
import {
  buildTrainNumberMatrix,
  formatMatrixNumberLabel,
  getMatrixCellRect,
  MATRIX_BLOCK_HEIGHT,
  MATRIX_BLOCK_STRIDE,
  MATRIX_LOGICAL_HEIGHT,
  MATRIX_LOGICAL_WIDTH,
  numberToMatrixPosition,
  resolveMatrixNumberFromCanvasPoint,
  TRAIN_MATRIX_MAX_NUMBER,
} from '../src/features/search/trainNumberMatrix.ts';

function makeTrain(overrides: Partial<TrainRecord> & Pick<TrainRecord, 'id' | 'name' | 'network'>): TrainRecord {
  return {
    highSpeed: 1,
    stops: [
      { stationId: 'CR:A', station: '甲站', arrive: 480, leave: 480 },
      { stationId: 'CR:B', station: '乙站', arrive: 540, leave: 540 },
    ],
    route: { paths: [[[0, 2], [0, 0], [1, 2]]], dists: [100] },
    ...overrides,
  };
}

test('numberToMatrixPosition and canvas point mapping cover 1–10000 across 10 thousand-blocks', () => {
  assert.deepEqual(numberToMatrixPosition(1), { row: 0, col: 0, block: 0, rowInBlock: 0 });
  assert.deepEqual(numberToMatrixPosition(100), { row: 0, col: 99, block: 0, rowInBlock: 0 });
  assert.deepEqual(numberToMatrixPosition(1001), { row: 10, col: 0, block: 1, rowInBlock: 0 });
  assert.deepEqual(numberToMatrixPosition(7532), { row: 75, col: 31, block: 7, rowInBlock: 5 });
  assert.deepEqual(numberToMatrixPosition(10000), { row: 99, col: 99, block: 9, rowInBlock: 9 });

  for (const number of [1, 2, 100, 101, 1000, 1001, 2290, 7532, 9999, 10000]) {
    const rect = getMatrixCellRect(number);
    const resolved = resolveMatrixNumberFromCanvasPoint(
      rect.x + rect.size / 2,
      rect.y + rect.size / 2,
      MATRIX_LOGICAL_WIDTH,
      MATRIX_LOGICAL_HEIGHT,
    );
    assert.equal(resolved, number, `number ${number} should round-trip through canvas coordinates`);
  }

  // 千位块之间的 5px 缝隙应返回 null，避免误命中相邻千位段
  const gapY = MATRIX_BLOCK_HEIGHT + 2.5;
  assert.equal(resolveMatrixNumberFromCanvasPoint(10, gapY, MATRIX_LOGICAL_WIDTH, MATRIX_LOGICAL_HEIGHT), null);
  assert.equal(resolveMatrixNumberFromCanvasPoint(10, MATRIX_BLOCK_STRIDE + 1, MATRIX_LOGICAL_WIDTH, MATRIX_LOGICAL_HEIGHT), 1004);
  assert.equal(resolveMatrixNumberFromCanvasPoint(-1, 5, MATRIX_LOGICAL_WIDTH, MATRIX_LOGICAL_HEIGHT), null);
  assert.equal(resolveMatrixNumberFromCanvasPoint(5, 5, 0, 100), null);
});

test('buildTrainNumberMatrix lights multi-number CR trains, distinguishes prefixes/networks and prefers routed slots', () => {
  const trains: TrainRecord[] = [
    makeTrain({ id: 'CR:G1', name: 'G1', network: 'CR', prefix: 'G' }),
    makeTrain({
      id: 'CR:G101',
      name: 'G101',
      numberFull: ['G101', 'G104'],
      network: 'CR',
      prefix: 'G',
    }),
    makeTrain({
      id: 'CR:G1#unrouted',
      name: 'G1',
      network: 'CR',
      prefix: 'G',
      route: null,
    }),
    makeTrain({ id: 'CR:D1', name: 'D1', network: 'CR', prefix: 'D' }),
    makeTrain({ id: 'CR:8325', name: '8325', network: 'CR', prefix: 'O', highSpeed: 0 }),
    makeTrain({ id: 'TR:1004', name: '1004', network: 'TR', level: 'TC', highSpeed: 0 }),
    makeTrain({ id: 'TR:2012', name: '2012', network: 'TR', level: 'LT', highSpeed: 0 }),
    makeTrain({ id: 'THSR:0108', name: '0108', network: 'THSR', highSpeed: 1 }),
  ];

  const gMatrix = buildTrainNumberMatrix(trains, { network: 'CR', prefix: 'G', label: 'G' });
  assert.equal(gMatrix.slots.length, TRAIN_MATRIX_MAX_NUMBER);
  assert.equal(gMatrix.occupiedCount, 3);
  assert.equal(gMatrix.trainCount, 3);
  assert.equal(gMatrix.minNumber, 1);
  assert.equal(gMatrix.maxNumber, 104);
  assert.equal(gMatrix.slots[0]?.trainId, 'CR:G1');
  assert.equal(gMatrix.slots[0]?.routed, true);
  assert.equal(gMatrix.slots[0]?.extraCount, 1);
  assert.equal(gMatrix.slots[100]?.trainId, 'CR:G101');
  assert.equal(gMatrix.slots[100]?.trainName, 'G101/G104');
  assert.equal(gMatrix.slots[103]?.trainId, 'CR:G101');
  assert.equal(gMatrix.slots[1], null);

  const otherMatrix = buildTrainNumberMatrix(trains, { network: 'CR', prefix: 'O', label: '其它' });
  assert.equal(otherMatrix.occupiedCount, 1);
  assert.equal(otherMatrix.slots[8324]?.trainId, 'CR:8325');

  const trAll = buildTrainNumberMatrix(trains, { network: 'TR', label: 'TR' });
  assert.equal(trAll.occupiedCount, 2);
  assert.equal(trAll.slots[1003]?.trainId, 'TR:1004');
  assert.equal(trAll.slots[2011]?.trainId, 'TR:2012');

  const trLevel = buildTrainNumberMatrix(trains, { network: 'TR', level: 'TC', label: 'TR · 自强' });
  assert.equal(trLevel.occupiedCount, 1);
  assert.equal(trLevel.slots[1003]?.trainId, 'TR:1004');
  assert.equal(trLevel.slots[2011], null);

  const thsr = buildTrainNumberMatrix(trains, { network: 'THSR', label: 'THSR' });
  assert.equal(thsr.occupiedCount, 1);
  assert.equal(thsr.slots[107]?.trainId, 'THSR:0108');

  assert.equal(formatMatrixNumberLabel({ network: 'CR', prefix: 'G', label: 'G' }, 42), 'G42');
  assert.equal(formatMatrixNumberLabel({ network: 'CR', prefix: 'O', label: '其它' }, 8325), '8325');
  assert.equal(formatMatrixNumberLabel({ network: 'THSR', label: 'THSR' }, 108), '0108');
  assert.equal(formatMatrixNumberLabel({ network: 'TR', label: 'TR' }, 1004), '1004');
});
