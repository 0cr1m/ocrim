import type { LocationErrorCode, LocationErrorState, LocationControllerState } from '../ports.ts';
import Feature from 'ol/Feature.js';
import Point from 'ol/geom/Point.js';
import VectorLayer from 'ol/layer/Vector.js';
import VectorSource from 'ol/source/Vector.js';
import { fromLonLat } from 'ol/proj.js';
import { debugLog } from '../../shared/logger.ts';
import type OLMap from 'ol/Map.js';
import type { LocationStyles } from '../styles/styleContracts.ts';
import { GeolocationAdapterError } from '../../platform/geolocationContracts.ts';
import type {
  GeolocationAdapter,
  GeolocationWatchOptions,
} from '../../platform/geolocationContracts.ts';

const EARTH_RADIUS_METERS = 6371008.8;
const MINIMUM_HEADING_MOVEMENT_METERS = 3;
const MAXIMUM_HEADING_ACCURACY_THRESHOLD_METERS = 20;
const MINIMUM_SPEED_SAMPLE_INTERVAL_MS = 250;
const MAXIMUM_SPEED_SAMPLE_INTERVAL_MS = 30000;
const LOCATION_MARKER_ANIMATION_DURATION_MS = 800;
const LIVE_LOCATION_WATCH_OPTIONS: GeolocationWatchOptions = {
  enableHighAccuracy: true,
  maximumAge: 0,
};

interface TrackedLocation {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  timestamp: number | null;
}

type LocationStateListener = (state: LocationControllerState) => void;

interface LocationControllerParams {
  CF: LocationStyles;
  geolocationAdapter?: GeolocationAdapter;
}

/**
 * 功能：将角度规范到从正北起顺时针的 [0, 360) 范围。
 * 输入：浏览器航向角或空值。
 * 输出：规范后的航向角，无有效航向时返回 null。
 * 副作用：无。
 */
function normalizeHeading(heading: number | null | undefined): number | null {
  if (typeof heading !== 'number' || !Number.isFinite(heading)) return null;
  return ((heading % 360) + 360) % 360;
}

/**
 * 功能：计算两组 WGS84 经纬度之间的地表距离。
 * 输入：起点和终点定位快照。
 * 输出：地表大圆距离，单位为米。
 * 副作用：无。
 */
function calculateDistanceMeters(from: TrackedLocation, to: TrackedLocation): number {
  const toRadians = Math.PI / 180;
  const latitudeDelta = (to.latitude - from.latitude) * toRadians;
  const longitudeDelta = (to.longitude - from.longitude) * toRadians;
  const fromLatitude = from.latitude * toRadians;
  const toLatitude = to.latitude * toRadians;
  const sinLatitude = Math.sin(latitudeDelta / 2);
  const sinLongitude = Math.sin(longitudeDelta / 2);
  const haversine = sinLatitude * sinLatitude
    + Math.cos(fromLatitude) * Math.cos(toLatitude) * sinLongitude * sinLongitude;
  const boundedHaversine = Math.min(1, Math.max(0, haversine));
  const centralAngle = 2 * Math.atan2(
    Math.sqrt(boundedHaversine),
    Math.sqrt(1 - boundedHaversine)
  );
  return EARTH_RADIUS_METERS * centralAngle;
}

/**
 * 功能：计算从起点到终点相对真北的初始方位角。
 * 输入：起点和终点定位快照。
 * 输出：从正北起顺时针的角度。
 * 副作用：无。
 */
function calculateBearingDegrees(from: TrackedLocation, to: TrackedLocation): number {
  const toRadians = Math.PI / 180;
  const fromLatitude = from.latitude * toRadians;
  const toLatitude = to.latitude * toRadians;
  const longitudeDelta = (to.longitude - from.longitude) * toRadians;
  const y = Math.sin(longitudeDelta) * Math.cos(toLatitude);
  const x = Math.cos(fromLatitude) * Math.sin(toLatitude)
    - Math.sin(fromLatitude) * Math.cos(toLatitude) * Math.cos(longitudeDelta);
  return normalizeHeading(Math.atan2(y, x) / toRadians) ?? 0;
}

/**
 * 功能：按定位精度生成方向计算的最小移动距离，减少静止时的 GPS 抖动。
 * 输入：前后两次位置的水平精度，单位为米。
 * 输出：允许更新计算航向的最小位移，单位为米。
 * 副作用：无。
 */
