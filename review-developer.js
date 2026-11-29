const { ReviewError, publicNote } = require('./review-model');
const { noteContext } = require('./review-export');
const { agentFixInput } = require('./review-input');

function developerReview(store, owner, bridgeOnline, broadcast) {
  const current = () => store.find(owner);
  return {
    review() {
      const session = current();
      return { projectName: session.name, notebookMode: session.mode ?? 'client', previewMode: session.local ? 'Local' : 'Live URL',
        bridgeStatus: session.local ? (bridgeOnline(session.previewId) ? 'connected' : 'offline') : 'not_applicable',
        notes: session.notes.map(noteContext) };
    },
    note(id) {
      const note = current().notes.find(item => item.id === id);
      if (!note) throw new ReviewError(404, 'This review item could not be found.');
      return noteContext(note);
    },
    fix(id, body) {
      const result = store.transition(current(), 'owner', id, agentFixInput(body), { agent: true });
      if (result.session) broadcast(result.session);
      return { note: publicNote(result.note), replayed: !!result.replayed };
    }
  };
}

function mcpCredential(authorization, token) {
  // An explicit header takes precedence even if it is malformed.
  return authorization == null ? token : /^Bearer ([\w-]+)$/i.exec(authorization)?.[1];
}

module.exports = { developerReview, mcpCredential };
