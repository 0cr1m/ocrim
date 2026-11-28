import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { builtinModules } from 'node:module';
import ts from 'typescript';
import { parse } from '@vue/compiler-sfc';

const root = path.resolve(import.meta.dirname, '..');
const sourceDirectories = ['core', 'src', 'preprocess', 'scripts', 'config'];
const nodeModules = new Set(builtinModules.map((name) => name.replace(/^node:/, '')));

interface ModuleDependency { specifier: string; runtime: boolean }

/** 功能：递归读取源码清单；输入为目录，输出TS/Vue文件路径，副作用为读目录。 */
function collectSourceFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return collectSourceFiles(file);
    return /\.(?:m?ts|vue)$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [file] : [];
  });
}

/**
 * 功能：从TS或Vue脚本提取依赖，区分类型导入和运行时导入。
 * 输入：源码文件路径；输出：静态依赖和字面量动态import。
 * 边界：计算得到的动态路径不在静态检查范围内；副作用为读取文件。
 */
function readDependencies(file: string): ModuleDependency[] {
  let source = fs.readFileSync(file, 'utf8');
  if (file.endsWith('.vue')) {
    const { descriptor } = parse(source, { filename: file });
    source = [descriptor.script?.content, descriptor.scriptSetup?.content].filter(Boolean).join('\n');
  }
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const dependencies: ModuleDependency[] = [];
  /** 功能：遍历AST并记录依赖；输入为节点，输出无，副作用为追加本次结果。 */
  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const allNamedTypes = !clause?.name && bindings && ts.isNamedImports(bindings)
        && bindings.elements.length > 0 && bindings.elements.every((item) => item.isTypeOnly);
      dependencies.push({ specifier: node.moduleSpecifier.text, runtime: !(clause?.isTypeOnly || allNamedTypes) });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.exportClause;
      const allNamedTypes = clause && ts.isNamedExports(clause)
        && clause.elements.length > 0 && clause.elements.every((item) => item.isTypeOnly);
      dependencies.push({ specifier: node.moduleSpecifier.text, runtime: !(node.isTypeOnly || allNamedTypes) });
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)
      && ts.isStringLiteral(node.argument.literal)) {
      dependencies.push({ specifier: node.argument.literal.text, runtime: false });
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
      || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
      && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
      dependencies.push({ specifier: node.arguments[0].text, runtime: true });
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return dependencies;
}

/**
 * 功能：将本地源码导入解析到检查集合中的文件。
 * 输入：导入文件、路径和源码集合；输出：目标文件或undefined。
 * 边界：包依赖和CSS等资源不进入模块图；副作用为无。
 */
function resolveSourceDependency(file: string, specifier: string, sources: Set<string>): string | undefined {
  if (!specifier.startsWith('.')) return undefined;
  const target = path.resolve(path.dirname(file), specifier);
  return [target, target.replace(/\.js$/, '.ts'), `${target}.ts`, `${target}.vue`, path.join(target, 'index.ts')]
    .find((candidate) => sources.has(candidate));
}

/**
 * 功能：检测运行时导入图中的回边，报告完整循环路径。
 * 输入：文件邻接表；输出：循环路径字符串，类型导入不参与该图。
 * 副作用：无；每个模块只完成一次遍历。
 */
function findRuntimeCycles(graph: Map<string, Set<string>>): string[] {
  const complete = new Set<string>();
  const active = new Map<string, number>();
  const stack: string[] = [];
  const cycles: string[] = [];
  /** 功能：深度优先检查回边；输入为文件路径，输出无，副作用为更新本次遍历状态。 */
  function visit(file: string): void {
    const start = active.get(file);
    if (start !== undefined) {
      cycles.push([...stack.slice(start), file].map((item) => path.relative(root, item)).join(' -> '));
      return;
    }
    if (complete.has(file)) return;
    active.set(file, stack.length);
    stack.push(file);
    for (const dependency of graph.get(file) ?? []) visit(dependency);
    stack.pop();
    active.delete(file);
    complete.add(file);
  }
  for (const file of graph.keys()) visit(file);
  return cycles;
}

