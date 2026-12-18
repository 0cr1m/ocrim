/** 车次筛选布局与展示文字；固定配置只读，表单状态按次创建。 */
import type { TrainFilterMap } from '../../core/index.ts';

import type { ClassifiedTrainLike } from '../../core/rules.ts';

const CURRENT_CR_HIGHSPEED_PREFIXES = ['X', 'G', 'T', 'K', 'C', 'S'] as const;
const CURRENT_CR_CONVENTIONAL_PREFIXES = ['D', 'Z', 'N', 'V', 'Y'] as const;
const LEGACY_1125_CR_PREFIXES = ['G', 'D', 'C', 'S', 'Z', 'N', 'V', 'Y'] as const;
const LEGACY_1125_CR_EXTRA_PREFIXES = ['T', 'K', 'O'] as const;
const LEGACY_PRE_1125_CR_PREFIXES = ['G', 'D', 'C', 'S', 'Z', 'T', 'K', 'Y'] as const;
const LEGACY_PRE_1125_CR_EXTRA_PREFIXES = ['N', 'V', 'O'] as const;
const UNPREFIXED_CR_PREFIX = 'O' as const;

export const CR_INTERMEDIATE_PREFIX_EFFECTIVE_DATE = '2026-11-25';
export const CR_THREE_LEVEL_EFFECTIVE_DATE = '2026-12-28';

export type CrFilterEra = 'legacy-pre-1125' | 'legacy-1125' | 'current';

/**
 * 功能：根据当前开行日期解析 CR 筛选方案分代；缺省日期按最新 12-28 方案处理。
 * 副作用：无。
 */
export function resolveCrFilterEra(activeDate?: string | null): CrFilterEra {
  if (!activeDate) return 'current';
  const trimmed = activeDate.trim();
  const normalized = /^\d{8}$/.test(trimmed)
    ? `${trimmed.slice(0, 4)}-${trimmed.slice(4, 6)}-${trimmed.slice(6, 8)}`
    : trimmed;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) return 'current';
  if (normalized < CR_INTERMEDIATE_PREFIX_EFFECTIVE_DATE) return 'legacy-pre-1125';
  if (normalized < CR_THREE_LEVEL_EFFECTIVE_DATE) return 'legacy-1125';
  return 'current';
}

/** 功能：判断指定日期是否应使用 12-28 之前的原版二级分类方案。副作用：无。 */
export function isLegacyCrFilterDate(activeDate?: string | null): boolean {
  return resolveCrFilterEra(activeDate) !== 'current';
}

export const TRAIN_SERVICE_FILTER_OPTIONS = [
  { key: 'CR', label: 'CR', dimensions: ['network'] },
  { key: 'TR', label: 'TR', dimensions: ['network'] },
  { key: 'THSR', label: 'THSR', dimensions: ['network', 'service'] },
  ...CURRENT_CR_HIGHSPEED_PREFIXES.map(key => ({ key, label: key, dimensions: ['service'] } as const)),
  ...CURRENT_CR_CONVENTIONAL_PREFIXES.map(key => ({ key, label: key, dimensions: ['service'] } as const)),
  { key: UNPREFIXED_CR_PREFIX, label: '-', dimensions: ['service'] },
  { key: 'DC', label: '高速', dimensions: ['service'] },
  { key: 'DJ', label: '动集', dimensions: ['service'] },
  { key: 'PS', label: '普速', dimensions: ['service'] },
  { key: 'ZQ', label: '自強', dimensions: ['service'] },
  { key: 'LG', label: '莒光', dimensions: ['service'] },
  { key: 'QJK', label: '區間快', dimensions: ['service'] },
  { key: 'QJ', label: '區間', dimensions: ['service'] },
] as const;
export const TRAIN_SERVICE_FILTER_GROUPS = [
  {
    networkKey: 'CR',
    rows: [
      { groupKey: 'DC', variant: 'circle', keys: CURRENT_CR_HIGHSPEED_PREFIXES },
      { groupKey: 'PS', variant: 'circle', keys: CURRENT_CR_CONVENTIONAL_PREFIXES },
    ],
  },
  {
    networkKey: 'TR',
    rows: [
      { variant: 'pill', keys: ['ZQ', 'LG', 'QJK', 'QJ'] },
    ],
  },
  {
    networkKey: 'THSR',
    rows: [],
  },
] as const;

