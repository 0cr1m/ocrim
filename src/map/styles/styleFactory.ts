/** OpenLayers 样式与底图工厂；普通配置由调用方提供，视口由地图持有。 */
import type { RuntimeConfig } from '../config/runtimeConfig.ts';
import type { TrainStyleBundle, TrainStyles, LocationStyles } from './styleContracts.ts';
import Style from 'ol/style/Style.js';
import Text from 'ol/style/Text.js';
import Fill from 'ol/style/Fill.js';
import Stroke from 'ol/style/Stroke.js';
import Circle from 'ol/style/Circle.js';
import RegularShape from 'ol/style/RegularShape.js';
import Icon from 'ol/style/Icon.js';
import TileLayer from 'ol/layer/Tile.js';
import XYZSource from 'ol/source/XYZ.js';
import { asArray, asString } from 'ol/color.js';
import { createXYZ } from 'ol/tilegrid.js';
import type { RenderFunction, StyleFunction } from 'ol/style/Style.js';
import { createColorScheme } from './colorScheme.ts';
import type { ColorScheme } from './base.ts';
import {
  getHighlightLabelStylePlacement,
  HIGHLIGHT_LABEL_FONT,
} from '../runtime/labelGeometry.ts';
import {
  computeTrainMarkerScale,
  resolveTrainMarkerSpec,
  type TrainMarkerState,
} from './trainMarkerStyles.ts';

const CARTO_BASEMAP_TILE_URL = 'https://basemaps.cartocdn.com/light_nolabels/{z}/{x}/{y}.png';
const LOCATION_SPEED_BADGE_HEIGHT = 24;
const LOCATION_SPEED_BADGE_OFFSET_Y = 23;
const TRAIN_LABEL_OFFSET = 13;
/** 站台只在缩放级别 15 及以上显示，避免远景出现密集色块。 */
const PLATFORM_MAX_RESOLUTION = createXYZ().getResolution(15);

/**
 * 功能：绘制站台实心区域，并把描边裁剪到轮廓内部。
 * 输入：填充、描边 CSS 颜色；返回函数接收 OpenLayers 的多边形像素环和画布状态。
 * 输出：多边形填充及向内一像素的描边，内环按奇偶规则保留为空洞。
 * 副作用与边界：只在当前画布绘制并恢复状态；非多边形或无效像素环不绘制。
 */
function createPlatformPolygonRenderer(fillColor: string, strokeColor: string): RenderFunction {
  return (coordinates, state) => {
    if (state.geometry.getType() !== 'Polygon') return;
    const rings = coordinates as number[][][];
    if (rings.length === 0 || !rings.every((ring) => Array.isArray(ring) && ring.length >= 4
      && ring.every((point) => Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1])))) return;

    const context = state.context;
    context.save();
    context.beginPath();
    for (const ring of rings) {
      const first = ring[0]!;
      context.moveTo(first[0]!, first[1]!);
      for (const point of ring.slice(1)) context.lineTo(point[0]!, point[1]!);
      context.closePath();
    }
    context.fillStyle = fillColor;
    context.fill('evenodd');
    // 裁掉居中描边的外侧半边，使轮廓占地不会向外扩张。
    context.clip('evenodd');
    context.strokeStyle = strokeColor;
    context.lineWidth = 2 * state.pixelRatio;
    context.lineJoin = 'round';
    context.stroke();
    context.restore();
  };
}

/**
 * 功能：创建在地图画布上绘制的圆角速度标签样式。
 * 输入：已经格式化、可直接显示的速度文本。
 * 输出：位于定位点下方的圆角胶囊样式。
 * 副作用与边界：仅在 OpenLayers 重绘时操作当前画布；非点坐标会被忽略。
 */