function resolveHeadingMovementThreshold(
  fromAccuracy: number | null,
  toAccuracy: number | null
): number {
  const usableAccuracies = [fromAccuracy, toAccuracy].filter((value): value is number => (
    typeof value === 'number' && Number.isFinite(value) && value >= 0
  ));
  if (usableAccuracies.length === 0) return MINIMUM_HEADING_MOVEMENT_METERS;
  const accuracyThreshold = Math.max(...usableAccuracies) * 0.5;
  return Math.max(
    MINIMUM_HEADING_MOVEMENT_METERS,
    Math.min(accuracyThreshold, MAXIMUM_HEADING_ACCURACY_THRESHOLD_METERS)
  );
}

/**
 * 功能：把设备上报的米/秒速度转换为公里/小时。
 * 输入：GeolocationCoordinates.speed，单位为米/秒。
 * 输出：有效时返回公里/小时，否则返回 null。
 * 副作用：无。
 */
function normalizeReportedSpeedKmh(speed: number | null | undefined): number | null {
  if (typeof speed !== 'number' || !Number.isFinite(speed) || speed < 0) return null;
  return speed * 3.6;
}

/**
 * 功能：在设备未提供速度时，根据连续定位样本估算公里/小时速度。
 * 输入：前后两次带时间戳的位置。
 * 输出：有效采样窗口内的估算速度；样本不足或时间异常时返回 null。
 * 副作用：无。
 */
function estimateSpeedKmh(from: TrackedLocation, to: TrackedLocation): number | null {
  if (from.timestamp === null || to.timestamp === null) return null;
  const elapsedMilliseconds = to.timestamp - from.timestamp;
  if (
    elapsedMilliseconds < MINIMUM_SPEED_SAMPLE_INTERVAL_MS
    || elapsedMilliseconds > MAXIMUM_SPEED_SAMPLE_INTERVAL_MS
  ) {
    return null;
  }

  const movementDistance = calculateDistanceMeters(from, to);
  const movementThreshold = resolveHeadingMovementThreshold(from.accuracy, to.accuracy);
  if (movementDistance < movementThreshold) return 0;
  return movementDistance / (elapsedMilliseconds / 1000) * 3.6;
}

/**
 * 功能：管理地图定位图层与平台定位监听。
 * 副作用：
 * - 调用传入的 geolocation adapter；
 * - 更新地图视角与定位图层状态。
 */
export class LocationController {
  CF: LocationStyles;
  geolocationAdapter: GeolocationAdapter;
  map: OLMap | null;
  isLocating: boolean;
  isTracking: boolean;
  watchId: string | null;
  watchGeneration: number;
  lastError: LocationErrorState | null;
  stateListeners: Set<LocationStateListener>;
  headingAnchor: TrackedLocation | null;
  lastHeading: number | null;
  speedAnchor: TrackedLocation | null;
  hasCenteredOnInitialPosition: boolean;
  lastLocationCoordinates: number[] | null;
  locationAnimationFrame: number | null;
  mapPointerDragHandler: () => void;
  locationFeature: Feature;
  layer: VectorLayer;

  /**
   * @param {{
   *   CF: import('../styles/styleContracts.ts').LocationStyles,
   *   geolocationAdapter?: {
   *     watchPosition: (
   *       options: GeolocationWatchOptions,
   *       callback: (position: LocationPosition | null, error?: Error) => void
   *     ) => Promise<string>,
   *     clearWatch: (watchId: string) => Promise<void>,
   *   },
   * }} params
   */
  constructor(params: LocationControllerParams) {
    this.CF = params.CF;
    this.geolocationAdapter = params.geolocationAdapter || {
      watchPosition: async () => {
        throw new Error('定位适配器未配置');
      },
      clearWatch: async () => {},
    };
    this.map = null;
    this.isLocating = false;
    this.isTracking = false;
    this.watchId = null;
    this.watchGeneration = 0;
    this.lastError = null;
    this.stateListeners = new Set();
    this.headingAnchor = null;
    this.lastHeading = null;
    this.speedAnchor = null;
    this.hasCenteredOnInitialPosition = false;
    this.lastLocationCoordinates = null;
    this.locationAnimationFrame = null;
    this.mapPointerDragHandler = () => this.enterFreeMode();

    this.locationFeature = new Feature({
      geometry: new Point([0, 0]),
    });
    this.layer = new VectorLayer({
      source: new VectorSource({
        features: [this.locationFeature],
      }),
      zIndex: 999,
    });
    this.layer.setVisible(false);
  }

  /**
   * 功能：返回定位图层实例，供地图适配器挂载。
   * 副作用：无。
   * @returns {VectorLayer}
   */
  getLayer() {
    return this.layer;
  }

