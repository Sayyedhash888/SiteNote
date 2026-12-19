"""Saved evidence in desktop/mobile Chromium, using a disposable Worker only.

Run from the repository root with a local Wrangler dev server, DISABLE_AUTH=true
and SITENOTE_TEST_ORIGIN=http://127.0.0.1:<port>. Requires Playwright + Pillow.
The local source runs through the actual bridge. The public source is mocked
only at the HTTPS site boundary; its script is the Worker's own widget bundle.
The non-CORS cases use a deterministic response unless SITENOTE_REAL_LOGO=1
selects the actual Python.org PNG. The explicit tab test accepts only its own tab.
"""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import base64
import io
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
from threading import Thread
import unittest
from uuid import uuid4

from PIL import Image
from playwright.sync_api import expect, sync_playwright


TARGET = "https://preview.example.org/phone-check/"
FIXTURE = """<!doctype html><html><head><meta name="viewport" content="width=device-width"></head>
<body style="margin:0;min-height:300vh;background:#f7f5f0"><div style="height:220px"></div>
<article style="height:420px;background:#1746b8;color:white"><h1 style="margin:0">Phone review</h1>
</article></body></html>"""


class BrowserCapture(unittest.TestCase):
    def setUp(self):
        self.origin = os.getenv("SITENOTE_TEST_ORIGIN", "http://127.0.0.1:8787")
        self.assertRegex(self.origin, r"^http://127\.0\.0\.1:[0-9]+$")
        self.playwright = self.enterContext(sync_playwright())
        self.browser = self.playwright.chromium.launch(
            executable_path=os.getenv("SITENOTE_TEST_CHROMIUM"))
        self.addCleanup(self.browser.close)
        self.phone = self.new_page()
        self.script = self.origin + "/sitenote-widget.js"

    def new_page(self, mobile=True):
        viewport = {"width": 436, "height": 848} if mobile else {"width": 1200, "height": 880}
        page = self.browser.new_page(viewport=viewport, device_scale_factor=2 if mobile else 1,
                                     has_touch=mobile, is_mobile=mobile)
        page.set_default_timeout(8000)
        page.add_init_script("""Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:undefined});
            addEventListener('message',e => {
              if(e.data?.type === 'sitenote:preview-view') window.reportedY = e.data.y;
              if(e.data?.type === 'sitenote:scroll') window.reportedY = e.data.scrollY;
            })""")
        return page

    def create(self, solo, port=None):
        response = self.phone.request.post(self.origin + "/api/notebooks/open-or-create",
               headers={"Authorization": "Bearer sn_dev_" + secrets.token_urlsafe(32), "Idempotency-Key": str(uuid4())},
               data={"project_name":"Disposable browser check","mode":"flight_deck" if solo else "client_review",
                     "preview_source":"localhost" if port else "live_url","raw_source":str(port) if port else TARGET})
        self.assertTrue(response.ok)
        self.room = response.json()

    def open(self, page, html, role="owner"):
        if html:
            response = page.request.get(self.script)
            page.route(self.script, lambda route: route.fulfill(response=response))
            page.route(TARGET, lambda route: route.fulfill(content_type="text/html", body=html))
        page.goto(self.origin + ("/r/" if role == "guest" else "/owner/") + self.room[role], wait_until="networkidle")
        expect(page.frame_locator("#preview").get_by_role("heading", name="Phone review")).to_be_visible()
        self.assertFalse(page.evaluate("!!navigator.mediaDevices.getDisplayMedia"))

    def test_cloud_pin_and_cache(self):
        self.create(True)
        page = self.new_page(False)
        # Supply just the cloud capability in local mode. Room writes still use the Worker.
        def enable(route):
            response = route.fetch()
            route.fulfill(response=response, body=response.text().replace(
                "!!authConfig?.cloudCapture && signedIn()", "true"))
        page.route("**/account.js", enable)
        page.route(TARGET, lambda route: route.fulfill(body="<h1>Phone review</h1>", content_type="text/html"))
        calls = []
        modes = []
        buffer = io.BytesIO()
        Image.new("RGB", (1280, 2400), "white").save(buffer, "PNG")

        def capture(route):
            calls.append(route.request.post_data_json)
            route.fulfill(json={"ok": True, "pageSize": {"width": 1280, "height": 2400},
                "screenshotBase64": base64.b64encode(buffer.getvalue()).decode(),
                "elements": [{"selector": "nav > button.cta", "role": "button", "tag": "button",
                              "name": "Sign up", "box": {"x": 640, "y": 1200, "width": 128, "height": 48}}],
                "quality": {"usable": len(calls) > 1, "pageState": "login_wall"},
                "errorTriage": {"signalLevel": "third_party_noise"},
                "failedRequests": [{"url": "https://metrics.example.org/", "status": 404}],
                "consoleErrors": ["ignored noise"]})

        def mode(route):
            modes.append(route.request.post_data_json)
            route.fulfill(json={"mode": "cloud_browser" if len(modes) > 1 else "iframe"})

        page.route("**/api/capture/mode", mode)
        page.route("**/api/capture", capture)
        self.open(page, None)
        self.assertEqual((calls, modes), ([], []))
        page.locator("#preview").dispatch_event("error")
        self.assertEqual((calls, modes), ([], []))
        page.locator("#cloud-toggle").click()
        expect(page.locator("#cloud-permission")).to_be_visible()
        self.assertEqual((calls, modes), ([], []))
        page.get_by_role("button", name="Allow Cloud Render").click()
        expect(page.locator("#cloud-warning")).to_contain_text("login_wall")
        self.assertTrue(modes[0]["remember"])
        page.locator("#cloud-retry").click()
        expect(page.locator("#cloud-warning")).to_be_hidden()
        page.locator("#cloud-diagnostics").click()
        self.assertTrue(calls[-1]["noCache"])
        expect(page.locator("#cloud-logs")).not_to_contain_text("ignored noise")
        page.locator("#cloud-raw").check()
        expect(page.locator("#cloud-logs")).to_contain_text("404")
        page.locator("#cloud-diagnostics").click()
        page.locator("#cloud-zoom").select_option("1.5")
        box = page.get_by_role("button", name="Pin Sign up")
        box.hover()
        expect(box.locator("span")).to_be_visible()
        box.press("Enter")
        expect(page.locator("#cloud-note")).to_be_focused()
        page.locator("#cloud-cancel").click()
        box.click()
        page.locator("#cloud-note").fill("Check button")
        with page.expect_response(lambda r: r.url.endswith("/notes")) as saved:
            page.locator("#cloud-form button.dark").click()
        self.assertTrue(saved.value.ok, saved.value.text())
        note = saved.value.json()["note"]
        self.assertEqual(note["pin"]["element"]["selector"], "nav > button.cta")
        self.assertAlmostEqual(note["pin"]["point"][0], 55, places=1)
        self.assertAlmostEqual(note["pin"]["point"][1], 51, places=1)
        self.assertTrue(note["before"]["bytes"])
        page.reload(wait_until="networkidle")
        expect(page.locator(".cloud-marker")).to_be_visible()
        self.assertEqual(len(calls), 2)
        page.locator("#cloud-toggle").click()
        expect(page.frame_locator("#preview").get_by_role("heading")).to_be_visible()

    def test_opt_in_helper_loaded_after_iframe_is_ready(self):
        self.create(True)
        self.open(self.phone, '<body style="background:#1746b8"><h1>Phone review</h1></body>')
        expect(self.phone.locator("#live-capture-hint")).to_contain_text("cannot take a page snapshot")
        # A script loaded by the page itself after the initial load event misses a one-shot probe.
        self.phone.frame_locator("#preview").locator("body").evaluate("""(body, src) => new Promise((resolve,reject) => {
          const script = document.createElement('script');
          script.src = src; script.dataset.previewCapture = ''; script.onload = () => resolve(); script.onerror = reject;
          body.append(script);
        })""", self.script)
        expect(self.phone.locator("#live-capture-hint")).to_contain_text("Page capture is connected",timeout=2400)
        self.wait_scroll(self.phone, 0)

    def authorized_page(self):
        script = f'<script src="{self.script}" data-preview-capture defer></script>'
        return FIXTURE.replace("</head>", script + "</head>")

    def wait_scroll(self, page, y):
        for _ in range(80):
            if page.evaluate("() => window.reportedY") == y:
                return
            page.wait_for_timeout(50)
        self.fail("Preview did not report expected scroll")

    def mark_and_save(self, phone, guest, mobile):
        self.wait_scroll(phone, 0)
        frame = phone.frame_locator("#preview")
        frame.locator("body").evaluate("() => window.scrollTo(0, 180)")
        self.wait_scroll(phone, 180)
        if not mobile:
            phone.locator("[data-tool=draw]").click()
            box = phone.locator(".shape-canvas").bounding_box()
            phone.mouse.move(box["x"] + 80, box["y"] + 150)
            phone.mouse.down()
            phone.mouse.move(box["x"] + 175, box["y"] + 180, steps=10)
            phone.mouse.up()
            phone.locator("[data-tool=text]").click()
            phone.locator(".shape-canvas").click(position={"x": 170, "y": 240})
            phone.get_by_role("textbox", name="Drawing text").fill("Change this card")
            with phone.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/notes")) as saved:
                phone.locator("[data-tool=browse]").click()
            self.assertTrue(saved.value.ok)
            return saved.value.json()["note"]
        phone.locator("#client-mark" if guest else "#marker").tap()
        box = phone.locator(".shape-canvas").bounding_box()
        cdp = phone.context.new_cdp_session(phone)
        for kind, points in (("touchStart", [(80, 150)]), ("touchMove", [(120, 185)]),
                             ("touchMove", [(175, 160)]), ("touchEnd", [])):
            # End the stroke at rest so Chrome doesn't consume the next tap to stop a fling.
            if kind == "touchEnd":
                phone.wait_for_timeout(150)
            cdp.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": [
                {"x": box["x"] + x, "y": box["y"] + y} for x, y in points]})
        expect(phone.locator("#client-batch")).to_have_attribute("data-phase", "MARKUP_DIRTY")
        if guest:
            phone.locator("#client-text").click()
            expect(phone.locator("#client-text")).to_have_attribute("aria-pressed", "true")
            phone.locator("#place-text").tap(position={"x": 170, "y": 240})
            editor = phone.get_by_role("textbox", name="Canvas text")
            editor.fill("Change this card")
            editor.press("Enter")
        with phone.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/notes")) as saved:
            phone.locator("#client-batch-share").tap()
        self.assertTrue(saved.value.ok)
        note = saved.value.json()["note"]
        self.assertTrue(note["canvasComposited"])
        if guest:
            self.assertEqual(note["text"], "Change this card")
        self.assertGreater(note["before"]["bytes"], 0)
        self.assertEqual(note["pin"]["scroll"]["y"], 180)
        return note

    def check_image(self, field, note, guest):
        key = self.room["guest" if guest else "owner"]
        meta = note[field]
        url = self.origin + "/api/rooms/" + self.room["notebook_id"] + "/snapshots/" + meta["id"]
        response = self.phone.request.get(url, headers={"Authorization": "Bearer " + key})
        self.assertTrue(response.ok)
        pic = Image.open(io.BytesIO(response.body())).convert("RGB")
        self.assertEqual(pic.size, (meta["width"], meta["height"]))
        r, _, b = pic.getpixel((int(pic.width*.82), int(pic.height*.25)))
        self.assertGreater(b - r if field == "before" else r - b, 100)
        scale = pic.width / meta["viewport"]["width"]
        # A fresh render at scroll=0 would put the card at y=220, not y=40.
        # The original page margin must still be visible over the scrolled card.
        self.assertGreater(min(pic.getpixel((int(pic.width*.82), round(12*scale)))), 210)
        r, _, b = pic.getpixel((int(pic.width*.82), round(76*scale)))
        self.assertGreater(b - r if field == "before" else r - b, 100)
        if field == "before":
            # The gesture crosses an otherwise solid blue area. Check for the
            # composited ink/outline, not just JSON metadata or a page reload.
            ink = pic.crop(tuple(round(x*scale) for x in (70, 142, 188, 193)))
            self.assertTrue(any(max(rgb) < 90 or min(rgb) > 195 for _, rgb in ink.getcolors(ink.width * ink.height)))

    def local_bridge(self, solo):
        directory = Path(self.enterContext(tempfile.TemporaryDirectory()))
        page = directory / "index.html"
        page.write_text(FIXTURE, encoding="utf-8")
        upstream = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0),
                    partial(SimpleHTTPRequestHandler, directory=directory)))
        thread = Thread(target=upstream.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(upstream.shutdown)
        self.create(solo, upstream.server_port)
        bridge = subprocess.Popen(["node", "public/bridge.js", str(upstream.server_port),
                                   self.room["owner"], self.origin], stdout=subprocess.PIPE, text=True)
        def stop():
            bridge.terminate()
            try:
                bridge.wait(2)
            except subprocess.TimeoutExpired:
                bridge.kill()
                bridge.wait()
            bridge.stdout.close()
        self.addCleanup(stop)
        self.assertIn("Preview connected", bridge.stdout.readline())
        return page

    def test_owner_mobile_repin_clears_notes_and_restores_comparison_on_escape(self):
        for solo in (True, False):
            with self.subTest(solo=solo):
                self.local_bridge(solo)
                page = self.new_page()
                self.open(page, None)
                note = self.mark_and_save(page, False, True)
                page.locator("#toggle-notes").tap()
                expect(page.locator("#client-notes-backdrop")).to_be_visible()
                page.get_by_role("button", name="Locate pin").tap()
                action = page.locator("#repin-note")
                target = page.locator(".repin-overlay")
                action.tap()
                expect(target).to_be_focused()
                expect(page.locator("#review-panel")).to_be_hidden()
                page.keyboard.press("Escape")
                expect(target).to_have_count(0)
                expect(page.locator("#review-panel")).to_be_visible()
                expect(action).to_be_focused()
                action.tap()
                expect(page.locator("#client-notes-backdrop")).to_be_hidden()
                self.assertFalse(page.locator("#preview-wrap").evaluate("e => e.inert"))
                with page.expect_response(lambda r: r.request.method == "POST" and
                                          r.url.endswith("/" + note["id"] + "/repin")) as moved:
                    target.tap(position={"x": 140, "y": 130})
                self.assertTrue(moved.value.ok)
                expect(target).to_have_count(0)
                expect(page.locator("[data-live-pin]")).to_be_visible()
                page.close()

    def verify(self, solo, local=False, mobile=True):
        if local:
            index = self.local_bridge(solo)
            html = None
        else:
            self.create(solo)
            html = self.authorized_page()
        client = self.phone if mobile else self.new_page(False)
        self.open(client, html, "owner" if solo else "guest")
        frame = client.locator("#preview")
        if local:
            # Only SiteNote's first-party relay URL is hosted at the notebook
            # origin. Its sandbox still isolates the preview's document.
            self.assertTrue(frame.evaluate("f => new URL(f.src).origin === location.origin && "
                                           "new URL(f.src).pathname.startsWith('/preview/') && "
                                           "!f.sandbox.contains('allow-same-origin') && !f.contentDocument"))
        else:
            self.assertTrue(frame.evaluate("f => new URL(f.src).origin !== location.origin && !f.contentDocument"))
        before = self.mark_and_save(client, not solo, mobile)
        self.assertEqual(before["pin"]["scroll"]["y"], 180)
        self.assertGreater(before["before"]["bytes"], 0)
        self.check_image("before", before, not solo)
        if local:
            index.write_text(index.read_text().replace("#1746b8", "#ae191e"))
        owner = self.new_page(mobile)
        self.open(owner, html and html.replace("#1746b8", "#ae191e"))
        self.wait_scroll(owner, 0)
        if not owner.get_by_role("button", name="Mark fixed").is_visible():
            owner.locator("#toggle-notes").click()
        expect(owner.get_by_role("button", name="Mark fixed")).to_be_visible()
        # Client and developer layouts reserve different space. Match the saved
        # pane, including the desktop notes sidebar, before marking fixed.
        for _ in range(0 if solo and not mobile else 4):
            box = owner.locator("#preview").bounding_box()
            dx = before["viewport"]["width"] - round(box["width"])
            dy = before["viewport"]["height"] - round(box["height"])
            if not dx and not dy:
                break
            owner.set_viewport_size({"width": owner.viewport_size["width"] + dx,
                                     "height": owner.viewport_size["height"] + dy})
        owner.frame_locator("#preview").locator("body").evaluate("() => window.scrollTo(0, 180)")
        self.wait_scroll(owner, 180)
        owner.get_by_role("button", name="Mark fixed").click()
        if solo and not mobile:
            pane = owner.locator("#preview").bounding_box()
            self.assertEqual(round(pane["width"]), before["viewport"]["width"])
            self.assertEqual(round(pane["height"]), before["viewport"]["height"])
        owner.locator("#capture-preview-button").click()
        owner.locator("#confirm-crop").check()
        with owner.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/notes/" + before["id"])) as saved:
            owner.locator("#confirm-action").click()
        self.assertTrue(saved.value.ok)
        note = saved.value.json()["note"]
        self.assertEqual(note["before"]["id"], before["before"]["id"])
        self.assertEqual(note["status"], "fixed")
        self.assertEqual(note["role"], "owner" if solo else "guest")
        self.assertEqual(note["after"]["viewport"], note["before"]["viewport"])
        self.check_image("after", note, not solo)
        fresh = self.new_page(mobile)
        self.open(fresh, html, "owner" if solo else "guest")
        if not fresh.get_by_role("button", name="Compare snapshots").is_visible():
            fresh.locator("#toggle-notes" if solo else "#client-notes").click()
        fresh.get_by_role("button", name="Compare snapshots").click()
        images = fresh.locator("#compare-body img")
        expect(images).to_have_count(2)
        self.assertTrue(images.evaluate_all("async imgs => {await Promise.all(imgs.map(img=>img.decode()));return imgs.every(img=>img.naturalWidth>0)}"))

    def test_owned_zephyr_guest_before_and_owner_after(self):
        self.verify(False)

    def test_owned_slate_before_and_after(self):
        self.verify(True)

    def test_local_slate_mobile(self):
        self.verify(True, local=True)

    def test_local_slate_desktop(self):
        self.verify(True, local=True, mobile=False)

    def test_local_box_targets_button_and_exposes_crop(self):
        index = self.local_bridge(True)
        index.write_text("""<!doctype html><h1>Phone review</h1>
            <button id="watch" class="demo" style="position:absolute;left:100px;top:130px;width:120px;height:40px">
            <span>Watch demo</span></button><details style="position:absolute;top:190px">
            <summary>Engineering details</summary></details>""", encoding="utf-8")
        page = self.new_page(False)
        self.open(page, None)
        page.get_by_role("button", name="Shapes", exact=True).click()
        page.get_by_role("button", name="Rectangle", exact=True).click()
        canvas = page.locator(".shape-canvas").bounding_box()
        page.mouse.move(canvas["x"] + 80, canvas["y"] + 120)
        page.mouse.down()
        page.mouse.move(canvas["x"] + 240, canvas["y"] + 180, steps=8)
        page.mouse.up()
        with page.expect_response(lambda r: r.request.method == "PUT" and "kind=crop" in r.url, timeout=15000) as crop:
            with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/notes")) as saved:
                page.locator("[data-tool=browse]").click()
        self.assertTrue(crop.value.ok)
        pin = saved.value.json()["note"]["pin"]
        self.assertTrue(pin["dom"]["available"])
        dom = pin["dom"]["dom_context"]
        self.assertEqual((dom["tag"], dom["text"], dom["selector"]), ("button", "Watch demo", "#watch"))
        self.assertEqual(dom["attributes"]["class"], ["demo"])
        mark = pin["marks"][0]
        for point, expected in [(mark["from"], (80,120)), (mark["to"], (240,180)), (pin["point"], (160,150))]:
            for component, dimension, px in zip(point, ("width","height"), expected):
                self.assertAlmostEqual(component * canvas[dimension] / 100, px, delta=2)

    def test_local_long_page_captures_scrolled_section_without_a_picker(self):
        index = self.local_bridge(True)
        index.write_text("""<!doctype html><body style="margin:0">
            <section style="height:8000px;overflow:hidden;background:red">""" +
            "<div><span>Earlier content</span></div>" * 5000 +
            """</section><main style="height:200vh;background:#1746b8">
            <h1 style="margin:0">Phone review</h1></main></body>""", encoding="utf-8")
        page = self.browser.new_page(viewport={"width":1200,"height":880})
        page.add_init_script("""window.prompts = 0;
            navigator.mediaDevices.getDisplayMedia = async () => { window.prompts++; throw Error('unexpected picker'); }""")
        page.goto(self.origin + "/owner/" + self.room["owner"], wait_until="networkidle")
        frame = page.locator("#preview").element_handle().content_frame()
        frame.evaluate("window.scrollTo(0,8000)")
        expect(page.frame_locator("#preview").get_by_role("heading")).to_be_in_viewport()
        note = self.share_logo_note(page)
        self.assertEqual(page.evaluate("window.prompts"), 0)
        res = page.request.get(self.origin + "/api/rooms/" + self.room["notebook_id"] +
            "/snapshots/" + note["before"]["id"], headers={"Authorization": "Bearer " + self.room["owner"]})
        self.assertTrue(res.ok)
        image = Image.open(io.BytesIO(res.body())).convert("RGB")
        red, _, blue = image.getpixel((50, 140))
        self.assertGreater(blue - red, 100)

    def test_owned_slate_desktop(self):
        self.verify(True, mobile=False)

    def logo_page(self, markup, tab=False):
        index = self.local_bridge(False)
        Image.new("RGB", (32, 32), "red").save(index.parent / "fallback.png")
        url = "https://www.python.org/static/img/python-logo.png"
        url_2x = url + "?asset-density=2"
        index.write_text('<h1>Phone review</h1>' + markup.replace("LOGO", url).replace("RETINA", url_2x), encoding="utf-8")
        if tab:
            browser = self.playwright.chromium.launch(channel="chromium", args=["--auto-accept-this-tab-capture"])
            self.addCleanup(browser.close)
            page = browser.new_page(viewport={"width": 1200, "height": 900})
        else:
            page = self.new_page(False)
        if os.getenv("SITENOTE_REAL_LOGO") != "1":
            variants = {}
            for candidate, scale in ((url, 1), (url_2x, 2)):
                data = io.BytesIO()
                Image.new("RGB", (580 * scale, 164 * scale), "#2255aa").save(data, "PNG")
                variants[candidate] = data.getvalue()
            # A no-CORS <img> can render while JS cannot read the same resource.
            # Playwright may synthesize permissive headers on intercepted fetches;
            # model the failed cross-origin read explicitly, not just an absent header.
            def public_logo(route):
                if route.request.resource_type in ("fetch", "xhr"):
                    return route.abort("accessdenied")
                route.fulfill(content_type="image/png", body=variants[route.request.url])
            page.route(url, public_logo)
            page.route(url_2x, public_logo)
        with page.expect_response(lambda r: r.url == url) as response:
            page.goto(self.origin + "/r/" + self.room["guest"], wait_until="networkidle")
        self.assertTrue(response.value.ok)
        self.assertNotIn("access-control-allow-origin", response.value.headers)
        return page

    def test_external_picture(self):
        page = self.logo_page("""
            <img id="direct" src="LOGO"><img id="set" srcset="LOGO 1x, RETINA 2x">
            <picture><source srcset="/fallback.png 2x, LOGO 1x"><img id="mixed" src="/fallback.png"></picture>
            <picture><source src="LOGO"><img id="src" src="/fallback.png"></picture>
            <picture><img id="later" src="/fallback.png"><source srcset="LOGO"></picture>
            <picture><source srcset="/fallback.png"><img id="local" src="/fallback.png"></picture>""")
        frame = page.frame_locator("#preview")
        for selector in ["#direct", "#set", "#mixed", "#src", "#later"]:
            img = frame.locator(selector)
            self.assertIsNone(img.get_attribute("crossorigin"))
            if selector in ["#direct", "#set", "#mixed"]:
                expect(img).to_have_js_property("naturalWidth", 580)
                expect(img).to_be_visible()
        expect(frame.locator("#local")).to_have_attribute("crossorigin", "anonymous")

    def share_logo_note(self, page, expect_image=True, share_tab=False):
        page.locator("[data-tool=text]").click()
        page.locator(".shape-canvas").click(position={"x": 640, "y": 260})
        page.get_by_role("textbox", name="Drawing text").fill("Check logos")
        if not expect_image:
            page.locator("[data-tool=browse]").click()
            self.expect_private_draft(page)
            return
        if share_tab:
            page.locator("[data-tool=browse]").click()
            self.expect_private_draft(page)
        try:
            with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/notes"), timeout=20000) as saved:
                page.locator("#client-batch-share-tab" if share_tab else "[data-tool=browse]").click()
        except Exception as error:
            status = page.locator("#client-batch-message").text_content()
            raise AssertionError(f"No note was submitted: {status}") from error
        self.assertTrue(saved.value.ok)
        return saved.value.json()["note"]

    def test_relay_assets_embed_without_tab(self):
        index = self.local_bridge(False)
        Image.new("RGB", (60, 60), "#1255cc").save(index.parent / "blue.png")
        index.write_text("""<style>body{margin:0} img,div{display:block;width:120px;height:120px}</style>
            <picture><source srcset="/blue.png"><img src="/blue.png"></picture>
            <div style="background-image:url('/blue.png')"></div>
            <h1>Phone review</h1>""", encoding="utf-8")
        page = self.new_page(False)
        self.open(page, None, "guest")
        note = self.share_logo_note(page)
        res = page.request.get(self.origin + "/api/rooms/" + self.room["notebook_id"] +
            "/snapshots/" + note["before"]["id"], headers={"Authorization": "Bearer " + self.room["guest"]})
        self.assertTrue(res.ok)
        image = Image.open(io.BytesIO(res.body())).convert("RGB")
        for y in (50, 170):
            red, _, blue = image.getpixel((50, y))
            self.assertGreater(blue - red, 100)

    def test_non_cors_logo_without_tab(self):
        page = self.logo_page('<img src="LOGO">')
        expect(page.frame_locator("#preview").locator("img")).to_have_js_property("naturalWidth", 580)
        self.share_logo_note(page, expect_image=False)
        expect(page.locator("#client-batch-message")).to_contain_text("Visible image could not be captured")

    def test_non_cors_background_without_tab(self):
        page = self.logo_page('<div style="width:580px;height:164px;background:url(LOGO)"></div>')
        self.share_logo_note(page, expect_image=False)
        expect(page.locator("#client-batch-message")).to_contain_text("Visible background image could not be captured")

    def test_non_cors_logos_current_tab_pixels(self):
        page = self.logo_page("""<style>body{margin:0} h1{display:none}img,div{display:block;width:580px;height:164px}</style>
            <img src="LOGO"><img srcset="LOGO 1x, RETINA 2x">
            <picture><source srcset="LOGO"><img src="/fallback.png"></picture>
            <div style="background:url(LOGO)"></div>""", tab=True)
        errors = []
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        for img in page.frame_locator("#preview").locator("img").all():
            expect(img).to_have_js_property("naturalWidth", 580)
        note = self.share_logo_note(page, share_tab=True)
        self.assertTrue(any("Incomplete snapshot" in message for message in errors))
        res = page.request.get(self.origin + "/api/rooms/" + self.room["notebook_id"] +
            "/snapshots/" + note["before"]["id"], headers={"Authorization": "Bearer " + self.room["guest"]})
        self.assertTrue(res.ok)
        image = Image.open(io.BytesIO(res.body()))
        self.assertEqual(image.format, "WEBP")
        if output := os.getenv("SITENOTE_LOGO_WEBP"):
            Path(output).write_bytes(res.body())
        for row in range(4):
            region = image.convert("RGB").crop((0, row*164, 580, (row+1)*164))
            self.assertGreater(sum(count for count, (r, g, b) in region.getcolors(580*164) if b-r > 35), 2000, row)

    def test_unreadable_visible_canvas_reports_failure(self):
        index = self.local_bridge(False)
        Image.new("RGB", (16, 16), "#1746b8").save(index.parent / "tile.png")
        index.write_text("""<h1>Phone review</h1><canvas></canvas>
          <img id="explicit" crossorigin="use-credentials" hidden src="/tile.png">
          <script>
            const tile = new Image();
            tile.onload = () => {
              const context = document.querySelector('canvas').getContext('2d');
              context.drawImage(tile, 0, 0);
              try { context.getImageData(0,0,1,1); }
              catch { document.body.dataset.tainted = 'yes'; }
            };
            // Simulate a page loading an image without CORS after parsing.
            tile.setAttributeNS(null, 'src', new URL('tile.png', location.href).href);
          </script>""", encoding="utf-8")
        page = self.new_page(False)
        errors = []
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        self.open(page, None, "guest")
        frame = page.frame_locator("#preview")
        expect(frame.locator("#explicit")).to_have_attribute("crossorigin", "use-credentials")
        expect(frame.locator("body")).to_have_attribute("data-tainted", "yes")
        page.locator("[data-tool=text]").click()
        page.locator(".shape-canvas").click(position={"x": 170, "y": 240})
        page.get_by_role("textbox", name="Drawing text").fill("Unreadable canvas")
        page.locator("[data-tool=browse]").click()
        self.expect_private_draft(page)
        expect(page.locator("#client-batch-message")).to_contain_text("Cannot read visible canvas")
        self.assertTrue(any("Cannot read visible canvas" in item for item in errors))

    def test_parser_canvas(self):
        self.canvas_guest_and_owner('<img hidden id="tile" src="/tile.png">')

    def test_parser_srcset_canvas(self):
        self.canvas_guest_and_owner('<img hidden id="tile" srcset="/tile.png 1x, /tile.png 2x">')

    def test_local_canvas_guest_and_owner(self):
        self.canvas_guest_and_owner("")

    def canvas_guest_and_owner(self, markup):
        index = self.local_bridge(False)
        Image.new("RGB", (16, 16), "#1746b8").save(index.parent / "tile.png")
        index.write_text(FIXTURE.replace('background:#1746b8;', 'background:black;position:relative;')
                         .replace('</article>', """<canvas width="400" height="420"
            style="position:absolute;inset:0;width:100%;height:100%"></canvas></article>
            """ + markup + """<script>
              const tile = document.getElementById('tile') || new Image();
              const paint = () => {
                document.querySelector('canvas').getContext('2d').drawImage(tile,0,0,400,420);
                document.body.dataset.drawn = 'yes';
              };
              tile.onload = paint;
              if (!tile.id) tile.src = '/tile.png';
              else if (tile.complete) paint();
            </script>"""), encoding="utf-8")
        # Simulate a phone that silently emits PNG for WebP and lacks bitmap decoding.
        self.phone.add_init_script("""const encode = HTMLCanvasElement.prototype.toBlob;
          HTMLCanvasElement.prototype.toBlob = function(cb,type,q) {
            return encode.call(this, cb, type === 'image/webp' ? 'image/png' : type, q);
          };
          if (self === top) window.createImageBitmap = undefined;""")
        self.open(self.phone, None, "guest")
        frame = self.phone.frame_locator("#preview")
        expect(frame.locator("body")).to_have_attribute("data-drawn", "yes")
        note = self.mark_and_save(self.phone, True, True)
        self.check_image("before", note, True)
        owner = self.new_page(False)
        self.open(owner, None)
        game = owner.frame_locator("#preview")
        expect(game.locator("body")).to_have_attribute("data-drawn", "yes")
        game.locator("body").evaluate("() => window.scrollTo(0, 180)")
        self.wait_scroll(owner, 180)
        if not owner.get_by_role("button", name="Mark fixed").is_visible():
            owner.locator("#toggle-notes").click()
        owner.get_by_role("button", name="Mark fixed").click()
        owner.locator("#capture-preview-button").click()
        owner.locator("#confirm-crop").check()
        with owner.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/notes/" + note["id"])) as saved:
            owner.locator("#confirm-action").click()
        self.assertTrue(saved.value.ok)
        after = saved.value.json()["note"]["after"]
        response = self.phone.request.get(self.origin + "/api/rooms/" + self.room["notebook_id"] +
            "/snapshots/" + after["id"], headers={"Authorization": "Bearer " + self.room["guest"]})
        pic = Image.open(io.BytesIO(response.body()))
        self.assertEqual(pic.format, "WEBP")
        r, _, b = pic.convert("RGB").getpixel((pic.width // 2, pic.height // 4))
        self.assertGreater(b - r, 100)

    def test_local_zephyr_mobile(self):
        self.verify(False, local=True)

    def test_local_zephyr_desktop(self):
        self.verify(False, local=True, mobile=False)

    def test_owned_zephyr_desktop(self):
        self.verify(False, mobile=False)

    def expect_private_draft(self, page):
        expect(page.locator("#client-batch-message")).to_contain_text("Draft not shared", timeout=20000)
        expect(page.locator("#client-batch")).to_have_attribute("data-phase", "MARKUP_DIRTY")
        expect(page.locator("#client-batch-retry-capture")).to_be_visible()
        expect(page.locator("#client-batch-attach")).to_be_visible()
        self.assertEqual(page.request.get(self.origin + "/api/session/" + self.room["owner"]).json()["notes"], [])

    def test_ordinary_framed_desktop_without_tab_permission(self):
        self.create(False)
        page = self.new_page(False)
        self.open(page, "<h1>Phone review</h1><p>Ordinary preview.</p>", "guest")
        self.assertTrue(page.locator("#preview").evaluate("frame => frame.contentDocument === null"))
        page.locator("[data-tool=text]").click()
        page.locator(".shape-canvas").click(position={"x": 170, "y": 240})
        page.get_by_role("textbox", name="Drawing text").fill("Desktop URL")
        page.locator("[data-tool=browse]").click()
        self.expect_private_draft(page)
