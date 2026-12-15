import assert from 'node:assert/strict';
import { readFile, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * `npm run check` third stage: the manifest and the produced bundle.
 *
 * These are the properties a DSH host or a reviewer will otherwise have to rediscover
 * by loading the package: the compatibility gate, the exports, the patch row, the
 * absence of a second IM channel owner, the inlined cloud-only pool, and the
 * absence of machine-specific absolute paths.
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));

assert.equal(manifest.name, '@tigaly/dsh-ecpan-cloud');
assert.equal(manifest.private, false);
assert.equal(manifest.version, '0.2.0');
assert.equal(manifest.type, 'module');
assert.equal(manifest.main, './lib/index.js');
assert.equal(manifest.exports?.['.'], './lib/index.js');
assert.equal(manifest.dsh?.bundle?.patch, './cordis.patch.yml');
assert.ok(manifest.files.includes('lib'), 'files must include lib');
assert.ok(manifest.files.includes('vendor'), 'files must include vendored provenance');
assert.ok(manifest.files.includes('cordis.patch.yml'), 'files must include cordis.patch.yml');

// `engines.dsh` is the compatibility gate DSH applies at load time. The desktop
// runtime is on 0.3.0-rc.2 and the official IM bundle pins its peers exactly, so a
// lower range makes the whole stack go pending (MIGRATION.md §8 item 8).
assert.equal(manifest.engines?.node, '>=22.19');
assert.equal(manifest.engines?.dsh, '^0.3.0-rc.2');
assert.equal(manifest.peerDependencies?.['@deepseek-ai/cordis'], '~4.2.0');
assert.equal(manifest.dependencies, undefined, 'this package must stay dependency-free at runtime');

const buildScript = await readFile(resolve(root, 'scripts/build.mjs'), 'utf8');
assert.ok(buildScript.includes("'@deepseek-ai/cordis'"), 'the cordis peer must be external in build.mjs');

const patch = await readFile(resolve(root, 'cordis.patch.yml'), 'utf8');
assert.match(patch, /id:\s*ecpan-cloud\s*$/m);
assert.match(patch, /name:\s*['"]?@tigaly\/dsh-ecpan-cloud['"]?\s*$/m);
// The plugin inserts its own row and must not disable or patch the official
// im-connector row: it is a consumer of that row's `ctx.ecpanClient`. Comments are
// stripped first, because they are allowed to explain that decision.
const patchBody = patch.split(/\r?\n/u).filter((line) => !line.trimStart().startsWith('#')).join('\n');
assert.doesNotMatch(patchBody, /disabled:\s*true/);
assert.doesNotMatch(patchBody, /im-connector/u);

const lib = resolve(root, 'lib/index.js');
const bundle = await readFile(lib, 'utf8');
assert.ok(bundle.length > 0, 'empty bundle');
const roots = new Set([root, await realpath(root)]);
for (const sourceRoot of roots) {
  for (const separator of ['\\', '/']) {
    const absolute = sourceRoot.split(/[\\/]/).join(separator);
    assert.ok(!bundle.includes(absolute), `bundle contains a source absolute path: ${absolute}`);
  }
}
assert.ok(!bundle.includes('file:///'), 'bundle contains a file URL');
assert.ok(!/(?:\/\/|\/\*+|\*)\s*(?:TODO\b|PLACEHOLDER\b|Not implemented\b)/iu.test(bundle),
  'bundle contains an unfinished implementation comment');
for (const match of bundle.matchAll(/(?:from\s*|import\s*)["'](@deepseek-ai\/[^"']+)["']/gu)) {
  assert.equal(match[1], '@deepseek-ai/cordis', `bundle has a non-peer DeepSeek import: ${match[1]}`);
}

// The official connector remains the only EcpanChannel/message-binding owner.
for (const forbidden of ['addBinding(', 'new EcpanChannel', 'createEcpanChannel',
  'chrome-remote-interface']) {
  assert.ok(!bundle.includes(forbidden), `bundle must not contain ${forbidden}`);
}
for (const required of ['CdpTargetPool', 'portalCookieAccountResolver', '127.0.0.1:9222']) {
  assert.ok(bundle.includes(required), `vendored cloud transport is missing ${required}`);
}
assert.doesNotMatch(bundle, /(?:from\s*|import\s*)["']@ecpan\//u,
  'vendored @ecpan packages must be inlined, not left as runtime imports');

const exported = await import(pathToFileURL(lib).href);
assert.equal(exported.name, 'ecpan-cloud');
assert.deepEqual(exported.inject, ['ecpanClient']);
assert.equal(typeof exported.apply, 'function');
assert.equal(typeof exported.installEcpanCloud, 'function');
assert.equal(typeof exported.createEcpanCloudService, 'function');
assert.equal(typeof exported.createEcpanCloudTransportProvider, 'function');
assert.equal(typeof exported.EcpanCloudTransportProvider, 'function');
assert.equal(typeof exported.TRANSPORT_OPERATIONS['wps.readWord'], 'object');
assert.equal(exported.CONTRACT_VERSION, 1);
assert.ok(isAbsolute(lib) && !relative(root, lib).startsWith('..'));

process.stdout.write('manifest, patch, bundle hygiene and exports are valid\n');
