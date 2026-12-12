import { getTrainDisplayName } from '../rules/trainIdentity.ts';
/** 多日日历（及旧单日重复）时刻表的正向 FVT、反向 LVT 和全天最早到达时间窗口。 */
import FastPriorityQueue from 'fastpriorityqueue';
import {
  createTransferContext,
  hasTransferPath,
  resolveNextActiveDayOffset,
  resolvePrevActiveDayOffset,
} from './indexes.ts';
import { finishSteps } from '../internal/cooperative.ts';
import type { TransferContext, TransferTrainSource, TransferCalcOptions, StationInput } from './models.ts';
import type { TrainFilterMap, MinimalTransferTimeRange, TransferTimeJourneyLeg } from '../types.ts';
export type { MinimalTransferTimeRange } from '../types.ts';

const DAY = 1440;
type QueueEntry = { station: number; time: number; ridden: boolean };
interface JourneyNode { previous: JourneyNode | null; leg: TransferTimeJourneyLeg }
interface JourneyEntry { station: number; time: number; rides: number; parent: JourneyNode | null }

export interface TransferTimeOptions extends TransferCalcOptions {
  /** 已覆盖的出发分钟比例，0 至 1。 */
  onProgress?: (fraction: number) => void;
  /** 方案保持最早到达与 LVT 最晚出发，再最小化乘车段数。 */
  includeJourneys?: boolean;
}

function ids(context: TransferContext, input: StationInput): number[] {
  return [...new Set(typeof input === 'string' ? [input] : input)]
    .flatMap(id => { const index = context.stationIndexById.get(id); return index === undefined ? [] : [index]; });
}

function table(context: TransferContext, fill: number): Float64Array {
  return new Float64Array(context.stationCount).fill(fill);
}

function asMap(context: TransferContext, values: Float64Array): Map<string, number> {
  return new Map(context.stationIds.map((id, index) => [id, values[index]!]));
}

function walkingMinutes(distance: number, speed: number): number {
  return Math.ceil(distance * 60 / (speed * 1000));
}

function validate(transferTime: number, speed: number): void {
  if (!Number.isFinite(transferTime) || transferTime < 0) throw new RangeError('minimumTransferMinutes must be nonnegative.');
  if (!Number.isFinite(speed) || speed <= 0) throw new RangeError('crossStationSpeedKmh must be positive.');
}

/** 两层状态分别表示尚未乘车、已经乘车；只返回至少乘过一趟列车的物理到达时间。 */
function* firstVisitSteps(context: TransferContext, sources: number[], start: number, transferTime: number, speed: number,
  targets?: number[]): Generator<void, Float64Array> {
  const beforeRide = table(context, Infinity);
  const afterRide = table(context, Infinity);
  const arrivals = table(context, Infinity);
  const targetMask = new Set(targets);
  let bestArrival = Infinity;
  const visit = (station: number, arrival: number): void => {
    if (arrival >= arrivals[station]!) return;
    arrivals[station] = arrival;
    if (targetMask.has(station) && arrival < bestArrival) bestArrival = arrival;
  };
  const queue = new FastPriorityQueue<QueueEntry>((left, right) => left.time < right.time);
  const boarded: Array<Map<number, number> | undefined> = [];
  const relax = (station: number, time: number, ridden: boolean): void => {
    const values = ridden ? afterRide : beforeRide;
    if (time >= values[station]!) return;
    values[station] = time;
    queue.add({ station, time, ridden });
  };
  for (const station of sources) relax(station, start, false);
  let work = 0;
  while (!queue.isEmpty()) {
    const current = queue.poll()!;
    if (current.time !== (current.ridden ? afterRide : beforeRide)[current.station]) continue;
    if (current.time >= bestArrival) break;
    for (const edge of context.sameCityTransferEdgesById[current.station] ?? []) {
      const arrival = current.time + walkingMinutes(edge.distance, speed);
      if (current.ridden) visit(edge.stationId, arrival);
      relax(edge.stationId, arrival, current.ridden);
      if (++work % 2048 === 0) yield;
    }
    for (const train of context.stationTrainsById[current.station] ?? []) {
      const activeDay = resolveNextActiveDayOffset(context, train.templateIndex, Math.ceil((current.time - train.leave) / DAY));
      if (activeDay === null) continue;
      const offset = activeDay * DAY;
      const instances = boarded[train.templateIndex] ??= new Map<number, number>();
      const scannedFrom = instances.get(offset) ?? train.stops.length;
      if (train.stationId >= scannedFrom) continue;
      instances.set(offset, train.stationId);
      // 同一车次实例的后缀已被覆盖，只补扫更早上车后新增的部分，包含旧上车站。
      for (let index = train.stationId + 1; index <= Math.min(scannedFrom, train.stops.length - 1); index++) {
        const station = train.stopStationIds[index]!;
        const arrival = train.stops[index]!.arrive + offset;
        if (arrival > bestArrival) break;
        visit(station, arrival);
        // 首次上车无中转缓冲；下车后再乘车/出站才加入一次缓冲。同车续乘直接扫描后续站。
        relax(station, arrival + transferTime, true);
        if (++work % 2048 === 0) yield;
      }
    }
    if (++work % 2048 === 0) yield;
  }
  return arrivals;
}

