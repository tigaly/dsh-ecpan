import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));

assert.equal(manifest.name, '@tigaly/dsh-ecpan-policy');
assert.equal(manifest.private, false);
assert.equal(manifest.type, 'module');
assert.equal(manifest.main, './lib/index.js');
assert.equal(manifest.exports?.['.'], './lib/index.js');
assert.equal(manifest.exports?.['./client'], './lib/client.js');
assert.equal(manifest.dsh?.client?.platform, 'web');
assert.equal(manifest.dsh?.bundle?.patch, './cordis.patch.yml');
assert.ok(manifest.files.includes('lib'), 'lib must be shipped');
assert.ok(manifest.files.includes('cordis.patch.yml'), 'the bundle patch must be shipped');
assert.ok(Array.isArray(manifest.dsh?.client?.inject) && manifest.dsh.client.inject.length > 0);
assert.ok(manifest.dsh.client.inject.includes('@deepseek-ai/dsh-api-remotes'),
  'the client needs dsh-api-remotes for ctx.remote.$mount');

// The compatibility gate: a wrong release line makes DSH refuse to activate the
// row, and an inactive policy row silently means "no per-chat policy at all".
assert.equal(manifest.engines?.node, '>=22.19');
assert.equal(manifest.engines?.dsh, '^0.3.0-rc.2');
for (const peer of ['@deepseek-ai/cordis', '@deepseek-ai/cordis-plugin-im-core', '@deepseek-ai/dsh-typert-protocol']) {
  assert.ok(manifest.peerDependencies?.[peer], `missing peer dependency ${peer}`);
}
assert.equal(manifest.peerDependenciesMeta?.['@deepseek-ai/dsh-typert-protocol']?.optional, true,
  'the Remote half is optional: a Host without the protocol peer must keep the plain service');
assert.ok(!manifest.dependencies || Object.keys(manifest.dependencies).length === 0,
  'the Host half must run with peers only; a runtime dependency would not be installed by the profile');

const patch = await readFile(resolve(root, 'cordis.patch.yml'), 'utf8');
assert.match(patch, /id:\s*im-connector-ecpan-policy\s*$/m);
assert.match(patch, /name:\s*['"]?@tigaly\/dsh-ecpan-policy['"]?\s*$/m);
assert.doesNotMatch(patch, /id:\s*im\b\s*\n\s*disabled/, 'the policy patch must not disable the official im row');
assert.doesNotMatch(patch, /\bdisabled\s*:/, 'the policy patch must only append its own row, never disable or reorder official rows');
assert.match(patch, /^\s*- insert:/m, 'the policy row must be appended, so it loads after the official IM bundle rows');
// 装机即死的坑，不能靠人眼：`isolate` 会让被隔离的服务只在标签组内解析，且**永不回落**
// （@deepseek-ai/cordis/lib/types/context.d.ts:72-90）。本插件 inject 默认作用域里的 `im`，
// 一旦写成 `isolate: { im: im }`，那组里没有 `im` 提供者 → 永远 pending (waiting for service: im)。
assert.doesNotMatch(patch, /^\s*isolate\s*:/m,
  'the policy row must not isolate any service: `im` lives in the default scope, and an isolated `im` would leave the plugin pending forever');
assert.doesNotMatch(patch, /^\s+im\s*:\s*\S+\s*$/m,
  'the policy patch must not place `im` into an isolated label group');

const hostBuild = await readFile(resolve(root, 'scripts/build.mjs'), 'utf8');
assert.ok(hostBuild.includes("'@deepseek-ai/dsh-typert-protocol'"),
  'the protocol peer must stay external so the Remote half can degrade at runtime');

const lib = resolve(root, 'lib/index.js');
assert.ok((await stat(lib)).size > 0, 'empty Host bundle');
const bundle = await readFile(lib, 'utf8');
assert.ok(!bundle.includes('file:///'), 'bundle contains a file URL');
assert.ok(!/\bfrom\s*["']\.\.?\//.test(bundle), 'bundle resolves a relative module at runtime');
assert.ok(!/import\(\s*["']\.\.?\//.test(bundle), 'bundle resolves a relative module dynamically at runtime');
assert.ok(!/(?:\/\/|\/\*+|\*)\s*(?:TODO\b|PLACEHOLDER\b|Not implemented\b)/i.test(bundle),
  'bundle contains an unfinished implementation comment');
for (const match of bundle.matchAll(/(?:from\s*|import\s*\(\s*)["'](@deepseek-ai\/[^"']+)["']/g)) {
  const specifier = match[1];
  const allowed = manifest.peerDependencies ?? {};
  assert.ok(Object.keys(allowed).some(peer => specifier === peer || specifier.startsWith(`${peer}/`)),
    `bundle has a non-peer DeepSeek import: ${specifier}`);
}

const exported = await import(pathToFileURL(lib).href);
assert.equal(exported.name, 'ecpan-policy');
assert.deepEqual(exported.inject, ['im']);
assert.equal(typeof exported.apply, 'function');
assert.equal(typeof exported.createEcpanPolicyHandler, 'function');
assert.equal(typeof exported.createPolicyStore, 'function');
assert.equal(typeof exported.resolvePolicy, 'function');
assert.equal(typeof exported.createPolicyService, 'function');
assert.equal(typeof exported.directoryChatKey, 'function');
assert.deepEqual(exported.ECPAN_POLICY_REMOTE_METHODS, [
  'get', 'list', 'remove', 'set', 'status', 'directoryBots', 'searchDirectory', 'resolveDirectory',
]);

const client = await readFile(resolve(root, 'lib/client.js'), 'utf8');
assert.ok(client.includes('window.__ModuleLoader__.load'));
assert.ok(client.includes(manifest.name));
assert.ok(client.includes('plugins.bundle.config'), 'the panel must register on the plugin detail slot');
assert.ok(!/node:(fs|path|crypto|os)/.test(client), 'client bundle must stay browser-safe');
const panelSource = await readFile(resolve(root, 'src/client/panel.mjs'), 'utf8');
assert.ok(!panelSource.includes('new-chat-key') && !panelSource.includes('chatKeyPlaceholder'),
  'the whitelist panel must not reintroduce manual chat-key input');
assert.ok(panelSource.includes('personSearchPlaceholder') && panelSource.includes('groupSearchPlaceholder'),
  'people and groups must be added through searchable directory pickers');
assert.ok(!client.includes('bot-xxxx|'), 'built panel must not present a raw chat-key example');
// 面板只用 createElement，因此只需要把 react 与 zod 留给 Web 外壳的模块表。
for (const specifier of ['react', 'zod']) {
  assert.ok(client.includes(`require("${specifier}")`) || client.includes(`require('${specifier}')`),
    `client bundle must leave ${specifier} to the Web shell module table`);
}

console.log('Manifest, engines gate, bundle patch, peer externals and artifact hygiene are valid.');
