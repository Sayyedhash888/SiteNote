const fixReviewDialog = $('fix-review-dialog');
const fixReviewOpener = $('open-fix-review');
const fixReviewTitle = $('fix-review-title');
const fixReviewComparison = $('fix-review-comparison');
const fixReviewResults = $('fix-review-results');
const fixReviewApprove = $('fix-review-approve');
const fixReviewReopen = $('fix-review-reopen');
const fixDecisionLabels = { approved: 'Approved', open: 'Reopened', changed: 'Updated elsewhere' };
let openFixReviewFromLink = new URLSearchParams(location.search).get('review') === 'fixes';
let fixBatch = [], renderedFix;

function readyFixes() {
  return state.notes.filter(note => note.status === 'fixed' && note.after?.bytes > 0);
}

function fixReviewKey() { return 'sitenote.fix-review.' + state.draftId; }

function storeFixBatch() {
  try { sessionStorage.setItem(fixReviewKey(), JSON.stringify(fixBatch)); } catch {}
}

function setFixReviewLocation(open) {
  const url = new URL(location.href);
  if (open) url.searchParams.set('review', 'fixes');
  else if (url.searchParams.get('review') === 'fixes') url.searchParams.delete('review');
  if (url.href !== location.href) history.replaceState(history.state, '', url);
}

function openFixReview(ready = readyFixes()) {
  if (fixReviewDialog.open) return;
  let saved;
  try { saved = JSON.parse(sessionStorage.getItem(fixReviewKey())); } catch {}
  const resumable = Array.isArray(saved) && saved.every(entry => typeof entry?.id === 'string' &&
    typeof entry.text === 'string' && (!entry.decision || Object.hasOwn(fixDecisionLabels, entry.decision)));
  fixBatch = resumable && (saved.some(entry => !entry.decision) || !ready.length) ? saved :
    ready.map(({ id, text }) => ({ id, text }));
  storeFixBatch();
  renderedFix = undefined;
  setFixReviewLocation(true);
  fixReviewDialog.showModal();
  renderFixReview(ready);
}

function renderFixReview(ready) {
  let current, entry, changed = false;
  for (const item of fixBatch) {
    if (item.decision) continue;
    current = ready.find(note => note.id === item.id);
    if (current) { entry = item; break; }
    item.decision = 'changed';
    changed = true;
  }
  if (changed) storeFixBatch();

  const view = current ? `${current.id}:${current.version}` : 'summary';
  if (renderedFix === view) return;
  renderedFix = view;
  const description = $('fix-review-note');
  description.hidden = fixReviewComparison.hidden = fixReviewApprove.hidden = fixReviewReopen.hidden = !current;
  $('fix-review-back').hidden = !!current;
  fixReviewResults.hidden = !!current || !fixBatch.length;
  fixReviewComparison.replaceChildren();
  fixReviewResults.replaceChildren();

  if (current) {
    $('fix-review-progress').textContent = `Fix ${fixBatch.indexOf(entry) + 1} of ${fixBatch.length}`;
    fixReviewTitle.textContent = 'Review fixes';
    description.textContent = current.text;
    comparison(fixReviewComparison, current);
    const onDecision = decision => {
      entry.decision = decision;
      storeFixBatch();
    };
    fixReviewApprove.onclick = () => openAction('approved', current, fixReviewApprove, { onDecision });
    fixReviewReopen.onclick = () => openAction('open', current, fixReviewReopen, { onDecision });
  } else {
    fixReviewTitle.textContent = fixBatch.length ? 'Review complete' : 'No fixes ready to review';
    $('fix-review-progress').textContent = fixBatch.length ? Object.entries(fixDecisionLabels).flatMap(([decision, label]) => {
      const count = fixBatch.filter(item => item.decision === decision).length;
      return count || decision !== 'changed' ? [`${count} ${label.toLowerCase()}`] : [];
    }).join(' · ') : '';
    for (const item of fixBatch) {
      const row = node('li');
      row.append(node('strong', '', fixDecisionLabels[item.decision]), node('span', '', item.text));
      fixReviewResults.append(row);
    }
  }
  fixReviewDialog.scrollTop = 0;
  fixReviewTitle.focus({ preventScroll: true });
}

function syncFixReview() {
  if (state?.role !== 'guest' || terminated) return;
  const ready = readyFixes();
  fixReviewOpener.hidden = !ready.length;
  changeText(fixReviewOpener, 'Review fixes (' + ready.length + ')');
  if (openFixReviewFromLink) {
    openFixReviewFromLink = false;
    openFixReview(ready);
  } else if (fixReviewDialog.open && !$('action-dialog').open) renderFixReview(ready);
}

fixReviewOpener.onclick = () => openFixReview();
fixReviewDialog.addEventListener('close', () => {
  if (fixReviewDialog.open || terminated) return;
  setFixReviewLocation(false);
  fixReviewComparison.replaceChildren();
  if (!fixBatch.some(item => !item.decision)) {
    try { sessionStorage.removeItem(fixReviewKey()); } catch {}
  }
  const focus = $('review-panel').hidden ? $('client-notes') : fixReviewOpener.hidden ? $('close-notes') : fixReviewOpener;
  focus.focus({ preventScroll: true });
});
