import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

function addSubnet(list, cidr) {
  const [ip, bits] = cidr.split('/');
  const family = isIP(ip);
  if (!family || !/^\d+$/.test(bits)) throw Error('Invalid network policy');
  list.addSubnet(ip, Number(bits), family === 6 ? 'ipv6' : 'ipv4');
}

export function networkPolicy({ resolve = lookup, docker = [] } = {}) {
  const blocked = new BlockList();
  const globalV6 = new BlockList();
  addSubnet(globalV6, '2000::/3');
  // Restrict IPv6 to global unicast, excluding special purpose allocations.
  for (const cidr of [
    '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
    '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16',
    '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3',
    '2001::/23', '2001:db8::/32', '2002::/16', '3fff::/20', ...docker
  ]) addSubnet(blocked, cidr);

  function publicAddress(ip) {
    const family = isIP(ip);
    if (!family || ip.includes('%')) return false;
    if (family === 6 && !globalV6.check(ip, 'ipv6')) return false;
    return !blocked.check(ip, family === 6 ? 'ipv6' : 'ipv4');
  }

  return async function destination(raw) {
    const url = new URL(raw);
    const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
        (!isIP(host) && (!host.includes('.') || /(^|\.)(localhost|local|internal|home\.arpa)$/i.test(host)))) {
      throw Error('Blocked destination');
    }
    const answers = isIP(host) ? [{ address: host }] : await resolve(host, { all: true, verbatim: true });
    if (!answers.length || !answers.every(answer => publicAddress(answer.address))) throw Error('Blocked network');
    // Only the independent egress proxy dials this numeric address.
    return { url, address: answers[0].address };
  };
}

export async function guardedPage(browser, options, destination, denied = () => {}) {
  const context = await browser.newContext({ ...options, serviceWorkers: 'block' });
  try {
    await context.routeWebSocket('**/*', socket => socket.close());
    // Covers popups and frames outside the primary CDP target.
    await context.route('**/*', async route => {
      try { await destination(route.request().url()); }
      catch {
        denied(route.request().resourceType());
        return route.abort('blockedbyclient');
      }
      return route.continue();
    });
    const page = await context.newPage();
    context.on('page', other => { if (other !== page) void other.close().catch(() => {}); });
    const cdp = await context.newCDPSession(page);
    let blockedDocument = false;
    // Check every hop, including redirected requests that Playwright's
    // initial route handler may not see. Deny when resolution fails.
    cdp.on('Fetch.requestPaused', async ({ requestId, request, resourceType }) => {
      try {
        await destination(request.url);
        await cdp.send('Fetch.continueRequest', { requestId });
      } catch {
        if (resourceType === 'Document') blockedDocument = true;
        denied(resourceType);
        await cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }).catch(() => {});
      }
    });
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
    return { context, page, async verify() {
      if (blockedDocument) throw Error('Blocked navigation');
      await destination(page.url());
    } };
  } catch (error) {
    await context.close();
    throw error;
  }
}