const LEGACY_SERVICE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  DJ: '动集',
});

const CR_TIER_ALL_CHILDREN: Readonly<Record<string, readonly string[]>> = Object.freeze({
  DC: CURRENT_CR_HIGHSPEED_PREFIXES,
  PS: Object.freeze([...CURRENT_CR_CONVENTIONAL_PREFIXES, UNPREFIXED_CR_PREFIX]),
});

export interface TrainServiceFilterRow {
  readonly groupKey?: string;
  readonly variant: 'circle' | 'pill';
  readonly keys: readonly string[];
}

export interface TrainServiceFilterGroup {
  readonly networkKey: string;
  readonly rows: readonly TrainServiceFilterRow[];
}

for (const option of TRAIN_SERVICE_FILTER_OPTIONS) {
  Object.freeze(option.dimensions);
  Object.freeze(option);
}
Object.freeze(TRAIN_SERVICE_FILTER_OPTIONS);
for (const group of TRAIN_SERVICE_FILTER_GROUPS) {
  for (const row of group.rows) {
    Object.freeze(row.keys);
    Object.freeze(row);
  }
  Object.freeze(group.rows);
  Object.freeze(group);
}
Object.freeze(TRAIN_SERVICE_FILTER_GROUPS);

/**
 * 功能：按当前开行日期和已加载车次构建筛选按钮分组。
 * - `>= 2026-12-28`（及缺省日期）：CR 采用三级（CR -> 高速/普速 -> 前缀）；
 * - `< 2026-12-28`：沿用原版二级（CR -> 前缀行 + 动车/动集/普速行）。
 * 副作用：无。
 */
export function getTrainServiceFilterGroups(
  trains?: Iterable<ClassifiedTrainLike>,
  activeDate?: string | null,
): readonly TrainServiceFilterGroup[] {
  const era = resolveCrFilterEra(activeDate);
  const [cr, ...otherNetworks] = TRAIN_SERVICE_FILTER_GROUPS;

  if (era !== 'current') {
    const mainPrefixes = era === 'legacy-pre-1125' ? LEGACY_PRE_1125_CR_PREFIXES : LEGACY_1125_CR_PREFIXES;
    const extraCandidates = era === 'legacy-pre-1125' ? LEGACY_PRE_1125_CR_EXTRA_PREFIXES : LEGACY_1125_CR_EXTRA_PREFIXES;
    const presentPrefixes = new Set<string>();
    if (trains) {
      for (const train of trains) {
        if (train.network === 'CR' && train.prefix) presentPrefixes.add(train.prefix);
      }
    }
    const extraKeys = extraCandidates.filter((key) => presentPrefixes.has(key));
    const crRows: TrainServiceFilterRow[] = [
      { variant: 'circle', keys: mainPrefixes },
      ...(extraKeys.length > 0 ? [{ variant: 'circle' as const, keys: extraKeys }] : []),
      { variant: 'pill', keys: ['DC', 'DJ', 'PS'] },
    ];
    return [
      { networkKey: cr.networkKey, rows: crRows },
      ...otherNetworks,
    ];
  }

  if (!trains) return TRAIN_SERVICE_FILTER_GROUPS;

  let hasUnprefixedCrTrain = false;
  for (const train of trains) {
    if (train.network === 'CR' && train.prefix === UNPREFIXED_CR_PREFIX) {
      hasUnprefixedCrTrain = true;
      break;
    }
  }
  if (!hasUnprefixedCrTrain) return TRAIN_SERVICE_FILTER_GROUPS;

  const [highSpeedRow, conventionalRow] = cr.rows;
  return [
    {
      ...cr,
      rows: [
        highSpeedRow,
        { ...conventionalRow, keys: [...conventionalRow.keys, UNPREFIXED_CR_PREFIX] },
      ],
    },
    ...otherNetworks,
  ];
}

