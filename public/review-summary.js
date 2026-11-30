function formatReviewUpdate(state, origin) {
  const ready = state.notes.filter(note => note.status === 'fixed');
  const open = state.notes.filter(note => note.status === 'open').length;
  return ['SiteNote Review Update: ' + ready.length + ' ready for your check, ' + open + ' open',
    ...ready.map(note => '- ' + note.text), origin + '/r/' + state.guest].join('\n');
}
if (typeof module !== 'undefined') module.exports = { formatReviewUpdate };
