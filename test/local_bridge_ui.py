"""Run with python test/local_bridge_ui.py and Playwright Chromium installed."""

import os
import re
import subprocess
import tempfile
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright


class PreviewSite(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.startswith("/resume?"):
            self.server.unavailable_routes.discard(self.path.replace("/resume?", "/recover?", 1))
            self.send_response(204)
            self.end_headers()
            return
        if self.path in self.server.unavailable_routes:
            self.close_connection = True
            return
        routes = {
            "/": ("text/html", '''<!doctype html><script nonce=fixture type=module src=/entry.mjs></script>
                <script nonce=fixture>history.replaceState(null, '', '/?entry=1');
                window.routePath = () => location.pathname;
                window.early = () => history.pushState(null, '', '/early')</script>
                <a href="/subpage?foo=a%2Bb">Subpage</a>'''),
            "/entry.mjs": ("application/octet-stream", '''import value from '/static.js';
                const { default: lazy } = await import(`/lazy.mjs`);
                const response = await fetch(new URL('/api/example', import.meta.url));
                function router(win, saved) {
                    const { pathname, search, hash } = saved || win.location;
                    return pathname + search + hash;
                }
                document.body.dataset.route = router(window);
                window.router = router;
                document.body.dataset.modules = value + lazy + await response.text();'''),
            "/api/example": ("text/plain", "+api"),
            "/static.js": ("text/javascript", "export default 'static';"),
            "/lazy.mjs": ("text/javascript", "export default '+lazy';"),
            "/subpage?foo=a%2Bb": ("text/html", '''<!doctype html><head></head><h1>Subpage</h1>
                <button onclick="history.pushState(null, '', '/spa?step=1')">Push</button>
                <button onclick="history.replaceState(null, '', '/spa?step=2')">Replace</button>
                <form action=/submit method=post><input name=value value=yes><button>Submit</button></form>'''),
            "/done?from=form": ("text/html", '''<!doctype html><h1>Form received</h1><output id=state></output>
                <script>fetch(new Request('/api/state', {method: 'POST', body: 'check'}))
                    .then(response => response.text()).then(state => document.querySelector('#state').textContent = state);</script>'''),
            "/spa?step=2": ("text/html", """<!doctype html><h1>SPA deep link</h1>
                <script>const current = document.location;
                window.routePath = () => current.pathname + current.search + current.hash</script>"""),
            "/touch": ("text/html", '''<!doctype html><meta name=viewport content="width=device-width, initial-scale=1">
                <style>body { min-height: 2400px; margin: 0; }
                #under-mark { position: absolute; inset: 64px auto auto 20px; width: 140px; height: 60px; }
                #drag { position: absolute; inset: 180px auto auto 20px; width: 240px; height: 80px;
                touch-action: none; background: #eee; }
                #edge { position: fixed; bottom: 4px; left: 0; width: 34px; height: 48px; }
                a { position: absolute; top: 300px; left: 20px; }</style>
                <button id=under-mark onclick="document.cookie='tapped=1'; this.textContent='Tapped '+document.cookie">Tap here</button>
                <div id=drag onpointerdown="this.setPointerCapture(event.pointerId); this.start=event.clientX"
                  onpointerup="this.textContent='Dragged '+Math.round(event.clientX-this.start)">Drag here</div>
                <a href="/touch?from=link">Return to top</a><button id=edge onclick="this.textContent='OK'">Edge</button>'''),
            "/recover?reviewer=guest": ("text/html", "<!doctype html><h1>Preview recovered</h1>"),
            "/recover?reviewer=owner": ("text/html", "<!doctype html><h1>Preview recovered</h1>"),
            "/strict-snapshot": ("text/html", '''<!doctype html><meta name=viewport content="width=device-width, initial-scale=1">
                <link rel=stylesheet href=/strict-snapshot.css><h1>Capture with strict CSP</h1>'''),
            "/strict-snapshot.css": ("text/css", "body { background: #dee4f2; font: 18px sans-serif; }"),
        }
        route = "/touch" if self.path == "/touch?from=link" else self.path
        content_type, body = routes.get(route, ("text/plain", "Fixture route missing"))
        if route == "/done?from=form" and not self.has_form_session():
            self.send_error(400, "Missing form session")
            return
        self.send_response(200 if route in routes else 404)
        self.send_header("Content-Type", content_type)
        self.send_header("X-Frame-Options", "DENY")
        if self.path == "/strict-snapshot":
            self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self'; img-src 'self' data: blob:")
        elif self.path == "/":
            self.send_header("Content-Security-Policy", "script-src 'nonce-fixture' 'strict-dynamic'; frame-ancestors 'none'")
        elif content_type == "text/html":
            self.send_header("Content-Security-Policy", "script-src 'self' 'unsafe-inline'; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(body.encode())

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        if self.path == "/api/state" and body == b"check":
            self.send_response(200)
            self.send_header("Content-Type", "text/plain")
            self.end_headers()
            self.wfile.write(b"Session available" if self.has_form_session() else b"No session")
            return
        if self.path != "/submit" or body != b"value=yes":
            self.send_error(400)
            return
        self.send_response(303)
        self.send_header("Location", f"http://localhost:{self.server.server_port}/done?from=form")
        self.send_header("Set-Cookie", "cart=42; Path=/; HttpOnly")
        self.send_header("Set-Cookie", "checkout=ready; Path=/; Expires=Wed, 31 Dec 2036 23:59:59 GMT")
        self.end_headers()

    def has_form_session(self):
        return {"cart=42", "checkout=ready"}.issubset(self.headers.get("Cookie", "").split("; "))

    def log_message(self, *_):
        pass


class LocalBridgeTests(unittest.TestCase):
    def test_multi_page_and_spa_in_review_iframe(self):
        upstream = self.enterContext(ThreadingHTTPServer(('127.0.0.1', 0), PreviewSite))
        upstream.unavailable_routes = {"/recover?reviewer=guest", "/recover?reviewer=owner"}
        thread = Thread(target=upstream.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(upstream.shutdown)
        playwright = self.enterContext(sync_playwright())

        repo = Path(__file__).resolve().parents[1]
        directory = self.enterContext(tempfile.TemporaryDirectory())

        def start(command, **extra_env):
            process = subprocess.Popen(command, cwd=repo, env={**os.environ, **extra_env},
                                       stdout=subprocess.PIPE, text=True)
            def stop_process():
                process.terminate()
                try:
                    process.wait(2)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(5)
                process.stdout.close()
            self.addCleanup(stop_process)
            return process

        origin = os.environ.get("SITENOTE_TEST_ORIGIN")
        if not origin:
            app = start(["node", "server.js"], PORT="0", DATA_FILE=str(Path(directory) / "review.json"))
            origin = "http://127.0.0.1:" + app.stdout.readline().split()[-1]

        browser = playwright.chromium.launch()
        try:
            with self.subTest(role="book intro during phone rotation"):
                self.check_intro_rotation(browser, origin)
            with self.subTest(role="mobile landing after a cancelled Orbit gesture"):
                self.check_mobile_landing(browser, origin)
            with self.subTest(role="legacy classic UI landing"):
                self.check_legacy_landing(browser, origin)
            page = browser.new_page()
            session = page.request.post(origin + "/api/sessions", data={
                "name": "Local bridge browser test", "source": "local", "port": upstream.server_port,
            }).json()
            saved = page.request.post(origin + "/api/session/" + session["owner"] + "/notes", data={
                "operationId": str(uuid4()), "text": "Saved mark over a touch target",
                "viewport": {"width": 412, "height": 924},
                "strokes": [{"size": 0.9, "points": [[8, 10], [32, 10]], "scroll": {"page": "/touch", "x": 0, "y": 0}}],
            })
            self.assertTrue(saved.ok, saved.text())
            bridge = start(["node", "-e", "fetch(process.argv[3] + '/bridge.js').then(r => r.text()).then(eval)",
                            "--", str(upstream.server_port), session["owner"], origin])
            self.assertIn("Preview connected", bridge.stdout.readline())
            for review_path in ("/r/" + session["guest"], "/owner/" + session["owner"]):
                with self.subTest(role=review_path.split("/")[1]):
                    mobile = review_path.startswith("/r/")
                    review = browser.new_page(is_mobile=mobile, has_touch=mobile,
                                              viewport={"width": 412 if mobile else 1280, "height": 924 if mobile else 790})
                    review.set_default_timeout(10000)
                    self.check_review(review, origin, review_path)
                    if mobile:
                        self.check_mobile_browse(review, origin)
                        snapshot_review = browser.new_page(is_mobile=True, has_touch=True, viewport=review.viewport_size)
                        snapshot_review.goto(origin + review_path)
                        self.check_strict_snapshot(snapshot_review, origin)

            upstream_app = start(["node", "server.js"], PORT="0", DATA_FILE=str(Path(directory) / "framed-app.json"))
            app_port = int(upstream_app.stdout.readline().split()[-1])
            for role, path in (("owner", "/owner/"), ("guest", "/r/")):
                with self.subTest(role=role + " opens framed SiteNote workspace with a saved pin"):
                    self.check_framed_workspace(browser, start, origin, app_port, role, path)
        finally:
            browser.close()

    def check_intro_rotation(self, browser, origin):
        page = browser.new_page(is_mobile=True, has_touch=True, viewport={"width": 390, "height": 844})
        pending_auth = []
        page.route("**/api/auth/config", lambda route: pending_auth.append(route))
        try:
            page.goto(origin, wait_until="domcontentloaded")
            cover = page.locator(".sn-board")
            expect(cover).to_be_visible()
            expect(page.locator("#home")).to_be_hidden()
            # The cover stays closed until the notebook library is ready.
            self.assertEqual(len(pending_auth), 1)
            pending_auth[0].continue_()
            page.wait_for_function("() => document.querySelector('.sn-board')?.getAnimations().length")

            page.set_viewport_size({"width": 844, "height": 390})
            page.wait_for_function("""() => {
                const book = document.querySelector('.sn-open-book').getBoundingClientRect();
                return Math.abs(book.left - innerWidth / 2) < book.width / 8;
            }""")
            expect(page.locator("#sn-boot")).to_have_count(0)
            expect(page.get_by_role("link", name="Enter Workspace", exact=True)).to_be_visible()
        finally:
            page.close()

    def check_mobile_landing(self, browser, origin):
        page = browser.new_page(is_mobile=True, has_touch=True, viewport={"width": 412, "height": 924},
                                device_scale_factor=2.625)
        page.goto(origin + "/")
        enter = page.get_by_role("link", name="Enter Workspace", exact=True)
        expect(enter).to_be_visible()
        expect(page.locator("#sn-boot")).to_have_count(0)
        book_point = page.wait_for_function("""() => {
            const bookAt = (x, y) => document.elementFromPoint(x, y)?.closest('.book');
            const margin = 12;
            for (let y = 140; y < innerHeight - 34; y += 12) {
                for (let x = margin; x < innerWidth - margin; x += 12) {
                    const book = bookAt(x, y);
                    if (book && Number(getComputedStyle(book).opacity) > .6 &&
                        bookAt(x - margin, y) === book && bookAt(x + margin, y) === book &&
                        bookAt(x, y - margin) === book && bookAt(x, y + margin) === book) return { x, y };
                }
            }
        }""").json_value()
        touch = page.context.new_cdp_session(page)
        touch.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [book_point]})
        expect(page.locator(".book.is-grabbed")).to_have_count(1)
        touch.send("Input.dispatchTouchEvent", {"type": "touchCancel", "touchPoints": []})
        expect(page.locator(".book.is-grabbed")).to_have_count(0)

        bounds = enter.bounding_box()
        page.touchscreen.tap(bounds["x"] + bounds["width"] / 2, bounds["y"] + bounds["height"] / 2)
        page.wait_for_url(origin + "/workspace")
        expect(page.locator("#shelf-root")).to_be_visible()
        page.locator("#shelf-workspace-btn").tap()
        title = page.locator("#ds-create-title")
        expect(title).to_be_visible()
        expect(title).to_be_focused()
        page.keyboard.insert_text("Focus fixture")
        expect(title).to_have_value("Focus fixture")
        page.close()

    def check_legacy_landing(self, browser, origin):
        page = browser.new_page(viewport={"width": 1280, "height": 800})
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(origin + "/legacy")
        expect(page.locator("header.top")).to_be_visible()
        expect(page.get_by_role("heading", name="Start a notebook")).to_be_visible()
        expect(page.locator("#orbit-root")).to_be_hidden()
        expect(page.locator("#shelf-root")).to_be_hidden()
        expect(page.locator(".workspace-return-bar")).to_be_hidden()
        expect(page.locator("#name")).to_be_visible()
        expect(page.locator("#create-button")).to_be_visible()
        self.assertEqual(errors, [])
        page.close()

    def check_review(self, page, origin, review_path):
        guest = review_path.startswith("/r/")
        errors = []
        browser_errors = []
        page.on("console", lambda message: browser_errors.append(message.text) if message.type == "error" else None)
        statuses = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("response", lambda response: statuses.append((response.url, response.status))
                if response.url.startswith(origin + "/preview/") else None)
        page.goto(origin + review_path)
        iframe = page.locator("#preview")
        expect(iframe).to_have_attribute("src", re.compile(r"/preview/[^/]+/"))
        preview = iframe.get_attribute("src").rstrip("/")
        frame = iframe.content_frame
        document = iframe.element_handle().content_frame()

        def expect_route(route):
            self.assertEqual(document.evaluate("location.href"), origin + preview + route,
                             {"console": browser_errors, "errors": errors})

        expect(frame.locator("body")).to_have_attribute("data-modules", "static+lazy+api", timeout=5000)
        expect_route("/?entry=1")
        expect(frame.locator("body")).to_have_attribute("data-route", "/?entry=1")
        self.assertEqual(document.evaluate("routePath()"), "/")
        frame.locator("body").evaluate("() => window.early()")
        expect_route("/early")
        self.assertEqual(document.evaluate("router(window)"), "/early")
        self.assertEqual(document.evaluate("router(window, new URL('https://example.org/saved?q#part'))"),
                         "/saved?q#part")
        self.assertEqual(document.evaluate("routePath()"), "/early")
        frame.get_by_role("link", name="Subpage").click()
        expect(frame.get_by_role("heading", name="Subpage")).to_be_visible()
        frame.get_by_role("button", name="Push").click()
        expect_route("/spa?step=1")
        frame.get_by_role("button", name="Replace").click()
        expect_route("/spa?step=2")
        frame.get_by_role("button", name="Submit").click()
        expect(frame.get_by_role("heading", name="Form received")).to_be_visible()
        expect(frame.locator("#state")).to_have_text("Session available")
        expect_route("/done?from=form")
        document.goto(origin + preview + "/spa?step=2#part")
        expect(frame.get_by_role("heading", name="SPA deep link")).to_be_visible()
        self.assertEqual(document.evaluate("routePath()"), "/spa?step=2#part")
        self.assertEqual(errors, [])
        self.assertEqual([error for error in browser_errors if re.search(
            r"about:blank|refused to (connect|frame)|failed to fetch dynamically imported module|preview-hook\.js",
            error, re.I)], [])
        self.assertEqual([(url, status) for url, status in statuses if status >= 400], [])

        recovery_path = "/recover?reviewer=" + ("guest" if guest else "owner")
        self.assertEqual(document.goto(origin + preview + recovery_path).status, 502)
        expect(frame.get_by_role("heading", name="Local site unavailable")).to_be_visible()
        if not guest:
            expect(page.locator("#preview-status")).to_have_text("Local site unavailable")
        expect(frame.get_by_text("Local preview failed", exact=False)).to_be_hidden()
        frame.get_by_text("Connection details", exact=True).click()
        expect(frame.get_by_text("Local preview failed", exact=False)).to_be_visible()
        retry = frame.get_by_role("link", name="Retry preview")
        retry.focus()
        expect(retry).to_be_focused()
        self.assertEqual(page.request.get(origin + preview + recovery_path.replace("/recover?", "/resume?")).status, 204)
        retry.press("Enter")
        expect(frame.get_by_role("heading", name="Preview recovered")).to_be_visible()
        expect_route(recovery_path)
        if not guest:
            expect(page.locator("#preview-status")).to_have_text("Bridge connected")

    def check_mobile_browse(self, page, origin):
        iframe = page.locator("#preview")
        frame = iframe.content_frame
        document = iframe.element_handle().content_frame()
        touch_url = origin + iframe.get_attribute("src").rstrip("/") + "/touch"
        document.goto(touch_url)
        browse = page.locator("#client-browse")
        expect(browse).to_have_attribute("aria-pressed", "true")
        expect(iframe).to_have_css("pointer-events", "auto")
        expect(iframe).to_have_css("touch-action", "auto")
        expect(page.locator("#client-controls")).to_have_css("pointer-events", "none")
        expect(page.locator(".client-tools")).to_have_css("pointer-events", "auto")
        expect(page.locator(".saved-markup polyline").first).to_be_attached()
        page.touchscreen.tap(85, 92)
        expect(frame.locator("#under-mark")).to_have_text("Tapped tapped=1")
        edge = frame.locator("#edge")
        edge_box = edge.bounding_box()
        preview_box = iframe.bounding_box()
        # Tap the site's actual bottom-left edge, not the notebook dock below it.
        self.assertAlmostEqual(edge_box["x"], preview_box["x"], delta=2)
        self.assertAlmostEqual(edge_box["y"] + edge_box["height"],
                               preview_box["y"] + preview_box["height"] - 4, delta=2)
        page.touchscreen.tap(edge_box["x"] + 9, edge_box["y"] + edge_box["height"] / 2)
        expect(edge).to_have_text("OK")
        frame.get_by_role("link", name="Return to top").tap()
        document.wait_for_url(touch_url + "?from=link", wait_until="commit")
        expect(frame.locator("#drag")).to_have_text("Drag here")

        touch = page.context.new_cdp_session(page)

        def swipe(x, y, dx, dy):
            touch.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x, "y": y}]})
            for step in range(1, 9):
                touch.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [
                    {"x": x + dx * step / 8, "y": y + dy * step / 8}]})
            touch.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})

        mark = page.locator("#client-mark")
        mark.tap()
        expect(mark).to_have_attribute("aria-pressed", "true")
        swipe(170, 430, 80, -30)
        expect(page.locator("#stroke-status")).to_have_text("1 mark in this view.")
        page.locator("#client-batch-undo").tap()
        text_tool = page.locator("#client-text")
        text_tool.tap()
        expect(text_tool).to_have_attribute("aria-pressed", "true")
        page.touchscreen.tap(170, 430)
        expect(page.locator(".canvas-note-editor:visible")).to_be_focused()
        page.keyboard.press("Escape")
        browse.tap()
        expect(browse).to_have_attribute("aria-pressed", "true")
        document.goto(touch_url)
        page.touchscreen.tap(85, 92)
        expect(frame.locator("#under-mark")).to_have_text("Tapped tapped=1")
        swipe(40, 210, 150, 0)
        expect(frame.locator("#drag")).to_have_text("Dragged 150")
        swipe(220, 690, 0, -320)
        document.wait_for_function("() => scrollY > 100")

    def check_framed_workspace(self, browser, start, origin, port, role, path):
        page = browser.new_page(is_mobile=True, has_touch=True, viewport={"width": 412, "height": 924})
        session = page.request.post(origin + "/api/sessions", data={
            "name": "Framed SiteNote on mobile", "source": "local", "port": port,
        })
        self.assertTrue(session.ok, session.text())
        keys = session.json()
        bridge = start(["node", "-e", "fetch(process.argv[3] + '/bridge.js').then(r => r.text()).then(eval)",
                        "--", str(port), keys["owner"], origin])
        self.assertIn("Preview connected", bridge.stdout.readline())
        review_url = origin + path + keys[role]
        page.goto(review_url)
        expect(page.locator("#browse" if role == "owner" else "#client-browse")).to_have_attribute("aria-pressed", "true")
        expect(page.locator("#viewport-size")).to_have_value("fit")
        iframe = page.locator("#preview")
        frame = iframe.content_frame
        enter = frame.get_by_role("link", name="Enter Workspace", exact=True)
        expect(enter).to_be_visible()
        bounds = enter.bounding_box()
        viewport = iframe.bounding_box()
        x = (bounds["x"] + bounds["width"] / 2 - viewport["x"]) * 100 / viewport["width"]
        y = (bounds["y"] + bounds["height"] / 2 - viewport["y"] + 10) * 100 / viewport["height"]
        saved = page.request.post(origin + "/api/session/" + keys["owner"] + "/notes", data={
            "operationId": str(uuid4()), "text": "Pin on the workspace link",
            "viewport": {"width": round(viewport["width"]), "height": round(viewport["height"])},
            "strokes": [{"size": 0.9, "points": [[x, y], [x + 5, y]], "scroll": {"page": "/", "x": 0, "y": 0}}],
        })
        self.assertTrue(saved.ok, saved.text())
        page.reload()
        pin = page.locator(".markup-badge").first
        expect(pin).to_be_visible()
        hit_stack = page.evaluate("""document.elementsFromPoint(206, 520).map(node => {
            const { pointerEvents, touchAction, zIndex } = getComputedStyle(node);
            return { node: node.tagName, id: node.id, pointerEvents, touchAction, zIndex };
        })""")
        self.assertEqual(hit_stack[0]["id"], "preview", hit_stack)
        expect(pin).to_have_css("pointer-events", "auto")
        pin.tap()
        expect(page.locator("#review-panel")).to_be_visible()
        page.locator("#close-notes").tap()
        expect(page.locator("#review-panel")).to_be_hidden()

        preview_url = origin + iframe.get_attribute("src").rstrip("/")
        bounds = enter.bounding_box()
        tap = [bounds["x"] + bounds["width"] / 2, bounds["y"] + bounds["height"] / 2]
        self.assertEqual(page.evaluate("point => document.elementFromPoint(...point).id", tap), "preview")
        page.touchscreen.tap(*tap)
        document = iframe.element_handle().content_frame()
        document.wait_for_url(preview_url + "/workspace", timeout=6000)
        expect(frame.locator("#shelf-root")).to_be_visible()
        self.assertEqual(page.url, review_url)

    def check_strict_snapshot(self, page, origin):
        iframe = page.locator("#preview")
        expect(iframe).to_have_attribute("src", re.compile(r"/preview/[^/]+/"))
        document = iframe.element_handle().content_frame()
        document.goto(origin + iframe.get_attribute("src").rstrip("/") + "/strict-snapshot")
        csp_errors = []
        page.on("console", lambda message: csp_errors.append(message.text) if message.type == "error"
                and "style-src" in message.text else None)
        expect(iframe.content_frame.get_by_role("heading", name="Capture with strict CSP")).to_be_visible()
        page.locator("#client-mark").tap()
        expect(page.locator("#client-mark")).to_have_attribute("aria-pressed", "true")
        page.touchscreen.tap(100, 150)
        expect(page.locator("#client-batch")).to_have_attribute("data-phase", "MARKUP_DIRTY")
        with page.expect_response(lambda response: response.request.method == "POST"
                                  and response.url.endswith("/notes"), timeout=20000) as saved:
            page.locator("#client-browse").tap()
        self.assertTrue(saved.value.ok, saved.value.text())
        self.assertEqual(csp_errors, [])
        self.assertGreater(saved.value.json()["note"]["before"]["bytes"], 0)

if __name__ == "__main__":
    unittest.main()
