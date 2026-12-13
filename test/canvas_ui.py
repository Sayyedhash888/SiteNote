"""Run against a local Worker. This test includes a 31-second private drafting check."""
import json
import os
import secrets
import subprocess
import tempfile
import unittest
from pathlib import Path
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

class CanvasReviewTest(unittest.TestCase):
    def setUp(self):
        self.origin = os.getenv("SITENOTE_TEST_ORIGIN", "http://127.0.0.1:8787")
        self.browser = self.enterContext(sync_playwright()).chromium.launch(executable_path=os.getenv("SITENOTE_TEST_CHROMIUM"))
        self.addCleanup(self.browser.close)
        self.owner = self.browser.new_page(viewport={"width": 1340, "height": 900})
        self.client = self.browser.new_page(viewport={"width": 1060, "height": 820})
        self.client.on("dialog", lambda dialog: dialog.accept())
        self.errors = []
        for page in (self.owner, self.client):
            page.on("pageerror", lambda error: self.errors.append(str(error)))

    def notebook(self, source, mode="client_review"):
        self.dev_key = "sn_dev_" + secrets.token_urlsafe(32)
        response = self.owner.request.post(self.origin + "/api/notebooks/open-or-create",
                                           headers={"Authorization": "Bearer " + self.dev_key,
                                                    "Idempotency-Key": str(uuid4())},
                                           data={"project_name": "Canvas " + uuid4().hex[:8], "mode": mode,
                                                 "preview_source": source, "raw_source": "https://example.com/example"})
        self.assertEqual(response.status, 200, response.text())
        self.room = response.json()
        return self.room

    def open_party(self, role, page):
        path = "/owner/" if role == "owner" else "/r/"
        page.goto(self.origin + path + self.room[role], wait_until="networkidle")
        expect(page.locator("[data-tool=draw]")).to_be_visible()
        expect(page.frame_locator("#preview").get_by_text("Canvas preview fixture")).to_be_visible(timeout=15000)

    def load_shapes(self, route="/"):
        return self.owner.request.get(self.origin + "/api/notebooks/" + self.room["notebook_id"] + "/canvas",
                                      params={"route": route},
                                      headers={"Authorization": "Bearer " + self.room["owner"]}).json()["shapes"]

    def notes(self):
        return self.owner.request.get(self.origin + "/api/session/" + self.room["owner"]).json()["notes"]

    def drag(self, page, x, y, xp, yp):
        box = page.locator(".shape-canvas").bounding_box()
        page.mouse.move(box["x"] + x, box["y"] + y)
        page.mouse.down()
        page.mouse.move(box["x"] + xp, box["y"] + yp, steps=9)
        page.mouse.up()

    def tool(self, page, key):
        button = page.locator("[data-tool=" + key + "]")
        if not button.is_visible():
            page.get_by_role("button", name="More drawing tools").click()
        button.click()

    def serve_scrollable_live_site(self, page):
        original = "https://example.com/example"
        other = "https://example.com/other"
        widget = self.origin + '/sitenote-widget.js'
        bundle = page.request.get(widget).body()
        page.route(widget, lambda route: route.fulfill(content_type="text/javascript", body=bundle))
        page.route(original, lambda route: route.fulfill(content_type="text/html", body=
            '<style>body{height:300vh}</style><h1>Canvas preview fixture</h1><a href="/other">Next page</a>'
            f'<script src="{widget}" data-preview-capture></script>'))
        page.route(other, lambda route: route.fulfill(content_type="text/html", body='<h1>Other page</h1>'))
        page.add_init_script("""navigator.mediaDevices.getDisplayMedia = () => { throw Error('Capture unavailable'); };
            window.addEventListener('message', event => {
                if (event.data?.type === 'sitenote:preview-view') window.reportedScroll = event.data.y;
            });""")

    def test_live_url_marker_and_text_follow_document_scroll_with_widget(self):
        self.notebook("live_url")
        self.serve_scrollable_live_site(self.client)
        self.open_party("guest", self.client)
        frame = self.client.frame_locator("#preview")
        frame.locator('body').evaluate("() => window.scrollTo(0, 100)")
        self.client.wait_for_function("window.reportedScroll === 100")
        self.tool(self.client, "draw")
        self.drag(self.client, 100, 140, 190, 155)
        self.tool(self.client, "text")
        self.client.locator(".shape-canvas").click(position={"x": 230, "y": 200})
        self.client.get_by_role("textbox", name="Drawing text").fill("Keep this on the preview")
        self.tool(self.client, "browse")
        expect(self.client.locator("#client-notes-count")).to_have_text("1")
        expect(self.client.locator(".captured-preview")).to_be_hidden()
        canvas = self.client.locator(".shape-canvas")

        def painted(x, y, width, height):
            return canvas.evaluate("""(canvas, [x, y, w, h]) => {
                const scale = canvas.width / canvas.clientWidth;
                return canvas.getContext('2d').getImageData(x * scale, y * scale, w * scale, h * scale)
                    .data.some((value, index) => index % 4 === 3 && value > 0);
            }""", [x, y, width, height])

        self.assertTrue(painted(95, 130, 100, 40), "marker is missing in Browse")
        self.assertTrue(painted(220, 190, 160, 45), "text is missing in Browse")
        shapes = self.load_shapes('/example')
        self.assertEqual(len(shapes), 2)
        self.assertTrue(all(shape['anchor']['scrollY'] > 0 for shape in shapes))
        frame.locator('body').evaluate("() => window.scrollTo(0, 200)")
        self.client.wait_for_function("""() => {
            const canvas = document.querySelector('.shape-canvas');
            const scale = canvas.width / canvas.clientWidth;
            return canvas.getContext('2d').getImageData(95 * scale, 30 * scale, 100 * scale, 40 * scale)
                .data.some((value, index) => index % 4 === 3 && value > 0);
        }""")
        self.assertFalse(painted(95, 130, 100, 40), "marker stayed fixed to the viewport")
        self.assertTrue(painted(220, 90, 160, 45), "text did not move with the document")
        frame.locator('body').evaluate("() => window.scrollTo(0, 800)")
        self.client.wait_for_function("""() => {
            const canvas = document.querySelector('.shape-canvas');
            return !canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
                .data.some((value, index) => index % 4 === 3 && value > 0);
        }""")
        frame.locator('body').evaluate("() => window.scrollTo(0, 100)")
        self.client.wait_for_function("""() => {
            const canvas = document.querySelector('.shape-canvas');
            const scale = canvas.width / canvas.clientWidth;
            return canvas.getContext('2d').getImageData(95 * scale, 130 * scale, 100 * scale, 40 * scale)
                .data.some((value, index) => index % 4 === 3 && value > 0);
        }""")
        self.client.reload(wait_until="networkidle")
        expect(self.client.frame_locator("#preview").get_by_role("link", name="Next page")).to_be_visible()
        self.client.wait_for_function("document.querySelector('.shape-canvas').getContext('2d').getImageData(0, 0, document.querySelector('.shape-canvas').width, document.querySelector('.shape-canvas').height).data.some((value, i) => i % 4 === 3 && value > 0)")
        frame = self.client.frame_locator("#preview")
        frame.get_by_role("link", name="Next page").click()
        expect(frame.get_by_role("heading", name="Other page")).to_be_visible()
        self.assertFalse(painted(95, 130, 100, 40), "marker appeared on an unrelated page")
        self.assertFalse(painted(220, 190, 160, 45), "text appeared on an unrelated page")

    def test_live_url_phone_text_stays_visible_above_the_keyboard_and_draft_controls(self):
        self.notebook("live_url")
        phone = self.browser.new_page(viewport={"width": 390, "height": 780}, has_touch=True, is_mobile=True)
        phone.route("https://example.com/example", lambda route: route.fulfill(
            content_type="text/html", body="<h1>Canvas preview fixture</h1>"))
        phone.add_init_script("Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {value: undefined})")
        self.open_party("guest", phone)
        phone.locator("#client-text").tap()
        phone.locator("#place-text").tap(position={"x": 175, "y": 240})
        editor = phone.get_by_role("textbox", name="Canvas text")
        expect(editor).to_be_focused()
        # Chromium emulation does not open an OS keyboard. Simulate Android's
        # smaller visual viewport with its layout viewport left unchanged.
        phone.evaluate('''() => {
            Object.defineProperty(visualViewport, 'height', { value: 510, configurable: true });
            visualViewport.dispatchEvent(new Event('resize'));
        }''')
        phone.keyboard.insert_text("Visible draft")
        expect(editor).to_have_value("Visible draft")
        expect(editor).to_be_focused()
        editor_box = editor.bounding_box()
        self.assertGreaterEqual(editor_box["x"], 0)
        self.assertLessEqual(editor_box["x"] + editor_box["width"], 390)
        self.assertLessEqual(editor_box["y"] + editor_box["height"],
                             phone.locator("#client-batch").bounding_box()["y"])
        self.assertTrue(editor.evaluate('''el => {
            const r = el.getBoundingClientRect();
            return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el;
        }'''))
        editor.press("Enter")
        phone.evaluate("delete visualViewport.height; visualViewport.dispatchEvent(new Event('resize'))")
        phone.locator("#client-batch-share").tap()
        self.expect_private_draft(phone)

    def test_live_url_phone_marks_follow_document_scroll_with_widget(self):
        self.notebook("live_url")
        page = self.browser.new_page(viewport={"width": 390, "height": 750}, has_touch=True)
        self.serve_scrollable_live_site(page)
        page.goto(self.origin + '/r/' + self.room['guest'], wait_until='networkidle')
        page.wait_for_function("window.reportedScroll === 0")
        box = page.locator('#preview').bounding_box()
        page.locator('#client-mark').click()
        page.mouse.move(box['x'] + 50, box['y'] + 160)
        page.mouse.down()
        page.mouse.move(box['x'] + 150, box['y'] + 170, steps=8)
        page.mouse.up()
        page.locator('#client-text').click()
        page.locator('#place-text').click()
        page.get_by_role('textbox', name='Canvas text').fill('Hero feedback')
        page.locator('#client-browse').click()
        expect(page.locator('#client-notes-count')).to_have_text('1')
        stroke = page.locator('.saved-markup polyline').first
        label = page.locator('.saved-markup .snapshot-text')
        expect(stroke).to_be_visible()
        expect(label).to_have_text('Hero feedback')
        expect(label).to_be_visible()
        selectors = ['.saved-markup polyline', '.saved-markup .snapshot-text']
        previous_top = page.evaluate('selectors => selectors.map(selector => document.querySelector(selector).getBoundingClientRect().top)', selectors)
        frame = page.frame_locator('#preview')
        frame.locator('body').evaluate("() => window.scrollTo(0, 100)")
        page.wait_for_function("""([selectors, tops]) => selectors
            .every((selector, i) => document.querySelector(selector)?.getBoundingClientRect().top < tops[i] - 85)""",
            arg=[selectors, previous_top])

    def test_live_url_browse_keeps_the_first_marks_after_tab_sharing_resizes_the_preview(self):
        self.notebook("live_url")
        page = self.client
        page.route('https://example.com/example', lambda route: route.fulfill(content_type='text/html', body="""
            <style>body{height:300vh}</style><h1>Canvas preview fixture</h1>
            <script>window.addEventListener('scroll', () => parent.postMessage({ fixtureScroll: scrollY }, '*'));</script>
        """))
        page.add_init_script("""if (window === top) {
            let handle, scroll = 0, previousHeight;
            window.capturePrompts = 0;
            window.addEventListener('message', event => { if (event.data?.fixtureScroll >= 0) scroll = event.data.fixtureScroll; });
            navigator.mediaDevices.setCaptureHandleConfig = config => { handle = config.handle; };
            navigator.mediaDevices.getDisplayMedia = () => {
                window.capturePrompts++;
                const wrap = document.getElementById('preview-wrap');
                previousHeight = wrap.clientHeight;
                wrap.style.height = (previousHeight - 36) + 'px';
                const source = document.createElement('canvas');
                const selected = source.captureStream(30);
                const track = selected.getVideoTracks()[0];
                Object.assign(track, { getSettings: () => ({displaySurface: 'browser'}),
                    getCaptureHandle: () => ({handle}), cropTo() {} });
                source.getContext('2d').fillRect(0, 0, source.width, source.height);
                return selected;
            };
            window.CropTarget = { fromElement: element => element };
            window.ImageCapture = class {
                async grabFrame() {
                    const canvas = document.createElement('canvas');
                    const {width, height} = document.querySelector('#preview').getBoundingClientRect();
                    canvas.width = Math.round(width); canvas.height = previousHeight || Math.round(height);
                    previousHeight = undefined;
                    const ctx = canvas.getContext('2d');
                    ctx.fillStyle = '#f8f8f8'; ctx.fillRect(0, 0, width, height);
                    for (let row = 0; row < 78; row++) {
                        for (let col = 0; col < 17; col++) {
                            const seed = Math.imul(row * 97 + col + 911, 1597334677);
                            const pattern = Math.imul(seed ^ (seed >>> 16), 0x85ebca6b) >>> 0;
                            ctx.fillStyle = pattern & 0x10000 ? '#111' : '#bbb';
                            ctx.fillRect(col * width / 17, row * 22 - scroll, width / 60 + pattern % 18, 9 + pattern % 6);
                        }
                    }
                    return createImageBitmap(canvas);
                }
            };
        }""")
        self.open_party('guest', page)
        self.tool(page, 'draw')
        self.drag(page, 100, 140, 190, 155)
        self.tool(page, 'text')
        page.locator('.shape-canvas').click(position={'x': 230, 'y': 200})
        page.get_by_role('textbox', name='Drawing text').fill('Keep this on the hero')
        self.tool(page, 'browse')
        expect(page.locator('#client-notes-count')).to_have_text('1')
        expect(page.locator('.captured-preview')).to_be_hidden()
        self.assertTrue(self.notes()[0].get('before'), 'first note lost its screenshot after tab sharing')

        page.evaluate("""() => { window.markVisible = ([x, y, w, h]) => {
            const canvas = document.querySelector('.shape-canvas');
            const scale = canvas.width / canvas.clientWidth;
            return canvas.getContext('2d').getImageData(x * scale, y * scale, w * scale, h * scale)
                .data.some((value, i) => i % 4 === 3 && value > 0);
        }; }""")
        page.wait_for_function('() => markVisible([95, 130, 100, 40]) && markVisible([220, 190, 160, 45])')
        body = page.frame_locator('#preview').locator('body')
        body.evaluate('() => scrollTo(0, 100)')
        page.wait_for_function('() => !markVisible([95, 130, 100, 40]) && markVisible([95, 30, 100, 40]) && markVisible([220, 90, 160, 45])')
        body.evaluate('() => scrollTo(0, 850)')
        page.wait_for_function('() => !markVisible([0, 0, 390, 500])')
        body.evaluate('() => scrollTo(0, 0)')
        page.wait_for_function('() => markVisible([95, 130, 100, 40]) && markVisible([220, 190, 160, 45])')
        self.assertEqual(page.evaluate('capturePrompts'), 1)

    def test_pointerup_before_first_paint_preserves_each_turn_and_pen_pressure(self):
        self.notebook("live_url", "flight_deck")
        page = self.owner
        self.serve_scrollable_live_site(page)
        self.open_party("owner", page)
        self.tool(page, "draw")
        canvas = page.locator(".shape-canvas")
        bounds = canvas.bounding_box()
        x, y = bounds["x"] + 75, bounds["y"] + 110
        canvas.evaluate("""c => c.addEventListener('pointerdown', e => window.testPointer = e.pointerId, {once:true})""")
        page.mouse.move(x, y)
        page.mouse.down()
        # All these moves and pointerup finish in one JS turn. There cannot be
        # an animation-frame paint between them. Each turn must still be saved.
        canvas.evaluate("""(c, [x,y]) => {
          const dispatch = (type, dx, dy, pressure) => c.dispatchEvent(new PointerEvent(type, {
            bubbles:true, pointerId:window.testPointer, pointerType:'pen', isPrimary:true,
            clientX:x+dx, clientY:y+dy, pressure, buttons:type === 'pointerup' ? 0 : 1 }));
          for (let i = 1; i <= 8; i++) dispatch('pointermove', i*10, i%2 ? 20 : -20, i%2 ? .2 : .8);
          dispatch('pointerup', 80, -20, 0);
        }""", [x,y])
        page.mouse.up()
        with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/notes")) as saved:
            page.locator("#client-batch-share").click()
        self.assertTrue(saved.value.ok)
        shape, = self.load_shapes("/example")
        self.assertEqual(shape["type"], "draw")
        points = shape["props"]["points"]
        self.assertEqual(len(points), 9)
        for i, (px, py, pressure) in enumerate(points):
            self.assertAlmostEqual(px, i / 8, places=3)
            self.assertAlmostEqual(py, .5 if i == 0 else (1 if i % 2 else 0), places=3)
            self.assertAlmostEqual(pressure, .65 if i == 0 else (.2 if i % 2 else .8), places=3)

    def test_private_drafts_composite_capture_all_shapes_and_per_actor_undo(self):
        self.client.add_init_script("""window.tabCaptureCalls = 0;
            navigator.mediaDevices.getDisplayMedia = () => { window.tabCaptureCalls++; throw Error('Unexpected tab capture'); };""")
        self.notebook("file_folder")
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        site = folder / "site"
        site.mkdir()
        (site / "index.html").write_text(
            "<!doctype html><style>body{background:white}</style><h1>Canvas preview fixture</h1>", encoding="utf-8")
        launcher = folder / "bridge.cjs"
        launcher.write_bytes(self.owner.request.get(self.origin + "/bridge.js").body())
        bridge = subprocess.Popen(["node", str(launcher), "--dir", str(site), self.room["owner"], self.origin],
                                  stdout=subprocess.DEVNULL)
        self.addCleanup(bridge.wait)
        self.addCleanup(bridge.terminate)

        frames = []
        self.owner.on("websocket", lambda ws: ws.on("framereceived", lambda data: frames.append(data)))
        self.open_party("owner", self.owner)
        self.open_party("guest", self.client)
        post_requests = []
        self.client.on("request", lambda request: post_requests.append(request) if request.method == "POST" else None)

        self.tool(self.client, "select")
        self.tool(self.client, "browse")
        self.client.keyboard.press("r")
        self.client.locator(".shape-canvas").click(position={"x": 65, "y": 90})
        self.tool(self.client, "browse")
        self.tool(self.client, "draw")
        self.drag(self.client, 70, 100, 150, 125)
        self.client.keyboard.press("Control+z")
        self.tool(self.client, "browse")
        self.assertEqual(self.notes(), [])
        self.assertEqual(post_requests, [])

        ins = self.client.locator(".shape-inspector")
        choices = [("Rectangle", "draw", "none"), ("Rounded rectangle", "solid", "semi"),
                   ("Ellipse", "dashed", "solid"), ("Triangle", "dotted", "pattern"),
                   ("Diamond", "solid", "none"), ("Pill", "draw", "semi"), ("Star", "dotted", "solid"),
                   ("Callout", "dashed", "pattern"), ("Check box", "solid", "none"), ("X box", "solid", "none"),
                   ("Line", "dashed", "none")]
        for index, (name, dash, fill) in enumerate(choices):
            self.tool(self.client, "geo")
            self.client.locator(".shape-picker").get_by_role("button", name=name, exact=True).click()
            ins.locator('[title="Stroke"]').select_option(dash)
            if name != "Line":
                ins.locator('[title="Fill"]').select_option(fill)
            x, y = 70 + (index % 6) * 117, 100 + (index // 6) * 110
            self.drag(self.client, x, y, x + 84, y + 58)
        self.tool(self.client, "select")
        self.client.locator(".shape-canvas").dblclick(position={"x": 112, "y": 124})
        self.client.get_by_role("textbox", name="Drawing text").fill("Prioritize this heading")
        self.client.keyboard.press("i")
        expect(self.client.locator(".shape-text-editor")).to_have_value("Prioritize this headingi")
        self.client.keyboard.press("Control+Enter")
        self.tool(self.client, "arrow")
        self.drag(self.client, 112, 128, 315, 290)
        self.tool(self.client, "select")
        self.client.locator(".shape-canvas").click(position={"x": 250, "y": 238})
        self.drag(self.client, 214, 209, 218, 173)
        self.tool(self.client, "highlight")
        self.drag(self.client, 80, 322, 225, 332)
        self.tool(self.client, "text")
        self.client.locator(".shape-canvas").click(position={"x": 180, "y": 380})
        self.client.get_by_role("textbox", name="Drawing text").fill("Follow-up text")
        # Leave the inline editor open to exercise Browse's input flush.
        expect(self.client.locator("#client-batch")).to_have_attribute("data-phase", "MARKUP_DIRTY")
        self.client.wait_for_timeout(31000)
        self.assertEqual(self.load_shapes(), [])
        self.assertEqual(self.notes(), [])
        self.assertEqual([request.url for request in post_requests if "/notes" in request.url], [])
        self.assertFalse(any("shape:draft" in str(frame) for frame in frames))

        self.client.locator("#client-browse").dblclick()
        expect(self.client.locator("#client-browse")).to_have_attribute("aria-pressed", "true", timeout=15000)
        expect(self.client.locator("#client-notes-count")).to_have_text("1", timeout=15000)
        self.owner.locator("#toggle-notes").click()
        expect(self.owner.locator(".snapshot-thumb img")).to_be_visible(timeout=20000)
        self.assertEqual(len([request for request in post_requests if "/notes" in request.url]), 1)
        self.assertEqual(len(self.notes()), 1)
        self.assertIn("Follow-up text", self.notes()[0]["text"])
        shapes = self.load_shapes()
        self.assertEqual(len(shapes), len(choices) + 3)
        self.assertEqual({shape["props"]["style"]["dash"] for shape in shapes}, {"draw", "dashed", "dotted", "solid"})
        self.assertEqual({shape["props"]["style"]["fill"] for shape in shapes}, {"none", "semi", "solid", "pattern"})
        arrow = next(shape for shape in shapes if shape["type"] == "arrow")
        self.assertTrue(arrow["props"]["startBinding"]["id"])
        self.assertIn("bend", arrow["props"])

        self.owner.get_by_role("button", name="View snapshot").click()
        image = self.owner.locator("#compare-body img")
        expect(image).to_be_visible()
        pixels = image.evaluate("""image => {
          const c = document.createElement('canvas'); c.width = image.naturalWidth; c.height = image.naturalHeight;
          const ctx = c.getContext('2d'); ctx.drawImage(image, 0, 0); const {data} = ctx.getImageData(0, 0, c.width, c.height);
          let red = 0, chrome = 0;
          for (let i = 0; i < data.length; i += 4) {
            if (data[i] > 145 && data[i] > data[i+1]+65 && data[i] > data[i+2]+55) red++;
            const x = (i / 4) % c.width, y = Math.floor(i / 4 / c.width);
            if (y > .86 * c.height && x > .18 * c.width && x < .82 * c.width &&
                (data[i] < 220 || data[i+1] < 220 || data[i+2] < 220)) chrome++;
          }
          return { red, chrome };
        }""")
        self.assertGreater(pixels["red"], 180)
        self.assertLess(pixels["chrome"], 20)
        if output := os.getenv("SITENOTE_TEST_SCREENSHOT"):
            self.owner.locator("#compare-body img").screenshot(path=output)
        self.owner.keyboard.press("Escape")
        self.tool(self.owner, "select")
        self.owner.keyboard.press("Control+z")
        self.tool(self.owner, "browse")
        self.assertEqual(len(self.load_shapes()), len(shapes))
        self.assertEqual(len(self.notes()), 1)
        note = self.notes()[0]
        saved = subprocess.run(["node", "-e", """
          const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
          const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
          async function run() {
            const client = new Client({ name: 'Canvas image check', version: '1' });
            await client.connect(new StdioClientTransport({ command: process.execPath, args: ['sitenote-mcp.cjs'],
              env: Object.fromEntries(['SITENOTE_API_URL', 'SITENOTE_DEV_KEY', 'SITENOTE_NOTEBOOK_ID']
                .map(key => [key, process.env[key]])) }));
            try {
              const result = await client.callTool({ name: 'sitenote_get_annotation_screenshot',
                arguments: { annotation_id: process.env.SITENOTE_TEST_NOTE_ID } });
              const image = result.content.find(item => item.type === 'image');
              if (!image) throw Error('No image returned');
              process.stdout.write(JSON.stringify({ mime: image.mimeType, bytes: Buffer.from(image.data, 'base64').length }));
            } finally { await client.close(); }
          }
          run().catch(error => { console.error(error.message); process.exitCode = 1; });
        """], env={**os.environ, "SITENOTE_API_URL": self.origin, "SITENOTE_DEV_KEY": self.dev_key,
                   "SITENOTE_NOTEBOOK_ID": self.room["notebook_id"], "SITENOTE_TEST_NOTE_ID": note["id"]},
                               capture_output=True, text=True, timeout=12)
        self.assertEqual(saved.returncode, 0, saved.stderr)
        self.assertEqual(json.loads(saved.stdout), {"mime": "image/webp", "bytes": note["before"]["bytes"]})
        self.assertEqual(self.client.evaluate("window.tabCaptureCalls"), 0)

        self.tool(self.client, "laser")
        self.drag(self.client, 200, 400, 340, 420)
        self.tool(self.client, "browse")
        self.assertTrue(any("laser:point" in str(frame) for frame in frames))
        self.assertEqual(len(self.notes()), 1)

        self.tool(self.client, "erase")
        self.drag(self.client, 66, 103, 154, 103)
        self.client.keyboard.press("Control+z")
        self.tool(self.client, "browse")
        self.assertEqual(len(self.load_shapes()), len(shapes))

        self.tool(self.client, "draw")
        self.drag(self.client, 75, 430, 230, 450)
        self.client.reload(wait_until="networkidle")
        expect(self.client.locator("#client-batch-message")).to_contain_text("Recovered unsaved draft")
        self.assertEqual(len(self.load_shapes()), len(shapes))
        self.client.keyboard.press("i")
        expect(self.client.locator("#client-notes-count")).to_have_text("2")
        self.assertEqual(len(self.load_shapes()), len(shapes) + 1)
        self.assertEqual(self.errors, [])

    def test_slate_uses_browse_and_guards_viewport_switches(self):
        self.notebook("live_url", "flight_deck")
        self.serve_scrollable_live_site(self.owner)
        self.open_party("owner", self.owner)
        expect(self.owner.locator("#role-label")).to_have_text("Slate")
        self.tool(self.owner, "draw")
        self.drag(self.owner, 70, 110, 200, 125)
        self.owner.locator("#viewport-size").select_option("mobile")
        expect(self.owner.get_by_role("dialog", name="Save & share current draft before switching?")).to_be_visible()
        self.owner.get_by_role("button", name="Cancel", exact=True).click()
        self.assertEqual(self.notes(), [])
        self.owner.locator("#viewport-size").select_option("mobile")
        self.owner.get_by_role("button", name="Save & Switch").click()
        expect(self.owner.locator("#action-dialog")).to_be_hidden()
        expect(self.owner.locator("#viewport-size")).to_have_value("mobile")
        expect(self.owner.locator("#notes-count")).to_have_text("1")
        self.assertGreater(self.notes()[0]["before"]["bytes"], 0)
        self.assertEqual(self.errors, [])

    def test_mobile_guest_plain_url_warns_in_draft_and_keeps_mark_and_text(self):
        self.notebook("live_url")
        phone = self.browser.new_page(viewport={"width": 436, "height": 848}, has_touch=True, is_mobile=True)
        self.addCleanup(phone.close)
        phone.add_init_script("Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:undefined})")
        phone.route("https://example.com/example", lambda route: route.fulfill(
            content_type="text/html", body="<h1>Canvas preview fixture</h1>"))
        self.open_party("guest", phone)
        self.assertTrue(phone.locator("#preview").evaluate("f => f.contentDocument === null"))
        phone.locator("#client-mark").tap()
        box = phone.locator("#preview").bounding_box()
        cdp = phone.context.new_cdp_session(phone)
        for kind, points in (("touchStart", [(80, 95)]), ("touchMove", [(170, 115)]),
                             ("touchMove", [(80, 135)]), ("touchEnd", [])):
            cdp.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": [
                {"x": box["x"] + x, "y": box["y"] + y} for x, y in points]})
        expect(phone.locator("#client-batch")).to_have_attribute("data-phase", "MARKUP_DIRTY")
        phone.locator("#client-text").click()
        phone.locator("#place-text").tap(position={"x": 115, "y": 190})
        phone.get_by_role("textbox", name="Canvas text").fill("Naah")
        expect(phone.locator("#client-batch-message")).to_contain_text("No snapshot")
        self.assertEqual(phone.locator("#preview").bounding_box(), box)
        phone.locator("#client-batch-share").tap()
        self.expect_private_draft(phone)
        phone.reload(wait_until="networkidle")
        self.expect_private_draft(phone)
        phone.locator("#client-batch-attach").tap()
        expect(phone.locator("#action-dialog")).to_be_visible()
        # Local fixture: provide an image with the same aspect ratio as the review.
        shot = phone.locator("#preview").screenshot()
        phone.locator("#snapshot-file").set_input_files({"name": "fixture.png", "mimeType": "image/png", "buffer": shot})
        phone.locator("#apply-crop").click()
        phone.locator("#confirm-crop").check()
        with phone.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/notes")) as saved:
            phone.locator("#confirm-action").click()
        self.assertTrue(saved.value.ok)
        note, = self.notes()
        self.assertGreater(note["before"]["bytes"], 0)
        self.assertTrue(note["strokes"])
        self.assertEqual(note["textAnnotations"][0]["text"], "Naah")

    def expect_private_draft(self, page):
        expect(page.locator("#client-batch-message")).to_contain_text("Draft not shared")
        expect(page.locator("#client-batch-retry-capture")).to_be_visible()
        expect(page.locator("#client-batch-attach")).to_be_visible()
        self.assertEqual(self.notes(), [])

    def test_mobile_slate_plain_url_keeps_drawing_private_on_failure(self):
        self.notebook("live_url", "flight_deck")
        phone = self.browser.new_page(viewport={"width": 390, "height": 780}, has_touch=True, is_mobile=True)
        self.addCleanup(phone.close)
        phone.add_init_script("Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:undefined})")
        phone.route("https://example.com/example", lambda route: route.fulfill(
            content_type="text/html", body="<h1>Canvas preview fixture</h1>"))
        self.open_party("owner", phone)
        expect(phone.locator("#role-label")).to_have_text("Slate")
        self.tool(phone, "draw")
        box = phone.locator(".shape-canvas").bounding_box()
        cdp = phone.context.new_cdp_session(phone)
        for kind, points in (("touchStart", [(60, 90)]), ("touchMove", [(110, 120)]),
                             ("touchMove", [(145, 130)]), ("touchEnd", [])):
            cdp.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": [
                {"x": box["x"] + x, "y": box["y"] + y} for x, y in points]})
        expect(phone.locator("#client-batch-message")).to_contain_text("No snapshot")
        # Chromium can suppress a synthesized tap immediately after a CDP drag.
        expect(phone.locator("#client-batch-share")).to_be_visible()
        phone.wait_for_timeout(500)
        phone.locator("#client-batch-share").tap()
        self.expect_private_draft(phone)
        phone.reload(wait_until="networkidle")
        self.expect_private_draft(phone)

    def test_mobile_slate_retry_uses_ready_page_capture_without_tab_sharing(self):
        self.notebook("live_url", "flight_deck")
        phone = self.browser.new_page(viewport={"width": 390, "height": 780}, has_touch=True, is_mobile=True)
        self.addCleanup(phone.close)
        phone.add_init_script("Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:undefined})")
        widget = self.origin + "/sitenote-widget.js"
        bundle = phone.request.get(widget).body()
        phone.route(widget, lambda route: route.fulfill(content_type="text/javascript", body=bundle))
        # Fail the first render at the helper boundary; subsequent requests use the actual widget.
        fixture = """<!doctype html><body style="background:#daf2dc"><h1>Canvas preview fixture</h1>
            <script>let failOnce = true; addEventListener('message', e => {
              if (failOnce && e.source === parent && e.data?.type === 'sitenote:preview-snapshot') {
                failOnce = false; e.stopImmediatePropagation();
                parent.postMessage({type:'sitenote:preview-snapshot-result',id:e.data.id}, e.origin);
              }
            }, true);</script>""" + f'<script src="{widget}" data-preview-capture></script>'
        phone.route("https://example.com/example", lambda route: route.fulfill(content_type="text/html", body=fixture))
        self.open_party("owner", phone)
        self.tool(phone, "draw")
        self.drag(phone, 60, 90, 145, 130)
        phone.locator("#client-batch-share").tap()
        retry = phone.get_by_role("button", name="Retry capture")
        expect(retry).to_be_visible()
        self.expect_private_draft(phone)
        with phone.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/notes"), timeout=15000) as saved:
            retry.tap()
        self.assertTrue(saved.value.ok, saved.value.status)
        expect(retry).to_be_hidden()
        note, = self.notes()
        expect(phone.locator("#live-capture-hint")).to_contain_text("Page capture is connected")
        before = note["before"]
        self.assertGreater(before["bytes"], 0)
        phone.locator("#browse").tap()
        phone.frame_locator("#preview").locator("body").evaluate("el => el.style.background = '#f2cccd'")
        phone.locator("#toggle-notes").tap()
        phone.get_by_role("button", name="Mark fixed").tap()
        phone.locator("#capture-preview-button").tap()
        phone.locator("#confirm-crop").check()
        phone.locator("#confirm-action").tap()
        expect(phone.locator("#action-dialog")).to_be_hidden()
        confirmed, = self.notes()
        self.assertEqual(confirmed["status"], "fixed")
        self.assertEqual(confirmed["before"]["id"], before["id"])
        self.assertGreater(confirmed["after"]["bytes"], 0)
        self.assertNotEqual(confirmed["after"]["id"], before["id"])

    def test_mark_fixed_dialog_updates_when_supported_preview_connects(self):
        self.notebook("live_url", "flight_deck")
        phone = self.browser.new_page(viewport={"width":390,"height":780}, is_mobile=True, has_touch=True)
        self.addCleanup(phone.close)
        phone.add_init_script("Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:undefined})")
        widget = self.origin + "/sitenote-widget.js"
        bundle = phone.request.get(widget).body()
        phone.route(widget, lambda route: route.fulfill(content_type="text/javascript", body=bundle))
        held = []
        stage = 'ready'
        def serve(route):
            if stage == 'delayed':
                held.append(route)
                return
            route.fulfill(content_type="text/html", body=f'<h1>Canvas preview fixture</h1><script src="{widget}" data-preview-capture></script>')
        phone.route("https://example.com/example", serve)
        self.open_party("owner", phone)
        expect(phone.locator("#live-capture-hint")).to_contain_text("Page capture is connected")
        self.tool(phone, "draw")
        self.drag(phone, 60, 90, 145, 130)
        phone.locator("#client-batch-share").tap()
        expect(phone.locator("#notes-count")).to_have_text("1")
        self.assertGreater(self.notes()[0]["before"]["bytes"], 0)
        phone.locator("#browse").tap()
        stage = 'delayed'
        with phone.expect_request("https://example.com/example"):
            phone.get_by_role("button", name="Reload preview").tap()
        phone.locator("#toggle-notes").tap()
        phone.get_by_role("button",name="Mark fixed").tap()
        expect(phone.locator("#capture-preview-button")).to_be_hidden()
        expect(phone.locator("#confirm-action")).to_be_disabled()
        expect(phone.locator("#capture-hint")).to_contain_text("not ready")
        held.pop().fulfill(content_type="text/html", body=f'<body style="background:#daf2dc"><h1>Canvas preview fixture</h1><script src="{widget}" data-preview-capture></script>')
        expect(phone.locator("#live-capture-hint")).to_contain_text("Page capture is connected")
        expect(phone.locator("#action-dialog")).to_be_visible()
        expect(phone.locator("#capture-preview-button")).to_be_visible(timeout=2500)
        phone.locator("#capture-preview-button").tap()
        expect(phone.locator("#capture-result")).to_be_visible()
        phone.locator("#confirm-crop").check()
        phone.locator("#confirm-action").tap()
        expect(phone.locator("#action-dialog")).to_be_hidden()
        note,=self.notes()
        self.assertEqual(note["status"],"fixed")
        self.assertGreater(note["after"]["bytes"],0)

    def test_mobile_developer_dock_and_automatic_staging_snapshot(self):
        self.notebook("live_url")
        owner = self.browser.new_page(viewport={"width": 390, "height": 780}, has_touch=True, is_mobile=True)
        self.addCleanup(owner.close)
        target = "https://example.com/example"
        widget = self.origin + "/sitenote-widget.js"
        fixture = f"""<!doctype html><meta name="viewport" content="width=device-width">
            <body style="background:#cc3333"><h1>Canvas preview fixture</h1>
            <script src="{widget}" data-preview-capture></script>"""
        widget_bundle = owner.request.get(widget).body()
        owner.route(widget, lambda route: route.fulfill(content_type="text/javascript", body=widget_bundle))
        owner.route(target, lambda route: route.fulfill(content_type="text/html", body=fixture))
        self.open_party("owner", owner)
        expect(owner.locator("#mcp-connection")).to_be_visible()
        expect(owner.locator("#share")).to_be_visible()
        expect(owner.locator("#connection")).to_have_text("Sync live")
        for width in (320, 390, 639):
            owner.set_viewport_size({"width": width, "height": 780})
            self.assertTrue(owner.evaluate("document.documentElement.scrollWidth === innerWidth"))
            self.assertAlmostEqual(owner.locator("#mcp-connection").bounding_box()["y"],
                                   owner.locator("#share").bounding_box()["y"], delta=1)
            preview = owner.locator("#preview").bounding_box()
            self.assertGreaterEqual(preview["height"], 400)
            self.assertLess(preview["y"] - owner.locator(".top").bounding_box()["height"], 100)

        owner.set_viewport_size({"width": 390, "height": 780})
        owner.locator("#focus-note").tap()
        owner.locator("#note").fill("Mobile developer feedback")
        owner.locator("#close-notes").tap()
        owner.reload(wait_until="networkidle")
        expect(owner.locator("#client-batch-message")).to_have_text("Recovered unsaved draft")
        preview = owner.locator("#preview").bounding_box()
        draft = owner.locator("#client-batch").bounding_box()
        self.assertGreaterEqual(draft["y"], preview["y"] + preview["height"])
        self.assertGreaterEqual(owner.locator("#marker").bounding_box()["height"], 44)
        with owner.expect_response(lambda response: response.request.method == "POST" and
                                   response.url.endswith("/notes")) as saved:
            owner.locator("#client-batch-share").tap()
        expect(owner.locator("#action-dialog")).to_be_hidden()
        note = saved.value.json()["note"]
        self.assertEqual(note["text"], "Mobile developer feedback")
        self.assertGreater(note["before"]["bytes"], 0)
        self.assertEqual(note["viewport"]["height"], round(preview["height"]))


if __name__ == "__main__":
    unittest.main()
