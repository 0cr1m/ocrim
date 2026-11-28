import { ref, onMounted, onUnmounted } from 'vue';
import { createBaseTrainTypeFilterPreset } from '../../features/search/filterPresets.ts';
import { useSearchSession } from '../../features/search/useSearchSession.ts';

/**
 * 功能：封装 App 的 UI 运行态（面板、输入、移动端拖拽）。
 * 副作用：
 * - 注册/注销 `window.resize`；
 * - 注册/注销触摸拖拽事件。
 */
export function useAppUiState() {
  const isMobile = ref(window.matchMedia('(max-width: 767px)').matches);

  const mouseAt = ref(null);

  const panelRef = ref<HTMLElement | null>(null);
  const panelHeight = ref(350);
  const isDragging = ref(false);
  const startY = ref(0);
  const startHeight = ref(0);

  const onTouchStart = (e: TouchEvent) => {
    if (!isMobile.value) return;
    const touch = e.touches[0];
    if (!touch) return;
    isDragging.value = true;
    startY.value = touch.clientY;
    startHeight.value = panelRef.value?.offsetHeight || panelHeight.value;
    document.addEventListener('touchmove', onTouchMove, { passive: false });
    document.addEventListener('touchend', onTouchEnd);
    document.addEventListener('touchcancel', onTouchEnd);
  };

  const onTouchMove = (e: TouchEvent) => {
    if (!isDragging.value) return;
    const touch = e.touches[0];
    if (!touch) return;
    const deltaY = startY.value - touch.clientY;
    let newHeight = startHeight.value + deltaY;

    const maxHeight = window.innerHeight - 60;
    const minHeight = 100;

    if (newHeight < minHeight) newHeight = minHeight;
    if (newHeight > maxHeight) newHeight = maxHeight;

    panelHeight.value = newHeight;
    e.preventDefault();
  };

  const onTouchEnd = () => {
    isDragging.value = false;
    document.removeEventListener('touchmove', onTouchMove);
    document.removeEventListener('touchend', onTouchEnd);
    document.removeEventListener('touchcancel', onTouchEnd);
  };

  const quickActionStates = ref({
    locate: false,
    train: false,
    legend: false,
  });

  const searchSession = useSearchSession();
  const routeDetailLevel = ref(2);
  const trainTableFliter = ref(createBaseTrainTypeFilterPreset());

  const checkMobile = () => {
    const mobile = window.matchMedia('(max-width: 767px)').matches;
    if (isMobile.value !== mobile) {
      isMobile.value = mobile;
    }
  };

  onMounted(() => {
    window.addEventListener('resize', checkMobile);
  });

  onUnmounted(() => {
    window.removeEventListener('resize', checkMobile);
    onTouchEnd();
  });

  return {
    appShellState: {
      isMobile,
      quickActionStates,
      checkMobile,
    },
    searchSession,
    infoSession: {
      routeDetailLevel,
      trainTableFliter,
    },
    mapSelection: {
      mouseAt,
      panelRef,
      panelHeight,
      isDragging,
      onTouchStart,
      onTouchMove,
      onTouchEnd,
    },
  };
}
