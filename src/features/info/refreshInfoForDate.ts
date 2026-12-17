import type { CoreRuntime, TrainFilterMap, TransferRouteIdMode } from '../../../core/index.ts';
import type { AppInfoPayload, InfoTablePayload, InfoTrainPayload } from '../../presentation/infoTypes.ts';
import type { StationDirectionFilterOption, StationFilterGroup } from '../../presentation/stationTypes.ts';
import { formatDuration, formatDurationCompact } from '../../shared/formatters.ts';
import {
  buildStationSearchResult,
  buildTrainSearchResult,
  buildWaySearchResult,
  resolveTrainReferenceCandidates,
} from '../search/searchUseCases.ts';
import { rebuildTransferInfoPayloadForCore } from '../transfer/transferUseCases.ts';

export interface TransferRefreshFallbackParams {
  startTimeMinutes: number;
  minimumTransferMinutes: number;
  searchWidth: number;
  crossStationSpeedKmh: number;
  allowCrossStationTransfers: boolean;
  routeIdMode: TransferRouteIdMode;
  trainFilter: TrainFilterMap;
}

export interface RefreshInfoForDateResult {
  nextPayload: AppInfoPayload | null;
  pathSelection?: ReturnType<typeof buildTrainSearchResult>['pathSelection'];
  /** `undefined` 表示不修改列车图层高亮；`''` 表示清空高亮；非空表示设置高亮车次 ID。 */
  highlightedTrainId?: string;
}

function mergeStationFilterGroups(
  nextGroups: StationFilterGroup[] | undefined,
  previousGroups: StationFilterGroup[] | undefined,
): StationFilterGroup[] | undefined {
  if (!nextGroups?.length || !previousGroups?.length) return nextGroups;
  return nextGroups.map((group, index) => {
    const previousGroup = previousGroups[index];
    if (!previousGroup) return group;
    const prevActiveById = new Map(previousGroup.options.map((opt) => [opt.id, opt.active] as const));
    const options = group.options.map((opt) => ({
      ...opt,
      active: prevActiveById.get(opt.id) ?? opt.active,
    }));
    const hasAnyActive = options.some((opt) => opt.active);
    return {
      ...group,
      options: hasAnyActive ? options : options.map((opt) => ({ ...opt, active: true })),
    };
  });
}

function mergeDirectionFilters(
  nextOptions: StationDirectionFilterOption[] | undefined,
  previousOptions: StationDirectionFilterOption[] | undefined,
): StationDirectionFilterOption[] | undefined {
  if (!nextOptions?.length || !previousOptions?.length) return nextOptions;
  const prevActiveByKey = new Map(previousOptions.map((opt) => [opt.key, opt.active] as const));
  const merged = nextOptions.map((opt) => ({
    ...opt,
    active: prevActiveByKey.get(opt.key) ?? opt.active,
  }));
  const hasAnyActive = merged.some((opt) => opt.active && opt.count > 0);
  return hasAnyActive ? merged : merged.map((opt) => ({ ...opt, active: true }));
}

function extractCanonicalTrainId(payload: InfoTrainPayload): string {
  if (payload.canonicalId) return payload.canonicalId;
  const atIndex = payload.trainId.indexOf('@');
  return atIndex > 0 ? payload.trainId.slice(0, atIndex) : payload.trainId;
}

/**
 * 功能：在开行日期切换后，根据当前详情卡片模式就地重新计算展示载荷，保持卡片不关闭、筛选与层级尽量延续。
 * 副作用：无；不修改输入载荷、不操作地图或历史栈。
 */
