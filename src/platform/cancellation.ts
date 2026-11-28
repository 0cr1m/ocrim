/** 协作式取消：停止等待并保留原始取消原因；同步计算在阶段边界检查。 */

/** 输入为可选信号；已取消时抛出其原因，否则无副作用。 */
export function throwIfCancelled(signal?: AbortSignal): void {
  signal?.throwIfAborted();
}

/**
 * 等待任务或取消信号；取消只终止等待，底层操作应同时接收信号来释放资源。
 * 两种结果都会解绑监听，并消费底层 Promise 的后续拒绝；保留原始错误/取消原因。
 */
export function awaitWithSignal<T>(task: T | PromiseLike<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return Promise.resolve(task);
  return new Promise<T>((resolve, reject) => {
    const cancel = (): void => { cleanup(); reject(signal.reason); };
    const cleanup = (): void => { signal.removeEventListener('abort', cancel); };
    Promise.resolve(task).then(
      (value) => { cleanup(); resolve(value); },
      (error: unknown) => { cleanup(); reject(error); },
    );
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
  });
}
