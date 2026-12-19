const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runInNewContext } = require('node:vm');
const { rewriteRouterReads } = require('../preview-router');

const prefix = '/preview/fixture';
function evaluate(source, path = prefix + '/work/a%20b?q=1#part') {
  const location = new URL(path, 'https://notes.example');
  return runInNewContext(rewriteRouterReads(source, prefix), { location, URL });
}

test('route reads handle aliases, fallback state, computed keys and destructuring assignments', () => {
  assert.equal(evaluate('const w = {location}; w.location.pathname'), '/work/a%20b');
  assert.equal(evaluate('const l = location; l["pathname"]'), '/work/a%20b');
  assert.equal(evaluate('let p; ({pathname:p} = null ?? location); p'), '/work/a%20b');
  assert.equal(evaluate('const {pathname,search,hash} = false || location; pathname+search+hash'),
    '/work/a%20b?q=1#part');
  assert.equal(evaluate('location.pathname', prefix), '/');
  assert.equal(evaluate('location.pathname', prefix + '/preview/fixture/x'), '/preview/fixture/x');
});

test('only the active browser location is projected and expressions run once', () => {
  assert.equal(evaluate('location.pathname', prefix + '-other/work'), prefix + '-other/work');
  assert.equal(evaluate('new URL(location.href).pathname'), prefix + '/work/a%20b');
  assert.equal(evaluate('const location = {pathname:"/saved"}; location.pathname'), '/saved');
  assert.equal(evaluate('let i=0; [location][i++].pathname + i'), '/work/a%20b1');
  assert.equal(evaluate('null?.location.pathname'), undefined);
  assert.equal(evaluate('location.pathname = "/changed"; location.href'), 'https://notes.example/changed?q=1#part');
  for (const source of ['"location.pathname"', '/* location.pathname */', 'location.pathname = "/"', 'invalid! pathname']) {
    assert.equal(rewriteRouterReads(source, prefix), source);
  }
});
