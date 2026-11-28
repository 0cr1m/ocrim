/** 原生 UTF-8 计算能力的最小类型契约；无 DOM/Node 类型或 I/O。 */
declare const TextEncoder: { new(): { encode(text: string): Uint8Array } };
declare const TextDecoder: {
  new(label: 'utf-8', options: { fatal: boolean }): { decode(bytes: Uint8Array): string };
};

/** 每次调用独立编码，不修改输入或保留状态。 */
export function encodeUtf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** 显式使用 UTF-8，fatal 控制无效字节是否抛错；不修改输入。 */
export function decodeUtf8(bytes: Uint8Array, fatal = false): string {
  return new TextDecoder('utf-8', { fatal }).decode(bytes);
}
