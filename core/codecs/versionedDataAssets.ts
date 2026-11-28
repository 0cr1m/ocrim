/** 发布数据路径契约；构建检查与浏览器只接受发布器生成的规范相对 URL。 */

/**
 * 功能：核对版本资源路径、逻辑文件名与可选内容 hash。
 * 输入：逻辑 JSON 名、未知路径及可选 hash；输出：路径是否完全匹配发布格式。
 * 边界：接受版本化 JSON；仅 OSM.json 可指向 .bin.br 混合编码，不归一化 URL、点段或编码。
 * 副作用：无；basename 仅含 ASCII 字母、数字、下划线或连字符。
 */
export function isVersionedDataAssetPath(
  logicalName: string,
  assetPath: unknown,
  expectedHash?: unknown,
): assetPath is string {
  if (typeof assetPath !== 'string') return false;
  const match = /^data\/([A-Za-z0-9_-]+)\.([0-9a-f]{12})\.(json|bin)\.br$/.exec(assetPath);
  if (!match) return false;
  return match[0] === assetPath
    && `${match[1]}.json` === logicalName
    && (match[3] === 'json' || logicalName === 'OSM.json')
    && (expectedHash === undefined || match[2] === expectedHash);
}