  /**
   * 功能：绑定地图实例，供定位成功后更新视角。
   * 副作用：更新内部地图引用。
   * @param {import('ol/Map').default} map
   * @returns {void}
   */
  attachToMap(map: OLMap): void {
    this.map?.un?.('pointerdrag', this.mapPointerDragHandler);
    this.map = map;
    this.map.on?.('pointerdrag', this.mapPointerDragHandler);
  }

  /**
   * 功能：返回当前定位状态快照，供 UI 同步按钮与错误文案。
   * 副作用：无。
   */
  getState(): LocationControllerState {
    return {
      isLocating: this.isLocating,
      isTracking: this.isTracking,
      mode: !this.isLocating ? 'off' : this.isTracking ? 'tracking' : 'free',
      lastError: this.lastError ? { ...this.lastError } : null,
    };
  }

  /**
   * 功能：读取最近一次定位失败，供无需订阅的 UI 按需查询。
   * 副作用：无。
   */
  getLastError(): LocationErrorState | null {
    return this.lastError ? { ...this.lastError } : null;
  }

  /**
   * 功能：订阅定位 active/错误状态，并立即收到一次当前快照。
   * 副作用：维护状态监听器集合。
   */
  subscribeState(listener: LocationStateListener): () => void {
    this.stateListeners.add(listener);
    listener(this.getState());
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  /** 功能：向所有 UI 订阅者发布当前状态快照。 */
  notifyState(): void {
    const state = this.getState();
    this.stateListeners.forEach((listener) => {
      try {
        listener(state);
      } catch (error) {
        console.warn('定位状态监听器执行失败', error);
      }
    });
  }

  /**
   * 功能：在定位开启时响应用户拖图，停止视角跟随但继续更新定位标记。
   * 副作用：切换为自由浏览状态并通知 UI。
   */
  enterFreeMode(): void {
    if (!this.isLocating || !this.isTracking) return;
    this.isTracking = false;
    this.notifyState();
  }

  /**
   * 功能：从自由浏览恢复位置追踪，并立即把视角移回最近位置。
   * 副作用：切换追踪状态、更新地图中心并通知 UI；不会改变用户缩放级别。
   */
  resumeTracking(): void {
    if (!this.isLocating || this.isTracking) return;
    this.isTracking = true;
    if (this.lastLocationCoordinates) {
      this.map?.getView?.().setCenter(this.lastLocationCoordinates);
    }
    this.notifyState();
  }

  /** 功能：将未知异常转换为可供 UI 读取的结构化错误。 */
  recordError(error: unknown, fallbackCode: LocationErrorCode): LocationErrorState {
    const adapterCode = error instanceof GeolocationAdapterError ? error.code : null;
    const nextError: LocationErrorState = {
      code: adapterCode || fallbackCode,
      message: error instanceof Error ? error.message : String(error),
      occurredAt: Date.now(),
    };
    this.lastError = nextError;
    this.notifyState();
    return nextError;
  }

  /** 功能：处理定位监听的异步失败，立即撤销 active 状态并尽力清理 watch。 */
  handleWatchFailure(
    error: unknown,
    fallbackCode: LocationErrorCode,
    generation: number
  ): void {
    if (generation !== this.watchGeneration) return;
    const watchId = this.watchId;
    this.watchGeneration += 1;
    this.watchId = null;
    this.isLocating = false;
    this.isTracking = false;
    this.headingAnchor = null;
    this.lastHeading = null;
    this.speedAnchor = null;
    this.hasCenteredOnInitialPosition = false;
    this.lastLocationCoordinates = null;
    this.cancelLocationAnimation();
    this.layer.setVisible(false);
    this.recordError(error, fallbackCode);
    if (watchId !== null) {
      void this.geolocationAdapter.clearWatch(watchId).catch((stopError) => {
        console.warn('停止异常定位监听失败', stopError);
      });
    }
  }

  /**
   * 功能：处理监听错误；临时获取失败保留 watch，权限等永久错误停止跟踪。
   * 副作用：可能更新错误状态、定位图层和浏览器 watch。
   */
  handleWatchError(error: unknown, generation: number): void {
    const errorCode = error instanceof GeolocationAdapterError ? error.code : null;
    if (errorCode === 'position-unavailable' || errorCode === 'timeout') {
      this.recordError(error, errorCode);
      return;
    }
    this.handleWatchFailure(error, 'position-unavailable', generation);
  }

  /**
   * 功能：优先使用设备航向；设备不提供时根据累计有效位移计算移动方向。
   * 副作用：更新方向锚点和最近有效航向。
   */
  resolveHeading(currentLocation: TrackedLocation, reportedHeading?: number | null): number | null {
    const normalizedReportedHeading = normalizeHeading(reportedHeading);
    if (normalizedReportedHeading !== null) {
      this.headingAnchor = currentLocation;
      this.lastHeading = normalizedReportedHeading;
      return normalizedReportedHeading;
    }

    if (!this.headingAnchor) {
      this.headingAnchor = currentLocation;
      return this.lastHeading;
    }

    const movementDistance = calculateDistanceMeters(this.headingAnchor, currentLocation);
    const movementThreshold = resolveHeadingMovementThreshold(
      this.headingAnchor.accuracy,
      currentLocation.accuracy
    );
    if (movementDistance < movementThreshold) return this.lastHeading;

    this.lastHeading = calculateBearingDegrees(this.headingAnchor, currentLocation);
    this.headingAnchor = currentLocation;
    return this.lastHeading;
  }

  /**
   * 功能：优先使用设备速度；设备未提供时按相邻有效位置和时间戳估算。
   * 副作用：更新最近一次速度计算锚点。
   */
  resolveSpeedKmh(currentLocation: TrackedLocation, reportedSpeed?: number | null): number | null {
    const normalizedSpeed = normalizeReportedSpeedKmh(reportedSpeed);
    const estimatedSpeed = this.speedAnchor
      ? estimateSpeedKmh(this.speedAnchor, currentLocation)
      : null;
    this.speedAnchor = currentLocation;
    return normalizedSpeed ?? estimatedSpeed;
  }

  /**
   * 功能：取消尚未完成的定位标记平移动画。
   * 副作用：取消浏览器动画帧并清空内部句柄。
   */
  cancelLocationAnimation(): void {
    if (this.locationAnimationFrame === null) return;
    if (typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.locationAnimationFrame);
    }
    this.locationAnimationFrame = null;
  }

