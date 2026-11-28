import { readJSON } from './json-io.ts';

interface AreaJsonData {
  elements: unknown[];
  platformDataVersion?: number;
}

/**
 * 函数：isRecord
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is Record<string, unknown>
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 函数：isAreaJsonData
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is AreaJsonData
 */
function isAreaJsonData(value: unknown): value is AreaJsonData {
  return isRecord(value) && Array.isArray(value.elements);
}

/**
 * 函数：parseAreaJsonData
 * 输入：
 * - payload: string
 * - label: string
 * 输出：
 * - 返回值: AreaJsonData
 */
export function parseAreaJsonData(payload: string, label: string): AreaJsonData {
  const data: unknown = JSON.parse(payload);
  if (!isAreaJsonData(data)) {
    throw new Error(`${label} must contain an elements array.`);
  }
  return data;
}

/**
 * 函数：readAreaJsonData
 * 输入：
 * - filePath: string
 * 输出：
 * - 返回值: AreaJsonData
 */
export function readAreaJsonData(filePath: string): AreaJsonData {
  const data = readJSON(filePath);
  if (!isAreaJsonData(data)) {
    throw new Error(`${filePath} must contain an elements array.`);
  }
  return data;
}
