const assert = require('node:assert/strict');
const { test } = require('node:test');
const { publicUrl } = require('../review-input.js');

test('the Worker scope helper accepts only complete room capabilities', async () => {
  const { roomIdFromToken } = await import('../src/room-capability.mjs');
  const id = 'a'.repeat(32);
  const key = id + 'X'.repeat(24);
  assert.equal(roomIdFromToken(key), id);
  for (const value of [undefined, null, id, key + '/', key.toUpperCase(), key + '\n', { key }]) {
    assert.equal(roomIdFromToken(value), null);
  }
});

test('browser mutation origin checks require the exact scheme, host and port', async () => {
  const { sameOriginOrAbsent } = await import('../src/room-capability.mjs');
  const app = 'https://sitenote.example.org/api/session';
  assert.equal(sameOriginOrAbsent(new Request(app)), true);
  assert.equal(sameOriginOrAbsent(new Request(app, { headers: { Origin: 'https://sitenote.example.org' } })), true);
  for (const Origin of ['http://sitenote.example.org', 'https://sitenote.example.org:8443', 'null', '',
    'https://sitenote.example.org/path', 'https://other.example.org']) {
    assert.equal(sameOriginOrAbsent(new Request(app, { headers: { Origin } })), false);
  }
});

test('public review destinations reject nonpublic address families and credentials', () => {
  for (const url of ['http://example.org/', 'https://localhost/', 'https://127.0.0.1/',
    'https://10.0.0.1/', 'https://[::1]/', 'https://[::ffff:127.0.0.1]/',
    'https://[2::1]/', 'https://[300::1]/', 'https://192.88.99.1/', 'https://home.arpa/',
    'https://[fc00::1]/', 'https://[2001:db8::1]/', 'https://[2002::1]/', 'https://[3fff::1]/',
    'https://user:password@example.org/', 'https://sitenote.example.org/', 'https://sitenote.example.org./']) {
    assert.throws(() => publicUrl(url, 'sitenote.example.org'), { status: 400 });
  }
  assert.equal(publicUrl('https://example.org/review', 'sitenote.example.org'), 'https://example.org/review');
  assert.equal(publicUrl('https://[2606:4700::1]/', 'sitenote.example.org'), 'https://[2606:4700::1]/');
});