/** 固定 LVT 最晚出发与 FVT 到达上限，优先最少乘车段数；步行和同车续乘不增加换乘次数。 */
function* fewestRidesJourneySteps(context: TransferContext, sources: number[], targets: number[], start: number,
  deadline: number, transferTime: number, speed: number): Generator<void, TransferTimeJourneyLeg[]> {
  const targetMask = new Set(targets);
  const readyByRides: Float64Array[] = [];
  const settled = [table(context, Infinity), table(context, Infinity)];
  const queue = new FastPriorityQueue<JourneyEntry>((left, right) => left.rides < right.rides
    || (left.rides === right.rides && left.time < right.time));
  const boarded: Array<Map<number, number> | undefined> = [];
  let bestRides = Infinity;
  const journeyEnd: { node: JourneyNode | null } = { node: null };
  const extend = (previous: JourneyNode | null, kind: 'train' | 'cross', from: number, to: number, leave: number, arrive: number,
    trainId?: string, trainName?: string): JourneyNode => ({ previous, leg: {
    kind, fromStationId: context.stationIds[from]!, toStationId: context.stationIds[to]!,
    from: context.stationsById?.get(context.stationIds[from]!)?.name ?? context.stationIds[from]!,
    to: context.stationsById?.get(context.stationIds[to]!)?.name ?? context.stationIds[to]!, leave, arrive,
    ...(trainId ? { trainId, trainName: trainName ?? trainId } : {}),
  } });
  const canRelax = (station: number, time: number, rides: number): boolean => time <= deadline && rides < bestRides
    && time < settled[rides > 0 ? 1 : 0]![station]! && time < (readyByRides[rides]?.[station] ?? Infinity);
  const relax = (station: number, time: number, rides: number, parent: JourneyNode | null): void => {
    if (!canRelax(station, time, rides)) return;
    (readyByRides[rides] ??= table(context, Infinity))[station] = time;
    queue.add({ station, time, rides, parent });
  };
  for (const station of sources) relax(station, start, 0, null);
  let work = 0;
  while (!queue.isEmpty()) {
    const current = queue.poll()!;
    if (++work % 2048 === 0) yield;
    if (current.rides >= bestRides) break;
    const layer = settled[current.rides > 0 ? 1 : 0]!;
    if (current.time !== readyByRides[current.rides]![current.station] || current.time >= layer[current.station]!) continue;
    // 只用已出队的更少/相同乘车段数状态剪枝；较晚到站但少换乘的状态仍须保留。
    layer[current.station] = current.time;
    for (const edge of context.sameCityTransferEdgesById[current.station] ?? []) {
      const arrival = current.time + walkingMinutes(edge.distance, speed);
      const goal = current.rides > 0 && targetMask.has(edge.stationId) && arrival <= deadline;
      if (goal || canRelax(edge.stationId, arrival, current.rides)) {
        const parent = extend(current.parent, 'cross', current.station, edge.stationId, current.time, arrival);
        if (goal) { bestRides = current.rides; journeyEnd.node = parent; }
        relax(edge.stationId, arrival, current.rides, parent);
      }
      if (++work % 2048 === 0) yield;
    }
    const rides = current.rides + 1;
    if (rides >= bestRides) continue;
    for (const train of context.stationTrainsById[current.station] ?? []) {
      if (rides >= bestRides) break;
      if (++work % 2048 === 0) yield;
      const activeDay = resolveNextActiveDayOffset(context, train.templateIndex, Math.ceil((current.time - train.leave) / DAY));
      if (activeDay === null) continue;
      const offset = activeDay * DAY;
      const instances = boarded[train.templateIndex] ??= new Map<number, number>();
      const scannedFrom = instances.get(offset) ?? train.stops.length;
      if (train.stationId >= scannedFrom) continue;
      instances.set(offset, train.stationId);
      // 队列按乘车段数排序，已扫描的实例后缀必定使用不更多的乘车段数。
      for (let index = train.stationId + 1; index <= Math.min(scannedFrom, train.stops.length - 1); index++) {
        const station = train.stopStationIds[index]!, arrival = train.stops[index]!.arrive + offset;
        if (arrival > deadline || rides >= bestRides) break;
        const goal = targetMask.has(station);
        if (goal || canRelax(station, arrival + transferTime, rides)) {
          const parent = extend(current.parent, 'train', current.station, station, train.leave + offset, arrival, train.trainId, getTrainDisplayName(train.train.name, train.train.numberFull));
          if (goal) { bestRides = rides; journeyEnd.node = parent; }
          relax(station, arrival + transferTime, rides, parent);
        }
        if (++work % 2048 === 0) yield;
      }
    }
  }
  if (!journeyEnd.node) throw new Error('Latest departure did not yield a journey');
  const journey: TransferTimeJourneyLeg[] = [];
  for (let node: JourneyNode | null = journeyEnd.node; node; node = node.previous) journey.push(node.leg);
  return journey.reverse();
}

