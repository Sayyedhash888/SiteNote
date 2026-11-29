// The destination is set by the operator, never by notebook or preview requests.
async function notifyOpenCode(owner, noteId) {
  if (!process.env.SITENOTE_OPENCODE_OWNER || owner !== process.env.SITENOTE_OPENCODE_OWNER) return 'queued';
  const port = Number(process.env.SITENOTE_OPENCODE_PORT);
  const session = process.env.SITENOTE_OPENCODE_SESSION;
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^ses_[\w-]+$/.test(session ?? '')) return 'unavailable';
  const headers = { 'Content-Type': 'application/json' };
  const password = process.env.OPENCODE_SERVER_PASSWORD;
  if (password) {
    const name = process.env.OPENCODE_SERVER_USERNAME || 'opencode';
    headers.Authorization = 'Basic ' + Buffer.from(name + ':' + password).toString('base64');
  }
  try {
    const response = await fetch('http://127.0.0.1:' + port + '/session/' + session + '/prompt_async', {
      method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(5000),
      body: JSON.stringify({ parts: [{ type: 'text', text:
        'Use SiteNote MCP get_note_context for note ID ' + noteId + '. Read the feedback and review the evidence. If the note requests a code change for this project, make the change, verify it, and call SiteNote MCP mark_fix_ready with autoSnapshot: true. Report what changed and whether an after snapshot was attached.' }] })
    });
    const accepted = response.status === 204;
    await response.body?.cancel();
    return accepted ? 'accepted' : 'unavailable';
  } catch { return 'unavailable'; }
}

module.exports = { notifyOpenCode };
