import { ColorScheme } from './base.ts';

import { getNamedRailwayName } from '../../../core/rules.ts';

import type { ColorSchemeInitContext } from './base.ts';

import type { MWay } from '../../../core/index.ts';

interface LineNeighborhood {
  names: string[];
  neighborsByName: Map<string, Set<string>>;
}

interface LineColorFamily {
  hue: number;
  saturation: number;
  lightness: number;
}

const LINE_SCHEME_PREFIX = 'named_line_';
const LINE_SCHEME_NAMED_PREVIEW_COLOR = '#2563eb';
const LINE_SCHEME_UNNAMED_COLOR = '#878787';
const LINE_SCHEME_NEARBY_CELL_SIZE = 20_000;
const LINE_SCHEME_UNIQUE_HUE_STEP = 113;
const LINE_SCHEME_HUE_TICK_COUNT = 360_000;
const LINE_SCHEME_COLOR_FAMILIES: ReadonlyArray<LineColorFamily> = Object.freeze([
  { hue: 0, saturation: 76, lightness: 56 },
  { hue: 215, saturation: 78, lightness: 54 },
  { hue: 125, saturation: 58, lightness: 45 },
  { hue: 28, saturation: 92, lightness: 54 },
  { hue: 46, saturation: 92, lightness: 48 },
  { hue: 280, saturation: 60, lightness: 52 },
  { hue: 335, saturation: 76, lightness: 54 },
  { hue: 22, saturation: 54, lightness: 43 },
  { hue: 0, saturation: 68, lightness: 44 },
  { hue: 220, saturation: 72, lightness: 44 },
  { hue: 135, saturation: 56, lightness: 37 },
  { hue: 20, saturation: 86, lightness: 46 },
  { hue: 42, saturation: 86, lightness: 43 },
  { hue: 270, saturation: 56, lightness: 43 },
  { hue: 345, saturation: 68, lightness: 44 },
  { hue: 25, saturation: 44, lightness: 35 },
  { hue: 8, saturation: 84, lightness: 63 },
  { hue: 202, saturation: 82, lightness: 53 },
  { hue: 112, saturation: 58, lightness: 52 },
  { hue: 35, saturation: 96, lightness: 58 },
]);
const LINE_SCHEME_NEIGHBOR_CELL_OFFSETS: ReadonlyArray<readonly [number, number]> = Object.freeze([
  [0, 0],
  [0, 1],
  [1, -1],
  [1, 0],
  [1, 1],
]);

/**
 * 功能：读取可按线路名分色的名称；无名线和联络渡线返回 `undefined`。
 * 副作用：无。
 */
function getColorableLineName(way: MWay | undefined): string | undefined {
  return getNamedRailwayName(way?.tags);
}

/**
 * 功能：生成供邻近图着色选择的常用高对比颜色家族。
 * 说明：色板人工选取红、蓝、绿、橙、黄、紫、粉、棕及深浅变体，避免生成陌生的中间色相。
 * 副作用：无。
 */
function createLineColorFamilies(): LineColorFamily[] {
  return LINE_SCHEME_COLOR_FAMILIES.map((family) => ({ ...family }));
}

/**
 * 功能：把两个地理网格中的线路名两两连接，形成无向邻近图。
 * 副作用：会就地更新 `neighborsByName` 中的集合。
 */
function connectNearbyLineGroups(
  neighborsByName: Map<string, Set<string>>,
  leftNames: Set<string>,
  rightNames: Set<string>,
): void {
  for (const leftName of leftNames) {
    for (const rightName of rightNames) {
      if (leftName === rightName) continue;
      neighborsByName.get(leftName)?.add(rightName);
      neighborsByName.get(rightName)?.add(leftName);
    }
  }
}

/**
 * 功能：从线路几何构建具名线路清单与空间邻近图。
 * 说明：同一个 20km 网格或相邻网格出现过的线路视为附近线路。
 * 副作用：无。
 */