/**
 * 功能：在跨过 2026-12-28 规则分界切日后，将筛选字典协调为与新分代一致的状态。
 * 副作用：原地调整 filterMap 中必要的联动键，不清空用户仍然有效的勾选。
 */
export function reconcileTrainServiceFilterForEra(
  filterMap: Record<string, { active?: boolean }>,
  activeDate?: string | null,
  groups?: readonly TrainServiceFilterGroup[],
): void {
  const era = resolveCrFilterEra(activeDate);
  if (era !== 'current') {
    // 切回 12-28 之前的二级方案时，确保动集键默认跟随当前已激活的高速/普速状态而非残留旧值
    if (filterMap.DJ && filterMap.DC && filterMap.PS) {
      if (filterMap.DC.active === true || filterMap.PS.active === true) {
        filterMap.DJ.active = true;
      }
    }
    return;
  }

  const resolvedGroups: readonly TrainServiceFilterGroup[] = groups ?? TRAIN_SERVICE_FILTER_GROUPS;
  const crGroup = resolvedGroups.find((group) => group.networkKey === 'CR');
  if (!crGroup) return;

  for (const row of crGroup.rows) {
    if (!row.groupKey || !filterMap[row.groupKey]) continue;
    const allChildren = CR_TIER_ALL_CHILDREN[row.groupKey] ?? row.keys;
    if (filterMap[row.groupKey]!.active !== true) {
      for (const childKey of allChildren) {
        if (filterMap[childKey]) filterMap[childKey]!.active = false;
      }
    } else {
      const hasActiveVisible = row.keys.some((childKey) => filterMap[childKey]?.active === true);
      if (!hasActiveVisible) {
        filterMap[row.groupKey]!.active = false;
        for (const childKey of allChildren) {
          if (filterMap[childKey]) filterMap[childKey]!.active = false;
        }
      }
    }
  }

  if (filterMap.CR) {
    filterMap.CR.active = crGroup.rows.some((row) => (
      row.groupKey ? filterMap[row.groupKey]?.active === true : false
    ));
  }
}

/**
 * 功能：按当前分组层次切换筛选项。
 * 规则：
 * - 三级分层组（带 groupKey，如 12-28 后的 CR）：父子联动（点亮/点灭上级同步下级，下级反推上级）；
 * - 原版二级正交组（无 groupKey 且含多行，如 12-28 前的 CR）：各维度按钮独立切换；
 * - 单行二级组（如 TR）：网络与子类型联动。
 * 副作用：原地更新 filterMap 中相关键的 active 状态。
 */
export function toggleTrainServiceFilterKey(
  filterMap: Record<string, { active?: boolean }>,
  key: string,
  groups: readonly TrainServiceFilterGroup[] = TRAIN_SERVICE_FILTER_GROUPS,
): void {
  const target = filterMap[key];
  if (!target) return;
  const nextActive = !target.active;

  const setActive = (itemKey: string, active: boolean): void => {
    if (filterMap[itemKey]) filterMap[itemKey].active = active;
  };

  for (const group of groups) {
    const hasTieredRows = group.rows.some((row) => Boolean(row.groupKey));
    const isLegacyMultiRowGroup = !hasTieredRows && group.rows.length > 1;

    if (group.networkKey === key) {
      setActive(group.networkKey, nextActive);
      if (isLegacyMultiRowGroup) return;
      for (const row of group.rows) {
        if (row.groupKey) {
          setActive(row.groupKey, nextActive);
          for (const childKey of CR_TIER_ALL_CHILDREN[row.groupKey] ?? row.keys) {
            setActive(childKey, nextActive);
          }
        } else {
          for (const childKey of row.keys) {
            setActive(childKey, nextActive);
          }
        }
      }
      return;
    }

    const matchedTierRow = group.rows.find((row) => row.groupKey === key);
    if (matchedTierRow) {
      setActive(key, nextActive);
      for (const childKey of CR_TIER_ALL_CHILDREN[key] ?? matchedTierRow.keys) {
        setActive(childKey, nextActive);
      }
      const anyTierActive = group.rows.some((row) => (
        row.groupKey
          ? filterMap[row.groupKey]?.active === true
          : row.keys.some((childKey) => filterMap[childKey]?.active === true)
      ));
      setActive(group.networkKey, anyTierActive);
      return;
    }

    const matchedChildRow = group.rows.find((row) => (
      row.keys.includes(key)
      || (row.groupKey ? (CR_TIER_ALL_CHILDREN[row.groupKey]?.includes(key) ?? false) : false)
    ));
    if (matchedChildRow) {
      setActive(key, nextActive);
      if (isLegacyMultiRowGroup) return;
      if (matchedChildRow.groupKey) {
        const hasActiveVisibleChild = matchedChildRow.keys.some(
          (childKey) => filterMap[childKey]?.active === true,
        );
        setActive(matchedChildRow.groupKey, hasActiveVisibleChild);
        if (!hasActiveVisibleChild) {
          for (const childKey of CR_TIER_ALL_CHILDREN[matchedChildRow.groupKey] ?? []) {
            setActive(childKey, false);
          }
        }
      }
      const anyGroupChildActive = group.rows.some((row) => (
        row.groupKey
          ? filterMap[row.groupKey]?.active === true
          : row.keys.some((childKey) => filterMap[childKey]?.active === true)
      ));
      setActive(group.networkKey, anyGroupChildActive);
      return;
    }
  }

  target.active = nextActive;
}

