import { computed, ref, shallowRef, triggerRef, watch } from 'vue';
import type { Ref } from 'vue';
import {
  buildEmptyInfoTextPayload,
  extractRehighlightRequest,
  hasDisplayableInfoContent,
} from '../../features/info/infoPayload.ts';
import type {
  AppInfoPayload,
  InfoRoutePayload,
  InfoTrainPayload,
} from '../../presentation/infoTypes.ts';

type AnyRef<T> = Ref<T>;

interface SearchPanelHistoryEntry<Snapshot> {
  kind: 'search-panel';
  snapshot: Snapshot;
}

interface StatisticsPanelHistoryEntry {
  kind: 'statistics-panel';
}

type AppHistoryEntry<Snapshot> = AppInfoPayload | SearchPanelHistoryEntry<Snapshot> | StatisticsPanelHistoryEntry;
type RouteLikeInfoPayload = InfoRoutePayload | InfoTrainPayload;

/** 表单拥有者提供捕获、比较和恢复；历史协调不读取表单字段。 */
export interface SearchHistoryPort<Snapshot> {
  visible: AnyRef<boolean>;
  close: () => void;
  captureSnapshot: () => Snapshot;
  restoreSnapshot: (snapshot: Snapshot) => void;
  areSnapshotsEqual: (left: Snapshot, right: Snapshot) => boolean;
  focusInput: () => void | Promise<void>;
}

interface AppHistoryParams<Snapshot> {
  search: SearchHistoryPort<Snapshot>;
  statistics?: { visible: AnyRef<boolean> };
  routeDetailLevel: AnyRef<number>;
  clearSelection: () => void;
  /** 展示已有载荷并返回可刷新后的载荷；不得写入历史或调用查询 UI 动作。 */
  restoreInfo: (payload: AppInfoPayload) => AppInfoPayload;
}

function isRouteLikeInfoPayload(payload: AppInfoPayload): payload is RouteLikeInfoPayload {
  return payload.mode === 'route' || payload.mode === 'train';
}

/**
 * 功能：封装详情历史、搜索快照和统计弹窗返回入口。
 * 副作用：
 * - 更新 `info`、搜索表单 ref 和历史栈；
 * - 恢复历史项时可能重置地图高亮并调用地图展示动作。
 */