/** 逆转同一两层网络：目标列车到达无需额外缓冲，源点读取尚未乘车层。 */
function* lastVisitSteps(context: TransferContext, targets: number[], deadline: number, transferTime: number, speed: number, sources?: number[]): Generator<void, Float64Array> {
  const beforeRide = table(context, -Infinity);
  const afterRide = table(context, -Infinity);
  if (!Number.isFinite(deadline)) return beforeRide;
  const targetMask = new Set(targets);
  const sourceMask = new Set(sources);
  let bestDeparture = -Infinity;
  const queue = new FastPriorityQueue<QueueEntry>((left, right) => left.time > right.time);
  const alighted: Array<Map<number, number> | undefined> = [];
  const relax = (station: number, time: number, ridden: boolean): void => {
    const values = ridden ? afterRide : beforeRide;
    if (time <= values[station]!) return;
    values[station] = time;
    if (!ridden && sourceMask.has(station)) bestDeparture = Math.max(bestDeparture, time);
    queue.add({ station, time, ridden });
  };
  for (const station of targets) relax(station, deadline, true);
  let work = 0;
  while (!queue.isEmpty()) {
    const current = queue.poll()!;
    if (current.time !== (current.ridden ? afterRide : beforeRide)[current.station]) continue;
    if (current.time <= bestDeparture) break;
    for (const edge of context.sameCityTransferEdgesById[current.station] ?? []) {
      relax(edge.stationId, current.time - walkingMinutes(edge.distance, speed), current.ridden);
      if (++work % 2048 === 0) yield;
    }
    if (current.ridden) {
      const arrivalLimit = targetMask.has(current.station) ? Math.max(deadline, current.time - transferTime) : current.time - transferTime;
      for (const train of context.stationTrainsById[current.station] ?? []) {
        const activeDay = resolvePrevActiveDayOffset(context, train.templateIndex, Math.floor((arrivalLimit - train.arrive) / DAY));
        if (activeDay === null) continue;
        const offset = activeDay * DAY;
        const instances = alighted[train.templateIndex] ??= new Map<number, number>();
        const scannedTo = instances.get(offset) ?? -1;
        if (train.stationId <= scannedTo) continue;
        instances.set(offset, train.stationId);
        // 反向同理：较晚下车能覆盖此前的前缀，只补扫新增区间。
        for (let index = train.stationId - 1; index >= Math.max(0, scannedTo); index--) {
          const station = train.stopStationIds[index]!;
          const departure = train.stops[index]!.leave + offset;
          relax(station, departure, false);
          relax(station, departure, true);
          if (++work % 2048 === 0) yield;
        }
      }
    }
    if (++work % 2048 === 0) yield;
  }
  return beforeRide;
}

