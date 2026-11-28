/** 可协作执行的核心计算；调度和取消由调用方提供，不读取平台全局。 */
export interface CooperativeOptions {
  yieldControl: () => Promise<void>;
  checkCancelled?: () => void;
}

export function finishSteps<T>(steps: Generator<void, T>): T {
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

export async function finishStepsAsync<T>(steps: Generator<void, T>, options: CooperativeOptions): Promise<T> {
  try {
    options.checkCancelled?.();
    let step = steps.next();
    while (!step.done) {
      await options.yieldControl();
      options.checkCancelled?.();
      step = steps.next();
    }
    options.checkCancelled?.();
    return step.value;
  } finally {
    steps.return(undefined as T);
  }
}
