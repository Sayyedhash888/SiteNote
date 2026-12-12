const { build } = require('esbuild');
const { randomUUID } = require('node:crypto');
const { mkdir, readFile, rename, rm, writeFile } = require('node:fs/promises');
const { setTimeout: delay } = require('node:timers/promises');
const { bridgeDefines } = require('./bridge-defines.cjs');

const jobs = [
  ['src/webp-encoder.js', 'webp-encoder', 'browser', 'esm', 'public/webp-encoder.bundle.js'],
  ['public/bridge.js', 'bridge', 'node', 'cjs'],
  ['src/clerk-browser.js', 'clerk', 'browser', 'esm', 'public/clerk.bundle.js'],
  ['sitenote-mcp.cjs', 'mcp-launcher', 'node', 'cjs'],
  ['public/dom-snapshot.js', 'dom-snapshot', 'browser', 'esm'],
  ['public/preview-hook.js', 'preview-hook', 'browser', 'iife'],
  ['public/sitenote-widget.js', 'widget', 'browser', 'iife']
];

async function sameBundle(path, contents) {
  try { return (await readFile(path)).equals(contents); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return false; }
}

async function buildBundles() {
  const dir = 'src/bundles';
  await mkdir(dir, { recursive: true });
  await Promise.all(jobs.map(async ([entry, name, platform, format, outfile = dir + '/' + name + '.bundle.txt']) => {
    const { outputFiles: [file] } = await build({
      entryPoints: [entry], outfile, write: false, loader: { '.wasm': 'binary' },
      bundle: true, platform, format, minify: true, target: platform === 'node' ? 'node22' : 'es2022',
      ...(name === 'bridge' ? { define: bridgeDefines() } : {})
    });
    if (await sameBundle(outfile, file.contents)) return;
    // Concurrent builds must never expose a partially written script to Wrangler.
    const temporary = outfile + '.' + randomUUID();
    try {
      await writeFile(temporary, file.contents);
      for (let attempt = 0; ; attempt++) {
        try { await rename(temporary, outfile); break; }
        catch (error) {
          if (!['EPERM', 'EBUSY'].includes(error.code) || attempt === 5) throw error;
          if (await sameBundle(outfile, file.contents)) break;
          await delay(80);
        }
      }
    } finally { await rm(temporary, { force: true }); }
  }));
}

buildBundles().catch(error => { console.error(error); process.exitCode = 1; });