function createLocationSpeedBadgeStyle(speedText: string): Style {
  const badgeWidth = Math.max(50, Math.ceil(speedText.length * 6.4) + 14);

  return new Style({
    renderer: (coordinates, state) => {
      if (
        !Array.isArray(coordinates)
        || typeof coordinates[0] !== 'number'
        || typeof coordinates[1] !== 'number'
      ) {
        return;
      }

      const pixelRatio = state.pixelRatio || 1;
      const width = badgeWidth * pixelRatio;
      const height = LOCATION_SPEED_BADGE_HEIGHT * pixelRatio;
      const radius = height / 2;
      const centerX = coordinates[0];
      const centerY = coordinates[1] + LOCATION_SPEED_BADGE_OFFSET_Y * pixelRatio;
      const left = centerX - width / 2;
      const right = centerX + width / 2;
      const top = centerY - height / 2;
      const bottom = centerY + height / 2;
      const context = state.context;

      context.save();
      context.beginPath();
      context.moveTo(left + radius, top);
      context.lineTo(right - radius, top);
      context.quadraticCurveTo(right, top, right, top + radius);
      context.lineTo(right, bottom - radius);
      context.quadraticCurveTo(right, bottom, right - radius, bottom);
      context.lineTo(left + radius, bottom);
      context.quadraticCurveTo(left, bottom, left, bottom - radius);
      context.lineTo(left, top + radius);
      context.quadraticCurveTo(left, top, left + radius, top);
      context.closePath();
      context.fillStyle = 'rgba(255, 255, 255, 0.94)';
      context.fill();
      context.strokeStyle = 'rgba(148, 163, 184, 0.55)';
      context.lineWidth = pixelRatio;
      context.stroke();
      context.fillStyle = '#0f172a';
      context.font = `500 ${12 * pixelRatio}px Arial, sans-serif`;
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.fillText(speedText, centerX, centerY);
      context.restore();
    },
  });
}

/**
 * 功能：为 CARTO 栅格底图生成带可选 API key 的瓦片 URL。
 * 输入：`apiKey` 为 CARTO 发放的底图 key；首尾空白会被忽略。
 * 输出：key 有效时返回带 URL 编码查询参数的地址，否则返回未加 key 的地址。
 * 副作用与边界：无；不会校验 key 是否能被 CARTO 接受。
 */
export function buildCartoBasemapUrl(apiKey?: string): string {
  const normalizedApiKey = apiKey?.trim();
  return normalizedApiKey
    ? `${CARTO_BASEMAP_TILE_URL}?key=${encodeURIComponent(normalizedApiKey)}`
    : CARTO_BASEMAP_TILE_URL;
}

type OffsetDirection = [number, number];

export class MapStyleFactory implements TrainStyles, LocationStyles {
  config: RuntimeConfig;
  colorScheme: ColorScheme;

  constructor(config: RuntimeConfig) {
    this.config = config;
    const schemeName = typeof this.config.colorScheme === 'string' ? this.config.colorScheme : 'default';
    this.colorScheme = createColorScheme(schemeName);
  }

  layerZoomLevels = [
    { layerIndex: 7, minZoom: 0, distance: 300 },
    { layerIndex: 6, minZoom: 4.6, distance: 150 },
    { layerIndex: 5, minZoom: 5.4, distance: 120 },
    { layerIndex: 4, minZoom: 6.1, distance: 70 },
    { layerIndex: 3, minZoom: 6.9, distance: 40 },
    { layerIndex: 2, minZoom: 7.9, distance: 15 },
    { layerIndex: 1, minZoom: 8.8, distance: 8 },
    { layerIndex: 0, minZoom: 10.1, distance: 0 },
  ];

  getBaseLayer = () => {
    return new TileLayer({
      // source: new OSMSource(),
      source: new XYZSource({
        url: buildCartoBasemapUrl(process.env.VUE_APP_CARTO_BASEMAP_API_KEY),
        attributions: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>, &copy; <a href="https://carto.com/attribution/">CARTO</a>',
        attributionsCollapsible: true,
      }),
      // opacity: 0.5
    });
  }

  highlightNodeStyle = (name: string, d: OffsetDirection, pointStrokeColor = this.config.highlightcolors.point.stroke): Style => {
    const placement = getHighlightLabelStylePlacement(d);
    return new Style({
      text: new Text({
        text: name,
        font: HIGHLIGHT_LABEL_FONT,
        offsetX: placement.offsetX,
        offsetY: placement.offsetY,
        textAlign: placement.textAlign,
        fill: new Fill({
          color: this.config.highlightcolors.text.fill,
        }),
        stroke: new Stroke({
          color: this.config.highlightcolors.text.stroke,
          width: 1
        }),
      }),
      image: new Circle({
        radius: 4,
        fill: new Fill({
          color: this.config.highlightcolors.point.fill,
        }),
        stroke: new Stroke({
          color: pointStrokeColor,
          width: 1,
        })
      }),
      zIndex: 90
    });
  };

  /**
     * 功能：生成“列车到达范围”使用的浅色站点标记。
     * 输入：无。
     * 输出：不带文字、适合批量叠加在普通地图上的圆点样式。
     * 副作用：无；该样式本身不会触发其它地图图层降透明度。
     */
  trainArrivalRangeNodeStyle = (): Style => new Style({
    image: new Circle({
      radius: 6,
      fill: new Fill({
        color: 'rgba(191, 219, 254, 0.72)',
      }),
      stroke: new Stroke({
        color: 'rgba(37, 99, 235, 0.82)',
        width: 1.5,
      }),
    }),
    zIndex: 70,
  });