test('domain and preprocessing modules preserve platform boundaries without runtime import cycles', () => {
  const sources = new Set(sourceDirectories.flatMap((directory) => collectSourceFiles(path.join(root, directory))));
  const graph = new Map<string, Set<string>>();
  const violations: string[] = [];
  for (const file of sources) {
    const relativeFile = path.relative(root, file).split(path.sep).join('/');
    const runtimeDependencies = new Set<string>();
    for (const dependency of readDependencies(file)) {
      const target = resolveSourceDependency(file, dependency.specifier, sources);
      const relativeTarget = dependency.specifier.startsWith('.')
        ? path.relative(root, path.resolve(path.dirname(file), dependency.specifier)).split(path.sep).join('/')
        : dependency.specifier;
      const privateCoreImport = /^(?:src|preprocess|scripts|config)\//.test(relativeFile) && relativeTarget.startsWith('core/')
        && !['core/index.ts', 'core/routing.ts', 'core/rules.ts', 'core/codecs.ts', 'core/analysis.ts'].includes(relativeTarget);
      const domainViolation = relativeFile.startsWith('core/')
        && (/^(?:src|preprocess|scripts|config)\//.test(relativeTarget)
          || /^(?:node:|@vue\/|vue(?:\/|$)|ol(?:\/|$))/.test(relativeTarget)
          || nodeModules.has(dependency.specifier)
          || (relativeFile.startsWith('core/') && relativeTarget.startsWith('shared/')));
      const uiDataImplementationViolation = /^src\/(?:app\/composables|features)\//.test(relativeFile)
        && relativeTarget.startsWith('src/data/browser/');
      const preprocessingViolation = relativeFile.startsWith('preprocess/') && relativeTarget.startsWith('src/');
      const platformViolation = relativeFile.startsWith('src/platform/') && /^src\/(?:map|features|app)\//.test(relativeTarget);
      const featureViolation = relativeFile.startsWith('src/features/')
        && ((relativeTarget.startsWith('src/map/')
          && (relativeTarget !== 'src/map/ports.ts' || dependency.runtime))
          || /^ol(?:\/|$)/.test(relativeTarget));
      const mapViolation = relativeFile.startsWith('src/map/') && /^src\/(?:app|features)\//.test(relativeTarget);
      const pureContract = relativeFile.startsWith('src/presentation/')
        || ['src/map/ports.ts', 'src/map/config/runtimeConfig.ts', 'src/data/contracts.ts'].includes(relativeFile);
      const pureViolation = pureContract
        && (/^(?:node:|@vue\/|vue(?:\/|$)|ol(?:\/|$))/.test(relativeTarget)
          || nodeModules.has(dependency.specifier)
          || (relativeTarget.startsWith('src/')
            && !/^src\/(?:presentation\/|platform\/geolocationContracts\.ts$|map\/ports\.ts$|map\/config\/runtimeConfig\.ts$)/.test(relativeTarget)));
      if (privateCoreImport || domainViolation || uiDataImplementationViolation || preprocessingViolation || platformViolation || featureViolation || mapViolation || pureViolation) {
        violations.push(`${relativeFile} -> ${relativeTarget}`);
      }
      if (target && dependency.runtime) runtimeDependencies.add(target);
    }
    graph.set(file, runtimeDependencies);
  }
  assert.deepEqual(violations, [], '领域、平台、展示模型和功能层跨越公开边界依赖实现');
  assert.deepEqual(findRuntimeCycles(graph), [], '源码出现运行时循环导入');
});

test('pipeline stages reuse shared utilities without importing another stage or downloader', () => {
  const pipeline = path.join(root, 'preprocess/pipeline');
  const violations: string[] = [];
  for (const file of collectSourceFiles(pipeline)) {
    for (const { specifier } of readDependencies(file)) {
      if (!specifier.startsWith('.')) continue;
      const target = path.relative(root, path.resolve(path.dirname(file), specifier)).split(path.sep).join('/');
      const allowed = target.startsWith('preprocess/lib/') || target.startsWith('preprocess/workers/')
        || target === 'preprocess/contracts.ts';
      if (target.startsWith('preprocess/') && !allowed) {
        violations.push(`${path.relative(root, file)} -> ${target}`);
      }
    }
  }
  assert.deepEqual(violations, [], '阶段可复用工具、数据契约与 Worker，不应导入其他阶段或下载器');
  for (const file of collectSourceFiles(path.join(root, 'preprocess/lib'))) {
    for (const { specifier } of readDependencies(file)) {
      if (!specifier.startsWith('.')) continue;
      const target = path.relative(root, path.resolve(path.dirname(file), specifier)).split(path.sep).join('/');
      assert.ok(!/^preprocess\/(pipeline|download|validation|workers)\//.test(target),
        `共享工具不应反向导入入口或阶段：${path.relative(root, file)} -> ${target}`);
    }
  }
});

test('preprocessing data contracts contain only types and depend only on the public Core types', () => {
  const file = path.join(root, 'preprocess/contracts.ts');
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  assert.ok(source.statements.every((node) => ts.isImportDeclaration(node)
    || ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node)));
  assert.ok(readDependencies(file).every(({ runtime, specifier }) => !runtime && specifier === '../core/index.ts'));
});

const platformGlobals = new Set([
  'window', 'document', 'navigator', 'location', 'localStorage', 'sessionStorage', 'caches',
  'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'Worker', 'SharedWorker', 'self',
  'requestAnimationFrame', 'cancelAnimationFrame', 'HTMLElement', 'Element', 'Image',
  'Audio', 'console', 'performance', 'alert', 'confirm', 'matchMedia', 'getComputedStyle',
  'indexedDB', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'ResizeObserver', 'IntersectionObserver', 'MutationObserver',
  'process', 'Buffer', '__dirname', '__filename', 'require',
]);

