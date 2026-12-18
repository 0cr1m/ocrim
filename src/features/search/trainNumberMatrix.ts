/** 车次编号 1–10000（100×100，按千位分 10 块）点阵数据与坐标映射。 */
import type { TrainRecord } from '../../../core/index.ts';
import { getTrainDisplayName } from '../../../core/rules.ts';

export const TRAIN_MATRIX_ROWS = 100;
export const TRAIN_MATRIX_COLS = 100;
export const TRAIN_MATRIX_BLOCKS = 10;
export const TRAIN_MATRIX_BLOCK_ROWS = 10;
export const TRAIN_MATRIX_MIN_NUMBER = 1;
export const TRAIN_MATRIX_MAX_NUMBER = TRAIN_MATRIX_ROWS * TRAIN_MATRIX_COLS;

export const MATRIX_CELL_SIZE = 2;
export const MATRIX_CELL_GAP = 1;
export const MATRIX_PITCH = MATRIX_CELL_SIZE + MATRIX_CELL_GAP;
export const MATRIX_BLOCK_GAP = 5;
export const MATRIX_BLOCK_HEIGHT = TRAIN_MATRIX_BLOCK_ROWS * MATRIX_PITCH - MATRIX_CELL_GAP;
export const MATRIX_BLOCK_STRIDE = MATRIX_BLOCK_HEIGHT + MATRIX_BLOCK_GAP;
export const MATRIX_LOGICAL_WIDTH = TRAIN_MATRIX_COLS * MATRIX_PITCH - MATRIX_CELL_GAP;
export const MATRIX_LOGICAL_HEIGHT = (
  TRAIN_MATRIX_BLOCKS * MATRIX_BLOCK_HEIGHT + (TRAIN_MATRIX_BLOCKS - 1) * MATRIX_BLOCK_GAP
);

export interface TrainNumberMatrixTarget {
  network: string;
  /** 前缀筛选，如 'G' / 'D' / 'O'；为空表示按网络或 level 统计全部数字编号。 */
  prefix?: string | null;
  /** 等级筛选，如 TR 的 'TC' / 'LT'；与 prefix 互斥。 */
  level?: string | null;
  /** 点阵标题文案。 */
  label: string;
}

export interface TrainNumberMatrixSlot {
  number: number;
  code: string;
  trainId: string;
  trainName: string;
  fromStation: string;
  toStation: string;
  routed: boolean;
  extraCount: number;
}

export interface TrainNumberMatrixData {
  target: TrainNumberMatrixTarget;
  slots: Array<TrainNumberMatrixSlot | null>;
  occupiedCount: number;
  trainCount: number;
  minNumber: number | null;
  maxNumber: number | null;
}

const TRAIN_CODE_PATTERN = /^([A-Z]*)(\d+)$/;

function extractTrainCodes(train: TrainRecord): readonly string[] {
  if (train.numberFull?.length) {
    return train.numberFull;
  }
  return train.name.split('/');
}

/**
 * 功能：将编号（1–10000）转换为 100×100 点阵中的行列及所属千位块。
 * 副作用：无。
 */
export function numberToMatrixPosition(number: number): {
  row: number;
  col: number;
  block: number;
  rowInBlock: number;
} {
  const index = number - TRAIN_MATRIX_MIN_NUMBER;
  const row = Math.floor(index / TRAIN_MATRIX_COLS);
  const col = index % TRAIN_MATRIX_COLS;
  return {
    row,
    col,
    block: Math.floor(row / TRAIN_MATRIX_BLOCK_ROWS),
    rowInBlock: row % TRAIN_MATRIX_BLOCK_ROWS,
  };
}

/**
 * 功能：返回指定编号在逻辑画布坐标系中的矩形位置。
 * 副作用：无。
 */
export function getMatrixCellRect(number: number): { x: number; y: number; size: number } {
  const { col, block, rowInBlock } = numberToMatrixPosition(number);
  return {
    x: col * MATRIX_PITCH,
    y: block * MATRIX_BLOCK_STRIDE + rowInBlock * MATRIX_PITCH,
    size: MATRIX_CELL_SIZE,
  };
}

/**
 * 功能：将画布 CSS 像素坐标映射回编号（1–10000）；落在块间缝隙或画布外时返回 null。
 * 副作用：无。
 */
