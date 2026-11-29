# Project instructions

SiteNote is a hosted client review notebook. Read docs/SPEC.md and PLANS.md before changing implementation. Existing code is an earlier demo and does not establish compliance with the current specification.

## Stack and commands

SiteNote uses Cloudflare Workers, SQLite-backed Durable Objects, and browser HTML, CSS, and JavaScript. A Node.js, Express, and `ws` runtime is also available. Run `npm run dev:cf` for the Worker on port 8787. Run `npm install`, `npm start` for the notebook on port 3000, and `npm test` for the test suite. Run `node demo.js 3210` in a second terminal to review a local app on port 3210. Use HTTPS and WebSocket upgrades on hosted deployments.

## Rules

- Route local preview HTTP traffic through the self-hosted WebSocket relay. The backend forwards to the authenticated bridge for that session, and only the bridge connects to the developer's loopback port. Public Live URL previews still load directly.
- Isolate relayed documents from the notebook origin, preserve bytes for media and other binary responses, and enforce request size, response size, and concurrency limits. Keep notebook credentials out of upstream requests.
- Sync review metadata as lightweight JSON and capture and crop evidence client-side. Share bounded WebPs through the authenticated review room and cache copies in the browser’s IndexedDB. Avoid full-screen capture and streaming video.
- Store drawing coordinates only as percentages of the relevant captured preview viewport. Record viewport dimensions as context and preserve aspect ratio for review.
- Enforce Open → Fixed → Approved and Fixed → Open on the server with actor permissions, atomic persistence, and concurrency handling. Tests for valid, invalid, concurrent, and retried state transitions are required before calling implementation complete.
- Preserve session isolation and distinct owner and guest credentials. Treat share links and bridge credentials as secrets. Document browser embedding and cross-origin snapshot limits honestly.
- Use a monochrome black and white interface, custom SVGs, and accessible keyboard and touch controls. Avoid emojis and orange or purple gradients.
- Keep the implementation focused. Run applicable automated checks and verify both review paths end to end. Never claim unverified functionality is complete.
