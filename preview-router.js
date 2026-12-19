const acorn = require('acorn');
const walk = require('acorn-walk');

// Location.pathname is unforgeable in browsers. Project route reads in relayed
// scripts without changing the frame URL, resource resolution or history writes.
// Check object identity at runtime so aliases and fallback expressions work
// while ordinary URLs and application state keep their original values.
function projectRoute(value, prefix) {
  if (!value || value !== globalThis.location) return value;
  const path = value.pathname;
  if (path !== prefix && !path.startsWith(prefix + '/')) return value;
  const url = new globalThis.URL(value.href);
  url.pathname = path.slice(prefix.length) || '/';
  return url;
}

function isPathname(node) {
  const key = node.key || node.property;
  return key?.value === 'pathname' || (!node.computed && key?.name === 'pathname');
}

function rewriteRouterReads(source, prefix) {
  if (!source.includes('pathname')) return source;
  const edits = [];
  // Keep the transform self-contained for existing hosted preview hooks.
  const open = '(' + projectRoute.toString().replace(/\s+/g, ' ') + ')((';
  const close = '),' + JSON.stringify(prefix) + ')';
  function wrap(node) {
    if (!node || node.type === 'Super') return;
    edits.push([node.start, open], [node.end, close]);
  }
  function destructure(pattern, value) {
    if (pattern.type === 'ObjectPattern' && pattern.properties.some(isPathname)) wrap(value);
  }
  try {
    const ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module', allowReturnOutsideFunction: true });
    walk.ancestor(ast, {
      MemberExpression(node, ancestors) {
        if (!isPathname(node)) return;
        const parent = ancestors.at(-2);
        // Wrapping the middle of a chain would end its short circuit.
        if (ancestors.some(a => a.type === 'ChainExpression') &&
            ['MemberExpression', 'CallExpression'].includes(node.object.type)) return;
        if ((parent.type === 'AssignmentExpression' && parent.left === node) ||
            parent.type === 'UpdateExpression' || parent.operator === 'delete') return;
        wrap(node.object);
      },
      VariableDeclarator({ id, init }) { destructure(id, init); },
      AssignmentExpression({ left, right }) { destructure(left, right); }
    });
  } catch {
    // Leave unsupported syntax to the browser.
    return source;
  }
  if (!edits.length) return source;
  let result = '', offset = 0;
  for (const [position, insert] of edits.sort((a, b) => a[0] - b[0])) {
    result += source.slice(offset, position) + insert;
    offset = position;
  }
  return result + source.slice(offset);
}

module.exports = { rewriteRouterReads };
