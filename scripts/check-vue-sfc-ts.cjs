/** Vue 脚本的语言与可擦除语法检查；语义和模板检查由 vue-tsc 负责。 */
const fs = require('node:fs');
const path = require('node:path');
const { stripTypeScriptTypes } = require('node:module');
const { compileScript, parse } = require('@vue/compiler-sfc');

/**
 * 功能：递归收集 Vue 文件。
 * 输入：源码目录。输出：绝对文件路径数组。
 * 副作用：读取目录；文件系统错误原样抛出。
 */
function listVueFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const filePath = path.join(directory, entry.name);
    if (entry.isDirectory()) return listVueFiles(filePath);
    return entry.isFile() && entry.name.endsWith('.vue') ? [filePath] : [];
  });
}

/**
 * 功能：验证一个 SFC 的脚本声明及纯类型擦除能力。
 * 输入：文件标识和源码。输出：可读错误列表；无脚本也合法。
 * 副作用：无；捕获解析/擦除错误，不执行脚本或解析它的依赖。
 */
function checkVueSource(filePath, source) {
  const { descriptor, errors } = parse(source, { filename: filePath });
  const failures = errors.map((error) => `${filePath} - ${error.message || String(error)}`);
  for (const script of [descriptor.script, descriptor.scriptSetup]) {
    if (script && script.lang !== 'ts') {
      failures.push(`${filePath} - script block must use lang="ts"`);
    }
  }
  if (failures.length || (!descriptor.script && !descriptor.scriptSetup)) return failures;
  try {
    const script = descriptor.scriptSetup
      ? compileScript(descriptor, { id: filePath }).content
      : descriptor.script.content;
    stripTypeScriptTypes(script, { mode: 'strip', sourceUrl: filePath });
  } catch (error) {
    failures.push(`${filePath} - ${error instanceof Error ? error.message : String(error)}`);
  }
  return failures;
}

/**
 * 功能：执行全前端的 SFC 专项检查。
 * 输入：当前工作目录。输出：无。
 * 副作用：读取源码、输出摘要；失败时设置非零退出码。
 */
function main() {
  const root = process.cwd();
  const files = listVueFiles(path.join(root, 'src'));
  const failures = files.flatMap((file) => checkVueSource(
    path.relative(root, file), fs.readFileSync(file, 'utf8'),
  ));
  if (failures.length) {
    console.error(failures.join('\n'));
    process.exitCode = 1;
    return;
  }
  console.log(`Checked ${files.length} Vue files for lang="ts" and erasable syntax.`);
}

module.exports = { checkVueSource };
if (require.main === module) main();