export interface StationTrainFilterTierRow {
  readonly key: string;
  readonly levelKey: string | null;
  readonly prefixKeys: readonly string[];
}

export interface StationTrainFilterLayout {
  readonly tierRows: readonly StationTrainFilterTierRow[];
  readonly extraPrefixKeys: readonly string[];
  readonly otherLevelKeys: readonly string[];
}

/**
 * 功能：将车站详情卡中实际出现的前缀与等级整理为按日期分代适配的展示结构。
 * - `>= 2026-12-28`（及缺省日期）：按 CR 高速/普速分组，支持内联同行与联动切换；
 * - `< 2026-12-28`：沿用原版二级方案（第一行全部前缀，第二行全部等级，相互独立切换）。
 * 副作用：无。
 */
export function buildStationTrainFilterLayout(
  filters: { readonly prefix: TrainFilterMap; readonly level: TrainFilterMap },
  activeDate?: string | null,
): StationTrainFilterLayout {
  const era = resolveCrFilterEra(activeDate);
  if (era !== 'current') {
    const legacyOrder: readonly string[] = era === 'legacy-pre-1125'
      ? [...LEGACY_PRE_1125_CR_PREFIXES, ...LEGACY_PRE_1125_CR_EXTRA_PREFIXES]
      : [...LEGACY_1125_CR_PREFIXES, ...LEGACY_1125_CR_EXTRA_PREFIXES];
    const orderIndex = new Map<string, number>(legacyOrder.map((key, index) => [key, index]));
    const extraPrefixKeys = Object.keys(filters.prefix).sort((left, right) => (
      (orderIndex.get(left) ?? orderIndex.size) - (orderIndex.get(right) ?? orderIndex.size)
    ));
    return {
      tierRows: [],
      extraPrefixKeys,
      otherLevelKeys: Object.keys(filters.level),
    };
  }

  const crGroup = TRAIN_SERVICE_FILTER_GROUPS[0];
  const consumedPrefixes = new Set<string>();
  const consumedLevels = new Set<string>();
  const tierRows: StationTrainFilterTierRow[] = [];

  for (const row of crGroup.rows) {
    const tierKey = row.groupKey;
    const allTierPrefixes = CR_TIER_ALL_CHILDREN[tierKey] ?? row.keys;
    const presentPrefixes = allTierPrefixes.filter((key) => Boolean(filters.prefix[key]));
    const hasLevel = Boolean(filters.level[tierKey]);
    if (!hasLevel && presentPrefixes.length === 0) continue;

    if (hasLevel) consumedLevels.add(tierKey);
    for (const key of presentPrefixes) consumedPrefixes.add(key);
    tierRows.push({
      key: tierKey,
      levelKey: hasLevel ? tierKey : null,
      prefixKeys: presentPrefixes,
    });
  }

  const extraPrefixKeys = Object.keys(filters.prefix).filter((key) => !consumedPrefixes.has(key));
  const otherLevelKeys = Object.keys(filters.level).filter((key) => !consumedLevels.has(key));

  return {
    tierRows,
    extraPrefixKeys,
    otherLevelKeys,
  };
}

