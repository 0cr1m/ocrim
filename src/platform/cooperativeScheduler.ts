import { throwIfCancelled } from './cancellation.ts';

/** 空闲预算 8ms，交互时缩至 6ms 并先给绘制机会；隐藏和取消不等待下一帧。 */
export function createCooperativeScheduler(signal?: AbortSignal, prioritizeFrame: () => boolean = () => false): () => Promise<void> {
  let deadline = performance.now() + 8;
  return async () => {
    throwIfCancelled(signal);
    if (performance.now() < deadline) return;
    const framePriority = prioritizeFrame();
    await new Promise<void>((resolve, reject) => {
      const channel = new MessageChannel();
      let frameId: number | undefined;
      const waitForFrame = framePriority && typeof document !== 'undefined' && !document.hidden;
      const continueTask = () => channel.port2.postMessage(null);
      const handleVisibilityChange = () => {
        if (!document.hidden) return;
        if (frameId !== undefined) window.cancelAnimationFrame(frameId);
        frameId = undefined;
        continueTask();
      };
      const cleanup = () => {
        signal?.removeEventListener('abort', cancel);
        if (frameId !== undefined) window.cancelAnimationFrame(frameId);
        if (waitForFrame) document.removeEventListener('visibilitychange', handleVisibilityChange);
        channel.port1.close(); channel.port2.close();
      };
      const cancel = () => { cleanup(); reject(signal?.reason); };
      signal?.addEventListener('abort', cancel, { once: true });
      channel.port1.onmessage = () => { cleanup(); resolve(); };
      try {
        if (waitForFrame) {
          document.addEventListener('visibilitychange', handleVisibilityChange);
          // rAF 后通过任务队列恢复，避免在绘制前的微任务里继续占用主线程。
          frameId = window.requestAnimationFrame(() => { frameId = undefined; continueTask(); });
        } else continueTask();
      } catch (error) { cleanup(); reject(error); }
    });
    throwIfCancelled(signal);
    deadline = performance.now() + (framePriority ? 6 : 8);
  };
}
