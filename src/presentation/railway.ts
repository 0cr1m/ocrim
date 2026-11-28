/** 铁路几何与线路时间轴展示：仅依赖领域数据，无页面或地图实现依赖。 */
import type { MWay } from '../../core/index.ts';
import type { RailwayNameTags } from '../../core/rules.ts';

export type RailTimelineItem = { name: string, dashToNext?: boolean };

/**
 * 功能：按路段单向属性与端点坐标计算单向角度（0-360，逆时针，东向为 0）。
 * 副作用：无。
 * @param {MWay | undefined} way
 * @returns {number | null}
 */
export function getWayOnewayAngle(way: MWay | undefined): number | null {
  if (!way || typeof way.oneway !== 'number' || way.oneway === 0) return null;

  const startIdx = way.oneway > 0 ? 0 : 1;
  const endIdx = way.oneway > 0 ? 1 : 0;
  const startCoord = way.endpos?.[startIdx]?.[2];
  const endCoord = way.endpos?.[endIdx]?.[2];
  if (
    !Array.isArray(startCoord) || !Array.isArray(endCoord)
    || typeof startCoord[0] !== 'number' || typeof startCoord[1] !== 'number'
    || typeof endCoord[0] !== 'number' || typeof endCoord[1] !== 'number'
  ) {
    return null;
  }

  let ang = Math.atan2(endCoord[1] - startCoord[1], endCoord[0] - startCoord[0]) * 180 / Math.PI;
  ang = Math.round(ang);
  if (ang < 0) ang += 360;
  return ang;
}

/**
 * 功能：将线路链路结构转换为时间轴组件可渲染的 item 列表。
 * 副作用：无。
 * @param {string[][] | undefined} chains
 * @returns {Array<{ name: string, dashToNext?: boolean }>}
 */
export function buildRailTimelineItems(chains: string[][] | undefined): RailTimelineItem[] {
  const chainList = chains || [];
  const items: RailTimelineItem[] = [];

  chainList.forEach((chain, chainIndex) => {
    chain.forEach((name, idx) => {
      const item: { name: string, dashToNext?: boolean } = { name };
      if (chainIndex < chainList.length - 1 && idx === chain.length - 1) {
        item.dashToNext = true;
      }
      items.push(item);
    });
  });

  return items;
}

const RAILWAY_SERVICE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  crossover: '渡线',
  siding: '侧线',
  yard: '侧线',
  spur: '专用线',
});

/**
 * 功能：生成线路在界面中使用的基础名称。
 * 输入：包含可选 name 的线路标签。
 * 输出：原名称去除首尾空白后的文本；空名称显示为“未命名”。
 * 副作用：无。
 */
export function getRailwayBaseDisplayName(tags: RailwayNameTags | undefined): string {
  return String(tags?.name || '').trim() || '未命名';
}

/**
 * 功能：读取需要在界面中补充的线路 service 中文名称。
 * 输入：包含可选 service 的线路标签。
 * 输出：crossover、siding、yard、spur 对应的中文名称；其它类型返回空字符串。
 * 副作用：无。
 */
export function getRailwayServiceDisplayLabel(tags: RailwayNameTags | undefined): string {
  const service = String(tags?.service || '').trim().toLowerCase();
  return RAILWAY_SERVICE_LABELS[service] || '';
}
