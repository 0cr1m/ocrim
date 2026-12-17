<template>
  <div ref="panelRootRef" class="info-cards-root">
    <div
      v-if="model.isMobile"
      class="drag-handle-wrapper"
      :class="{ 'is-scroll-hidden': !isDragHandleVisible }"
      @touchstart="handleDragHandleTouchStart"
    >
      <div class="drag-handle-bar"></div>
    </div>
    <div
      ref="scrollContainerRef"
      class="info-cards-scroll"
      @scroll.passive="handleInfoPanelScroll"
    >
      <InfoTextCard
        v-if="model.info.mode === 'text'"
        :can-go-info-back="model.canGoInfoBack"
        :can-go-info-forward="model.canGoInfoForward"
        :go-info-back="model.goInfoBack"
        :go-info-forward="model.goInfoForward"
        :clear-info="model.clearInfo"
        :text="model.info.text"
      />
      <InfoRailCard
        v-else-if="model.info.mode === 'rail'"
        :can-go-info-back="model.canGoInfoBack"
        :can-go-info-forward="model.canGoInfoForward"
        :go-info-back="model.goInfoBack"
        :go-info-forward="model.goInfoForward"
        :clear-info="model.clearInfo"
        :rail-name="model.info.name"
        :rail-timeline-items="model.railTimelineItems"
        :show-station="model.showStation"
      />
      <InfoWayCard
        v-else-if="model.info.mode === 'way'"
        :can-go-info-back="model.canGoInfoBack"
        :can-go-info-forward="model.canGoInfoForward"
        :go-info-back="model.goInfoBack"
        :go-info-forward="model.goInfoForward"
        :clear-info="model.clearInfo"
        :way-info="model.info"
        :show-rail="model.showRail"
        :show-ways="model.showWays"
        :get-station-name="model.getStationName"
        :mouse-at="model.mouseAt"
        :train-table-mouse-enter-handler="model.trainTableMouseEnterHandler"
        :train-table-mouse-leave-handler="model.trainTableMouseLeaveHandler"
        :show-train="model.showTrain"
        :active-train-date="model.activeTrainDate"
        :default-train-date="model.defaultTrainDate"
        :is-date-picker-open="model.isDatePickerOpen"
        :toggle-date-picker="model.toggleDatePicker"
      />
      <InfoRouteCard
        v-else-if="model.info.mode === 'route'"
        :can-go-info-back="model.canGoInfoBack"
        :can-go-info-forward="model.canGoInfoForward"
        :go-info-back="model.goInfoBack"
        :go-info-forward="model.goInfoForward"
        :clear-info="model.clearInfo"
        :stops-list="model.info.stopsList"
        :dist="model.info.dist"
        :route-detail-level="model.routeDetailLevel"
        :set-route-detail-level="model.setRouteDetailLevel"
        :get-merged-timeline="model.getMergedTimeline"
        :show-ways="model.showWays"
        :show-station="model.showStation"
      />
      <InfoTrainCard
        v-else-if="model.info.mode === 'train'"
        :can-go-info-back="model.canGoInfoBack"
        :can-go-info-forward="model.canGoInfoForward"
        :go-info-back="model.goInfoBack"
        :go-info-forward="model.goInfoForward"
        :clear-info="model.clearInfo"
        :train-name="model.info.trainName"
        :train-type-label="model.info.trainTypeLabel"
        :active-date="model.info.activeDate || ''"
        :available-dates="model.info.availableDates || []"
        :query-dates="model.info.queryDates || []"
        :operating-dates="model.info.operatingDates || []"
        :other-timetables="model.info.otherTimetables || []"
        :mouse-at="model.mouseAt"
        :train-table-mouse-enter-handler="model.trainTableMouseEnterHandler"
        :train-table-mouse-leave-handler="model.trainTableMouseLeaveHandler"
        :show-train="model.showTrain"
        :schedule="model.info.schedule"
        :sumdist="model.info.sumdist"
        :duration-short="model.info.durationShort"
        :duration="model.info.duration"
        :route-detail-level="model.routeDetailLevel"
        :set-route-detail-level="model.setRouteDetailLevel"
        :train-model-type="model.info.trainModelType || ''"
        :temporary-railgo-comparison="model.temporaryRailgoComparison"
        :rehighlight-current-route="model.rehighlightCurrentRoute"
        :get-merged-timeline="model.getMergedTimeline"
        :show-ways="model.showWays"
        :show-station="model.showStation"
        :default-train-date="model.defaultTrainDate"
        :is-date-picker-open="model.isDatePickerOpen"
        :toggle-date-picker="model.toggleDatePicker"
        :select-train-date="model.selectTrainDate"
      />
      <InfoTrainChoicesCard
        v-else-if="model.info.mode === 'train-choices'"
        :can-go-info-back="model.canGoInfoBack"
        :can-go-info-forward="model.canGoInfoForward"
        :go-info-back="model.goInfoBack"
        :go-info-forward="model.goInfoForward"
        :clear-info="model.clearInfo"
        :choices-info="model.info"
        :mouse-at="model.mouseAt"
        :train-table-mouse-enter-handler="model.trainTableMouseEnterHandler"
        :train-table-mouse-leave-handler="model.trainTableMouseLeaveHandler"
        :show-train="model.showTrain"
        :active-train-date="model.activeTrainDate"
        :default-train-date="model.defaultTrainDate"
        :is-date-picker-open="model.isDatePickerOpen"
        :can-step-train-date-prev="model.canStepTrainDatePrev"
        :can-step-train-date-next="model.canStepTrainDateNext"
        :toggle-date-picker="model.toggleDatePicker"
        :step-train-date="model.stepTrainDate"
      />
      <InfoTableCard
        v-else-if="model.info.mode === 'table'"
        :can-go-info-back="model.canGoInfoBack"
        :can-go-info-forward="model.canGoInfoForward"
        :go-info-back="model.goInfoBack"
        :go-info-forward="model.goInfoForward"
        :clear-info="model.clearInfo"
        :table-info="model.info"
        :toggle-station-filter="model.toggleStationFilter"
        @toggle-station-direction-filter="model.toggleStationDirectionFilter"
        @toggle-station-direction-mode="model.toggleStationDirectionMode"
        :train-type-filters="model.trainTypeFilters"
        :toggle-sort="model.toggleSort"
        :sorted-train-rows="model.sortedTrainRows"
        :mouse-at="model.mouseAt"
        :train-table-mouse-enter-handler="model.trainTableMouseEnterHandler"
        :train-table-mouse-leave-handler="model.trainTableMouseLeaveHandler"
        :show-train="model.showTrain"
        :train-arrival-range-count="model.trainArrivalRangeStationIds.length"
        :show-train-arrival-range="model.showTrainArrivalRange"
        :active-train-date="model.activeTrainDate"
        :default-train-date="model.defaultTrainDate"
        :is-date-picker-open="model.isDatePickerOpen"
        :can-step-train-date-prev="model.canStepTrainDatePrev"
        :can-step-train-date-next="model.canStepTrainDateNext"
        :toggle-date-picker="model.toggleDatePicker"
        :step-train-date="model.stepTrainDate"
      />
      <InfoTransferCard
        v-else-if="model.info.mode === 'transfer'"
        :can-go-info-back="model.canGoInfoBack"
        :can-go-info-forward="model.canGoInfoForward"
        :go-info-back="model.goInfoBack"
        :go-info-forward="model.goInfoForward"
        :clear-info="model.clearInfo"
        :from-station="model.info.fromStation"
        :to-station="model.info.toStation"
        :result="model.info.result"
        :transfer-table-mouse-enter-handler="model.transferTableMouseEnterHandler"
        :transfer-table-mouse-leave-handler="model.transferTableMouseLeaveHandler"
        :show-ways="model.showWays"
        :show-station="model.showStation"
        :transfer-train-mouse-enter-handler="model.transferTrainMouseEnterHandler"
        :transfer-train-mouse-leave-handler="model.transferTrainMouseLeaveHandler"
        :active-train-date="model.activeTrainDate"
        :default-train-date="model.defaultTrainDate"
        :is-date-picker-open="model.isDatePickerOpen"
        :can-step-train-date-prev="model.canStepTrainDatePrev"
        :can-step-train-date-next="model.canStepTrainDateNext"
        :toggle-date-picker="model.toggleDatePicker"
        :step-train-date="model.stepTrainDate"
      />
    </div>
    <Transition name="info-scroll-top">
      <button
        v-show="isScrollTopButtonVisible"
        ref="scrollTopButtonRef"
        type="button"
        class="info-scroll-top-button"
        title="回到信息面板顶部"
        aria-label="回到信息面板顶部"
        @click="scrollInfoPanelToTop"
        @blur="handleScrollTopButtonBlur"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M7.5 14.5 12 10l4.5 4.5" />
        </svg>
      </button>
    </Transition>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import InfoRailCard from './InfoRailCard.vue';
