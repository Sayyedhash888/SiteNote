import { bridgeCommand, modeLabel, normalizeMode, normalizePreview, normalizeSource } from './public/notebook-normalize.mjs';

export function serializeNotebook(notebook, { includeSecrets = false, origin }) {
  const mode = normalizeMode(notebook.mode);
  const source = normalizePreview(notebook.preview_source);
  const raw = notebook.raw_source ?? '';
  const owner = includeSecrets && notebook.owner;
  const share = includeSecrets && mode === 'client_review' && notebook.guest;
  return {
    notebook_id: notebook.notebook_id,
    project_name: notebook.project_name,
    mode,
    mode_label: modeLabel(mode),
    is_archived: !!notebook.is_archived,
    urls: {
      dev: owner ? origin + '/owner/' + owner : null,
      client: share ? origin + '/r/' + share : null
    },
    preview: {
      source,
      raw_source: raw,
      normalized_source: normalizeSource(source, raw, notebook.folder_manifest).normalized_source
    },
    bridge: {
      required: source === 'localhost' || source === 'file_folder',
      status: notebook.bridgeOnline ? 'online' : 'offline',
      command: source === 'localhost' && owner ? bridgeCommand(notebook.port, owner, origin) : null,
      ...(source === 'localhost' && owner ? {
        background_command: bridgeCommand('--background ' + notebook.port, owner, origin)
      } : {})
    },
    created_at: new Date(notebook.created_at).toISOString(),
    updated_at: new Date(notebook.updated_at ?? notebook.created_at).toISOString(),
    ...(owner ? { owner_key: owner } : {})
  };
}

export function notebookLinks(notebook) {
  return { ...notebook, dev_url: notebook.urls.dev, client_url: notebook.urls.client,
    preview_source: notebook.preview.source, bridge_required: notebook.bridge.required,
    bridge_command: notebook.bridge.command, bridge_status: notebook.bridge.status };
}
