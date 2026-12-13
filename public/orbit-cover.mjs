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

export function coverFace(data, i) {
  const frontFace = el('div', { className: 'front-face' }, [
    el('div', { className: 'cov-top' }, [
      el('span', { text: data.category }),
      el('span', { text: String(i + 1).padStart(2, '0') })
    ]),
    el('div', { className: 'cov-grid' }, [
      el('div', { className: 'cov-grid-cell' }),
      el('div', { className: 'cov-grid-cell is-accent' }),
      el('div', { className: 'cov-grid-cell' }),
      el('div', { className: 'cov-grid-cell' }),
      el('span', { className: 'cov-pin' })
    ]),
    el('div', {}, [
      el('h3', { className: 'cov-title', text: data.title }),
      el('div', { className: 'cov-foot' }, [
        el('span', { text: data.domain }),
        el('span', { text: data.notes + 'p' })
      ])
    ]),
    el('span', { className: 'cov-glare', 'aria-hidden': 'true' })
  ]);
  frontFace.style.setProperty('--cov-bg', data.covBg);
  frontFace.style.setProperty('--cov-ink', data.covInk);
  frontFace.style.setProperty('--cov-accent', data.covAccent);
  return frontFace;
}
