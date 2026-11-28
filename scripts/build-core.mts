/** 生成独立核心库：封闭包入口、合并运行时依赖并附带公开 TypeScript 契约。 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';
import ts from 'typescript';
import { resolveRepositoryPaths } from '../config/paths.mts';
import { createThirdPartyNoticesPlugins } from './third-party-notices.mts';

const root = path.resolve(import.meta.dirname, '..');

/** 输入为输出目录；不读取应用数据，生成物可整体复制到其他项目，无运行时外部依赖。 */
export async function buildCore(directory = resolveRepositoryPaths(root).core): Promise<void> {
  const configPath = path.join(root, 'config/tsconfig.core.json');
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, path.dirname(configPath), {
    noEmit: false, declaration: true, emitDeclarationOnly: true,
    rootDir: root, outDir: path.join(directory, 'types'),
  });
  const program = ts.createProgram(parsed.fileNames, parsed.options);
  const diagnostics = [...parsed.errors, ...ts.getPreEmitDiagnostics(program)];
  if (diagnostics.length) throw new Error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCanonicalFileName: (file) => file, getCurrentDirectory: () => root, getNewLine: () => '\n',
  }));
  await build({
    configFile: false, root, publicDir: false,
    plugins: [createThirdPartyNoticesPlugins(root).main],
    build: { outDir: directory, emptyOutDir: true, sourcemap: false,
      lib: { entry: Object.fromEntries(['index', 'routing', 'rules', 'codecs', 'analysis']
        .map(entry => [entry, path.join(root, `core/${entry}.ts`)])),
        formats: ['es'], fileName: (_format, entry) => `${entry}.js` },
    },
  });
  const emitted = program.emit();
  if (emitted.emitSkipped) throw new Error('Core declaration generation failed.');
  const metadata = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')) as { version: string };
  await fs.writeFile(path.join(directory, 'package.json'), JSON.stringify({
    name: '@ocrim/core', version: metadata.version, license: 'MIT', type: 'module', sideEffects: false,
    main: './index.js', types: './types/core/index.d.ts',
    exports: {
      '.': { types: './types/core/index.d.ts', import: './index.js' },
      './routing': { types: './types/core/routing.d.ts', import: './routing.js' },
      './rules': { types: './types/core/rules.d.ts', import: './rules.js' },
      './codecs': { types: './types/core/codecs.d.ts', import: './codecs.js' },
      './analysis': { types: './types/core/analysis.d.ts', import: './analysis.js' },
    },
    files: ['*.js', '*.mjs', 'types', 'README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.txt'],
  }, null, 2) + '\n');
  await fs.copyFile(path.join(root, 'core/README.md'), path.join(directory, 'README.md'));
  await fs.copyFile(path.join(root, 'LICENSE'), path.join(directory, 'LICENSE'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await buildCore();
