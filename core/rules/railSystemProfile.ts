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

interface TrainNamePrefixRule {
  readonly level: string;
  readonly numericAtLeast?: number;
  readonly numericAtLeastLevel?: string;
}

interface DefaultTrainNetworkRule {
  readonly network: string;
  readonly fallbackPrefix: string;
  readonly defaultLevel: string;
  readonly prefixRules: Readonly<Record<string, TrainNamePrefixRule>>;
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
        G: { level: 'DC' },
        S: { level: 'DC' },
        D: { level: 'DJ', numericAtLeast: 300, numericAtLeastLevel: 'DC' },
        C: { level: 'DJ', numericAtLeast: 1000, numericAtLeastLevel: 'DC' },
        Z: { level: 'PS' },
        N: { level: 'PS' },
        V: { level: 'PS' },
        Y: { level: 'PS' },
        // 旧时刻表仍使用 T、K 和无字母前缀的车次号。
        T: { level: 'PS' },
        K: { level: 'PS' },
      },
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
    codePattern: '^[GDCSZNVYTK]?\\d{1,4}(?:/[GDCSZNVYTK]?\\d{1,4})*$',
  },
} satisfies RailSystemProfile);
