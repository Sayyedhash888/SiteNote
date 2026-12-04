const defaults = {
  400: ['INVALID_REQUEST', 'Check the request fields and retry.'],
  401: ['UNAUTHORIZED', 'Send a current SiteNote credential in Authorization: Bearer <token>.'],
  403: ['FORBIDDEN', 'Use a credential with permission for this operation.'],
  404: ['NOT_FOUND', 'Check the notebook or item ID. Use list_notebooks to find notebooks you can access.'],
  409: ['CONFLICT', 'Refresh the current resource and retry with its latest state.']
};

function errorPayload(status, message, details = {}) {
  const [code, hint] = defaults[status] || ['REQUEST_FAILED', 'Check the response message and retry.'];
  return { error: details.code || code, message, hint: details.hint || hint,
    code: details.code, note: details.note, project_name: details.project_name };
}

module.exports = { errorPayload };