import InfoRouteCard from './InfoRouteCard.vue';
import InfoTableCard from './InfoTableCard.vue';
import InfoTextCard from './InfoTextCard.vue';
import InfoTrainCard from './InfoTrainCard.vue';
import InfoTrainChoicesCard from './InfoTrainChoicesCard.vue';
import InfoTransferCard from './InfoTransferCard.vue';
import InfoWayCard from './InfoWayCard.vue';
import {
  createDragHandleScrollState,
  isPointerNearScrollTopButton,
  resolveDragHandleScrollState,
  shouldShowScrollTopButton,
} from '../dragHandleScroll.ts';
import type { InfoCardsViewModel } from '../useInfoCardsViewModel.ts';

const props = defineProps<{ model: InfoCardsViewModel }>();
const panelRootRef = ref<HTMLElement | null>(null);
const scrollContainerRef = ref<HTMLElement | null>(null);
const scrollTopButtonRef = ref<HTMLButtonElement | null>(null);
const isDragHandleVisible = ref(true);
const isScrollTopButtonVisible = ref(false);
const isScrollTopButtonEligible = ref(false);
let dragHandleScrollState = createDragHandleScrollState();
let isDesktopPointerNearScrollTopButton = false;
let lastDesktopPointerPosition: { x: number; y: number } | null = null;
let scrollTopButtonHideTimer: ReturnType<typeof setTimeout> | null = null;

