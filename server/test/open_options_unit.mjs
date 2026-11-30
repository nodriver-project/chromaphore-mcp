// Unit tests for browser_open's extensions and software_playready_sites validation.
// Usage: node test/open_options_unit.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chromaphore-open-opts-'));
try {
  await build({
    entryPoints: [path.resolve(here, '../src/browser.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outdir: path.join(tmp, 'out'),
    logLevel: 'silent',
  });
  const { resolveExtensions, resolvePlayreadySites, ToolError } = await import(
    pathToFileURL(path.join(tmp, 'out', 'browser.js')).href
  );

  // Valid extension folder
  const extA = path.join(tmp, 'ext-a');
  fs.mkdirSync(extA);
  fs.writeFileSync(path.join(extA, 'manifest.json'), '{"manifest_version":3,"name":"A","version":"1.0"}');

  assert.deepEqual(resolveExtensions(undefined), []);
  assert.deepEqual(resolveExtensions([]), []);
  assert.deepEqual(resolveExtensions([extA]), [path.resolve(extA)]);

  // Missing folder
  assert.throws(() => resolveExtensions([path.join(tmp, 'missing')]), ToolError);

  // File instead of folder
  const plainFile = path.join(tmp, 'file.txt');
  fs.writeFileSync(plainFile, 'x');
  assert.throws(() => resolveExtensions([plainFile]), ToolError);

  // Folder without manifest.json
  const noManifest = path.join(tmp, 'no-manifest');
  fs.mkdirSync(noManifest);
  assert.throws(() => resolveExtensions([noManifest]), ToolError);

  // Folder with comma in path
  const withComma = path.join(tmp, 'bad,ext');
  fs.mkdirSync(withComma);
  fs.writeFileSync(path.join(withComma, 'manifest.json'), '{}');
  assert.throws(() => resolveExtensions([withComma]), ToolError);

  // software_playready_sites
  assert.deepEqual(resolvePlayreadySites(undefined), []);
  assert.deepEqual(resolvePlayreadySites(['PeacockTV.com', '  ', '*']), ['peacocktv.com', '*']);
  assert.throws(() => resolvePlayreadySites(['bad host']), ToolError);
  assert.throws(() => resolvePlayreadySites(['a,b']), ToolError);

  console.log('open_options_unit: passed');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
