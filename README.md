# ScopeShield

ScopeShield is a private-link review notebook for websites. A developer shares a live preview or connects a local project. The client leaves annotated feedback, reviews the next version against the original snapshot, and approves the change or asks for more work.

## Run locally

Use Node.js 22 or newer.

```sh
npm install
npm start
```

Open `http://localhost:3000`. Create a **Live URL** review with an embeddable public HTTPS site, or choose **Local project**, enter the app's port, and run the displayed bridge command in a separate terminal. Keep the local app and the bridge running. If your app is already on port 3210, `node demo.js 3210` creates a local review and prints both links.

Run `npm test` in a separate terminal to check the review state machine, storage, and relay.

Bookmark the developer link. Use **Invite client** to copy the separate client link. Either link is a bearer credential, and the bridge command contains the developer key. Anyone with a link can act in that role. Approval is a record in the notebook and does not verify the client's identity.

## Review a change

1. Navigate in **Browse**. Use **Marker** to draw with a mouse, pen, or touch. You can also add a note in words without drawing.
2. Choose **Attach snapshot**. When supported, select the ScopeShield tab in the screen-sharing picker. Check the cropped preview before sending. You can also choose a PNG, JPEG, or WebP screenshot, trim it to the website, and confirm the result.
3. The developer opens the latest preview, chooses **Mark fixed**, and attaches an after snapshot. The client compares the two images and chooses **Looks good** or **Needs more work**. Reopening a note keeps earlier fixes and feedback in **Activity**.

The notebook keeps an unsent note and attempted saves in the same browser tab when browser storage is available. Reloading the tab restores the draft. If a saved capture is unavailable and the page changed, redraw the marks or continue with a note in words. When a client or bridge reconnects, the notebook reloads the saved review.

## Preview and capture compatibility

- Live URLs are loaded directly by the browser. The server validates the URL without fetching it. The target site's framing policy, login flow, or browser cookie restrictions may limit what appears in the frame. Use **Open site** and attach a manually cropped screenshot in that case. Cross-origin frames prevent the notebook from reliably reading navigation or scroll position.
- The local preview uses an outbound authenticated WebSocket bridge to forward requests to the chosen loopback port. The preview runs in a sandbox with an opaque origin. Apps that require cookies, persistent browser storage, upstream WebSockets including hot reload, or streaming may have limited functionality. A local mark can follow an element while the injected helper is active and the page stays open.
- Automatic capture uses Chromium's [Capture Handle](https://developer.chrome.com/docs/web-platform/capture-handle/) and [Region Capture](https://developer.chrome.com/docs/web-platform/region-capture) where available. The browser asks for permission each time. ScopeShield verifies the selected tab, crops to the website preview, and stops sharing after saving a local frame. Only the confirmed still WebP and review JSON are sent to the notebook. **Choose image** is the fallback for another browser, a denied or incorrect picker selection, and websites opened separately.

## Host a review

- Put one Node process behind a publicly reachable HTTPS proxy that preserves the public `Host` and forwards both HTTP and WebSocket upgrades. The separate notebook and relay sockets are `/__scopeshield_notebook/live` and `/relay/:sessionId`. The process listens on `PORT`, defaulting to 3000.
- Set `DATA_FILE` to a JSON file path in a private, writable persistent directory. Back up that file together with its sibling `<DATA_FILE>.snapshots` directory. The relay is process-local and the store assumes a single writer.
- Review links do not expire automatically. Keep access logs and monitoring from recording credential-bearing review, API, preview, and WebSocket URLs. Apply deployment-level traffic limits before opening session creation to the public.
- Each bridge handles up to 32 simultaneous requests, with 4 MiB request and 16 MiB response limits and a 20-second relay timeout. A confirmed snapshot is limited to 768 KiB and 1600 pixels per side. The store supports up to 1,000 reviews, 200 notes per review, and 50 transitions per note, with per-review and installation-wide storage limits.

See [the product specification](docs/SPEC.md) and [build plan](PLANS.md) for acceptance criteria.
