import test from 'node:test';
import assert from 'node:assert/strict';
import { createCooperativeScheduler } from '../src/platform/cooperativeScheduler.ts';

/** 控制时钟、绘制和任务队列，验证后台计算不会占据交互的绘制机会。 */
function createSchedulerHarness() {
  const originals = ['performance', 'document', 'window', 'MessageChannel']
    .map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  let now = 0;
  let frame: FrameRequestCallback | undefined;
  let task: (() => void) | undefined;
  let closedPorts = 0;
  const document = Object.assign(new EventTarget(), { hidden: false });
  const window = {
    requestAnimationFrame: (callback: FrameRequestCallback) => { frame = callback; return 1; },
    cancelAnimationFrame: () => { frame = undefined; },
  };
  class Channel {
    port1 = { onmessage: null as (() => void) | null, close: () => { closedPorts += 1; } };
    port2 = { postMessage: () => { task = () => this.port1.onmessage?.(); }, close: () => { closedPorts += 1; } };
  }
  for (const [name, value] of Object.entries({ performance: { now: () => now }, document, window, MessageChannel: Channel })) {
    Object.defineProperty(globalThis, name, { configurable: true, value });
  }
  return {
    document,
    advance: () => { now += 9; },
    hasFrame: () => Boolean(frame),
    hasTask: () => Boolean(task),
    closedPorts: () => closedPorts,
    paint: () => { const callback = frame; frame = undefined; callback?.(now); },
    runTask: () => { const callback = task; task = undefined; callback?.(); },
    restore: () => {
      for (const [name, original] of originals) {
        if (original) Object.defineProperty(globalThis, name, original); else Reflect.deleteProperty(globalThis, name);
      }
    },
  };
}

test('interaction work resumes after a paint and task, while hidden pages do not wait for a frame', async () => {
  const harness = createSchedulerHarness();
  try {
    const yieldControl = createCooperativeScheduler(undefined, () => true);
    harness.advance();
    let resumed = false;
    const waiting = yieldControl().then(() => { resumed = true; });
    assert.equal(harness.hasFrame(), true);
    assert.equal(harness.hasTask(), false);
    harness.paint();
    await Promise.resolve();
    assert.equal(resumed, false, '绘制前的微任务不应恢复后台计算');
    harness.runTask();
    await waiting;
    assert.equal(harness.closedPorts(), 2);
    harness.advance();
    const hiddenWaiting = yieldControl();
    harness.document.hidden = true;
    harness.document.dispatchEvent(new Event('visibilitychange'));
    assert.equal(harness.hasFrame(), false);
    harness.runTask();
    await hiddenWaiting;
    harness.advance();
    const alreadyHidden = yieldControl();
    assert.equal(harness.hasFrame(), false);
    harness.runTask();
    await alreadyHidden;
  } finally { harness.restore(); }
});

test('cancelling a frame-prioritized batch releases its frame and task ports immediately', async () => {
  const harness = createSchedulerHarness();
  try {
    const controller = new AbortController();
    const yieldControl = createCooperativeScheduler(controller.signal, () => true);
    harness.advance();
    const waiting = yieldControl();
    const reason = new Error('dispose runtime');
    controller.abort(reason);
    await assert.rejects(waiting, error => error === reason);
    assert.equal(harness.hasFrame(), false);
    assert.equal(harness.closedPorts(), 2);
    harness.document.hidden = true;
    harness.document.dispatchEvent(new Event('visibilitychange'));
    assert.equal(harness.hasTask(), false, '取消后不能从 visibilitychange 恢复迟到工作');
  } finally { harness.restore(); }
});
