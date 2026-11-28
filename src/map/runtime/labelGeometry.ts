import type { Coord2D } from '../../../core/index.ts';

export type LabelDirection = [number, number];
export type LabelTextAlign = 'left' | 'center' | 'right';

export interface LabelSize {
  width: number;
  height: number;
}

export interface LabelRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface LabelStylePlacement {
  offsetX: number;
  offsetY: number;
  textAlign: LabelTextAlign;
}

export const HIGHLIGHT_LABEL_FONT = 'bold 10.5px Arial';
export const HIGHLIGHT_LABEL_STROKE_WIDTH = 1;
export const HIGHLIGHT_LABEL_LAYOUT_PADDING = 2;

/** 八个方向按稳定的视觉偏好排序；正 Y 表示地图视觉上的上方。 */
export const HIGHLIGHT_LABEL_DIRECTIONS: readonly LabelDirection[] = [
  [0, 1],
  [1, 1],
  [1, 0],
  [1, -1],
  [0, -1],
  [-1, -1],
  [-1, 0],
  [-1, 1],
];

/**
 * 功能：把标签方向转换成 OpenLayers Text 使用的偏移和水平对齐方式。
 * 副作用：无。
 */
export function getHighlightLabelStylePlacement(direction: LabelDirection): LabelStylePlacement {
  return {
    offsetX: direction[0] * 5,
    offsetY: -direction[1] * (direction[0] === 0 ? 12 : 8),
    textAlign: direction[0] === 0 ? 'center' : (direction[0] < 0 ? 'right' : 'left'),
  };
}

/**
 * 功能：根据真实文字尺寸和渲染样式计算标签在屏幕像素坐标中的包围盒。
 * 副作用：无。
 */
export function buildHighlightLabelRect(
  anchor: Coord2D,
  size: LabelSize,
  direction: LabelDirection,
): LabelRect {
  const placement = getHighlightLabelStylePlacement(direction);
  const textAnchorX = anchor[0] + placement.offsetX;
  const centerY = anchor[1] + placement.offsetY;
  const padding = HIGHLIGHT_LABEL_LAYOUT_PADDING + HIGHLIGHT_LABEL_STROKE_WIDTH;
  let left = textAnchorX - size.width / 2;
  let right = textAnchorX + size.width / 2;

  if (placement.textAlign === 'left') {
    left = textAnchorX;
    right = textAnchorX + size.width;
  } else if (placement.textAlign === 'right') {
    left = textAnchorX - size.width;
    right = textAnchorX;
  }

  return {
    left: left - padding,
    right: right + padding,
    top: centerY - size.height / 2 - padding,
    bottom: centerY + size.height / 2 + padding,
  };
}