  /**
   * 功能：把定位标记平滑移动到最新坐标，提高低频 GPS 样本之间的视觉刷新率。
   * 副作用：更新定位 feature 几何；浏览器不可见或不支持动画帧时直接更新。
   */
  moveLocationMarker(targetCoordinates: number[], animate: boolean, followView: boolean): void {
    this.cancelLocationAnimation();
    const geometry = this.locationFeature.getGeometry();
    if (!(geometry instanceof Point)) {
      this.locationFeature.setGeometry(new Point(targetCoordinates));
      if (followView && this.isTracking) {
        this.map?.getView?.().setCenter(targetCoordinates);
      }
      return;
    }
    if (
      !animate
      || typeof requestAnimationFrame !== 'function'
      || (typeof document !== 'undefined' && document.hidden)
    ) {
      geometry.setCoordinates(targetCoordinates);
      if (followView && this.isTracking) {
        this.map?.getView?.().setCenter(targetCoordinates);
      }
      return;
    }

    const startCoordinates = geometry.getCoordinates();
    const startTime = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const animateFrame = (frameTime: number): void => {
      const progress = Math.min(
        1,
        Math.max(0, (frameTime - startTime) / LOCATION_MARKER_ANIMATION_DURATION_MS)
      );
      const easedProgress = 1 - Math.pow(1 - progress, 3);
      const interpolatedCoordinates = [
        startCoordinates[0]! + (targetCoordinates[0]! - startCoordinates[0]!) * easedProgress,
        startCoordinates[1]! + (targetCoordinates[1]! - startCoordinates[1]!) * easedProgress,
      ];
      geometry.setCoordinates(interpolatedCoordinates);
      if (followView && this.isTracking) {
        this.map?.getView?.().setCenter(interpolatedCoordinates);
      }
      if (progress >= 1) {
        this.locationAnimationFrame = null;
        return;
      }
      this.locationAnimationFrame = requestAnimationFrame(animateFrame);
    };
    this.locationAnimationFrame = requestAnimationFrame(animateFrame);
  }

