function previewErrorPage(prefix, message) {
  const detail = message.slice(0, 500).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<!doctype html>
<html lang="en" data-preview-error>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Local site unavailable</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 20px;
    background: #f5f5f5; color: #191919; font: 14px/1.5 "Segoe UI", system-ui, sans-serif; }
  main { width: min(100%, 360px); background: #fff; border: 1px solid #dedede;
    border-radius: 12px; padding: clamp(16px, 6vw, 28px); overflow-wrap: anywhere; }
  h1 { margin: 0; font: 400 clamp(24px, 7vw, 32px)/1.1 Georgia, serif; letter-spacing: -.035em; }
  p { margin: 10px 0 18px; color: #5e5e5e; }
  a { display: inline-flex; min-height: 44px; align-items: center; padding: 0 14px;
    border: 1px solid #191919; border-radius: 7px; background: #191919; color: #fff;
    font-weight: 600; text-decoration: none; }
  a:hover { background: #363636; }
  :is(a, summary):focus-visible { outline: 2px solid currentColor; outline-offset: 3px; }
  a:focus-visible { outline-color: #191919; }
  details { margin-top: 16px; color: #5e5e5e; font-size: 13px; }
  summary { width: fit-content; cursor: pointer; }
  details p { margin: 8px 0 0; }
</style>
<main>
  <h1>Local site unavailable</h1>
  <p>Once the local site is running, retry this page.</p>
  <a href="">Retry preview</a>
  <details><summary>Connection details</summary><p>${detail}</p></details>
</main>
<script src="${prefix}/__sitenote/preview-hook.js"></script>
</html>`;
}

module.exports = { previewErrorPage };