/**
 * 检查纯模块中的隐式平台值访问，尊重局部/导入绑定和类型位置。
 * 输入为 TS 源码；输出为违规全局名；无 I/O。计算属性或别名整体读取 globalThis 也拒绝。
 * 静态检查不分析 eval 或运行时生成代码。
 */
function findImplicitPlatformGlobals(source: string): string[] {
  const file = '/boundary.ts';
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const host = ts.createCompilerHost({ noLib: true });
  host.getSourceFile = (name) => name === file ? ast : undefined;
  const program = ts.createProgram([file], { noLib: true, noResolve: true }, host);
  const checker = program.getTypeChecker();
  const violations = new Set<string>();
  /** 本地声明或导入绑定有实际归属；ambient 声明不能伪装为显式能力。 */
  const hasBinding = (node: ts.Identifier): boolean => {
    const symbol = ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
    return symbol?.declarations?.some((declaration) => (
      (ts.getCombinedModifierFlags(declaration as ts.Declaration) & ts.ModifierFlags.Ambient) === 0
    )) === true;
  };
  /** 跳过类型和属性名；检查值引用，兼容点访问和字面量下标访问。 */
  const visit = (node: ts.Node): void => {
    if (ts.isExpressionWithTypeArguments(node) && ts.isHeritageClause(node.parent)
      && node.parent.token === ts.SyntaxKind.ExtendsKeyword
      && (ts.isClassDeclaration(node.parent.parent) || ts.isClassExpression(node.parent.parent))) {
      visit(node.expression);
      return;
    }
    if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isImportDeclaration(node)) return;
    if (ts.isIdentifier(node) && !hasBinding(node)) {
      const parent = node.parent;
      const propertyName = (ts.isPropertyAccessExpression(parent) && parent.name === node)
        || ((ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent)) && parent.name === node);
      if (!propertyName && platformGlobals.has(node.text)) violations.add(node.text);
      if (node.text === 'globalThis') {
        if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
          if (platformGlobals.has(parent.name.text)) violations.add(`globalThis.${parent.name.text}`);
        } else if (ts.isElementAccessExpression(parent) && parent.expression === node
          && ts.isStringLiteralLike(parent.argumentExpression)) {
          if (platformGlobals.has(parent.argumentExpression.text)) violations.add(`globalThis.${parent.argumentExpression.text}`);
        } else violations.add('globalThis');
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return [...violations].sort();
}

test('implicit platform detection distinguishes values from types, property names and explicit capabilities', () => {
  for (const source of [
    'window.innerWidth', 'document.hidden', 'fetch("/")', 'const data = { fetch }',
    'globalThis.fetch("/")', 'globalThis["document"].hidden', 'const { navigator } = globalThis',
    'const platform = globalThis; platform.window', 'declare const window: any; window.document',
    'process.cwd()', 'performance.now()', 'setTimeout(() => {}, 0)', 'class View extends HTMLElement {}',
  ]) assert.ok(findImplicitPlatformGlobals(source).length > 0, source);
  for (const source of [
    'function read(window: { width: number }) { return window.width }',
    'const document = {}; const read = () => document',
    'const request = { fetch() {} }; request.fetch()',
    'import { fetch } from "./transport"; fetch("/")',
    'interface Port { document: string; fetch(): void }; type Context = typeof window',
    'const options = { fetch: request }; globalThis.Math.round(1)',
  ]) assert.deepEqual(findImplicitPlatformGlobals(source), [], source);
});

test('core, presentation and neutral contracts do not read implicit platform I/O globals', () => {
  const files = [
    ...collectSourceFiles(path.join(root, 'core')),
    ...collectSourceFiles(path.join(root, 'src/presentation')),
    ...['src/map/ports.ts', 'src/map/config/runtimeConfig.ts', 'src/data/contracts.ts',
      'src/platform/geolocationContracts.ts', 'src/map/runtime/trainLayerTicker.ts'].map((file) => path.join(root, file)),
  ];
  const violations = files.flatMap((file) => findImplicitPlatformGlobals(fs.readFileSync(file, 'utf8'))
    .map((name) => `${path.relative(root, file)}: ${name}`));
  assert.deepEqual(violations, [], '纯展示与公开契约应由调用方提供平台能力');
});

test('download modules resolve task configuration only inside their guarded CLI entry', () => {
  const violations: string[] = [];
  for (const file of collectSourceFiles(path.join(root, 'preprocess/download'))) {
    const ast = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    for (const statement of ast.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      const source = statement.getText(ast);
      if (/process\.(?:argv|env)|resolveDownloadOptions\(|getTodayDateStr\(/.test(source)) {
        violations.push(path.relative(root, file));
      }
    }
  }
  assert.deepEqual(violations, [], '导入下载器不能捕获当前 CLI、目录或日期');
});
