const sampleStatus = document.getElementById('fallback');
const sampleRetry = document.getElementById('sample-retry');

sampleStatus.textContent = 'Opening sample review…';
sampleRetry.hidden = true;
sampleRetry.addEventListener('click', event => {
  event.preventDefault();
  // Reload the exact example in a new document, including any failed imports.
  location.reload();
});

import('./sample.mjs').catch(() => {
  sampleStatus.textContent = 'The sample review could not load.';
  sampleRetry.hidden = false;
});