function buildLineNeighborhood(context: ColorSchemeInitContext = {}): LineNeighborhood {
  const names = new Set<string>();
  const namesByCell = new Map<string, Set<string>>();
  const ways = context.waysMap?.values() || context.data?.ways || [];
  for (const way of ways) {
    const name = getColorableLineName(way);
    if (name === undefined) continue;
    names.add(name);

    for (const segment of way.ways || []) {
      for (const node of segment.nodes || []) {
        if (!Array.isArray(node) || node.length < 2) continue;
        const x = Number(node[0]);
        const y = Number(node[1]);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        const cellX = Math.floor(x / LINE_SCHEME_NEARBY_CELL_SIZE);
        const cellY = Math.floor(y / LINE_SCHEME_NEARBY_CELL_SIZE);
        const cellKey = `${cellX}:${cellY}`;
        if (!namesByCell.has(cellKey)) namesByCell.set(cellKey, new Set());
        namesByCell.get(cellKey)?.add(name);
      }
    }
  }

  const sortedNames = [...names].sort((left, right) => left.localeCompare(right, 'zh-Hans-CN'));
  const neighborsByName = new Map(sortedNames.map((name) => [name, new Set<string>()]));
  for (const [cellKey, cellNames] of namesByCell.entries()) {
    const [cellXText = '', cellYText = ''] = cellKey.split(':');
    const cellX = Number(cellXText);
    const cellY = Number(cellYText);
    for (const [offsetX, offsetY] of LINE_SCHEME_NEIGHBOR_CELL_OFFSETS) {
      const nearbyNames = namesByCell.get(`${cellX + offsetX}:${cellY + offsetY}`);
      if (nearbyNames) connectNearbyLineGroups(neighborsByName, cellNames, nearbyNames);
    }
  }

  return { names: sortedNames, neighborsByName };
}

/**
 * 功能：计算两个颜色家族的加权 HSL 距离，色相差异权重最高。
 * 副作用：无。
 */
function getLineColorFamilyDistance(left: LineColorFamily, right: LineColorFamily): number {
  const rawHueDistance = Math.abs(left.hue - right.hue);
  const hueDistance = Math.min(rawHueDistance, 360 - rawHueDistance) / 180;
  const saturationDistance = Math.abs(left.saturation - right.saturation) / 100;
  const lightnessDistance = Math.abs(left.lightness - right.lightness) / 100;
  return hueDistance * 3 + saturationDistance * 0.25 + lightnessDistance * 0.8;
}

/**
 * 功能：使用确定性贪心图着色，为每条线路选择与已着色邻线差异最大的颜色家族。
 * 副作用：无。
 */
function assignLineColorFamilies(
  neighborhood: LineNeighborhood,
  families: LineColorFamily[],
): Map<string, number> {
  const familyByName = new Map<string, number>();
  const familyUsage = new Uint32Array(families.length);
  const coloringOrder = [...neighborhood.names].sort((left, right) => {
    const degreeDifference = (neighborhood.neighborsByName.get(right)?.size || 0)
      - (neighborhood.neighborsByName.get(left)?.size || 0);
    return degreeDifference || left.localeCompare(right, 'zh-Hans-CN');
  });

  for (const name of coloringOrder) {
    const assignedNeighborFamilies = [...(neighborhood.neighborsByName.get(name) || [])]
      .map((neighborName) => familyByName.get(neighborName))
      .filter((familyIndex): familyIndex is number => familyIndex !== undefined);
    let bestFamilyIndex = 0;
    let bestDistance = -1;
    let bestUsage = Number.POSITIVE_INFINITY;

    families.forEach((family, familyIndex) => {
      const distance = assignedNeighborFamilies.length === 0
        ? 0
        : Math.min(...assignedNeighborFamilies.map((neighborFamilyIndex) => (
          getLineColorFamilyDistance(family, families[neighborFamilyIndex]!)
        )));
      const usage = familyUsage[familyIndex] || 0;
      if (distance > bestDistance || (distance === bestDistance && usage < bestUsage)) {
        bestFamilyIndex = familyIndex;
        bestDistance = distance;
        bestUsage = usage;
      }
    });

    familyByName.set(name, bestFamilyIndex);
    familyUsage[bestFamilyIndex] = (familyUsage[bestFamilyIndex] || 0) + 1;
  }
  return familyByName;
}

