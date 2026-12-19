/** 图层控制器所需的最小绘图能力；不要求完整样式工厂或用户配置。 */
import type Icon from 'ol/style/Icon.js';
import type Text from 'ol/style/Text.js';
import type Style from 'ol/style/Style.js';
import type { TrainMarkerState } from './trainMarkerStyles.ts';

export interface TrainStyleBundle {
  arrowIcon: Icon;
  arrowStyle?: Style;
  labelText: Text;
  compactStyles: Style[];
  expandedStyles: Style[];
  variantKey?: string;
  baseScale?: number;
  highlighted?: boolean;
  lastScale?: number;
}

export interface TrainStyles {
  createTrainStyleBundle: (markerState?: TrainMarkerState) => TrainStyleBundle;
  updateTrainStyleBundle: (
    bundle: TrainStyleBundle,
    angle: number,
    text: string,
    markerState?: TrainMarkerState,
  ) => void;
  trainStyle: (bundle: TrainStyleBundle, threshold: number, readZoom?: () => number) => (feature: { get: (key: string) => unknown }) => Style[] | undefined;
}

export interface LocationStyles {
  locationStyle: (heading?: number | null, speedKmh?: number | null) => Style | Style[];
}
