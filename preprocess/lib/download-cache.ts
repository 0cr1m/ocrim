import fs from 'node:fs';
import { writeFileAtomic } from './json-io.ts';

/**
 * 功能：显式重新下载前移除指定来源的已生成文件。
 * 输入：经过调用方逐一列明的文件路径；不接受目录。
 * 输出：实际移除的文件路径。
 * 边界与异常：目录或其他非普通文件会报错；不存在的文件跳过。
 * 副作用：删除列出的文件或符号链接，不递归清理目录。
 */
export function removeDownloadFiles(filePaths: string[]): string[] {
  const existing: string[] = [];
  for (const filePath of filePaths) {
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(filePath);
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') continue;
      throw error;
    }
    if (!stat.isFile() && !stat.isSymbolicLink()) {
      throw new Error(`Refusing to remove non-file download path: ${filePath}`);
    }
    existing.push(filePath);
  }
  for (const filePath of existing) {
    fs.unlinkSync(filePath);
    console.log(`重新下载：已删除 ${filePath}`);
  }
  return existing;
}

/**
 * 功能：先完整写入临时文件，再将其替换为可供下次运行复用的 JSON 文件。
 * 输入：目标文件路径、可序列化内容和是否缩进。
 * 输出：无。
 * 边界与异常：序列化、写入或替换失败时保留旧目标文件，移除本次临时文件。
 * 副作用：写入目标文件及同目录临时文件。
 */
export function writeDownloadJsonAtomic(filePath: string, data: unknown, pretty = false): void {
  const jsonData = JSON.stringify(data, null, pretty ? 2 : undefined);
  if (jsonData === undefined) throw new Error(`Cannot serialize download JSON for ${filePath}`);
  writeFileAtomic(filePath, jsonData);
}
