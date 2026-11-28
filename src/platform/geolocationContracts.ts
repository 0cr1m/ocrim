/* 定位平台契约：供浏览器适配器和地图控制器共同使用，无浏览器或地图依赖。 */

export interface LocationPosition {
  coords?: {
    latitude?: number;
    longitude?: number;
    heading?: number | null;
    accuracy?: number;
    speed?: number | null;
  };
  timestamp?: number;
}

export interface GeolocationWatchOptions {
  enableHighAccuracy?: boolean;
  timeout?: number;
  maximumAge?: number;
}

export interface GeolocationAdapter {
  watchPosition: (
    options: GeolocationWatchOptions,
    callback: (position: LocationPosition | null, error?: Error) => void
  ) => Promise<string>;
  clearWatch: (watchId: string) => Promise<void>;
}

export type GeolocationAdapterErrorCode =
  | 'permission-denied'
  | 'position-unavailable'
  | 'timeout'
  | 'unsupported'
  | 'insecure-context';

/**
 * 功能：在平台适配器与地图控制器之间传递稳定的定位错误码。
 */
export class GeolocationAdapterError extends Error {
  readonly code: GeolocationAdapterErrorCode;

  constructor(code: GeolocationAdapterErrorCode, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'GeolocationAdapterError';
    this.code = code;
  }
}
