import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outfile = resolve(root, 'lib/index.js');
await mkdir(dirname(outfile), { recursive: true });

// The protocol package stays external on purpose: the Remote half is loaded with
// a *runtime* dynamic import, so a DSH without that peer degrades to a plain
// service instead of failing the whole plugin at load time.
export const HOST_EXTERNALS = [
  '@deepseek-ai/cordis',
  '@deepseek-ai/cordis-plugin-im-core',
  '@deepseek-ai/dsh-typert-protocol',
];

await build({
  entryPoints: [resolve(root, 'src/index.mjs')],
  outfile,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  sourcemap: false,
  sourcesContent: false,
  legalComments: 'none',
  logLevel: 'info',
  external: HOST_EXTERNALS,
});