const DESKTOP_SCROLL_TOP_HIDE_DELAY_MS = 500;
const MOBILE_SCROLL_TOP_HIDE_DELAY_MS = 1500;

/**
 * 功能：重置拖拽柄为显示状态，并以当前面板位置作为滚动基准。
 * 输入：无。
 * 输出：无。
 * 副作用：更新组件内滚动状态。
 * 边界：滚动容器尚未挂载时以 0 为基准。
 */
function resetDragHandleVisibility(): void {
  dragHandleScrollState = createDragHandleScrollState(scrollContainerRef.value?.scrollTop || 0);
  isDragHandleVisible.value = true;
}

/**
 * 功能：取消等待中的“回到顶部”按钮隐藏任务。
 * 输入：无。
 * 输出：无。
 * 副作用：清除组件持有的计时器。
 * 边界：没有活动计时器时不执行操作。
 */
function clearScrollTopButtonHideTimer(): void {
  if (scrollTopButtonHideTimer === null) return;
  clearTimeout(scrollTopButtonHideTimer);
  scrollTopButtonHideTimer = null;
}

/**
 * 功能：按当前设备类型延迟隐藏“回到顶部”按钮。
 * 输入：无。
 * 输出：无。
 * 副作用：重置隐藏计时器，并在延迟结束后更新按钮可见状态。
 * 边界：鼠标仍接近桌面按钮或按钮保有键盘焦点时保持显示。
 */
function scheduleScrollTopButtonHide(): void {
  clearScrollTopButtonHideTimer();
  const delay = props.model.isMobile
    ? MOBILE_SCROLL_TOP_HIDE_DELAY_MS
    : DESKTOP_SCROLL_TOP_HIDE_DELAY_MS;
  scrollTopButtonHideTimer = setTimeout(() => {
    scrollTopButtonHideTimer = null;
    const isButtonFocused = typeof document !== 'undefined'
      && document.activeElement === scrollTopButtonRef.value;
    if (!isScrollTopButtonEligible.value
      || (!props.model.isMobile && isDesktopPointerNearScrollTopButton)
      || isButtonFocused) return;
    isScrollTopButtonVisible.value = false;
  }, delay);
}

/**
 * 功能：立即隐藏并重置“回到顶部”按钮的临时交互状态。
 * 输入：无。
 * 输出：无。
 * 副作用：清除计时器并更新按钮状态。
 * 边界：可安全重复调用。
 */
function resetScrollTopButtonState(): void {
  clearScrollTopButtonHideTimer();
  isDesktopPointerNearScrollTopButton = false;
  isScrollTopButtonEligible.value = false;
  isScrollTopButtonVisible.value = false;
}

/**
 * 功能：根据最后一次桌面鼠标坐标刷新按钮接近状态。
 * 输入：无。
 * 输出：鼠标是否位于按钮对应的面板底部邻域。
 * 副作用：更新桌面鼠标接近状态。
 * 边界：缺少面板或鼠标坐标时返回 false。
 */
function updateDesktopPointerProximity(): boolean {
  const panelRoot = panelRootRef.value;
  if (!panelRoot || !lastDesktopPointerPosition) {
    isDesktopPointerNearScrollTopButton = false;
    return false;
  }
  isDesktopPointerNearScrollTopButton = isPointerNearScrollTopButton(
    lastDesktopPointerPosition.x,
    lastDesktopPointerPosition.y,
    panelRoot.getBoundingClientRect(),
  );
  return isDesktopPointerNearScrollTopButton;
}

/**
 * 功能：响应信息卡正文滚动，按方向自动隐藏或恢复手机拖拽柄。
 * 输入：滚动事件。
 * 输出：无。
 * 副作用：读取滚动位置并更新拖拽柄可见状态。
 * 边界：桌面模式或事件目标不是元素时忽略。
 */
