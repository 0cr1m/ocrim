/**
 * 功能：根据构建基址和当前页面地址解析 Service Worker 的绝对 scope URL。
 * 输入：构建器注入的 BASE_URL 与当前页面 URL。
 * 输出：保证以斜杠结尾的绝对 scope URL。
 * 副作用：输入不是合法 URL 时抛出异常。
 */
export function resolveServiceWorkerScopeUrl(baseUrl: string, locationUrl: string): URL {
  const scopeUrl = new URL(baseUrl || '/', locationUrl);
  if (!scopeUrl.pathname.endsWith('/')) {
    scopeUrl.pathname += '/';
  }
  return scopeUrl;
}

export interface ServiceWorkerUpdate {
  registration: ServiceWorkerRegistration;
  worker: ServiceWorker;
}

interface ServiceWorkerRegistrationOptions {
  onUpdateAvailable?: (update: ServiceWorkerUpdate) => void;
}

/**
 * 功能：判断 worker 进入指定状态时是否代表已有页面可用的新版本。
 * 副作用：无。
 */
export function shouldNotifyServiceWorkerUpdate(
  workerState: ServiceWorkerState,
  hasController: boolean
): boolean {
  return workerState === 'installed' && hasController;
}

/**
 * 功能：在生产环境页面加载完成后注册 Service Worker。
 * 输入：可选的新版本回调；其余使用构建期 BASE_URL 和当前 window.location。
 * 输出：返回取消页面监听的函数。
 * 副作用：注册同源 Service Worker、主动检查更新；失败时输出警告但不阻断应用启动。
 */
export function scheduleServiceWorkerRegistration(
  options: ServiceWorkerRegistrationOptions = {}
): () => void {
  if (
    process.env.NODE_ENV !== 'production'
    || typeof window === 'undefined'
    || typeof navigator === 'undefined'
    || !('serviceWorker' in navigator)
  ) {
    return () => undefined;
  }

  let disposed = false;
  const listenerCleanup: Array<() => void> = [];
  const notifiedWorkers = new WeakSet<ServiceWorker>();

  const notifyUpdate = (
    registration: ServiceWorkerRegistration,
    worker: ServiceWorker
  ): void => {
    if (
      disposed
      || notifiedWorkers.has(worker)
      || !navigator.serviceWorker.controller
    ) {
      return;
    }
    notifiedWorkers.add(worker);
    options.onUpdateAvailable?.({ registration, worker });
  };

  const watchInstallingWorker = (
    registration: ServiceWorkerRegistration,
    worker: ServiceWorker | null
  ): void => {
    if (!worker) return;
    const handleStateChange = (): void => {
      if (shouldNotifyServiceWorkerUpdate(
        worker.state,
        navigator.serviceWorker.controller !== null
      )) {
        notifyUpdate(registration, worker);
      }
    };
    worker.addEventListener('statechange', handleStateChange);
    listenerCleanup.push(() => worker.removeEventListener('statechange', handleStateChange));
    handleStateChange();
  };

  const registerServiceWorker = (): void => {
    if (disposed) return;
    const scopeUrl = resolveServiceWorkerScopeUrl(process.env.BASE_URL || '/', window.location.href);
    const serviceWorkerUrl = new URL('service-worker.js', scopeUrl);
    void navigator.serviceWorker.register(serviceWorkerUrl.href, {
      scope: scopeUrl.href,
      updateViaCache: 'none',
    }).then((registration) => {
      if (disposed) return;

      if (registration.waiting) {
        notifyUpdate(registration, registration.waiting);
      }

      const handleUpdateFound = (): void => {
        watchInstallingWorker(registration, registration.installing);
      };
      registration.addEventListener('updatefound', handleUpdateFound);
      listenerCleanup.push(() => registration.removeEventListener('updatefound', handleUpdateFound));
      watchInstallingWorker(registration, registration.installing);

      void registration.update().catch((error) => {
        console.warn('Service Worker 更新检查失败', error);
      });
    }).catch((error) => {
      console.warn('Service Worker 注册失败', error);
    });
  };

  if (document.readyState === 'complete') {
    registerServiceWorker();
  } else {
    window.addEventListener('load', registerServiceWorker, { once: true });
    listenerCleanup.push(() => window.removeEventListener('load', registerServiceWorker));
  }

  return () => {
    disposed = true;
    listenerCleanup.splice(0).forEach((cleanup) => cleanup());
  };
}