export function getStationFirstVisitTime(source: TransferTrainSource, filter: TrainFilterMap, from: StationInput,
  start: number, transferTime = 15, speed = 30, options: TransferCalcOptions = {}): Map<string, number> {
  validate(transferTime, speed);
  if (!Number.isFinite(start)) throw new RangeError('startTimeMinutes must be finite.');
  const context = createTransferContext(source, filter, options);
  return asMap(context, finishSteps(firstVisitSteps(context, ids(context, from), start, transferTime, speed)));
}

export function getStationLastVisitTime(source: TransferTrainSource, filter: TrainFilterMap, to: StationInput,
  firstVisitTimes: ReadonlyMap<string, number>, transferTime = 15, speed = 30, options: TransferCalcOptions = {}): Map<string, number> {
  validate(transferTime, speed);
  const context = createTransferContext(source, filter, options);
  const targets = ids(context, to);
  const deadline = Math.min(...targets.map(index => firstVisitTimes.get(context.stationIds[index]!) ?? Infinity));
  return asMap(context, finishSteps(lastVisitSteps(context, targets, deadline, transferTime, speed)));
}

/** FVT 确定最早到达，LVT 求该到达时间可覆盖的最晚出发，再跳至下一整数分钟。 */
export function* minimalTransferTimeSteps(source: TransferTrainSource, filter: TrainFilterMap, from: StationInput,
  to: StationInput, transferTime = 15, speed = 30, options: TransferTimeOptions = {}): Generator<void, MinimalTransferTimeRange[]> {
  validate(transferTime, speed);
  const context = createTransferContext(source, filter, options);
  const sources = ids(context, from);
  const targets = ids(context, to);
  options.onProgress?.(0);
  yield;
  if (!sources.length || !targets.length || !hasTransferPath(context, sources, targets)) {
    options.onProgress?.(1);
    return [];
  }
  const result: MinimalTransferTimeRange[] = [];
  let now = 0;
  while (now < DAY) {
    const first = yield* firstVisitSteps(context, sources, now, transferTime, speed, targets);
    const arrival = Math.min(...targets.map(station => first[station]!));
    if (!Number.isFinite(arrival)) { options.onProgress?.(1); return result; }
    const last = yield* lastVisitSteps(context, targets, arrival, transferTime, speed, sources);
    const latest = Math.floor(Math.max(...sources.map(station => last[station]!)));
    if (latest < now || !Number.isFinite(latest)) throw new Error('Arrival window did not advance');
    const right = Math.min(DAY - 1, latest);
    const previous = result[result.length - 1];
    if (previous?.arrive === arrival) previous.departR = right;
    else {
      if (previous && arrival < previous.arrive) throw new Error('Earliest arrival must be nondecreasing');
      result.push({ departL: now, departR: right, arrive: arrival });
    }
    if (options.includeJourneys) {
      result[result.length - 1]!.journey = yield* fewestRidesJourneySteps(context, sources, targets, latest, arrival, transferTime, speed);
    }
    now = right + 1;
    options.onProgress?.(now / DAY);
    yield;
  }
  return result;
}

export function minimalTransferTime(source: TransferTrainSource, filter: TrainFilterMap, from: StationInput,
  to: StationInput, transferTime = 15, speed = 30, options: TransferTimeOptions = {}): MinimalTransferTimeRange[] {
  return finishSteps(minimalTransferTimeSteps(source, filter, from, to, transferTime, speed, options));
}
