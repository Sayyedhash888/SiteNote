export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'className') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else node.setAttribute(k, v);
  }
  for (const c of children) node.append(c);
  return node;
}

// Printed motifs drawn from each sample's subject, rather than a repeated card grid.
const coverPatterns = {
  'meridian-studio': ['M14 79 38 25l31 62M35 88 63 16l23 59M16 86h69', 'M46 55h27'],
  'kestrel-cloud': ['M15 78V27m0 51h70M20 60l14-11 13 6 12-19 12 7 14-15', 'M20 69h66'],
  'vespera-docs': ['M43 25 25 47l18 22m15-44 18 22-18 22M52 20 45 78', 'M27 91h48'],
  'atelier-nord': ['M15 85h70V62H50V39H15zM50 39V16h35v46M27 50v34m38-56v32', 'M15 93h70'],
  'cairn-journal': ['M33 25c-8 2-13 9-13 18v9h15V39h-8c0-4 2-7 6-9m28-5c-8 2-13 9-13 18v9h15V39h-8c0-4 2-7 6-9M20 65h60M20 75h50', 'M20 85h31'],
  'solstice-pay': ['M14 32h72v45H14zM14 45h72m-60 19h22m10 0h13', 'M33 23h33'],
  'looma-archive': ['M15 89V51a35 35 0 0 1 70 0v38zM30 89V51a20 20 0 0 1 40 0v38', 'M14 96h72'],
  'monolith-type': ['M21 85V23l29 38 29-38v62M15 85h23m24 0h23', 'M19 92h62'],
  'tarmac-ci': ['M22 25v56m0-32h52m-52 24h52M73 43l6 6-6 6m0 12 6 6-6 6', 'M15 24h14v14H15z'],
  'oakhaven-law': ['M16 30h29v37H16zm39 0h29v37H55zM16 78h29m10 0h29M16 88h20m19 0h20', 'M16 19h68'],
};

function coverIllustration(data) {
  if (!Object.hasOwn(coverPatterns, data.id)) {
    return el('div', { className: 'cov-grid' }, [
      el('div', { className: 'cov-grid-cell' }),
      el('div', { className: 'cov-grid-cell is-accent' }),
      el('div', { className: 'cov-grid-cell' }),
      el('div', { className: 'cov-grid-cell' }),
      el('span', { className: 'cov-pin' }),
    ]);
  }
  const ns = 'http://www.w3.org/2000/svg';
  const art = document.createElementNS(ns, 'svg');
  art.setAttribute('viewBox', '0 0 100 108');
  art.setAttribute('class', 'cov-art');
  art.setAttribute('aria-hidden', 'true');
  for (const [index, d] of coverPatterns[data.id].entries()) {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    if (index) path.setAttribute('class', 'cov-art-accent');
    art.append(path);
  }
  return el('div', { className: 'cov-grid cov-grid-illustrated' }, [art]);
}

export function coverFace(data, i) {
  const frontFace = el('div', { className: 'front-face' }, [
    el('div', { className: 'cov-top' }, [
      el('span', { text: data.category }),
      el('span', { text: String(i + 1).padStart(2, '0') })
    ]),
    coverIllustration(data),
    el('div', {}, [
      el('h3', { className: 'cov-title', text: data.title }),
      el('div', { className: 'cov-foot' }, [
        el('span', { text: data.domain }),
        el('span', { text: data.notes + 'p' })
      ])
    ])
  ]);
  frontFace.style.setProperty('--cov-bg', data.covBg);
  frontFace.style.setProperty('--cov-ink', data.covInk);
  frontFace.style.setProperty('--cov-accent', data.covAccent);
  return frontFace;
}