/**
 * 功能：在颜色家族基色附近生成全局唯一的线路色。
 * 说明：同家族只作小幅色相偏移，不破坏邻近图着色得到的视觉差异。
 * 副作用：会把返回的颜色写入 `usedColors`。
 */
function createUniqueLineColor(
  family: LineColorFamily,
  familyVariant: number,
  usedColors: Set<string>,
): string {
  const variantDistance = Math.ceil(familyVariant / 2);
  const variantDirection = familyVariant % 2 === 0 ? -1 : 1;
  let hueTick = Math.round(family.hue * 1000)
    + variantDistance * variantDirection * LINE_SCHEME_UNIQUE_HUE_STEP;
  hueTick = ((hueTick % LINE_SCHEME_HUE_TICK_COUNT) + LINE_SCHEME_HUE_TICK_COUNT)
    % LINE_SCHEME_HUE_TICK_COUNT;
  let color: string;
  do {
    color = `hsl(${(hueTick / 1000).toFixed(3)} ${family.saturation}% ${family.lightness}%)`;
    hueTick = (hueTick + 1) % LINE_SCHEME_HUE_TICK_COUNT;
  } while (usedColors.has(color));
  usedColors.add(color);
  return color;
}

/**
 * 功能：创建“按线路区分”配色方案，同名路段同色、不同具名线路异色。
 * 边界：无名线和联络渡线使用中性灰；未初始化时具名线路使用图例预览色。
 * 副作用：`init` 会填充该方案实例的线路名索引和颜色表。
 */
export function createLineColorScheme(): ColorScheme {
  const lineTypeByName = new Map<string, string>();
  const colorMap: Record<string, string> = {
    named: LINE_SCHEME_NAMED_PREVIEW_COLOR,
    unnamed: LINE_SCHEME_UNNAMED_COLOR,
  };
  const zIndexMap: Record<string, number> = {
    named: 2,
    unnamed: 1,
  };

  return new ColorScheme({
    colorMap,
    zIndexMap,
    legendMap: {
      named: '具名线路（每条颜色不同）',
      unnamed: '无名线/联络渡线',
    },
    stationDisplayField: 'display_all',
    getLineType: (way: MWay | undefined): string => {
      const name = getColorableLineName(way);
      if (name === undefined) return 'unnamed';
      return lineTypeByName.get(name) || 'named';
    },
    init: (context: ColorSchemeInitContext = {}): void => {
      lineTypeByName.clear();
      Object.keys(colorMap).forEach((key) => {
        if (key.startsWith(LINE_SCHEME_PREFIX)) delete colorMap[key];
      });
      Object.keys(zIndexMap).forEach((key) => {
        if (key.startsWith(LINE_SCHEME_PREFIX)) delete zIndexMap[key];
      });

      const neighborhood = buildLineNeighborhood(context);
      const colorFamilies = createLineColorFamilies();
      const familyByName = assignLineColorFamilies(neighborhood, colorFamilies);
      const familyVariantCounts = new Uint32Array(colorFamilies.length);
      const usedColors = new Set<string>();

      neighborhood.names.forEach((name, index) => {
        const lineType = `${LINE_SCHEME_PREFIX}${index}`;
        const familyIndex = familyByName.get(name) || 0;
        const familyVariant = familyVariantCounts[familyIndex] || 0;
        lineTypeByName.set(name, lineType);
        colorMap[lineType] = createUniqueLineColor(
          colorFamilies[familyIndex]!,
          familyVariant,
          usedColors,
        );
        familyVariantCounts[familyIndex] = familyVariant + 1;
        zIndexMap[lineType] = 2;
      });
    },
  });
}