/**
 * 功能：读取车站详情卡中某个 CR 级别行（高速/普速）当前的激活状态。
 * 副作用：无。
 */
export function isStationTrainFilterTierActive(
  filters: { readonly prefix: TrainFilterMap; readonly level: TrainFilterMap },
  row: StationTrainFilterTierRow,
): boolean {
  if (row.levelKey && filters.level[row.levelKey]) {
    return filters.level[row.levelKey]!.active === true;
  }
  return row.prefixKeys.some((key) => filters.prefix[key]?.active === true);
}

/**
 * 功能：在车站详情卡中切换 CR 级别（高速/普速）按钮，并联动该行所有前缀。
 * 副作用：原地更新 filters 中对应筛选项的 active 状态。
 */
export function toggleStationTrainFilterTier(
  filters: { readonly prefix: TrainFilterMap; readonly level: TrainFilterMap },
  row: StationTrainFilterTierRow,
): void {
  const nextActive = !isStationTrainFilterTierActive(filters, row);
  if (row.levelKey && filters.level[row.levelKey]) {
    filters.level[row.levelKey]!.active = nextActive;
  }
  for (const prefixKey of row.prefixKeys) {
    const item = filters.prefix[prefixKey];
    if (item) item.active = nextActive;
  }
}

/**
 * 功能：在车站详情卡中切换单个 CR 前缀按钮，并同步所属级别（高速/普速）状态。
 * 副作用：原地更新 filters 中对应筛选项的 active 状态。
 */
export function toggleStationTrainFilterPrefix(
  filters: { readonly prefix: TrainFilterMap; readonly level: TrainFilterMap },
  row: StationTrainFilterTierRow,
  prefixKey: string,
): void {
  const item = filters.prefix[prefixKey];
  if (!item) return;
  item.active = !item.active;
  if (!row.levelKey) return;
  const levelItem = filters.level[row.levelKey];
  if (!levelItem) return;
  levelItem.active = row.prefixKeys.some((key) => filters.prefix[key]?.active === true);
}

/** 根据固定选项创建独立的可编辑筛选状态，不修改配置。 */
export function createTrainServiceFilterPreset(includeNetworks: boolean): TrainFilterMap {
  return Object.fromEntries(TRAIN_SERVICE_FILTER_OPTIONS
    .filter(option => option.dimensions.some(dimension => dimension === 'service')
      || (includeNetworks && option.dimensions.some(dimension => dimension === 'network')))
    .map(option => [option.key, { label: option.label, active: true }]));
}

/**
 * 功能：按当前日期解析筛选键的展示标签（12-28 之前 DC 展示为“动车”，12-28 及之后展示为“高速”）。
 * 副作用：无。
 */
export function getTrainServiceOptionLabel(
  key: string,
  activeDate?: string | null,
  overrides: Readonly<Record<string, { readonly label?: string }>> = {},
): string {
  const configuredLabel = TRAIN_SERVICE_FILTER_OPTIONS.find((option) => option.key === key)?.label;
  const overrideLabel = overrides[key]?.label;
  if (key === 'DC' && isLegacyCrFilterDate(activeDate)) {
    if (!overrideLabel || overrideLabel === configuredLabel) return '动车';
  }
  return overrideLabel || configuredLabel || LEGACY_SERVICE_LABELS[key] || key;
}

/** 根据服务键、调用方覆盖文字与可选开行日期获取展示标签，不修改输入。 */
export function getTrainServiceLabel(
  train: ClassifiedTrainLike,
  labels: Readonly<Record<string, { readonly label?: string }>> = {},
  activeDate?: string | null,
): string {
  const key = train.level || train.network || train.prefix || '';
  if (!key) return '';
  return getTrainServiceOptionLabel(key, activeDate, labels);
}