  arrowStyle = (a: number): Style =>
    new Style({
      image: new Icon({
        src: 'img/arrow1.png',
        rotation: a,
        scale: 0.25,
      }),
      zIndex: 80
    })

  highlightLineStyle = (color = this.config.highlightcolors.line, width = 4, zIndex = 50): Style =>
    new Style({
      stroke: new Stroke({
        color,
        width,
      }),
      zIndex,
    });

  connectionLineStyle = (): Style => new Style({
    stroke: new Stroke({ color: '#64748b', width: 3, lineDash: [6, 6], lineCap: 'butt' }),
    zIndex: 78,
  });

  /**
     * 功能：生成地图强高亮收起后的线路上下文样式。
     * 输入：沿用强高亮的颜色和宽度。
     * 输出：更宽且位于低层级的描边；透明度与模糊由独立图层统一控制。
     * 副作用：无。
     */
  contextLineStyle = (color = this.config.highlightcolors.line, width = 4): Style[] => [
    new Style({
      stroke: new Stroke({
        color: 'rgba(15, 23, 42, 0.68)',
        width: Math.max(10, width + 6),
        lineCap: 'round',
        lineJoin: 'round',
      }),
      zIndex: 0,
    }),
    new Style({
      stroke: new Stroke({
        color,
        width: Math.max(6, width + 2),
        lineCap: 'round',
        lineJoin: 'round',
      }),
      zIndex: 1,
    }),
  ];

  nodeStyle1 = (name: string): Style =>
    new Style({
      text: new Text({
        text: name,
        scale: 1.2,
        offsetX: 5,
        textAlign: 'left',
        fill: new Fill({
          color: this.config.pointcolors.text.fill,
        }),
        stroke: new Stroke({
          color: this.config.pointcolors.text.stroke,
          width: 1
        }),
        // backgroundFill: new Fill({
        //   color: '#6cf7',
        // }),
      }),
      image: new Circle({
        radius: 3,
        fill: new Fill({
          color: this.config.pointcolors.station.fill,
        }),
        stroke: new Stroke({
          color: this.config.pointcolors.station.stroke,
          width: 1
        })
      }),
      zIndex: 22
    });

  /**
     * 功能：生成 `railway=station/halt` 车站轮廓样式。
     * 输入：无。
     * 输出：低不透明度的填充和描边样式；未配置专用颜色时使用浅蓝色。
     * 副作用：无。
     */
  stationOutlineStyle = (): Style => {
    const outlineColors = this.config.pointcolors.stationOutline;
    return new Style({
      fill: new Fill({
        color: outlineColors?.fill || 'rgba(37, 99, 235, 0.06)',
      }),
      stroke: new Stroke({
        color: outlineColors?.stroke || 'rgba(29, 78, 216, 0.36)',
        width: 1.25,
      }),
      zIndex: 20,
    });
  };

  /**
     * 功能：生成仅在高倍缩放显示的站台实心样式。
     * 输入：无；返回的样式函数接收地图要素与当前分辨率。
     * 输出：缩放级别 15 及以上返回样式，其余返回 undefined；沿用站区颜色，填充 25%、描边 50%。
     * 副作用与边界：样式工厂无副作用；闭合站台在画布中向内描边，开放站台使用普通实线。
     */
  platformStyle = (): StyleFunction => {
    const colors = this.config.pointcolors.stationOutline;
    const fillColor = [...asArray(colors?.fill || 'rgba(37, 99, 235, 0.06)').slice(0, 3), 0.25];
    const strokeColor = [...asArray(colors?.stroke || 'rgba(29, 78, 216, 0.36)').slice(0, 3), 0.5];
    const stroke = new Stroke({ color: strokeColor, width: 2 });
    const polygonStyle = new Style({
      fill: new Fill({ color: fillColor }),
      stroke,
      renderer: createPlatformPolygonRenderer(asString(fillColor), asString(strokeColor)),
      hitDetectionRenderer: () => {},
      zIndex: 20,
    });
    const lineStyle = new Style({ stroke, zIndex: 20 });
    return (feature, resolution) => {
      if (resolution > PLATFORM_MAX_RESOLUTION) return undefined;
      return feature.getGeometry()?.getType() === 'Polygon' ? polygonStyle : lineStyle;
    };
  };

