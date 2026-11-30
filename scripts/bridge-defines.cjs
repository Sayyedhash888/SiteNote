const { readdirSync, readFileSync } = require('node:fs');
const { dirname, join } = require('node:path');
const { gzipSync } = require('node:zlib');

function bridgeDefines() {
  const root = dirname(require.resolve('pdfjs-dist/package.json'));
  const files = ['LICENSE', 'build/pdf.min.mjs', 'build/pdf.worker.min.mjs'];
  for (const dir of ['cmaps', 'iccs', 'standard_fonts', 'wasm']) {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (entry.isFile() && !entry.name.startsWith('quickjs-eval.')) files.push(dir + '/' + entry.name);
    }
  }
  const assets = Object.fromEntries(files.map(name => [name, gzipSync(readFileSync(join(root, name))).toString('base64')]));
  return { __SITENOTE_PDF_ASSETS__: JSON.stringify(assets) };
}

module.exports = { bridgeDefines };
