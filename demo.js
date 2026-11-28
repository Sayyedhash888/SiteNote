const { spawn } = require('node:child_process');

const port = Number(process.argv[2]);
if (!Number.isInteger(port) || port < 1 || port > 65535 || port === 3000) {
  console.error('Usage: node demo.js <local-preview-port> (the notebook uses port 3000)');
  process.exit(1);
}

async function main() {
  const origin = 'http://127.0.0.1:3000';
  const response = await fetch(`${origin}/api/sessions`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Client review', source: 'local', port })
  });
  if (!response.ok) throw new Error(`Could not create review (HTTP ${response.status})`);
  const session = await response.json();
  const script = `fetch('${origin}/bridge.js').then(r=>{if(!r.ok)throw Error('Bridge download failed');return r.text()}).then(eval)`;
  const bridge = spawn(process.execPath, ['-e', script, '--', String(port), session.owner, origin], { stdio: ['inherit', 'inherit', 'inherit', 'ipc'] });
  let stopped = false;
  let bridgeFailure;
  bridge.on('error', error => { bridgeFailure = error; stopped = true; });
  bridge.on('exit', (code, signal) => { stopped = true; if (code !== 0 && signal === null) { bridgeFailure = new Error(`Bridge exited (code ${code})`); process.exitCode = 1; } });
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { stopped = true; bridge.kill(); });
  while (!stopped) {
    const result = await fetch(`${origin}/api/session/${encodeURIComponent(session.owner)}`);
    if (!result.ok) { bridge.kill(); throw new Error(`Could not load review (HTTP ${result.status})`); }
    const state = await result.json();
    if (state.url) {
      console.log(`Developer link: ${origin}/owner/${session.owner}`);
      console.log(`Client link:    ${origin}/r/${session.guest}`);
      console.log('Keep this terminal open during the review.');
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  if (bridgeFailure) throw bridgeFailure;
}

main().catch(error => { console.error(`Demo failed: ${error.message}`); process.exitCode = 1; });
