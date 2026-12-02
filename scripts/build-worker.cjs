const { build } = require('esbuild');
const { bridgeDefines } = require('./bridge-defines.cjs');

const jobs = [
  ['public/bridge.js', 'bridge', 'node', 'cjs'],
  ['sitenote-mcp.cjs', 'mcp-launcher', 'node', 'cjs'],
  ['public/dom-snapshot.js', 'dom-snapshot', 'browser', 'esm'],
  ['public/preview-hook.js', 'preview-hook', 'browser', 'iife'],
  ['public/sitenote-widget.js', 'widget', 'browser', 'iife']
];
Promise.all(jobs.map(([entry, name, platform, format]) => build({
  entryPoints: [entry], outfile: 'src/bundles/' + name + '.bundle.txt',
  bundle: true, platform, format, minify: true, target: platform === 'node' ? 'node22' : 'es2022',
  ...(name === 'bridge' ? { define: bridgeDefines() } : {})
}))).catch(() => { process.exitCode = 1; });
