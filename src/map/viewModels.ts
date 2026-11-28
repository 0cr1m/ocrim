/** 地图视口与点击分类；不依赖功能面板的载荷。 */
import type { MapFeatureAction } from './ports.ts';

/**
 * 功能：根据屏幕宽高与端类型计算地图视口尺寸。
 * 副作用：无。
 * @param {boolean} mobile
 * @param {number} innerWidth
 * @param {number} innerHeight
 * @param {number} [desktopPanelWidth=330]
 * @returns {{ width: number, height: number }}
 */
export function computeMapViewportSize(
  mobile: boolean,
  innerWidth: number,
  innerHeight: number,
  desktopPanelWidth = 330
): { width: number; height: number } {
  return {
    width: mobile ? innerWidth : innerWidth - desktopPanelWidth,
    height: innerHeight,
  };
}

/**
 * 功能：将地图要素类型与 ID 解析为可执行动作。
 * 副作用：无。
 * @param {unknown} featureType
 * @param {unknown} featureId
 * @returns {MapFeatureAction}
 */
export function classifyMapFeatureAction(featureType: unknown, featureId: unknown): MapFeatureAction {
  if (featureType === 'SL' && typeof featureId === 'string') {
    return { kind: 'rail', id: featureId };
  }
  if (featureType === 'DL' && typeof featureId === 'number') {
    return { kind: 'way', id: featureId };
  }
  if (featureType === 'P' && typeof featureId === 'string') {
    return { kind: 'station', id: featureId };
  }
  if (featureType === 'train' && typeof featureId === 'string') {
    return { kind: 'train', trainId: featureId.split('@')[0] || '' };
  }
  return { kind: 'none' };
}
