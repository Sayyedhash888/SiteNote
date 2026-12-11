'use strict';
const $ = id => document.getElementById(id);
const c = $('preview'), ctx = c.getContext('2d'), history = new Map();
let frame, base, marks = [], active, busy = false, fixed = false;
const ready = () => {
  for (const id of ['up', 'down']) $(id).disabled = busy || !frame;
  $('before').disabled = busy || !frame || (!marks.length && !history.has('before')) || fixed;
  $('fix').disabled = busy || !history.has('before') || fixed;
  $('after').disabled = busy || !fixed || !frame;
};
function draw() {
  if (!base) return;
  ctx.drawImage(base, 0, 0);
  ctx.strokeStyle = '#111'; ctx.lineWidth = 3; ctx.lineCap = 'round';
  for (const line of marks) {
    ctx.beginPath();
    if (line.length === 1) ctx.arc(line[0].x*c.width, line[0].y*c.height, 4, 0, 2*Math.PI);
    else line.forEach((p,i) => i ? ctx.lineTo(p.x*c.width,p.y*c.height) : ctx.moveTo(p.x*c.width,p.y*c.height));
    ctx.stroke();
  }
}
function point(e) {
  const b = c.getBoundingClientRect();
  const unit = x => Math.max(0, Math.min(1, x));
  return {x:unit((e.clientX-b.left)/b.width), y:unit((e.clientY-b.top)/b.height)};
}
c.addEventListener('pointerdown', e => {
  if (!frame || busy || fixed || active) return;
  active = {id:e.pointerId, line:[point(e)]};
  marks.push(active.line); c.setPointerCapture(e.pointerId); draw(); ready();
});
c.addEventListener('pointermove', e => {
  if (active?.id !== e.pointerId) return;
  active.line.push(point(e)); draw();
});
for (const event of ['pointerup','pointercancel','lostpointercapture']) c.addEventListener(event, e => {
  if (active?.id === e.pointerId) active = undefined;
});
c.addEventListener('keydown', e => {
  if (e.key !== 'Enter' || !frame || busy || fixed) return;
  e.preventDefault(); marks.push([{x:.5,y:.5}]); draw(); ready();
});
async function navigate(action) {
  if (busy) return;
  active = undefined; busy = true; ready();
  try {
    const response = await fetch('/frame', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action})});
    if (!response.ok) throw new Error('Preview could not update. Try again.');
    const next = await response.json(), image = new Image();
    image.src = next.png; await image.decode();
    frame = next; base = image; marks = []; fixed ||= action === 'fix';
    draw(); $('status').textContent = 'Preview at scroll ' + frame.scroll + ' px';
  } catch(error) { $('status').textContent = error.message; }
  finally { busy = false; ready(); }
}
function capture(kind) {
  if (!frame || busy) return;
  const url = c.toDataURL('image/webp', .9);
  if (!url.startsWith('data:image/webp;')) { $('status').textContent = 'WebP capture unavailable.'; return; }
  const figure = document.createElement('figure');
  figure.dataset.frame = frame.id; figure.dataset.scroll = frame.scroll;
  figure.dataset.kind = kind;
  const caption = document.createElement('figcaption');
  caption.textContent = kind + ' • scroll ' + frame.scroll + ' px';
  const img = document.createElement('img'); img.src = url; img.alt = kind + ' review evidence';
  figure.append(caption,img);
  if (history.has(kind)) history.get(kind).replaceWith(figure);
  else $('evidence').append(figure);
  history.set(kind,figure); $('status').textContent = kind + ' snapshot captured.'; ready();
}
for (const id of ['up','down','fix']) $(id).onclick = () => navigate(id);
for (const id of ['before','after']) $(id).onclick = () => capture(id);
navigate('open');
