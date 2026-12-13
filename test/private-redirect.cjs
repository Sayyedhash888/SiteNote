const { chromium } = require(process.argv[2] || 'playwright');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');

async function run() {
  const { networkPolicy, guardedPage } = await import('../services/sitenote-browser/network-policy.mjs');
  const seen = [], denied = [];
  const proxy = http.createServer((req, res) => {
    const target = new URL(req.url);
    seen.push(target.hostname);
    if (target.pathname === '/redirect') {
      res.writeHead(302, { Location: 'http://10.20.30.40/denied' });
      return res.end();
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<h1>Allowed</h1><img src="http://192.168.1.2/denied"><img src="/redirect">');
  });
  proxy.on('connect', (_, socket) => socket.destroy());
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  let browser;
  try {
    browser = await chromium.launch();
    // Scope the non-forwarding proxy to the guarded page, excluding Chrome's own startup traffic.
    const proxyOptions = { server: 'http://127.0.0.1:' + proxy.address().port };
    const policy = networkPolicy({ resolve: async host => {
      assert.equal(host, 'fixture.test');
      return [{ address: '93.184.216.34' }];
    } });
    const { page, verify } = await guardedPage(browser, { proxy: proxyOptions }, policy, type => denied.push(type.toLowerCase()));
    page.setDefaultTimeout(9000);
    await page.goto('http://fixture.test/');
    await verify();
    assert.equal(await page.locator('h1').innerText(), 'Allowed');
    assert.ok(denied.filter(type => type === 'image').length >= 2, JSON.stringify(denied));
    await assert.rejects(page.goto('http://fixture.test/redirect'), /ERR_BLOCKED_BY_CLIENT/);
    await assert.rejects(verify(), /Blocked/);
    assert.ok(denied.includes('document'));
    assert.ok(seen.includes('fixture.test'));
    assert.ok(seen.every(host => host === 'fixture.test'), JSON.stringify(seen));
  } finally {
    if (browser) await browser.close();
    proxy.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
