// Separate from Wrangler's generated bindings so optional secrets survive regeneration.
interface CloudCaptureEnv {
  BROWSER_WORKER_URL?: string;
  BROWSER_WORKER_TOKEN?: string;
}
interface Env extends CloudCaptureEnv {}
declare namespace Cloudflare {
  interface Env extends CloudCaptureEnv {}
}
