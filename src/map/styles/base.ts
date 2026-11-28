import type {
  MWay,
  OSMData,
  StationsByIdMap,
  TrainRecord,
  WaysMap,
} from '../../../core/index.ts';
import type { RawTrainScheduleMap } from '../../../core/index.ts';

export type StationDisplayField = 'display_all' | 'display_highspeed' | 'display_local' | 'display';

/** 旧版数据和等速边沿用边级限速，显式 null 表示这个片段没有限速信息。 */
export function getWayMaxSpeed(way: MWay | undefined, segmentIndex?: number): string | number | boolean | null | undefined {
  const speed = segmentIndex === undefined ? undefined : way?.segmentMaxspeeds?.[segmentIndex];
  return speed === undefined ? way?.tags?.maxspeed : speed;
}

export interface ColorSchemeInitContext {
  config?: Record<string, unknown>;
  data?: OSMData;
  nodesArray?: readonly (readonly [number, number])[];
  waysMap?: WaysMap;
  stationsById?: StationsByIdMap;
  loadTrainData?: () => Promise<RawTrainScheduleMap | ReadonlyMap<string, TrainRecord> | null>;
}

interface ColorSchemeOptions {
  colorMap?: Record<string, string>;
  zIndexMap?: Record<string, number>;
  legendMap?: Record<string, string>;
  includeDeletedWaysInSimplifiedLayer?: boolean;
  stationDisplayField?: StationDisplayField;
  getLineType?: (way: MWay | undefined, segmentIndex?: number) => string | null;
  init?: (context?: ColorSchemeInitContext) => void | Promise<void>;
}

export class ColorScheme {
  colorMap: Record<string, string>;
  zIndexMap: Record<string, number>;
  legendMap: Record<string, string>;
  includeDeletedWaysInSimplifiedLayer: boolean;
  stationDisplayField: StationDisplayField;

  /**
   * 函数：constructor
   * 输入：
   * - options.colorMap: Record<string, string>
   * - options.zIndexMap: Record<string, number>
   * - options.legendMap: Record<string, string>
   * - options.includeDeletedWaysInSimplifiedLayer: boolean
   * - options.stationDisplayField: 'display_all' | 'display_highspeed' | 'display_local' | 'display'
   * - options.getLineType: (way: MWay | undefined, segmentIndex?: number) => string | null
   * - options.init: (context?: {
   *     config?: Record<string, unknown>,
   *     data?: import('../../../core/index.ts').OSMData,
   *     nodesArray?: import('../../../core/index.ts').Coord2D[],
   *     waysMap?: import('../../../core/index.ts').WaysMap,
   *     stationsById?: import('../../../core/index.ts').StationsByIdMap,
   *     loadTrainData?: () => Promise<import('../../../core/index.ts').TrainScheduleMap | Map<string, import('../../../core/index.ts').TrainRecord> | null>,
   *   }) => void | Promise<void>
   * 输出：
   * - 返回值: void
   */
  constructor(options: ColorSchemeOptions = {}) {
    const {
      colorMap = {},
      zIndexMap = {},
      legendMap = {},
      includeDeletedWaysInSimplifiedLayer = false,
      stationDisplayField = 'display_all',
      getLineType,
      init,
    } = options;
    this.colorMap = colorMap;
    this.zIndexMap = zIndexMap;
    this.legendMap = legendMap;
    this.includeDeletedWaysInSimplifiedLayer = Boolean(includeDeletedWaysInSimplifiedLayer);
    this.stationDisplayField = stationDisplayField;
    if (typeof getLineType === 'function') {
      this.getLineType = getLineType;
    }
    if (typeof init === 'function') {
      this.init = init;
    }
  }

  /**
   * 函数：getLineType
   * 输入：
   * - way: import('../../../core/index.ts').MWay | undefined
   * - segmentIndex: 可选的几何片段索引
   * 输出：
   * - 返回值: string | null
   */
  getLineType(_way: MWay | undefined, _segmentIndex?: number): string | null {
    throw new Error('ColorScheme.getLineType must be implemented by each scheme instance.');
  }

  /**
   * 功能：在颜色方案正式参与渲染前执行一次可选初始化，用于预计算显示颜色所需的派生数据。
   * 副作用：默认无；自定义方案可在实例上写入缓存字段。
   * @param {{
   *   config?: Record<string, unknown>,
   *   data?: import('../../../core/index.ts').OSMData,
   *   nodesArray?: import('../../../core/index.ts').Coord2D[],
   *   waysMap?: import('../../../core/index.ts').WaysMap,
   *   stationsById?: import('../../../core/index.ts').StationsByIdMap,
   *   loadTrainData?: () => Promise<import('../../../core/index.ts').TrainScheduleMap | Map<string, import('../../../core/index.ts').TrainRecord> | null>,
   * }} [context]
   * @returns {void | Promise<void>}
   */
  init(_context?: ColorSchemeInitContext): void | Promise<void> {}
}
