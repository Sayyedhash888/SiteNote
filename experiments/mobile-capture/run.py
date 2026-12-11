"""Local-only SiteNote experiment. No URL input, tokens or production routes."""
import argparse
import base64
from concurrent.futures import Future
from contextlib import contextmanager
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
from queue import Queue
from threading import Thread

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).parent
WIDTH, HEIGHT = 390, 460


@contextmanager
def serve(handler):
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    server.daemon_threads = True
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}"
    finally:
        server.shutdown()
        server.server_close()


class StaticHandler(BaseHTTPRequestHandler):
    paths = {}

    def log_message(self, *_):
        pass

    def expected_host(self):
        return f"127.0.0.1:{self.server.server_port}"

    def result(self, body, mime):
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.headers.get("Host") != self.expected_host() or self.path not in self.paths:
            self.send_error(404)
            return
        file, mime = self.paths[self.path]
        self.result((ROOT / file).read_bytes(), mime)


class FixtureHandler(StaticHandler):
    paths = {"/": ("fixture.html", "text/html; charset=UTF-8")}


def launch(p):
    executable = os.environ.get("SITENOTE_TEST_CHROMIUM")
    return p.chromium.launch(executable_path=executable or None)


def renderer(url, requests, started):
    try:
        with sync_playwright() as p, launch(p) as browser:
            page = browser.new_page(viewport={"width": WIDTH, "height": HEIGHT},
                                    device_scale_factor=1, is_mobile=True, has_touch=True,
                                    service_workers="block")
            page.route("**/*", lambda route: route.continue_() if route.request.url == url else route.abort())
            page.goto(url, wait_until="load", timeout=5000)
            started.set_result(True)
            while (job := requests.get()) is not None:
                action, result = job
                try:
                    if action in {"up", "down"}:
                        page.evaluate("(dy) => scrollBy(0, dy)", 240 if action == "down" else -240)
                    elif action == "fix":
                        page.locator("#change").evaluate("(button) => button.click()")
                    # Wait for scroll/layout to reach the same viewport we will render.
                    page.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
                    pixels = page.screenshot(timeout=5000, animations="disabled")
                    scroll = page.evaluate("() => window.scrollY")
                    result.set_result({
                        "id": hashlib.sha256(pixels).hexdigest(),
                        "scroll": scroll,
                        "png": "data:image/png;base64," + base64.b64encode(pixels).decode("ascii"),
                    })
                except Exception as error:
                    result.set_exception(error)
    except Exception as error:
        if not started.done():
            started.set_exception(error)


def review_handler(requests):
    class ReviewHandler(StaticHandler):
        paths = {"/": ("review.html", "text/html; charset=UTF-8"),
                 "/review.js": ("review.js", "text/javascript; charset=UTF-8")}

        def do_POST(self):
            host = self.expected_host()
            if (self.path != "/frame" or self.headers.get("Host") != host
                    or self.headers.get("Origin") != "http://" + host):
                self.send_error(403)
                return
            try:
                size = int(self.headers.get("Content-Length", 0))
                if not 0 < size < 128:
                    raise ValueError("invalid payload size")
                data = json.loads(self.rfile.read(size))
                if set(data) != {"action"} or data["action"] not in {"open", "up", "down", "fix"}:
                    raise ValueError("invalid action")
            except (ValueError, TypeError):
                self.send_error(400)
                return
            result = Future()
            try:
                requests.put_nowait((data["action"], result))
                payload = result.result(timeout=10)
            except Exception:
                self.send_error(503)
                return
            self.result(json.dumps(payload).encode(), "application/json")
    return ReviewHandler


def self_test(url):
    from playwright.sync_api import expect
    with sync_playwright() as p, launch(p) as browser:
        context = browser.new_context(viewport={"width": 390, "height": 780},
                                      device_scale_factor=1, is_mobile=True, has_touch=True)
        page = context.new_page()
        page.add_init_script("Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {value: undefined});")
        page.goto(url)
        expect(page.locator("#status")).to_have_text("Preview at scroll 0 px")
        page.locator("#down").tap()
        expect(page.locator("#status")).to_have_text("Preview at scroll 240 px")
        canvas = page.locator("#preview")
        expect(page.locator("#before")).to_be_disabled()
        clean_surface = canvas.evaluate("(c) => c.toDataURL('image/webp', .9)")
        # Genuine touch events, not the keyboard fallback or a manual upload.
        box = canvas.bounding_box()
        cdp = context.new_cdp_session(page)
        points = [{"x": box["x"] + x, "y": box["y"] + 170} for x in (55, 90, 125)]
        cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [points[0]]})
        for point in points[1:]:
            cdp.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [point]})
        cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        expect(page.locator("#before")).to_be_enabled()
        exact_surface = canvas.evaluate("(c) => c.toDataURL('image/webp', .9)")
        assert exact_surface != clean_surface
        page.locator("#before").tap()
        before = page.locator('[data-kind="before"]')
        expect(before).to_have_attribute("data-scroll", "240")
        expect(before.locator("img")).to_have_attribute("src", exact_surface)
        assert exact_surface.startswith("data:image/webp;")
        original_frame = before.get_attribute("data-frame")
        page.locator("#fix").tap()
        expect(page.locator("#after")).to_be_enabled()
        updated_surface = canvas.evaluate("(c) => c.toDataURL('image/webp', .9)")
        page.locator("#after").tap()
        after = page.locator('[data-kind="after"]')
        expect(after).to_have_attribute("data-scroll", "240")
        assert after.get_attribute("data-frame") != original_frame
        expect(after.locator("img")).to_have_attribute("src", updated_surface)
        assert updated_surface != exact_surface
        expect(before.locator("img")).to_have_attribute("src", exact_surface)
        assert page.locator('input[type="file"]').count() == 0
        assert not page.evaluate("!!navigator.mediaDevices.getDisplayMedia")
        bad = page.evaluate("""() => fetch('/frame', {method:'POST', body: JSON.stringify({action:'open', url:location.href})})
                                     .then(r => r.status)""")
        assert bad == 400
        print("PASS: mobile touch mark, same-surface WebP, retained before, changed after at same scroll, no upload/tab capture, no URL input.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    requests, started = Queue(maxsize=4), Future()
    with serve(FixtureHandler) as fixture_url:
        worker = Thread(target=renderer, args=(fixture_url + "/", requests, started), daemon=True)
        worker.start()
        started.result(timeout=20)
        try:
            with serve(review_handler(requests)) as review_url:
                print(review_url, flush=True)
                if args.self_test:
                    self_test(review_url)
                else:
                    try:
                        worker.join()
                    except KeyboardInterrupt:
                        pass
        finally:
            requests.put(None)
            worker.join(timeout=12)


if __name__ == "__main__":
    main()
