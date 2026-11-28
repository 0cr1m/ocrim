/** 从 RailGo 补齐完整车次号，不改变主车次名、身份和时刻表。 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

/** numberFull 为 JSON 字符串数组；无效补充忽略，主号始终可搜索。 */
export function parseRailgoTrainNumbers(value: unknown, primary: string): string[] | undefined {
  if (typeof value !== 'string') return;
  let numbers: unknown;
  try { numbers = JSON.parse(value); } catch { return; }
  if (!Array.isArray(numbers) || numbers.length === 0
    || !numbers.every((number): number is string => typeof number === 'string' && Boolean(number.trim()))) return;
  return [...new Set([...numbers.map((number) => number.trim()), ...primary.split('/').map((number) => number.trim())].filter(Boolean))];
}

/** 为已有寻路产物补号；只按 railgoCode 匹配，数据库缺失时原样保留。 */
export function withRailgoTrainNumbers<T extends Record<string, unknown>>(schedule: T, database: string): T {
  if (!fs.existsSync(database)) return schedule;
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    const query = db.prepare('SELECT numberFull FROM trains WHERE code = ?');
    const entries = Object.entries(schedule).map(([id, value]) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return [id, value];
      const train = value as Record<string, unknown>;
      if (train.network !== 'CR' || typeof train.railgoCode !== 'string' || typeof train.name !== 'string') return [id, value];
      const row = query.get(train.railgoCode);
      const numberFull = parseRailgoTrainNumbers(row?.numberFull, train.name);
      return [id, numberFull ? { ...train, numberFull } : value];
    });
    return Object.fromEntries(entries) as T;
  } finally { db.close(); }
}
