// Separate from Wrangler's generated bindings so optional secrets survive regeneration.
interface CloudCaptureEnv {
  BROWSER_WORKER_URL?: string;
  BROWSER_WORKER_TOKEN?: string;
}
interface SiteNoteOptionalEnv extends CloudCaptureEnv {
  TEMPORARY_ROOM_TTL_SECONDS?: string;
}
interface Env extends SiteNoteOptionalEnv {}
declare namespace Cloudflare {
  interface Env extends SiteNoteOptionalEnv {}
}
