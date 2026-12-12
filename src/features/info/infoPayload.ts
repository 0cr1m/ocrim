/** 详情面板载荷判定与路线恢复请求；输入普通数据，无副作用。 */
import type { RoutePathItem } from '../../../core/index.ts';
import type { AppInfoPayload, InfoTextPayload } from '../../presentation/infoTypes.ts';

/**
 * 功能：判断当前 info 载荷是否应渲染信息卡片。
 * 副作用：无。
 * @param {AppInfoPayload} infoPayload
 * @param {string} [loadingText='正在加载数据...']
 * @returns {boolean}
 */
export function hasDisplayableInfoContent(infoPayload: AppInfoPayload, loadingText = '正在加载数据...'): boolean {
  const mode = infoPayload?.mode;
  if (!mode) return false;
  if (mode === 'text') {
    return infoPayload.text.trim().length > 0 && infoPayload.text !== loadingText;
  }
  return ['rail', 'way', 'route', 'train', 'train-choices', 'table', 'transfer'].includes(mode);
}

/**
 * 功能：构建“清空信息面板”后的默认文本载荷。
 * 副作用：无。
 * @returns {InfoTextPayload}
 */
export function buildEmptyInfoTextPayload(): InfoTextPayload {
  return { mode: 'text', text: '' };
}

/**
 * 功能：提取当前 info 中用于重新高亮路线的最小参数。
 * 副作用：无。
 * @param {AppInfoPayload & { routePaths?: readonly (readonly RoutePathItem[])[], stopsList?: string[], showDirectionArrow?: boolean }} infoPayload
 * @returns {{ stopsList: string[], routePaths: readonly (readonly RoutePathItem[])[], showDirectionArrow: boolean } | null}
 */
export function extractRehighlightRequest(
  infoPayload: AppInfoPayload & { routePaths?: readonly (readonly RoutePathItem[])[], stopsList?: string[], showDirectionArrow?: boolean }
): { stopsList: string[]; routePaths: readonly (readonly RoutePathItem[])[]; showDirectionArrow: boolean } | null {
  if (infoPayload.mode !== 'route' && infoPayload.mode !== 'train') return null;
  if (!infoPayload?.routePaths || !infoPayload?.stopsList) return null;
  return {
    stopsList: infoPayload.stopsList,
    routePaths: infoPayload.routePaths,
    showDirectionArrow: infoPayload.showDirectionArrow ?? ('durationShort' in infoPayload),
  };
}
