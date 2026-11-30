function createClientBatcher({ now = () => performance.now(), schedule = setTimeout, cancel = clearTimeout, grace = 0, flush, status }) {
  let draft, deadline, inputActive, timer, deferred, resumeAt;

  function reset() {
    cancel(timer);
    draft = deadline = timer = deferred = resumeAt = undefined;
    status(null);
  }

  function flushNow(immediate = true) {
    if (!draft) return;
    const batch = draft;
    reset();
    flush(batch, immediate);
  }

  function tick() {
    cancel(timer);
    timer = undefined;
    if (!draft) return;
    const remaining = deadline - now();
    if (remaining <= 0) {
      if (inputActive) {
        deferred = true;
        resumeAt = undefined;
      } else {
        resumeAt ??= now() + (deferred ? grace : 0);
        if (now() >= resumeAt) return flushNow(false);
        timer = schedule(tick, resumeAt - now());
      }
    }
    status(Math.max(0, Math.ceil(remaining / 1000)));
    if (remaining > 0) timer = schedule(tick, Math.min(1000, remaining));
  }

  return {
    update(value, busy = false) {
      inputActive = busy;
      if (!value) return reset();
      draft = value;
      deadline ??= now() + 20000;
      if (timer === undefined || now() >= deadline) tick();
    },
    undo: reset,
    flushNow
  };
}

if (typeof module !== 'undefined') module.exports = { createClientBatcher };
