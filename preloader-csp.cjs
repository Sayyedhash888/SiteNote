const { createHash } = require('node:crypto');

function preloaderHashes(html) {
  const normalized = html.replace(/\r\n?/g, '\n');
  return Object.fromEntries([['script', 'js'], ['style', 'css']].map(([tag, suffix]) => {
    const match = new RegExp('<' + tag + ' id="sn-boot-' + suffix + '">([\\s\\S]*?)</' + tag + '>').exec(normalized);
    if (!match) throw Error('Missing inline SiteNote preloader ' + tag);
    return [tag, "'sha256-" + createHash('sha256').update(match[1]).digest('base64') + "'"];
  }));
}

function preloaderCsp(policy, hashes) {
  const directives = policy.split(/;\s*/);
  for (const name of ['script', 'style']) {
    const directive = name + '-src';
    const index = directives.findIndex(value => value.startsWith(directive + ' '));
    if (index === -1) directives.push(directive + " 'self' " + hashes[name]);
    else if (!directives[index].includes("'unsafe-inline'")) directives[index] += ' ' + hashes[name];
  }
  return directives.join('; ');
}

module.exports = { preloaderHashes, preloaderCsp };
