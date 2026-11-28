interface DragHandleScrollState {
  visible: boolean;
  lastScrollTop: number;
  direction: 'toward-content' | 'toward-top' | null;
  travelDistance: number;
}

interface ScrollTopPointerTargetBounds {
  left: number;
  right: number;
  bottom: number;
}

const SCROLL_NOISE_TOLERANCE = 1;
const HIDE_SCROLL_DISTANCE = 12;
const REVEAL_SCROLL_DISTANCE = 8;
const SCROLL_TOP_BUTTON_PAGE_THRESHOLD = 1.2;

/**
 * 功能：判断信息面板是否已滚动到需要显示“回到顶部”按钮的位置。
 * 输入：当前滚动距离、面板可视高度和可选的页数阈值。
 * 输出：达到指定页数且面板高度有效时返回 true。
 * 副作用：无。
 * 边界：负值按 0 处理，无效高度始终返回 false。
 */
export function shouldShowScrollTopButton(
  scrollTop: number,
  viewportHeight: number,
  pageThreshold = SCROLL_TOP_BUTTON_PAGE_THRESHOLD,
): boolean {
  const safeScrollTop = Math.max(0, scrollTop);
  const safeViewportHeight = Math.max(0, viewportHeight);
  const safePageThreshold = Math.max(0, pageThreshold);
  return safeViewportHeight > 0 && safeScrollTop >= safeViewportHeight * safePageThreshold;
}

/**
 * 功能：判断桌面鼠标是否靠近“回到顶部”按钮所在的面板底部区域。
 * 输入：鼠标坐标、面板边界，以及可选的水平/垂直接近范围与按钮底部偏移。
 * 输出：鼠标位于面板水平邻域且纵坐标接近按钮中心时返回 true。
 * 副作用：无。
 * 边界：接近范围与底部偏移的负值按 0 处理。
 */
export function isPointerNearScrollTopButton(
  pointerX: number,
  pointerY: number,
  panelBounds: ScrollTopPointerTargetBounds,
  horizontalProximity = 72,
  verticalProximity = 72,
  buttonBottomInset = 38,
): boolean {
  const safeHorizontalProximity = Math.max(0, horizontalProximity);
  const safeVerticalProximity = Math.max(0, verticalProximity);
  const targetY = panelBounds.bottom - Math.max(0, buttonBottomInset);
  const isHorizontallyNear = pointerX >= panelBounds.left - safeHorizontalProximity
    && pointerX <= panelBounds.right + safeHorizontalProximity;
  return isHorizontallyNear && Math.abs(pointerY - targetY) <= safeVerticalProximity;
}

/**
 * 功能：创建手机信息卡拖拽柄的滚动显示状态。
 * 输入：当前滚动位置；负值按 0 处理。
 * 输出：默认显示且尚未累计方向滚动距离的新状态。
 * 副作用：无。
 * 边界：不抛出异常。
 */
export function createDragHandleScrollState(scrollTop = 0): DragHandleScrollState {
  return {
    visible: true,
    lastScrollTop: Math.max(0, scrollTop),
    direction: null,
    travelDistance: 0,
  };
}

/**
 * 功能：根据手机信息卡的滚动方向决定拖拽柄是否显示。
 * 输入：上一次状态和新的滚动位置。
 * 输出：向上划累计 12px 后隐藏；反向下拉累计 8px 后恢复；顶部强制显示。
 * 副作用：无。
 * 边界：滚动位置小于 0 时按 0 处理，不抛出异常。
 */
export function resolveDragHandleScrollState(state: DragHandleScrollState, scrollTop: number): DragHandleScrollState {
  const nextScrollTop = Math.max(0, scrollTop);
  const delta = nextScrollTop - state.lastScrollTop;

  if (nextScrollTop <= SCROLL_NOISE_TOLERANCE) {
    return createDragHandleScrollState();
  }

  if (Math.abs(delta) <= SCROLL_NOISE_TOLERANCE) {
    return state;
  }

  const direction = delta > 0 ? 'toward-content' : 'toward-top';
  let travelDistance = (direction === state.direction ? state.travelDistance : 0) + Math.abs(delta);
  let visible = state.visible;

  if (direction === 'toward-content' && visible) {
    if (travelDistance >= HIDE_SCROLL_DISTANCE) visible = false;
  } else if (direction === 'toward-top' && !visible) {
    if (travelDistance >= REVEAL_SCROLL_DISTANCE) visible = true;
  }

  if ((direction === 'toward-content' && !visible) || (direction === 'toward-top' && visible)) {
    travelDistance = 0;
  }

  return {
    visible,
    lastScrollTop: nextScrollTop,
    direction,
    travelDistance,
  };
}
