/** 车次筛选布局与展示文字；固定配置只读，表单状态按次创建。 */
import type { TrainFilterMap } from '../../core/index.ts';

import type { ClassifiedTrainLike } from '../../core/rules.ts';

const CURRENT_CR_HIGHSPEED_PREFIXES = ['X', 'G', 'T', 'K', 'C', 'S'] as const;
const CURRENT_CR_CONVENTIONAL_PREFIXES = ['D', 'Z', 'N', 'V', 'Y'] as const;
const UNPREFIXED_CR_PREFIX = 'O' as const;

export const TRAIN_SERVICE_FILTER_OPTIONS = [
  { key: 'CR', label: 'CR', dimensions: ['network'] },
  { key: 'TR', label: 'TR', dimensions: ['network'] },
  { key: 'THSR', label: 'THSR', dimensions: ['network', 'service'] },
  ...CURRENT_CR_HIGHSPEED_PREFIXES.map(key => ({ key, label: key, dimensions: ['service'] } as const)),
  ...CURRENT_CR_CONVENTIONAL_PREFIXES.map(key => ({ key, label: key, dimensions: ['service'] } as const)),
  { key: UNPREFIXED_CR_PREFIX, label: '-', dimensions: ['service'] },
  { key: 'DC', label: '高速', dimensions: ['service'] },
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
      { variant: 'circle', keys: CURRENT_CR_HIGHSPEED_PREFIXES },
      { variant: 'circle', keys: CURRENT_CR_CONVENTIONAL_PREFIXES },
      { variant: 'pill', keys: ['DC', 'PS'] },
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

export interface TrainServiceFilterGroup {
  readonly networkKey: string;
  readonly rows: readonly {
    readonly variant: 'circle' | 'pill';
    readonly keys: readonly string[];
  }[];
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

/** 仅在已加载的时刻表包含无字母前缀车次时，在普速前缀行末补充 `-` 筛选按钮。 */
export function getTrainServiceFilterGroups(trains?: Iterable<ClassifiedTrainLike>): readonly TrainServiceFilterGroup[] {
  if (!trains) return TRAIN_SERVICE_FILTER_GROUPS;

  let hasUnprefixedCrTrain = false;
  for (const train of trains) {
    if (train.network === 'CR' && train.prefix === UNPREFIXED_CR_PREFIX) {
      hasUnprefixedCrTrain = true;
      break;
    }
  }
  if (!hasUnprefixedCrTrain) return TRAIN_SERVICE_FILTER_GROUPS;

  const [cr, ...otherNetworks] = TRAIN_SERVICE_FILTER_GROUPS;
  const [highSpeedRow, conventionalRow, levelsRow] = cr.rows;
  return [
    {
      ...cr,
      rows: [
        highSpeedRow,
        { variant: 'circle', keys: [...conventionalRow.keys, UNPREFIXED_CR_PREFIX] },
        levelsRow,
      ],
    },
    ...otherNetworks,
  ];
}

/** 根据固定选项创建独立的可编辑筛选状态，不修改配置。 */
export function createTrainServiceFilterPreset(includeNetworks: boolean): TrainFilterMap {
  return Object.fromEntries(TRAIN_SERVICE_FILTER_OPTIONS
    .filter(option => option.dimensions.some(dimension => dimension === 'service')
      || (includeNetworks && option.dimensions.some(dimension => dimension === 'network')))
    .map(option => [option.key, { label: option.label, active: true }]));
}

/** 根据服务键和调用方覆盖文字获取展示标签，不修改输入。 */
export function getTrainServiceLabel(
  train: ClassifiedTrainLike,
  labels: Readonly<Record<string, { readonly label?: string }>> = {},
): string {
  const key = train.level || train.network || train.prefix || '';
  if (!key) return '';
  const configuredLabel = TRAIN_SERVICE_FILTER_OPTIONS.find(option => option.key === key)?.label;
  return labels[key]?.label || configuredLabel || LEGACY_SERVICE_LABELS[key] || key;
}