export function refreshInfoPayloadForDate(params: {
  core: CoreRuntime;
  current: AppInfoPayload;
  trainTableFilter: TrainFilterMap;
  transferFallbackParams: TransferRefreshFallbackParams;
}): RefreshInfoForDateResult {
  const { core, current, trainTableFilter, transferFallbackParams } = params;
  if (!core.trains) return { nextPayload: null };

  if (current.mode === 'text' || current.mode === 'rail' || current.mode === 'route') {
    return { nextPayload: null };
  }

  if (current.mode === 'table') {
    const stations = current.queryStations?.length
      ? current.queryStations
      : (current.stationQueryGroups?.map((group) => group.matchedStationIds).filter((ids) => ids.length > 0) ?? []);
    if (stations.length === 0) return { nextPayload: null };
    const result = buildStationSearchResult({ core, stations });
    if (result.infoPayload) {
      const merged: InfoTablePayload = {
        ...result.infoPayload,
        sortBy: current.sortBy,
        sortDir: current.sortDir,
        ...(current.separateStationDirections !== undefined
          ? { separateStationDirections: current.separateStationDirections }
          : {}),
      };
      const mergedStationGroups = mergeStationFilterGroups(
        result.infoPayload.stationFilterGroups,
        current.stationFilterGroups,
      );
      if (mergedStationGroups) merged.stationFilterGroups = mergedStationGroups;
      const mergedCombined = mergeDirectionFilters(
        result.infoPayload.stationDirectionFilters,
        current.stationDirectionFilters,
      );
      if (mergedCombined) merged.stationDirectionFilters = mergedCombined;
      const mergedArrival = mergeDirectionFilters(
        result.infoPayload.stationArrivalDirectionFilters,
        current.stationArrivalDirectionFilters,
      );
      if (mergedArrival) merged.stationArrivalDirectionFilters = mergedArrival;
      const mergedDeparture = mergeDirectionFilters(
        result.infoPayload.stationDepartureDirectionFilters,
        current.stationDepartureDirectionFilters,
      );
      if (mergedDeparture) merged.stationDepartureDirectionFilters = mergedDeparture;
      return { nextPayload: merged };
    }
    const emptyPayload: InfoTablePayload = {
      ...current,
      trainTable: {},
      ...(current.tableMode === 'station'
        ? {
            stationDirectionFilters: [],
            stationArrivalDirectionFilters: [],
            stationDepartureDirectionFilters: [],
          }
        : {}),
    };
    return { nextPayload: emptyPayload };
  }

  if (current.mode === 'train') {
    const canonicalId = extractCanonicalTrainId(current);
    const activeCandidates = resolveTrainReferenceCandidates(core, canonicalId);
    if (activeCandidates.length > 1) {
      const choicesResult = buildTrainSearchResult({
        core,
        trainReference: canonicalId,
        trainTableFilter,
        formatDuration,
        formatDurationCompact,
      });
      if (choicesResult.choicesPayload) {
        return {
          nextPayload: choicesResult.choicesPayload,
          highlightedTrainId: '',
        };
      }
    }
    if (activeCandidates.length === 1) {
      const trainResult = buildTrainSearchResult({
        core,
        trainReference: activeCandidates[0]!.id,
        trainTableFilter,
        formatDuration,
        formatDurationCompact,
      });
      if (trainResult.infoPayload) {
        return {
          nextPayload: {
            ...trainResult.infoPayload,
            routeDetailLevel: current.routeDetailLevel,
          },
          ...(trainResult.pathSelection ? { pathSelection: trainResult.pathSelection } : {}),
          highlightedTrainId: trainResult.highlightedTrainId ?? '',
        };
      }
    }

    const variants = core.trains.trainVariantsByCanonicalId?.get(canonicalId);
    if (variants?.length) {
      const firstOperatingDate = current.operatingDates?.[0];
      const chosenVariant = variants.find((variant) => variant.id === current.trainId)
        ?? (firstOperatingDate
          ? variants.find((variant) => variant.serviceOperatingDates?.[0] === firstOperatingDate)
          : undefined)
        ?? variants[0]!;
      const variantResult = buildTrainSearchResult({
        core,
        trainReference: chosenVariant.id,
        trainTableFilter,
        formatDuration,
        formatDurationCompact,
      });
      if (variantResult.infoPayload) {
        return {
          nextPayload: {
            ...variantResult.infoPayload,
            routeDetailLevel: current.routeDetailLevel,
          },
          ...(variantResult.pathSelection ? { pathSelection: variantResult.pathSelection } : {}),
          highlightedTrainId: variantResult.highlightedTrainId ?? '',
        };
      }
    }

    const { serviceSummary: _staleSummary, ...restTrain } = current;
    const inactivePayload: InfoTrainPayload = {
      ...restTrain,
      canonicalId,
      ...(core.trains.activeDate ? { activeDate: core.trains.activeDate } : {}),
      ...(core.trains.availableDates ? { availableDates: core.trains.availableDates } : {}),
      queryDates: [],
    };
    return {
      nextPayload: inactivePayload,
      highlightedTrainId: '',
    };
  }

  if (current.mode === 'train-choices') {
    const result = buildTrainSearchResult({
      core,
      trainReference: current.query,
      trainTableFilter,
      formatDuration,
      formatDurationCompact,
    });
    if (result.choicesPayload) {
      return {
        nextPayload: result.choicesPayload,
        highlightedTrainId: '',
      };
    }
    if (result.infoPayload) {
      return {
        nextPayload: result.infoPayload,
        ...(result.pathSelection ? { pathSelection: result.pathSelection } : {}),
        highlightedTrainId: result.highlightedTrainId ?? '',
      };
    }
    return {
      nextPayload: {
        ...current,
        ...(core.trains.activeDate ? { activeDate: core.trains.activeDate } : {}),
        choices: [],
      },
      highlightedTrainId: '',
    };
  }

  if (current.mode === 'way') {
    const result = buildWaySearchResult({
      core,
      wayIds: [current.id],
      selectedCoordinate: current.selectedCoordinate ?? null,
    });
    return { nextPayload: result.infoPayload ?? null };
  }

  if (current.mode === 'transfer') {
    const nextPayload = rebuildTransferInfoPayloadForCore({
      core,
      previous: current,
      fallbackParams: transferFallbackParams,
      formatDurationCompact,
    });
    return { nextPayload };
  }

  return { nextPayload: null };
}