  /**
     * 功能：生成 `building=train_station` 站房轮廓样式。
     * 输入：无。
     * 输出：低不透明度的橙色填充和描边样式。
     * 副作用：无。
     */
  trainStationBuildingOutlineStyle = (): Style => {
    const colors = this.config.pointcolors.trainStationBuildingOutline;
    return new Style({
      fill: new Fill({
        color: colors?.fill || 'rgba(234, 88, 12, 0.08)',
      }),
      stroke: new Stroke({
        color: colors?.stroke || 'rgba(194, 65, 12, 0.38)',
        width: 1.25,
      }),
      zIndex: 19,
    });
  };

  nodeStyle2 = () =>
    new Style({
      image: new Circle({
        radius: 2,
        fill: new Fill({
          color: this.config.pointcolors.node,
        })
      }),
      zIndex: 21
    });

  nodeStyle3 = (name: string): Style =>
    new Style({
      text: new Text({
        text: name,
        scale: 1,
        offsetX: 5,
        textAlign: 'left',
        fill: new Fill({
          color: this.config.pointcolors.text.fill,
        }),
        stroke: new Stroke({
          color: this.config.pointcolors.text.stroke,
          width: 1
        }),
      }),
      image: new Circle({
        radius: 2,
        fill: new Fill({
          color: this.config.pointcolors.node,
        })
      }),
      zIndex: 21
    });

  /**
     * 功能：为单个列车要素创建可复用的样式实例，避免每次重绘重新分配 `Style/Icon/Text`。
     * 副作用：无。
     * @returns {{
     *   arrowIcon: Icon,
     *   labelText: Text,
     *   compactStyles: Style[],
     *   expandedStyles: Style[],
     * }}
     */
  createTrainStyleBundle = (markerState?: TrainMarkerState): TrainStyleBundle => {
    const resolvedState: TrainMarkerState = markerState ?? {
      highSpeed: true,
      running: true,
      highlighted: false,
    };
    const spec = resolveTrainMarkerSpec(resolvedState);
    const arrowIcon = new Icon({
      src: spec.src,
      // 锚点沿线路中心；图形只画在朝向前方时的左半边。
      anchor: [0.5, 0.5],
      rotation: 0,
      rotateWithView: true,
      scale: spec.baseScale,
    });
    if (typeof Image !== 'undefined') {
      arrowIcon.load();
    }
    const arrowStyle = new Style({
      image: arrowIcon,
      zIndex: 61
    });

    const labelText = new Text({
      text: '',
      font: '500 9px Arial',
      justify: 'left',
      fill: new Fill({
        color: 'black',
      }),
      stroke: new Stroke({
        color: 'white',
        width: 3
      }),
    });
    const textStyle = new Style({
      text: labelText,
      zIndex: 62
    });

    return {
      arrowIcon,
      arrowStyle,
      labelText,
      compactStyles: [arrowStyle],
      expandedStyles: [arrowStyle, textStyle],
      variantKey: spec.variantKey,
      baseScale: spec.baseScale,
      highlighted: resolvedState.highlighted,
      lastScale: spec.baseScale,
    };
  }

  /**
     * 功能：更新列车朝向、图标变体，并将水平标签放在行进方向的左法线上。
     * 副作用：直接修改样式实例内部状态。
     */
  updateTrainStyleBundle = (
    styleBundle: TrainStyleBundle,
    angle: number,
    text: string,
    markerState?: TrainMarkerState,
  ): void => {
    if (markerState && styleBundle.arrowStyle) {
      const spec = resolveTrainMarkerSpec(markerState);
      if (spec.variantKey !== styleBundle.variantKey) {
        const nextIcon = new Icon({
          src: spec.src,
          anchor: [0.5, 0.5],
          rotation: angle,
          rotateWithView: true,
          scale: spec.baseScale,
        });
        if (typeof Image !== 'undefined') {
          nextIcon.load();
        }
        styleBundle.arrowIcon = nextIcon;
        styleBundle.arrowStyle.setImage(nextIcon);
        styleBundle.variantKey = spec.variantKey;
        styleBundle.baseScale = spec.baseScale;
        styleBundle.lastScale = spec.baseScale;
      }
      styleBundle.highlighted = markerState.highlighted;
    }

    const { arrowIcon, labelText } = styleBundle;
    arrowIcon.setRotation(angle);
    labelText.setText(text);

    const offsetX = -Math.cos(angle) * TRAIN_LABEL_OFFSET;
    const offsetY = -Math.sin(angle) * TRAIN_LABEL_OFFSET;
    labelText.setOffsetX(offsetX);
    labelText.setOffsetY(offsetY);

    // 选靠近列车的角，按像素取整决定方向，避免极小的偏移切换锚点。
    labelText.setTextAlign(Math.round(offsetX) < 0 ? 'right' : 'left');
    labelText.setTextBaseline(Math.round(offsetY) < 0 ? 'bottom' : 'top');
  }

