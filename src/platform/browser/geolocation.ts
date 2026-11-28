import {
  GeolocationAdapterError,
  type GeolocationAdapterErrorCode,
} from '../geolocationContracts.ts';
import type {
  GeolocationAdapter,
  GeolocationWatchOptions,
} from '../geolocationContracts.ts';

type BrowserGeolocation = Pick<Geolocation, 'watchPosition' | 'clearWatch'>;
type BrowserPermissionsPolicy = {
  allowsFeature: (feature: string) => boolean;
};
type DocumentWithPermissionsPolicy = Document & {
  permissionsPolicy?: BrowserPermissionsPolicy;
  featurePolicy?: BrowserPermissionsPolicy;
};

/**
 * 功能：读取当前浏览器提供的 Geolocation API。
 * 输入：无。
 * 输出：可用的浏览器定位接口；非浏览器或不支持时返回 undefined。
 * 副作用：无。
 */
function readBrowserGeolocation(): BrowserGeolocation | undefined {
  if (typeof navigator === 'undefined') return undefined;
  return navigator.geolocation;
}

/**
 * 功能：读取当前文档是否通过 Permissions Policy 允许使用定位。
 * 输入：无。
 * 输出：允许时返回 true，禁止时返回 false，浏览器不支持查询时返回 null。
 * 副作用：无。
 */
function readGeolocationPolicyAllowance(): boolean | null {
  if (typeof document === 'undefined') return null;
  const policyDocument = document as DocumentWithPermissionsPolicy;
  const policy = policyDocument.permissionsPolicy || policyDocument.featurePolicy;
  if (!policy?.allowsFeature) return null;
  try {
    return policy.allowsFeature('geolocation');
  } catch {
    return null;
  }
}

/**
 * 功能：读取浏览器记录的当前站点定位权限状态。
 * 输入：无。
 * 输出：granted、denied、prompt；浏览器不支持或查询失败时返回 null。
 * 副作用：读取 Permissions API，但不会主动弹出授权请求。
 */
async function readGeolocationPermissionState(): Promise<PermissionState | null> {
  if (typeof navigator === 'undefined' || !navigator.permissions?.query) return null;
  try {
    const status = await navigator.permissions.query({ name: 'geolocation' });
    return status.state;
  } catch {
    return null;
  }
}

/**
 * 功能：根据站点权限状态生成可操作的定位拒绝提示。
 * 输入：浏览器 Permissions API 返回的权限状态，未知时为 null。
 * 输出：面向用户的排查提示。
 * 副作用：无。
 */
function createPermissionDeniedMessage(permissionState: PermissionState | null): string {
  if (permissionState === 'denied') {
    return '当前网站的位置权限已被拒绝。给浏览器应用授予系统定位权限后，还需在浏览器的网站设置中允许本站访问位置；若曾拒绝，请重置本站权限后重试';
  }
  if (permissionState === 'granted') {
    return '浏览器已允许本站访问位置，但系统仍拒绝定位。请确认系统定位总开关已开启，并确认浏览器应用拥有定位权限后重试';
  }
  return '浏览器尚未授予当前网站位置权限。应用的系统定位权限与网站权限相互独立，请在浏览器的网站设置中允许本站访问位置后重试';
}

/**
 * 功能：把浏览器定位错误转换成普通 Error，供平台无关 controller 消费。
 * 输入：浏览器 GeolocationPositionError。
 * 输出：包含可读错误信息的 Error。
 * 副作用：权限拒绝时读取浏览器记录的站点权限状态。
 */
async function normalizeGeolocationError(
  error: GeolocationPositionError
): Promise<GeolocationAdapterError> {
  const errorDetails: Record<number, { code: GeolocationAdapterErrorCode; message: string }> = {
    1: {
      code: 'permission-denied',
      message: '',
    },
    2: {
      code: 'position-unavailable',
      message: '暂时无法获取位置，请检查系统定位服务后重试',
    },
    3: {
      code: 'timeout',
      message: '获取位置超时，请重试',
    },
  };
  const details = errorDetails[error.code] || errorDetails[2]!;
  if (error.code === 1) {
    const permissionState = await readGeolocationPermissionState();
    return new GeolocationAdapterError(
      details.code,
      createPermissionDeniedMessage(permissionState),
      error
    );
  }
  const message = error.message ? `${details.message}：${error.message}` : details.message;
  return new GeolocationAdapterError(details.code, message, error);
}

/**
 * 功能：把平台无关定位选项收窄为浏览器 PositionOptions。
 * 输入：定位监听选项。
 * 输出：仅包含浏览器支持字段的 PositionOptions。
 * 副作用：无。
 */
function createPositionOptions(options: GeolocationWatchOptions): PositionOptions {
  const browserOptions: PositionOptions = {};
  if (typeof options.enableHighAccuracy === 'boolean') {
    browserOptions.enableHighAccuracy = options.enableHighAccuracy;
  }
  if (typeof options.timeout === 'number') {
    browserOptions.timeout = options.timeout;
  }
  if (typeof options.maximumAge === 'number') {
    browserOptions.maximumAge = options.maximumAge;
  }
  return browserOptions;
}

/**
 * 功能：校验定位环境并返回可用的浏览器接口。
 * 输入：候选 Geolocation API。
 * 输出：可用的浏览器定位接口。
 * 副作用：环境不满足时抛出带原因的错误。
 */
function requireBrowserGeolocation(
  geolocation: BrowserGeolocation | undefined
): BrowserGeolocation {
  if (typeof window !== 'undefined' && !window.isSecureContext) {
    throw new GeolocationAdapterError(
      'insecure-context',
      '浏览器定位需要 HTTPS 或 localhost 安全上下文'
    );
  }
  if (readGeolocationPolicyAllowance() === false) {
    throw new GeolocationAdapterError(
      'permission-denied',
      '当前页面被安全策略禁止使用定位。请直接在浏览器中打开本站；若已直接打开，请检查部署端的 Permissions-Policy 设置'
    );
  }
  if (!geolocation) {
    throw new GeolocationAdapterError('unsupported', '当前浏览器不支持定位功能');
  }
  return geolocation;
}

/**
 * 功能：创建基于标准 Web Geolocation API 的定位适配器。
 * 输入：可选浏览器定位接口，默认读取 navigator.geolocation。
 * 输出：供 LocationController 使用的平台无关定位适配器。
 * 副作用：返回的方法会申请定位权限、监听位置并清理监听。
 */
export function createBrowserGeolocationAdapter(
  geolocation: BrowserGeolocation | undefined = readBrowserGeolocation()
): GeolocationAdapter {
  return {
    watchPosition: async (options, callback) => {
      const browserGeolocation = requireBrowserGeolocation(geolocation);
      const watchId = browserGeolocation.watchPosition(
        (position) => callback(position),
        (error) => {
          void normalizeGeolocationError(error).then((normalizedError) => {
            callback(null, normalizedError);
          });
        },
        createPositionOptions(options)
      );
      return String(watchId);
    },
    clearWatch: async (watchId) => {
      if (!geolocation) return;
      const numericWatchId = Number(watchId);
      if (!Number.isInteger(numericWatchId)) {
        throw new Error(`无效的浏览器定位监听 ID: ${watchId}`);
      }
      geolocation.clearWatch(numericWatchId);
    },
  };
}
