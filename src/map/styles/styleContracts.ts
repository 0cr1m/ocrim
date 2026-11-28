/** 图层控制器所需的最小绘图能力；不要求完整样式工厂或用户配置。 */
import type Icon from 'ol/style/Icon.js';
import type Text from 'ol/style/Text.js';
import type Style from 'ol/style/Style.js';

export interface TrainStyleBundle {
  arrowIcon: Icon;
  labelText: Text;
  compactStyles: Style[];
  expandedStyles: Style[];
}

export interface TrainStyles {
  createTrainStyleBundle: () => TrainStyleBundle;
  updateTrainStyleBundle: (bundle: TrainStyleBundle, angle: number, text: string) => void;
  trainStyle: (bundle: TrainStyleBundle, threshold: number, readZoom?: () => number) => (feature: { get: (key: string) => unknown }) => Style[] | undefined;
}

export interface LocationStyles {
  locationStyle: (heading?: number | null, speedKmh?: number | null) => Style | Style[];
}
