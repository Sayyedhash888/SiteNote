const { createHash } = require('node:crypto');
const { Readable } = require('node:stream');
const sharp = require('sharp');
const { ZipFile } = require('yazl');
const { publicNote } = require('./review-store');

function labelsOf(note) {
  return note.textAnnotations ?? (note.textPosition ? [{ text: note.text, position: note.textPosition }] : []);
}

function noteContext(note) {
  const { id, status, text, strokes, created, author, version, viewport, before, after, history, anchor, aiRequestedAt } = publicNote(note);
  const labels = labelsOf(note);
  const anchors = [['stroke', strokes], ['label', labels]].flatMap(([kind, items]) =>
    items.flatMap(({ witness }, index) => witness ? [{ kind, index, ...witness }] : []));
  if (anchor) anchors.push({ kind: 'widget', ...anchor });
  return { id, status, text, labels, anchors, author, version, createdAt: created,
    updatedAt: history.at(-1)?.at ?? created, viewport, before, after, history, aiRequestedAt };
}

function svgText(text) {
  return text.replace(/[^\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu, ' ')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function exportSnapshot(bytes, note, kind) {
  const labels = kind === 'before' ? labelsOf(note) : [];
  if (kind !== 'before' || (!note.strokes.length && !labels.length)) return bytes;
  const { width, height } = note.before;
  const strokes = note.strokes.filter(stroke => stroke.points.length).map(({ points, size }) => {
    const coordinates = points.map(([x, y]) => `${x * width / 100},${y * height / 100}`);
    if (coordinates.length === 1) coordinates.push(`${points[0][0] * width / 100 + .01},${points[0][1] * height / 100}`);
    const weight = Math.max(1.5, size * Math.min(width, height) / 100);
    return `<polyline points="${coordinates.join(' ')}" stroke="white" stroke-width="${weight + 2}"/>` +
      `<polyline points="${coordinates.join(' ')}" stroke="#151515" stroke-width="${weight}"/>`;
  });
  const font = Math.max(9, Math.min(22, width / 35));
  const lineHeight = font * 1.25;
  const columns = Math.max(8, Math.min(32, Math.floor(width * .7 / font)));
  const text = labels.map(({ text, position }) => {
    const lines = text.split(/\r?\n/).flatMap(line => line.match(new RegExp(`.{1,${columns}}(?:\\s|$)|.{1,${columns}}`, 'gu')) ?? [''])
      .slice(0, Math.max(1, Math.floor(height / lineHeight)));
    const x = Math.max(1, (width - font * Math.max(...lines.map(line => Array.from(line).length))) * position[0] / 100);
    const y = Math.max(font, (height - lineHeight * lines.length) * position[1] / 100 + font);
    return lines.map((line, index) => `<text x="${x}" y="${y + index * lineHeight}">${svgText(line)}</text>`).join('');
  });
  const overlay = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
    `<g fill="none" stroke-linecap="round" stroke-linejoin="round">${strokes.join('')}</g>` +
    `<g font-family="sans-serif" font-weight="bold" font-size="${font}" paint-order="stroke" stroke="white" stroke-width="2" fill="#151515">${text.join('')}</g></svg>`;
  return sharp(bytes, { limitInputPixels: 1600 * 1600 }).composite([{ input: Buffer.from(overlay) }]).webp({ quality: 88 }).toBuffer();
}

function markdownText(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/[\\`*_{}\[\]()#!|~]/g, '\\$&');
}

function packetZip(session, version, snapshotBytes, signal) {
  const zip = new ZipFile();
  zip.on('error', error => zip.outputStream.destroy(error));
  const previewMode = session.local ? 'Local' : 'Live URL';
  const notes = session.notes.map(note => {
    const context = noteContext(note);
    const fileId = /^[\w-]{1,80}$/.test(note.id) ? note.id : createHash('sha256').update(String(note.id)).digest('hex');
    for (const kind of ['before', 'after']) {
      if (!context[kind]) continue;
      const file = `snapshots/note-${fileId}-${kind}.webp`;
      context[kind] = { ...context[kind], file };
    }
    return context;
  });
  const markdown = [`# ${markdownText(session.name).replace(/\s+/g, ' ')}`, '', `Preview mode: ${previewMode}`, ''];
  if (!notes.length) markdown.push('No notes have been saved. Save a note with a snapshot to include feedback and images.', '');
  for (const note of notes) {
    markdown.push(`## ${note.status[0].toUpperCase() + note.status.slice(1)} · ${markdownText(note.id)}`, '',
      ...markdownText(note.text).split(/\r?\n/).map(line => '> ' + line), '');
    for (const label of note.labels) markdown.push(`- Label: ${markdownText(label.text).replace(/\s+/g, ' ')}`);
    for (const kind of ['before', 'after']) {
      if (note[kind]) markdown.push(`- [${kind === 'before' ? 'Before' : 'After'} snapshot](${note[kind].file})`);
    }
    if (note.createdAt) markdown.push(`- Created: ${note.createdAt}`);
    for (const event of note.history) {
      const detail = event.summary || event.feedback;
      markdown.push(`- ${event.at} · ${event.reviewerName ? markdownText(event.reviewerName) : event.by} · ${event.evidence ? 'attached evidence' : `${event.from} → ${event.to}`}` +
        (detail ? ` · ${markdownText(detail).replace(/\s+/g, ' ')}` : ''));
    }
    markdown.push('');
  }
  zip.addBuffer(Buffer.from(JSON.stringify({ projectName: session.name, previewMode, version: version ?? null, notes }, null, 2) + '\n'), 'packet.json');
  zip.addBuffer(Buffer.from(markdown.join('\n')), 'NOTES.md');
  zip.addEmptyDirectory('snapshots/');
  for (const [index, note] of notes.entries()) {
    for (const kind of ['before', 'after']) {
      if (!note[kind]) continue;
      zip.addReadStreamLazy(note[kind].file, { compress: false }, callback => {
        if (signal.aborted) return callback(signal.reason);
        const image = snapshotBytes(session, note[kind].id);
        if (!image) return callback(Error('A saved snapshot is missing.'));
        exportSnapshot(image, session.notes[index], kind).then(bytes => {
          if (signal.aborted) callback(signal.reason);
          else callback(null, Readable.from([bytes]));
        }, callback);
      });
    }
  }
  zip.end();
  return zip.outputStream;
}

module.exports = { noteContext, exportSnapshot, packetZip };
