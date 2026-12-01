function normalizeBridgePath(path) {
  let value = path.trim();
  while (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value[0] === value.at(-1)) {
    value = value.slice(1, -1).trim();
  }
  if (/^file:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      const windows = !!url.hostname || /^\/[a-z]:\//i.test(url.pathname);
      if (/%2f/i.test(url.pathname) || (windows && /%5c/i.test(url.pathname))) return value;
      const pathname = decodeURIComponent(url.pathname);
      if (!windows) return pathname;
      return (url.hostname ? '//' + url.hostname + pathname : pathname.slice(1)).replaceAll('/', '\\');
    } catch { return value; }
  }
  if (/^(?:\/(?!\/)|(?:~|\.\.?)\/)/.test(value)) {
    return value.replace(/\\([ \t()[\]'"&;$#*!?{}<>|`])/g, '$1');
  }
  return value;
}

if (typeof module !== 'undefined') module.exports = { normalizeBridgePath };
