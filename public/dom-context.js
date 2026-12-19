export function captureDomContext(target) {
  const rect = target.getBoundingClientRect();
  const round = value => Math.round(value * 100) / 100;
  const selector = [];
  for (let node = target; node; node = node.parentElement) {
    let part = node.localName;
    if (node.id && document.querySelectorAll('#' + CSS.escape(node.id)).length === 1) {
      selector.unshift('#' + CSS.escape(node.id));
      break;
    }
    if (node.parentElement) {
      const siblings = Array.from(node.parentElement.children).filter(child => child.localName === node.localName);
      if (siblings.length > 1) part += ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')';
    }
    selector.unshift(part);
  }
  const attributes = {};
  for (const attr of target.attributes) {
    if (/^(id|class|href|src|aria-label|data-[\w-]+)$/.test(attr.name)) {
      if (attr.name === 'href' || attr.name === 'src') {
        // A relayed link may carry the preview capability or a signed query.
        const path = attr.value.split(/[?#]/, 1)[0].replace(/^(?:https?:\/\/[^/]+)?\/(?:preview|bridge)\/[\w-]+(?=\/|$)/, '');
        if (path.startsWith('/') && !path.startsWith('//')) attributes[attr.name] = path.slice(0, 256);
      } else attributes[attr.name] = attr.name === 'class' ? Array.from(target.classList).slice(0, 32).map(name => name.slice(0, 128)) : attr.value.slice(0, 256);
    }
    if (Object.keys(attributes).length >= 32) break;
  }
  const styles = getComputedStyle(target);
  const computed_styles = {};
  for (const name of ['display', 'position', 'width', 'height', 'margin', 'padding', 'fontSize', 'fontWeight', 'lineHeight', 'color', 'backgroundColor', 'flexDirection', 'gap', 'zIndex', 'overflow']) {
    computed_styles[name] = styles[name].slice(0, 128);
  }
  const wrapper = target.parentElement?.cloneNode(false) || document.createElement('div');
  wrapper.append(target.cloneNode(true));
  for (const element of [wrapper, ...wrapper.querySelectorAll('*')]) {
    if (element.matches('script, style, iframe, object, embed, input, textarea, select')) { element.remove(); continue; }
    for (const attr of Array.from(element.attributes)) {
      if (!/^(id|class|aria-label|data-[\w-]+)$/.test(attr.name)) element.removeAttribute(attr.name);
    }
  }
  const dom_context = {
    selector: selector.join(' > '), tag: target.localName.toLowerCase(),
    text: (target.innerText || '').trim().slice(0, 200), attributes,
    bounding_box: { x: round(rect.x), y: round(rect.y), width: round(rect.width), height: round(rect.height) },
    viewport: { width: innerWidth, height: innerHeight }, computed_styles,
    outer_html_snippet: wrapper.outerHTML.slice(0, 500)
  };
  return dom_context.selector.length <= 2048 ? dom_context : undefined;
}
