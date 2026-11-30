const { isIP, BlockList } = require('node:net');

// Reject special-use destinations, including documentation and benchmarking ranges.
const blocked = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]
]) blocked.addSubnet(address, prefix, 'ipv4');

for (const [address, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) {
  blocked.addSubnet(address, prefix, 'ipv6');
}

function publicAddress(address) {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  if (family !== 6) return false;
  // URL normalisation represents IPv4-mapped addresses as two hexadecimal words.
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(address);
  if (mapped) {
    const high = parseInt(mapped[1], 16), low = parseInt(mapped[2], 16);
    return publicAddress([high >> 8, high & 255, low >> 8, low & 255].join('.'));
  }
  // Restrict IPv6 to globally routed unicast and reject special-use ranges.
  const first = parseInt(address.split(':')[0] || '0', 16);
  return first >= 0x2000 && first <= 0x3fff && !blocked.check(address, 'ipv6');
}

function validateUpstreamUrl(input) {
  let url;
  try { url = new URL(input); } catch { throw new Error('Invalid upstream URL.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      (url.port && !['80', '443'].includes(url.port))) throw new Error('Unsupported upstream URL.');
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (!host || host === 'localhost' || /\.(?:localhost|local|internal)$/.test(host)) throw new Error('Private upstream host.');
  const ip = isIP(host);
  if (ip ? !publicAddress(host) : !host.includes('.') || !host.split('.').every(label =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) throw new Error('Invalid or private upstream host.');
  return url;
}

// Resolving is only the first step: callers must connect to a validated address,
// preserving the original hostname for TLS, and repeat validation on every redirect.
async function resolveUpstream(input, lookup) {
  const url = validateUpstreamUrl(input);
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }] : await lookup(hostname, { all: true });
  if (!Array.isArray(addresses) || !addresses.length || addresses.some(item => !publicAddress(item.address))) {
    throw new Error('Upstream host resolves to a private or invalid address.');
  }
  return { url, addresses };
}

module.exports = { validateUpstreamUrl, publicAddress, resolveUpstream };
