import { parentPort } from 'worker_threads';
import { findShortestPathOnRoute } from '../../core/routing.ts';
import type { PreparedRouteRuntime } from '../../core/routing.ts';
import { isRouteWorkerInitPayload, isRouteWorkerTaskPayload, readWorkerTaskCode } from './protocol.ts';
import type { TrainStop, NodeId } from '../../core/index.ts';
import type { RouteWorkerInitPayload, RouteWorkerResult } from './protocol.ts';

let core: PreparedRouteRuntime | null = null;

/**
 * 函数：main
 * 输入：
 * - schedule: TrainStop[]
 * - stopCoors: NodeId[][]
 * - trainlevel: 0 | 1 | boolean
 * 输出：
 * - 返回值: { err: string | null, shortestPaths?: ShortestPathResult | null }
 */
function main(
    schedule: TrainStop[],
    stopCoors: NodeId[][],
    trainlevel: 0 | 1 | boolean
): RouteWorkerResult {
    if (!core) {
        return { err: 'worker core is not initialized' };
    }
    let shortestPaths = findShortestPathOnRoute(core, stopCoors, trainlevel);

    if (shortestPaths == null) {
        for (let i = 1; i < schedule.length; i++) {
            let partialStopCoors = stopCoors.slice(0, i + 1);
            let partialPath = findShortestPathOnRoute(core, partialStopCoors, trainlevel);
            if (partialPath == null) {
                return { err: schedule.slice(0, i).map(s => s.station).join(',') + ' -> ' + schedule.slice(i).map(s => s.station).join(',') };
            }
        }
    }

    return {
        err: null,
        shortestPaths,
    };
}

function initializeCore(param: RouteWorkerInitPayload): PreparedRouteRuntime {
    return {
        rail: {
            nodesArray: param.nodesArray,
            waysMap: param.waysMap,
            stationNodes: param.stationNodes,
        },
        route: {
            adjacencyList: param.adjacencyList,
        },
    };
}

if (parentPort) {
    const port = parentPort;
    port.on('message', (param: unknown) => {
        if (core === null) {
            if (!isRouteWorkerInitPayload(param)) {
                throw new Error('invalid worker init payload');
            }
            core = initializeCore(param);
            if (param.requestReady === true) {
                port.postMessage({ type: 'ready' });
            }
            return;
        }
        if (!isRouteWorkerTaskPayload(param)) {
            port.postMessage({
                trainId: readWorkerTaskCode(param),
                result: { err: 'invalid worker task payload' },
            });
            return;
        }
        try {
            const result = main(param.schedule, param.stopCoors, param.trainlevel);
            port.postMessage({ trainId: param.trainId, result });
        } catch (error) {
            port.postMessage({
                trainId: param.trainId,
                result: { err: error instanceof Error ? error.message : String(error) },
            });
        }
    });
}
