import { throwIfCancelled } from '../../platform/cancellation.ts';
import { createCooperativeScheduler } from '../../platform/cooperativeScheduler.ts';
import { applyTrainDataChunk, type TrainDataChunk } from './trainDataChunks.ts';

/** 无 Worker/构造失败时返回 undefined 供原解码路径回退；其余错误保留恢复元数据。 */
export function processTrainDataInWorker(bytes: Uint8Array, path: string,
  onParsing: () => Promise<void>, signal?: AbortSignal): Promise<unknown> {
  throwIfCancelled(signal);
  if (typeof Worker === 'undefined') return Promise.resolve(undefined);
  let worker: Worker;
  try { worker = new Worker(new URL('./trainData.worker.ts', import.meta.url), { type: 'module' }); }
  catch { return Promise.resolve(undefined); }
  return new Promise((resolve, reject) => {
    const data: Record<string, unknown> = {};
    const yieldControl = createCooperativeScheduler(signal);
    let started = false;
    let settled = false;
    const finish = (value: unknown, error?: unknown) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', cancel);
      worker.terminate();
      if (error !== undefined) reject(error); else resolve(value);
    };
    const cancel = () => finish(undefined, signal?.reason ?? new Error('Cancelled'));
    signal?.addEventListener('abort', cancel, { once: true });
    worker.onerror = (event) => {
      event.preventDefault();
      if (!started) finish(undefined);
      else finish(undefined, Object.assign(new Error(event.message || '列车数据 Worker 加载失败'), { recovery: 'reload' }));
    };
    worker.onmessageerror = () => finish(undefined, new Error('列车数据 Worker 回传失败'));
    worker.onmessage = (event: MessageEvent<{ type: string; chunk?: TrainDataChunk; message?: string; recovery?: string }>) => {
      void (async () => {
        throwIfCancelled(signal);
        if (settled) return;
        const message = event.data;
        if (message.type === 'ready') {
          const buffer = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
            ? bytes.buffer : bytes.slice().buffer;
          worker.postMessage({ type: 'start', buffer, path }, [buffer as ArrayBuffer]);
          started = true;
        } else if (message.type === 'phase') {
          await onParsing();
          if (!settled) worker.postMessage({ type: 'ack' });
        }
        else if (message.type === 'chunk' && message.chunk) {
          applyTrainDataChunk(data, message.chunk);
          await yieldControl();
          if (!settled) worker.postMessage({ type: 'ack' });
        } else if (message.type === 'complete') finish(data);
        else if (message.type === 'error') finish(undefined,
          Object.assign(new Error(message.message), { recovery: message.recovery === 'reload' ? 'reload' : 'retry' }));
      })().catch(error => finish(undefined, error));
    };
  });
}
