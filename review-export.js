const { ZipFile } = require('yazl');
const { publicNote } = require('./review-model');

function labelsOf(note) {
  return note.textAnnotations ?? (note.textPosition ? [{ text: note.text, position: note.textPosition }] : []);
}

function noteContext(note) {
  const { id, status, text, strokes, created, author, version, viewport, before, after, history, anchor,
    aiRequestedAt, priority, replies, pin, crop, canvasMarks } = publicNote(note);
  const labels = labelsOf(note);
  const anchors = [['stroke', strokes], ['label', labels]].flatMap(([kind, items]) =>
    items.flatMap(({ witness }, index) => witness ? [{ kind, index, ...witness }] : []));
  if (anchor) anchors.push({ kind: 'widget', ...anchor });
  if (pin?.dom?.dom_context) anchors.push({ kind: 'pin', ...pin.dom });
  return { id, status, text, strokes, labels, anchors, author, version, createdAt: created,
    ...(pin ? { pin } : {}), ...(crop ? { crop } : {}), ...(canvasMarks ? { canvasMarks } : {}),
    updatedAt: history.at(-1)?.at ?? created, viewport, before, after, history, aiRequestedAt,
    ...(priority !== undefined ? { priority } : {}), ...(replies.length ? { replies } : {}) };
}

function markdownText(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/[\\`*_{}\[\]()#!|~]/g, '\\$&');
}

function packetZip(session, version) {
  const zip = new ZipFile();
  zip.on('error', error => zip.outputStream.destroy(error));
  const previewMode = session.local ? 'Local' : 'Live URL';
  const notes = session.notes.map(noteContext);
  const markdown = [`# ${markdownText(session.name).replace(/\s+/g, ' ')}`, '', `Preview mode: ${previewMode}`, ''];
  if (!notes.length) markdown.push('No notes have been saved. Save a note with a snapshot to include feedback and images.', '');
  for (const note of notes) {
    markdown.push(`## ${note.status[0].toUpperCase() + note.status.slice(1)} · ${markdownText(note.id)}`, '',
      ...markdownText(note.text).split(/\r?\n/).map(line => '> ' + line), '');
    for (const label of note.labels) markdown.push(`- Label: ${markdownText(label.text).replace(/\s+/g, ' ')}`);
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
  zip.end();
  return zip.outputStream;
}

module.exports = { noteContext, packetZip };
