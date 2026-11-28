import { decodePublishedData } from '../../../core/codecs.ts';
import { buildTrainDataChunks, compactTemporaryRailgoGeometry } from './trainDataChunks.ts';

const workerScope = globalThis as unknown as {
  postMessage: (value: unknown) => void;
  onmessage: ((event: MessageEvent) => void) | null;
};
let acknowledge: (() => void) | null = null;

async function processData(buffer: ArrayBuffer, path: string): Promise<void> {
  let phase = 'module';
  try {
    const brotli = await import('brotli-dec-wasm/web');
    phase = 'decompressing';
    await brotli.default();
    const bytes = brotli.decompress(new Uint8Array(buffer));
    phase = 'parsing';
    await new Promise<void>((resolve) => { acknowledge = resolve; workerScope.postMessage({ type: 'phase', phase }); });
    const data = decodePublishedData(bytes, path);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('列车数据根节点必须是对象');
    compactTemporaryRailgoGeometry(data as Record<string, unknown>);
    for (const chunk of buildTrainDataChunks(data as Record<string, unknown>)) {
      await new Promise<void>((resolve) => {
        acknowledge = resolve;
        workerScope.postMessage({ type: 'chunk', chunk });
      });
    }
    workerScope.postMessage({ type: 'complete' });
  } catch (error) {
    workerScope.postMessage({ type: 'error', phase, message: error instanceof Error ? error.message : String(error),
      recovery: phase === 'module' ? 'reload' : 'retry' });
  }
}

workerScope.onmessage = (event) => {
  if (event.data.type === 'ack') { acknowledge?.(); acknowledge = null; }
  else if (event.data.type === 'start') void processData(event.data.buffer, event.data.path);
};
workerScope.postMessage({ type: 'ready' });