  /**
     * 功能：生成列车图层样式函数，根据当前缩放决定是否显示文字并响应缩放尺寸。
     * 副作用：读取要素 `hidden` 状态和外部提供的地图缩放级别。
     */
  trainStyle = (styleBundle: TrainStyleBundle, textThreshold: number, readZoom = () => 0) => (feature: { get: (key: string) => unknown }): Style[] | undefined => {
    if (feature.get('hidden')) {
      return undefined;
    }

    const zoom = Number(readZoom());
    const safeZoom = Number.isFinite(zoom) ? zoom : 0;
    if (styleBundle.baseScale !== undefined) {
      const nextScale = computeTrainMarkerScale(
        styleBundle.baseScale,
        safeZoom,
        Boolean(styleBundle.highlighted),
      );
      if (nextScale !== styleBundle.lastScale) {
        styleBundle.arrowIcon.setScale(nextScale);
        styleBundle.lastScale = nextScale;
      }
    }
    return safeZoom < textThreshold ? styleBundle.compactStyles : styleBundle.expandedStyles;
  }

  lineStyle = (c: string): Style | Style[] | undefined => {
    let [lineType = 'unnamed', wayType] = c.split('/');
    let color = this.colorScheme.colorMap[lineType] || this.colorScheme.colorMap.unnamed;
    let zIndex = (this.colorScheme.zIndexMap[lineType] || 0) * 2 + 1;

    if (!this.config.showBridgeAndTunnel || wayType === 'N') {
      const mainStroke = new Stroke({
        color: color,
        lineCap: 'butt',
        width: this.config.lineWidth,
      });
      return new Style({
        stroke: mainStroke,
        zIndex: zIndex
      });
    } else if (wayType === 'T') {
      const mainStroke = new Stroke({
        color: color,
        lineCap: 'butt',
        width: this.config.lineWidth,
        lineDash: [5, 5]
      });
      return new Style({
        stroke: mainStroke,
        zIndex: zIndex
      });
    } else if (wayType === 'B') {
      const mainStroke = new Stroke({
        color: color,
        lineCap: 'butt',
        width: this.config.lineWidth,
      });
      const outerStroke = new Stroke({
        color: 'black',
        lineCap: 'butt',
        width: this.config.lineWidth + 2,
      });
      return [
        new Style({
          stroke: outerStroke,
          zIndex: zIndex - 1
        }),
        new Style({
          stroke: mainStroke,
          zIndex: zIndex
        })
      ];
    }
  }

  /**
     * 功能：生成当前位置的圆点、方向箭头和下方速度标签样式。
     * 输入：相对真北的顺时针航向角，以及公里/小时速度。
     * 输出：返回圆点、圆角速度标签，以及可选的方向箭头样式数组。
     * 副作用：无。
     */
  locationStyle = (deg?: number | null, speedKmh?: number | null): Style | Style[] => {
    const normalizedSpeed = typeof speedKmh === 'number' && Number.isFinite(speedKmh) && speedKmh >= 0
      ? speedKmh
      : null;
    const speedText = normalizedSpeed === null
      ? '-- km/h'
      : `${normalizedSpeed < 10 ? normalizedSpeed.toFixed(1) : normalizedSpeed.toFixed(0)} km/h`;
    const circle = new Style({
      image: new Circle({
        radius: 4,
        fill: new Fill({ color: 'MediumSlateBlue' }),
        stroke: new Stroke({ color: 'white', width: 1 }),
      }),
    });
    const speedBadge = createLocationSpeedBadgeStyle(speedText);
    const styles = [circle, speedBadge];

    if (typeof deg !== 'number' || !Number.isFinite(deg)) {
      return styles;
    }

    const triangle = new Style({
      image: new RegularShape({
        points: 3,
        radius: 5,
        rotation: deg / 180 * Math.PI,
        angle: 0,
        displacement: [0, 7],
        fill: new Fill({ color: 'MediumSlateBlue' }),
        stroke: new Stroke({ color: 'white', width: 1 }),
      }),
    });

    styles.push(triangle);
    return styles;
  }
}
