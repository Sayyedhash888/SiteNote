// Explicit consent is limited to this review room and browser tab session.
function createCloudConsent(dialog, storage) {
  const choices = new Map();
  const storageKey = room => 'sitenote.cloud-consent.v1:' + room;
  let pending;

  function choice(room) {
    if (!room) return;
    if (choices.has(room)) return choices.get(room);
    try {
      const saved = storage.getItem(storageKey(room));
      if (saved === 'allow' || saved === 'local') return saved;
    } catch { /* The in-memory choice still covers this loaded room. */ }
  }

  function decide(result) {
    const request = pending;
    if (!request) return;
    pending = undefined;
    dialog.close();
    try {
      if (!request.valid() || result === 'cancel') throw Error('Cloud Render was not allowed. Retry capture or add a screenshot.');
      choices.set(request.room, result);
      try { storage.setItem(storageKey(request.room), result); } catch {}
      // Start local tab capture directly in the trusted button click when declined.
      request.resolve(result === 'allow' ? request.allowed() : request.declined?.());
    } catch (error) { request.reject(error); }
  }

  dialog.querySelector('[data-cloud-consent="allow"]').onclick = () => decide('allow');
  dialog.querySelector('[data-cloud-consent="local"]').onclick = () => decide('local');
  dialog.addEventListener('cancel', event => { event.preventDefault(); decide('cancel'); });
  dialog.addEventListener('close', () => { if (!dialog.open) decide('cancel'); });

  return {
    allowed: room => choice(room) === 'allow',
    declined: room => choice(room) === 'local',
    run(room, allowed, declined, { valid = () => true, reconsider = false } = {}) {
      if (!room || !valid()) return Promise.reject(Error('The review changed before Cloud Render started.'));
      const existing = choice(room);
      if (existing === 'allow') return allowed();
      if (existing === 'local' && !reconsider) return declined?.();
      if (pending) return Promise.reject(Error('Choose how to capture in the open Cloud Render prompt.'));
      return new Promise((resolve, reject) => {
        pending = { room, allowed, declined, valid, resolve, reject };
        try { dialog.showModal(); }
        catch (error) { pending = undefined; reject(error); }
      });
    }
  };
}
