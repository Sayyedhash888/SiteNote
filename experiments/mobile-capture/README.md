# Mobile Live URL capture spike

This fixture-only experiment tests one specific question: can a touch reviewer save the exact viewport they just marked without screen sharing, image upload, or a script installed on the reviewed page?

A browser opens a fixed fixture on a separate loopback origin. The review UI displays a still from that browser and draws the mark on the same canvas. The Capture buttons save that canvas as WebP instead of reloading the source independently. The demo updates the fixture in the same browser at the same scroll position before taking the After image. Both images stay visible as a comparison. No streaming video or whole-screen pixels are used.

## Run

With Python Playwright and Chromium installed:

```sh
python experiments/mobile-capture/run.py --self-test
python experiments/mobile-capture/run.py
```

Open the loopback URL printed by the second command. Scroll down, draw on the preview, capture Before, apply the demo fix, and capture After. Enter on the focused preview adds a keyboard marker. Set `SITENOTE_TEST_CHROMIUM` to use an existing Chromium binary.

The automated check drives touch events in a phone viewport with tab capture disabled. It verifies that drawing changes the canvas; Before matches the marked canvas byte for byte as WebP; After shows the changed frame at the same scroll; Before is retained; and the experiment rejects a URL in a frame request.

## Scope

This is not wired to Slate, MCP, notebook persistence, or production. The renderer serves one fixed fixture, binds only to loopback, accepts a fixed action vocabulary, and blocks other browser requests. It is deliberately not a public screenshot or proxy endpoint and does not override any target's framing or access policy. There is no general page navigation, login, DOM anchor tracking, or physical Android validation.

The production decision is which trusted surface owns the page being reviewed. The existing web iframe remains direct as the V1 spec requires; an Android companion browsing the page in its own top-level view is a candidate to evaluate for no-widget capture. Any production design needs explicit consent for preview-only capture, persistent versioned WebP evidence through the existing review flow, viewport and scroll fidelity, and a test on a real phone. An independent screenshot of a URL does not establish any of these.
