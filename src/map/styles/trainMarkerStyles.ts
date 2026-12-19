/** 列车实时位置“圆点指向”PNG 图标样式：高速蓝 / 普速灰，运行中为实心圆点尖嘴，停站为空心圆点尖嘴（保留方向）。 */

export interface TrainMarkerState {
  highSpeed: boolean;
  running: boolean;
  highlighted: boolean;
}

export interface TrainMarkerSpec {
  variantKey: string;
  src: string;
  baseScale: number;
}

const BEACON_HS_RUN_SPEC: TrainMarkerSpec = {
  variantKey: 'beacon:hs:run',
  src: 'img/train-markers/beacon-hs-run.png',
  baseScale: 22 / 96,
};

const BEACON_LOCAL_RUN_SPEC: TrainMarkerSpec = {
  variantKey: 'beacon:local:run',
  src: 'img/train-markers/beacon-local-run.png',
  baseScale: 21 / 96,
};

const BEACON_HS_STOP_SPEC: TrainMarkerSpec = {
  variantKey: 'beacon:hs:stop',
  src: 'img/train-markers/beacon-hs-stop.png',
  baseScale: 21 / 96,
};

const BEACON_LOCAL_STOP_SPEC: TrainMarkerSpec = {
  variantKey: 'beacon:local:stop',
  src: 'img/train-markers/beacon-local-stop.png',
  baseScale: 20 / 96,
};

/**
 * 功能：根据列车车种与运行状态解析预渲染 PNG 图标资源与基准缩放。
 * 副作用：无。
 */
export function resolveTrainMarkerSpec(state: TrainMarkerState): TrainMarkerSpec {
  if (state.running) {
    return state.highSpeed ? BEACON_HS_RUN_SPEC : BEACON_LOCAL_RUN_SPEC;
  }
  return state.highSpeed ? BEACON_HS_STOP_SPEC : BEACON_LOCAL_STOP_SPEC;
}

/**
 * 功能：结合当前缩放级别与单车高亮状态计算最终图标缩放系数。
 * 副作用：无。
 */
export function computeTrainMarkerScale(
  baseScale: number,
  zoom: number,
  highlighted: boolean,
): number {
  const clamped = Math.max(5.5, Math.min(13.5, Number.isFinite(zoom) ? zoom : 8.5));
  const factor = clamped <= 8.5
    ? 0.84 + ((clamped - 5.5) / 3) * 0.16
    : 1.0 + ((clamped - 8.5) / 5) * 0.28;
  const finalFactor = highlighted ? factor * 1.22 : factor;
  // 量化到 4 位小数，避免微小缩放抖动触发无谓的 setScale。
  return Math.round(baseScale * finalFactor * 10000) / 10000;
}
