const { chromium } = require('playwright-core');
const sharp = require('sharp');

let active = false;
class ReplayBusyError extends Error {}

async function replaySnapshot(session, note, port) {
  const marks = [...(note.strokes || []), ...(note.textAnnotations || [])];
  const witness = marks.find(mark => mark.witness?.context)?.witness;
  if (!witness || !/^\/(?![\/\\])/.test(witness.page)) throw Error('This note has no replayable local anchor.');
  const { width, height } = witness.viewport;
  if (width * height > 12000000) throw Error('The saved viewport is too large to replay.');
  if (active) throw new ReplayBusyError('The screenshot browser is busy. Try again.');
  active = true;
  let browser, context;
  try {
    browser = await chromium.launch({
      executablePath: process.env.SITENOTE_CHROMIUM || undefined,
      channel: process.env.SITENOTE_CHROMIUM ? undefined : 'chrome',
      timeout: 8000,
      chromiumSandbox: true
    });
    context = await browser.newContext({ viewport: { width, height }, serviceWorkers: 'block', acceptDownloads: false });
    const base = new URL('http://127.0.0.1:' + port);
    const prefix = '/preview/' + (session.previewAccessId ?? session.previewId) + '/';
    const destination = new URL(prefix + witness.page.slice(1), base);
    const allowed = url => url.origin === base.origin && url.pathname.startsWith(prefix);
    if (!allowed(destination)) throw Error('The saved page is outside the preview.');
    let requests = 0;
    await context.route('**/*', async route => {
      if (++requests > 160 || !allowed(new URL(route.request().url())) || !['GET', 'HEAD'].includes(route.request().method())) {
        return route.abort();
      }
      try {
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 5000 });
        if (response.status() >= 300 && response.status() < 400) await route.abort();
        else await route.fulfill({ response });
        await response.dispose();
      } catch { await route.abort().catch(() => {}); }
    });
    await context.routeWebSocket('**/*', socket => socket.close());
    const page = await context.newPage();
    const response = await page.goto(destination.href, { waitUntil: 'domcontentloaded', timeout: 8000 });
    if (!response?.ok() || page.url() !== destination.href) throw Error('The saved page could not be reopened.');
    await page.waitForFunction(anchor => window.siteNoteLocateEvidence?.(anchor) === true, witness, { timeout: 4000 });
    await page.addStyleTag({ content: 'input, textarea, select, [contenteditable], [data-sitenote-private] { visibility: hidden !important; }' });
    const image = await page.screenshot({ timeout: 5000, scale: 'css', caret: 'hide' });
    if (page.url() !== destination.href || !await page.evaluate(anchor => window.siteNoteLocateEvidence?.(anchor) === true, witness)) {
      throw Error('The saved anchor changed during capture.');
    }
    for (const quality of [80, 60, 40, 25]) {
      const bytes = await sharp(image).resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }).webp({ quality }).toBuffer();
      if (bytes.length <= 768 * 1024) return { snapshot: bytes.toString('base64'), viewport: { width, height } };
    }
    throw Error('The after image exceeded the snapshot size limit.');
  } finally {
    try { await context?.close(); } finally {
      try { await browser?.close(); } finally { active = false; }
    }
  }
}

module.exports = { replaySnapshot, ReplayBusyError };
