import { freezeData } from '../internal/ownedData.ts';

/**
 * 当前铁路系统适配配置。
 * 说明：
 * - 本文件集中保存车次分类、速度阈值和代码格式；
 * - 通用运行时只消费标准化后的 network/level/prefix/filterKeys。
 */

interface TrainTypeLevelRule {
  readonly includes: readonly string[];
  readonly level: string;
}

interface TrainNetworkRule {
  readonly network: string;
  readonly highSpeed: 0 | 1;
  readonly defaultLevel: string;
  readonly typeLevelRules?: readonly TrainTypeLevelRule[];
  readonly validationMaxSpeedKmh: number;
  readonly rolloverMaxSpeedKmh: number;
}

export interface TrainNamePrefixRule {
  readonly level: string;
  readonly numericAtLeast?: number;
  readonly numericAtLeastLevel?: string;
}

export interface DatedTrainNamePrefixRules {
  /** 生效起始开行日期（YYYY-MM-DD，含当天）；缺省表示早于所有分段日期的历史基线规则。 */
  readonly effectiveFrom?: string;
  readonly prefixRules: Readonly<Record<string, TrainNamePrefixRule>>;
}

interface DefaultTrainNetworkRule {
  readonly network: string;
  readonly fallbackPrefix: string;
  readonly defaultLevel: string;
  readonly prefixRules: Readonly<Record<string, TrainNamePrefixRule>>;
  /** 按开行日期分段生效的前缀规则；未传入日期时使用 prefixRules（最新规则）。 */
  readonly datedPrefixRules?: readonly DatedTrainNamePrefixRules[];
  readonly highSpeedLevels: readonly string[];
  readonly validationMaxSpeedKmh: {
    readonly highSpeed: number;
    readonly conventional: number;
  };
  readonly rolloverMaxSpeedKmh: {
    readonly highSpeed: number;
    readonly conventional: number;
  };
}

export interface RailSystemProfile {
  readonly trainServices: {
    readonly networks: readonly TrainNetworkRule[];
    readonly defaultNetwork: DefaultTrainNetworkRule;
    readonly codePattern: string;
  };
}

/** 当前部署所使用的 CR、台铁与台湾高铁服务目录。 */
export const CURRENT_RAIL_SYSTEM_PROFILE: RailSystemProfile = freezeData({
  trainServices: {
    networks: [
      {
        network: 'TR',
        highSpeed: 0,
        defaultLevel: 'QJ',
        typeLevelRules: [
          { includes: ['自強', '太魯閣', '普悠瑪'], level: 'ZQ' },
          { includes: ['莒光'], level: 'LG' },
          { includes: ['區間快'], level: 'QJK' },
        ],
        validationMaxSpeedKmh: 130,
        rolloverMaxSpeedKmh: 200,
      },
      {
        network: 'THSR',
        highSpeed: 1,
        defaultLevel: 'THSR',
        validationMaxSpeedKmh: 300,
        rolloverMaxSpeedKmh: 400,
      },
    ],
    defaultNetwork: {
      network: 'CR',
      fallbackPrefix: 'O',
      defaultLevel: 'PS',
      prefixRules: {
        X: { level: 'DC' },
        G: { level: 'DC' },
        T: { level: 'DC' },
        K: { level: 'DC' },
        C: { level: 'DC' },
        S: { level: 'DC' },
        D: { level: 'PS' },
        Z: { level: 'PS' },
        N: { level: 'PS' },
        V: { level: 'PS' },
        Y: { level: 'PS' },
      },
      datedPrefixRules: [
        {
          // 2026-11-25 之前：高速 G/D(>=300)/C(>=1000)/S，动集 D(<300)/C(<1000)，普速 Z/T/K/Y 及无前缀。
          prefixRules: {
            G: { level: 'DC' },
            S: { level: 'DC' },
            D: { level: 'DJ', numericAtLeast: 300, numericAtLeastLevel: 'DC' },
            C: { level: 'DJ', numericAtLeast: 1000, numericAtLeastLevel: 'DC' },
            Z: { level: 'PS' },
            T: { level: 'PS' },
            K: { level: 'PS' },
            Y: { level: 'PS' },
          },
        },
        {
          // 2026-11-25 至 2026-12-27：普速改用 Z/N/V/Y 及无前缀，动集仍为 D(<300)/C(<1000)。
          effectiveFrom: '2026-11-25',
          prefixRules: {
            G: { level: 'DC' },
            S: { level: 'DC' },
            D: { level: 'DJ', numericAtLeast: 300, numericAtLeastLevel: 'DC' },
            C: { level: 'DJ', numericAtLeast: 1000, numericAtLeastLevel: 'DC' },
            Z: { level: 'PS' },
            N: { level: 'PS' },
            V: { level: 'PS' },
            Y: { level: 'PS' },
          },
        },
        {
          // 2026-12-28 起：高速 X/G/T/K/C/S，普速 D/Z/N/V/Y 及无前缀（不再单列动集）。
          effectiveFrom: '2026-12-28',
          prefixRules: {
            X: { level: 'DC' },
            G: { level: 'DC' },
            T: { level: 'DC' },
            K: { level: 'DC' },
            C: { level: 'DC' },
            S: { level: 'DC' },
            D: { level: 'PS' },
            Z: { level: 'PS' },
            N: { level: 'PS' },
            V: { level: 'PS' },
            Y: { level: 'PS' },
          },
        },
      ],
      highSpeedLevels: ['DC'],
      validationMaxSpeedKmh: {
        highSpeed: 350,
        conventional: 160,
      },
      rolloverMaxSpeedKmh: {
        highSpeed: 400,
        conventional: 200,
      },
    },
    codePattern: '^[XGTKCSDZNVY]?\\d{1,4}(?:/[XGTKCSDZNVY]?\\d{1,4})*$',
  },
} satisfies RailSystemProfile);
