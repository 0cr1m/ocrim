/** 用户地图配置和默认值：普通数据，不依赖地图实现或浏览器。 */
type RuntimeColorPair = {
  fill: string;
  stroke: string;
};

export type RuntimeConfig = Record<string, unknown> & {
  colorScheme?: string;
  highlightcolors: {
    line: string;
    point: RuntimeColorPair;
    text: RuntimeColorPair;
  };
  pointcolors: {
    text: RuntimeColorPair;
    station: RuntimeColorPair;
    stationOutline?: RuntimeColorPair;
    trainStationBuildingOutline?: RuntimeColorPair;
    node: string;
  };
  showBridgeAndTunnel: boolean;
  showNonPassengerRailwayPoints?: boolean;
  simplifiedLayerEnableZoomLevel: number;
  lineWidth: number;
};

/** 功能：生成独立的地图默认配置；输入终端形态，输出新配置，无副作用。 */
export function createDefaultRuntimeConfig(mobile = false): RuntimeConfig & { colorScheme: string } {
  return {
    colorScheme: 'maxspeed',
    showBridgeAndTunnel: true,
    showNonPassengerRailwayPoints: true,
    simplifiedLayerEnableZoomLevel: 9,
    highlightcolors: {
      line: '#1d4ed8',
      point: {
        fill: 'white',
        stroke: '#1d4ed8',
      },
      text: {
        fill: 'black',
        stroke: 'white',
      },
    },
    lineWidth: mobile ? 1.3 : 1.6,
    pointcolors: {
      node: 'black',
      station: {
        fill: 'blue',
        stroke: 'white',
      },
      stationOutline: {
        fill: 'rgba(37, 99, 235, 0.06)',
        stroke: 'rgba(29, 78, 216, 0.36)',
      },
      trainStationBuildingOutline: {
        fill: 'rgba(234, 88, 12, 0.08)',
        stroke: 'rgba(194, 65, 12, 0.38)',
      },
      text: {
        fill: 'black',
        stroke: 'white',
      },
    },
  };
}

/** 列车时间推进与刷新调度共用的最低帧间隔。 */
export const TRAIN_LAYER_FRAME_INTERVAL_MS = 1000 / 30;