export function useAppHistory<Snapshot>(params: AppHistoryParams<Snapshot>) {
  const { search, statistics, routeDetailLevel, clearSelection, restoreInfo } = params;
  const { visible: showSearchModal, close: closeSearchModal } = search;

  const info = shallowRef<AppInfoPayload>({
    mode: 'text',
    text: '正在加载数据...',
  });
  const infoHistoryEntries = shallowRef<AppHistoryEntry<Snapshot>[]>([]);
  const infoHistoryIndex = ref(-1);
  const restoreSearchModalOnInfoClear = ref(false);
  const canGoInfoBack = computed(() => infoHistoryIndex.value > 0);
  const canGoInfoForward = computed(() => (
    infoHistoryIndex.value >= 0 && infoHistoryIndex.value < infoHistoryEntries.value.length - 1
  ));
  const hasInfoContent = computed(() => hasDisplayableInfoContent(info.value));

  // 搜索或统计覆盖详情时，保留底下详情对应的历史位置。
  let displayedInfoHistoryIndex = -1;

  /**
   * 功能：判断历史项是否为搜索面板快照。
   * 副作用：无。
   * @param {AppHistoryEntry<Snapshot> | undefined} entry
   * @returns {entry is SearchPanelHistoryEntry}
   */
  const isSearchPanelHistoryEntry = (entry: AppHistoryEntry<Snapshot> | undefined): entry is SearchPanelHistoryEntry<Snapshot> => (
    entry !== undefined && 'kind' in entry && entry.kind === 'search-panel'
  );
  const isStatisticsPanelHistoryEntry = (entry: AppHistoryEntry<Snapshot> | undefined): entry is StatisticsPanelHistoryEntry => (
    entry !== undefined && 'kind' in entry && entry.kind === 'statistics-panel'
  );
  const isInfoHistoryEntry = (entry: AppHistoryEntry<Snapshot> | undefined): entry is AppInfoPayload => (
    entry !== undefined && 'mode' in entry
  );

  watch(showSearchModal, (visible) => {
    if (visible || !isSearchPanelHistoryEntry(infoHistoryEntries.value[infoHistoryIndex.value])) return;
    const displayedEntry = infoHistoryEntries.value[displayedInfoHistoryIndex];
    if (isInfoHistoryEntry(displayedEntry)) {
      infoHistoryIndex.value = displayedInfoHistoryIndex;
    }
  });
  if (statistics) {
    watch(statistics.visible, (visible) => {
      if (visible || !isStatisticsPanelHistoryEntry(infoHistoryEntries.value[infoHistoryIndex.value])) return;
      if (isInfoHistoryEntry(infoHistoryEntries.value[displayedInfoHistoryIndex])) {
        infoHistoryIndex.value = displayedInfoHistoryIndex;
      }
    });
  }

  /**
   * 功能：构建当前搜索面板的历史快照，用于从结果页回退。
   * 副作用：无。
   * @returns {SearchPanelHistoryEntry<Snapshot>}
   */
  const buildSearchPanelHistoryEntry = (): SearchPanelHistoryEntry<Snapshot> => ({
    kind: 'search-panel',
    snapshot: search.captureSnapshot(),
  });

  /**
   * 功能：在从搜索面板进入结果页前记录当前搜索状态，便于后退恢复。
   * 副作用：更新 `infoHistoryEntries` 与 `infoHistoryIndex`。
   * @returns {void}
   */
  const pushSearchPanelHistoryEntry = () => {
    const nextEntry = buildSearchPanelHistoryEntry();
    const nextEntries = infoHistoryEntries.value.slice(0, infoHistoryIndex.value + 1);
    const currentEntry = nextEntries[nextEntries.length - 1];
    if (isSearchPanelHistoryEntry(currentEntry) && search.areSnapshotsEqual(currentEntry.snapshot, nextEntry.snapshot)) {
      infoHistoryEntries.value = nextEntries;
      infoHistoryIndex.value = nextEntries.length - 1;
      return;
    }
    nextEntries.push(nextEntry);
    infoHistoryEntries.value = nextEntries;
    infoHistoryIndex.value = nextEntries.length - 1;
  };

  /**
   * 功能：若当前处于搜索面板，则先记录搜索快照再进入结果页。
   * 副作用：可能写入搜索面板历史项。
   * @returns {void}
   */
  const rememberSearchPanelBeforeInfoTransition = () => {
    if (!showSearchModal.value) return;
    pushSearchPanelHistoryEntry();
  };

  /** 从统计排行进入详情前保留返回入口；统计组件自行保留展开和滚动状态。 */
  const rememberStatisticsPanelBeforeInfoTransition = () => {
    if (!statistics?.visible.value) return;
    if (showSearchModal.value) {
      pushSearchPanelHistoryEntry();
      restoreSearchModalOnInfoClear.value = true;
      closeSearchModal();
    }
    if (isStatisticsPanelHistoryEntry(infoHistoryEntries.value[infoHistoryIndex.value])) return;
    const nextEntries = infoHistoryEntries.value.slice(0, infoHistoryIndex.value + 1);
    nextEntries.push({ kind: 'statistics-panel' });
    infoHistoryEntries.value = nextEntries;
    infoHistoryIndex.value = nextEntries.length - 1;
  };

  watch(routeDetailLevel, (level) => {
    if (isRouteLikeInfoPayload(info.value)) {
      info.value.routeDetailLevel = level;
      triggerRef(info);
    }
  });

  /**
   * 功能：将可展示的详情载荷写入历史栈，并在分叉时截断前进分支。
   * 副作用：更新 `infoHistoryEntries` 与 `infoHistoryIndex`。
   * @param {AppInfoPayload} payload
   * @returns {void}
   */
  const pushInfoHistoryEntry = (payload: AppInfoPayload) => {
    if (!hasDisplayableInfoContent(payload)) return;

    const nextEntries = infoHistoryEntries.value.slice(0, infoHistoryIndex.value + 1);
    nextEntries.push(payload);
    infoHistoryEntries.value = nextEntries;
    infoHistoryIndex.value = nextEntries.length - 1;
    displayedInfoHistoryIndex = infoHistoryIndex.value;
  };

  /**
   * @param {AppInfoPayload} payload
   * @returns {void}
   */
  const setInfo = (payload: AppInfoPayload) => {
    if (statistics) statistics.visible.value = false;
    if (showSearchModal.value) {
      pushSearchPanelHistoryEntry();
      restoreSearchModalOnInfoClear.value = true;
    }
    info.value = payload;
    showSearchModal.value = false;
    if (isRouteLikeInfoPayload(payload) && typeof payload.routeDetailLevel === 'number') {
      routeDetailLevel.value = payload.routeDetailLevel;
    }
    pushInfoHistoryEntry(payload);
  };

  /**
   * 功能：在不新增历史记录且不关闭搜索面板的前提下，就地替换当前详情载荷（例如切日后的实时刷新）。
   * 副作用：更新 `info` 及对应历史槽位中的载荷。
   */
  const replaceCurrentInfo = (payload: AppInfoPayload) => {
    info.value = payload;
    if (isRouteLikeInfoPayload(payload) && typeof payload.routeDetailLevel === 'number') {
      routeDetailLevel.value = payload.routeDetailLevel;
    }
    const targetIndex = isInfoHistoryEntry(infoHistoryEntries.value[infoHistoryIndex.value])
      ? infoHistoryIndex.value
      : (isInfoHistoryEntry(infoHistoryEntries.value[displayedInfoHistoryIndex])
        ? displayedInfoHistoryIndex
        : -1);
    if (targetIndex >= 0) {
      const nextEntries = [...infoHistoryEntries.value];
      nextEntries[targetIndex] = payload;
      infoHistoryEntries.value = nextEntries;
    }
  };

  /**
   * @param {string} text
   * @returns {void}
   */
  const setInfoText = (text: string) => {
    setInfo({ mode: 'text', text });
  };

  /**
   * 功能：清除“关闭详情时恢复搜索面板”的标记。
   * 副作用：更新 `restoreSearchModalOnInfoClear`。
   * @returns {void}
   */
  const disableSearchModalRestore = () => {
    restoreSearchModalOnInfoClear.value = false;
  };

  /**
   * 功能：关闭搜索面板并记录详情清空时是否需要恢复搜索面板。
   * 副作用：更新搜索面板可见状态与恢复标记。
   * @returns {void}
   */
  const closeSearchModalForInfoTransition = () => {
    restoreSearchModalOnInfoClear.value = restoreSearchModalOnInfoClear.value || showSearchModal.value;
    closeSearchModal();
  };

  /** 功能：清空历史及其游标；副作用为修改本协调器状态，不清理地图。 */
  const clearInfoHistory = () => {
    infoHistoryEntries.value = [];
    infoHistoryIndex.value = -1;
    displayedInfoHistoryIndex = -1;
  };

  /** 功能：清空详情、历史和地图选择，并按进入详情前的状态恢复搜索面板。 */
  const clearInfo = () => {
    if (statistics) statistics.visible.value = false;
    info.value = buildEmptyInfoTextPayload();
    clearInfoHistory();
    clearSelection();
    const shouldRestoreSearchModal = restoreSearchModalOnInfoClear.value;
    restoreSearchModalOnInfoClear.value = false;
    if (shouldRestoreSearchModal) {
      showSearchModal.value = true;
      void search.focusInput();
    } else {
      showSearchModal.value = false;
    }
  };

  /**
   * 功能：在不写入历史栈的情况下恢复指定详情页与地图状态。
   * 副作用：可能更新搜索面板、`info`、`routeDetailLevel` 与地图高亮/标注。
   * @param {AppHistoryEntry<Snapshot> | undefined} payload
   * @returns {void}
   */
  const restoreInfoHistoryEntry = (payload: AppHistoryEntry<Snapshot> | undefined) => {
    if (!payload) return;
    if (statistics) statistics.visible.value = isStatisticsPanelHistoryEntry(payload);
    if (isStatisticsPanelHistoryEntry(payload)) {
      showSearchModal.value = false;
      return;
    }
    if (isSearchPanelHistoryEntry(payload)) {
      search.restoreSnapshot(payload.snapshot);
      restoreSearchModalOnInfoClear.value = false;
      showSearchModal.value = true;
      void search.focusInput();
      return;
    }

    showSearchModal.value = false;
    info.value = restoreInfo(payload);
    if (isRouteLikeInfoPayload(payload)) {
      routeDetailLevel.value = payload.routeDetailLevel ?? 1;
    }
  };

  /**
   * 功能：按历史索引切换详情页。
   * 副作用：更新 `infoHistoryIndex` 并恢复目标详情的地图上下文。
   * @param {number} nextIndex
   * @returns {void}
   */
  const navigateInfoHistory = (nextIndex: number) => {
    const targetPayload = infoHistoryEntries.value[nextIndex];
    if (!targetPayload) return;
    infoHistoryIndex.value = nextIndex;
    restoreInfoHistoryEntry(targetPayload);
    if (isInfoHistoryEntry(targetPayload)) displayedInfoHistoryIndex = nextIndex;
  };

  /**
   * 功能：回退到上一条详情历史。
   * 副作用：更新详情面板与地图状态。
   * @returns {void}
   */
  const goInfoBack = () => {
    if (!canGoInfoBack.value) return;
    navigateInfoHistory(infoHistoryIndex.value - 1);
  };

  /**
   * 功能：前进到下一条详情历史。
   * 副作用：更新详情面板与地图状态。
   * @returns {void}
   */
  const goInfoForward = () => {
    if (!canGoInfoForward.value) return;
    navigateInfoHistory(infoHistoryIndex.value + 1);
  };

  /**
   * 功能：按当前详情载荷恢复路径或车次的强高亮。
   * 副作用：重绘地图高亮、方向箭头和站点标注，不新增历史记录。
   */
  const rehighlightCurrentRoute = () => {
    if (!extractRehighlightRequest(info.value)) return;
    restoreInfo(info.value);
  };

  /**
   * 功能：切换路径展示层级并重新高亮当前路线。
   * 副作用：更新 `routeDetailLevel`，并触发地图高亮刷新。
   * @param {0 | 1 | 2} level
   * @returns {void}
   */
  const setRouteDetailLevel = (level: 0 | 1 | 2) => {
    routeDetailLevel.value = level;
    rehighlightCurrentRoute();
  };

  return {
    info,
    hasInfoContent,
    canGoInfoBack,
    canGoInfoForward,
    rememberSearchPanelBeforeInfoTransition,
    rememberStatisticsPanelBeforeInfoTransition,
    disableSearchModalRestore,
    closeSearchModalForInfoTransition,
    setInfo,
    replaceCurrentInfo,
    setInfoText,
    clearInfo,
    goInfoBack,
    goInfoForward,
    setRouteDetailLevel,
    rehighlightCurrentRoute,
  };
}