function handleInfoPanelScroll(event: Event): void {
  if (!(event.currentTarget instanceof HTMLElement)) return;
  const scrollContainer = event.currentTarget;
  isScrollTopButtonEligible.value = shouldShowScrollTopButton(
    scrollContainer.scrollTop,
    scrollContainer.clientHeight,
  );
  if (isScrollTopButtonEligible.value) {
    isScrollTopButtonVisible.value = true;
    const shouldRemainVisible = !props.model.isMobile && updateDesktopPointerProximity();
    if (shouldRemainVisible) clearScrollTopButtonHideTimer();
    else scheduleScrollTopButtonHide();
  } else {
    clearScrollTopButtonHideTimer();
    isScrollTopButtonVisible.value = false;
  }
  if (!props.model.isMobile || props.model.isDragging) return;
  dragHandleScrollState = resolveDragHandleScrollState(dragHandleScrollState, scrollContainer.scrollTop);
  isDragHandleVisible.value = dragHandleScrollState.visible;
}

/**
 * 功能：桌面鼠标靠近面板底部按钮区域时显示“回到顶部”按钮。
 * 输入：窗口鼠标移动事件。
 * 输出：无。
 * 副作用：读取面板边界，并更新按钮可见状态及隐藏计时器。
 * 边界：手机模式、面板未挂载或尚未滚动到显示阈值时忽略。
 */
function handleWindowMouseMove(event: MouseEvent): void {
  if (props.model.isMobile) return;
  lastDesktopPointerPosition = { x: event.clientX, y: event.clientY };
  const wasNear = isDesktopPointerNearScrollTopButton;
  updateDesktopPointerProximity();
  if (!isScrollTopButtonEligible.value) return;
  if (isDesktopPointerNearScrollTopButton) {
    clearScrollTopButtonHideTimer();
    isScrollTopButtonVisible.value = true;
  } else if (wasNear) {
    scheduleScrollTopButtonHide();
  }
}

/**
 * 功能：鼠标离开页面时结束桌面按钮的接近状态。
 * 输入：无。
 * 输出：无。
 * 副作用：在需要时启动桌面端延迟隐藏计时器。
 * 边界：手机模式或鼠标原本不在接近区域时忽略。
 */
function handleDocumentMouseLeave(): void {
  if (props.model.isMobile || !isDesktopPointerNearScrollTopButton) return;
  lastDesktopPointerPosition = null;
  isDesktopPointerNearScrollTopButton = false;
  scheduleScrollTopButtonHide();
}

/**
 * 功能：键盘焦点离开“回到顶部”按钮后恢复自动隐藏。
 * 输入：无。
 * 输出：无。
 * 副作用：按钮仍满足显示阈值时启动延迟隐藏计时器。
 * 边界：按钮已不满足显示阈值时忽略。
 */
function handleScrollTopButtonBlur(): void {
  if (isScrollTopButtonEligible.value) scheduleScrollTopButtonHide();
}

/**
 * 功能：将信息面板平滑滚动回顶部。
 * 输入：无。
 * 输出：无。
 * 副作用：修改信息面板滚动位置；系统偏好减少动态效果时立即跳转。
 * 边界：滚动容器尚未挂载时忽略。
 */
function scrollInfoPanelToTop(): void {
  const scrollContainer = scrollContainerRef.value;
  if (!scrollContainer) return;
  const reduceMotion = typeof window !== 'undefined'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  scrollContainer.scrollTo({
    top: 0,
    behavior: reduceMotion ? 'auto' : 'smooth',
  });
}

/**
 * 功能：开始拖拽面板高度前恢复拖拽柄并转发现有触摸处理。
 * 输入：触摸开始事件。
 * 输出：无。
 * 副作用：重置拖拽柄状态，并可能启动面板高度拖拽。
 * 边界：沿用上层触摸处理函数的边界行为。
 */
function handleDragHandleTouchStart(event: TouchEvent): void {
  resetDragHandleVisibility();
  props.model.onTouchStart(event);
}

watch([() => props.model.isMobile, () => props.model.isDragging, () => props.model.info], resetDragHandleVisibility);
watch([() => props.model.isMobile, () => props.model.info], resetScrollTopButtonState);

onMounted(() => {
  window.addEventListener('mousemove', handleWindowMouseMove, { passive: true });
  document.addEventListener('mouseleave', handleDocumentMouseLeave);
});

onBeforeUnmount(() => {
  clearScrollTopButtonHideTimer();
  window.removeEventListener('mousemove', handleWindowMouseMove);
  document.removeEventListener('mouseleave', handleDocumentMouseLeave);
});
</script>

<style src="../styles/infoCards.css"></style>
