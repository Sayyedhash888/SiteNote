import { DEMO_BOOKS, workspaceDemo } from '../demo-books.mjs';
import { coverFace } from '../orbit-cover.mjs';

const book = workspaceDemo(new URL(location.href));
if (book) {
  const byId = id => document.getElementById(id);
  const fixture = byId(book.id);
  document.title = book.title + ' · Sample review · SiteNote';
  byId('cover').append(coverFace(book, DEMO_BOOKS.indexOf(book)));
  for (const [id, value] of Object.entries({
    title: book.title, mode: book.modeLabel, domain: book.domain, 'page-brand': book.title,
    'note-title': book.pinTitle, 'note-body': book.pinBody
  })) byId(id).textContent = value;
  byId('scene').append(fixture.content.cloneNode(true));
  const plate = byId('example');
  plate.dataset.book = book.id;
  byId('compare').addEventListener('click', () => {
    const changed = plate.classList.toggle('suggested');
    byId('compare').textContent = changed ? 'Show original' : 'Show suggested change';
    byId('version').textContent = changed ? 'Suggested' : 'Original';
    byId('change-status').textContent = changed ? fixture.dataset.change : 'Showing the original example.';
  });
  byId('sample').hidden = false;
  byId('fallback').hidden = true;
} else {
  document.getElementById('fallback').textContent = 'Choose a demo book on SiteNote Home to open a sample review.';
}