export function resolveMatrixNumberFromCanvasPoint(
  x: number,
  y: number,
  cssWidth: number,
  cssHeight: number,
): number | null {
  if (cssWidth <= 0 || cssHeight <= 0) return null;
  if (x < 0 || x > cssWidth || y < 0 || y > cssHeight) return null;
  const logicalX = (x / cssWidth) * MATRIX_LOGICAL_WIDTH;
  const logicalY = (y / cssHeight) * MATRIX_LOGICAL_HEIGHT;
  const block = Math.min(TRAIN_MATRIX_BLOCKS - 1, Math.max(0, Math.floor(logicalY / MATRIX_BLOCK_STRIDE)));
  const yInBlock = logicalY - block * MATRIX_BLOCK_STRIDE;
  if (yInBlock > MATRIX_BLOCK_HEIGHT) return null;
  const rowInBlock = Math.min(TRAIN_MATRIX_BLOCK_ROWS - 1, Math.max(0, Math.floor(yInBlock / MATRIX_PITCH)));
  const col = Math.min(TRAIN_MATRIX_COLS - 1, Math.max(0, Math.floor(logicalX / MATRIX_PITCH)));
  const row = block * TRAIN_MATRIX_BLOCK_ROWS + rowInBlock;
  return row * TRAIN_MATRIX_COLS + col + TRAIN_MATRIX_MIN_NUMBER;
}

/**
 * 功能：按目标前缀/网络格式化空位编号文本（如 G1024、0108、8325）。
 * 副作用：无。
 */
export function formatMatrixNumberLabel(target: TrainNumberMatrixTarget, number: number): string {
  if (target.prefix && target.prefix !== 'O') {
    return `${target.prefix}${number}`;
  }
  if (target.network === 'THSR') {
    return String(number).padStart(4, '0');
  }
  return String(number);
}

/**
 * 功能：从当前已加载的车次集合构建 1–10000 编号占用点阵。
 * 输入：车次迭代器与目标网络/前缀/等级；输出 10000 长度槽位数组与计数摘要。
 * 副作用：无。
 */
export function buildTrainNumberMatrix(
  trains: Iterable<TrainRecord>,
  target: TrainNumberMatrixTarget,
): TrainNumberMatrixData {
  const slots: Array<TrainNumberMatrixSlot | null> = new Array(TRAIN_MATRIX_MAX_NUMBER).fill(null);
  let occupiedCount = 0;
  let trainCount = 0;
  let minNumber: number | null = null;
  let maxNumber: number | null = null;

  for (const train of trains) {
    if (train.network !== target.network) continue;
    if (target.level && train.level !== target.level) continue;

    const trainName = getTrainDisplayName(train.name, train.numberFull);
    const fromStation = train.stops[0]?.station ?? '';
    const toStation = train.stops[train.stops.length - 1]?.station ?? '';
    const routed = Boolean(train.route && train.stops.length >= 2);
    let matchedTrain = false;

    for (const rawCode of extractTrainCodes(train)) {
      const code = rawCode.trim().toUpperCase();
      const match = TRAIN_CODE_PATTERN.exec(code);
      if (!match) continue;
      const letterPrefix = match[1] || 'O';
      if (target.prefix && letterPrefix !== target.prefix) continue;

      const number = Number(match[2]);
      if (!Number.isInteger(number) || number < TRAIN_MATRIX_MIN_NUMBER || number > TRAIN_MATRIX_MAX_NUMBER) {
        continue;
      }

      matchedTrain = true;
      const slotIndex = number - TRAIN_MATRIX_MIN_NUMBER;
      const existing = slots[slotIndex];
      if (!existing) {
        slots[slotIndex] = {
          number,
          code,
          trainId: train.id,
          trainName,
          fromStation,
          toStation,
          routed,
          extraCount: 0,
        };
        occupiedCount += 1;
        if (minNumber === null || number < minNumber) minNumber = number;
        if (maxNumber === null || number > maxNumber) maxNumber = number;
      } else if (existing.trainId !== train.id) {
        const shouldReplace = (!existing.routed && routed)
          || (existing.routed === routed && train.id < existing.trainId);
        if (shouldReplace) {
          slots[slotIndex] = {
            number,
            code,
            trainId: train.id,
            trainName,
            fromStation,
            toStation,
            routed,
            extraCount: existing.extraCount + 1,
          };
        } else {
          existing.extraCount += 1;
        }
      }
    }

    if (matchedTrain) {
      trainCount += 1;
    }
  }

  return {
    target,
    slots,
    occupiedCount,
    trainCount,
    minNumber,
    maxNumber,
  };
}