  /**
   * 功能：切换定位跟踪状态并更新当前位置图层。
   * 副作用：调用定位 adapter，写入地图视图状态。
   * @returns {Promise<boolean>}
   */
  async toggle(): Promise<boolean> {
    if (this.isLocating) {
      if (!this.isTracking) {
        this.resumeTracking();
        return true;
      }
      await this.stop();
      return false;
    }

    if (!this.isLocating) {
      this.lastError = null;
      this.headingAnchor = null;
      this.lastHeading = null;
      this.speedAnchor = null;
      this.hasCenteredOnInitialPosition = false;
      this.lastLocationCoordinates = null;
      this.cancelLocationAnimation();
      const generation = this.watchGeneration + 1;
      this.watchGeneration = generation;
      try {
        this.isLocating = true;
        this.isTracking = true;
        this.notifyState();
        const watchId = await this.geolocationAdapter.watchPosition(
          LIVE_LOCATION_WATCH_OPTIONS,
          (position, error) => {
            if (generation !== this.watchGeneration || !this.isLocating) return;
            if (error) {
              console.warn('定位监听异常', error);
              this.handleWatchError(error, generation);
              return;
            }

            const { latitude, longitude, heading, accuracy, speed } = position?.coords || {};
            if (
              typeof latitude !== 'number'
              || typeof longitude !== 'number'
              || !Number.isFinite(latitude)
              || !Number.isFinite(longitude)
            ) {
              debugLog('定位服务返回了无效坐标，已忽略本次更新');
              return;
            }

            const currentLocation: TrackedLocation = {
              latitude,
              longitude,
              accuracy: typeof accuracy === 'number'
                && Number.isFinite(accuracy)
                && accuracy >= 0
                ? accuracy
                : null,
              timestamp: typeof position?.timestamp === 'number'
                && Number.isFinite(position.timestamp)
                ? position.timestamp
                : null,
            };
            const resolvedHeading = this.resolveHeading(currentLocation, heading);
            const speedKmh = this.resolveSpeedKmh(currentLocation, speed);
            if (this.lastError) {
              this.lastError = null;
              this.notifyState();
            }
            this.layer.setVisible(true);
            const coords = fromLonLat([longitude, latitude]);
            const isInitialPosition = this.lastLocationCoordinates === null;
            this.lastLocationCoordinates = coords;
            const mapView = this.map?.getView?.();
            if (this.isTracking && mapView) {
              if (!this.hasCenteredOnInitialPosition) {
                if ((mapView.getZoom?.() || 0) < 12) {
                  mapView.setZoom(12);
                }
                this.hasCenteredOnInitialPosition = true;
              }
            }
            this.moveLocationMarker(coords, !isInitialPosition, this.isTracking);
            this.locationFeature.setStyle(this.CF.locationStyle(resolvedHeading, speedKmh));
          }
        );
        // 某些平台适配器可能在 Promise 返回 watchId 前同步上报失败。
        if (generation !== this.watchGeneration || !this.isLocating) {
          await this.geolocationAdapter.clearWatch(watchId).catch((stopError) => {
            console.warn('清理已失败的定位监听失败', stopError);
          });
          return false;
        }
        this.watchId = watchId;
        this.notifyState();
      } catch (error) {
        if (generation !== this.watchGeneration) return false;
        console.error('定位失败', error);
        this.watchGeneration += 1;
        this.isLocating = false;
        this.isTracking = false;
        this.watchId = null;
        this.lastLocationCoordinates = null;
        this.layer.setVisible(false);
        const locationError = this.recordError(error, 'start-failed');
        throw new Error(locationError.message, { cause: error });
      }
      return this.isLocating;
    }

    return false;
  }

  /**
   * 功能：停止定位跟踪并隐藏定位图层。
   * 副作用：清理浏览器定位监听。
   * @returns {Promise<void>}
   */
  async stop(): Promise<void> {
    const watchId = this.watchId;
    this.watchGeneration += 1;
    this.watchId = null;
    this.isLocating = false;
    this.isTracking = false;
    this.headingAnchor = null;
    this.lastHeading = null;
    this.speedAnchor = null;
    this.hasCenteredOnInitialPosition = false;
    this.lastLocationCoordinates = null;
    this.cancelLocationAnimation();
    this.layer.setVisible(false);
    this.notifyState();
    if (watchId !== null) {
      try {
        await this.geolocationAdapter.clearWatch(watchId);
      } catch (error) {
        this.recordError(error, 'stop-failed');
        throw error;
      }
    }
  }

  /**
   * 功能：释放定位 controller 持有的图层与监听资源。
   * 副作用：停止定位监听并清空定位图层 source。
   * @returns {Promise<void>}
   */
  async destroy() {
    if (this.watchId !== null || this.isLocating) {
      try {
        await this.stop();
      } catch (error) {
        console.warn('清理定位监听失败', error);
      }
    } else {
      this.watchGeneration += 1;
    }
    this.layer?.getSource?.()?.clear?.(true);
    this.map?.un?.('pointerdrag', this.mapPointerDragHandler);
    this.map = null;
    this.stateListeners.clear();
  }
}
