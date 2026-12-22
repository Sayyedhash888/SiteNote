"""Run with python test/notebook_ui.py and Python Playwright's Chromium installed."""

import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright


class NotebookInteractionTests(unittest.TestCase):
    def setUp(self):
        temp = self.enterContext(tempfile.TemporaryDirectory())
        server = subprocess.Popen(
            ["node", "server.js"], cwd=Path(__file__).resolve().parents[1],
            env={**os.environ, "PORT": "0", "DATA_FILE": str(Path(temp) / "test.json")},
            stdout=subprocess.PIPE, text=True,
        )
        self.addCleanup(server.stdout.close)
        self.addCleanup(server.wait)
        self.addCleanup(server.terminate)
        port = int(server.stdout.readline().split()[-1])
        self.origin = origin = f"http://127.0.0.1:{port}"
        self.playwright = self.enterContext(sync_playwright())
        browser = self.playwright.chromium.launch()
        self.addCleanup(browser.close)
        self.page = browser.new_page(viewport={"width": 320, "height": 568})
        api = self.page.request
        session = api.post(origin + "/api/sessions", data={
            "name": "W" * 80, "source": "local", "port": 3210,
        }).json()
        room = origin + "/api/session/" + session["owner"]
        response = api.post(room + "/notes", data={
            "operationId": str(uuid4()), "text": "Review the heading",
            "viewport": {"width": 320, "height": 568}, "strokes": [],
        })
        self.assertTrue(response.ok)
        self.page.goto(origin + "/owner/" + session["owner"])
        self.page.locator("#toggle-notes").click()

    def test_review_fixes_link_compares_and_records_three_decisions(self):
        owner = self.page
        key = owner.url.rsplit("/", 1)[-1]
        api = self.origin + "/api/session/" + key
        webp = "UklGRjIAAABXRUJQVlA4ICYAAADQAgCdASogACAAPm00lkekIyIhKAgAgA2JaQAAPaOgAP77nMAAAA=="
        viewport = {"width": 32, "height": 32}

        def snapshot():
            return {"id": str(uuid4()), **viewport, "data": webp}

        notes = []
        for title in ("Fix heading spacing", "Fix button alignment", "Fix footer contrast", "Awaiting screenshot"):
            response = owner.request.post(api + "/notes", data={
                "operationId": str(uuid4()), "text": title, "viewport": viewport, "strokes": [], "snapshot": snapshot(),
            })
            self.assertTrue(response.ok, response.text())
            note = response.json()["note"]
            after = snapshot()
            if title == "Awaiting screenshot":
                del after["data"]  # Legacy metadata without stored image bytes.
            response = owner.request.post(f"{api}/notes/{note['id']}", data={
                "operationId": str(uuid4()), "version": note["version"], "status": "fixed", "viewport": viewport, "snapshot": after,
            })
            self.assertTrue(response.ok, response.text())
            notes.append(note)

        owner.locator("#close-notes").click()
        owner.set_viewport_size({"width": 1280, "height": 800})
        owner.context.grant_permissions(["clipboard-read", "clipboard-write"])
        owner.locator("#share").click()
        link = owner.get_by_role("textbox", name="Review fixes link").input_value()
        self.assertEqual(link, owner.locator("#share-link").input_value() + "?review=fixes")
        owner.get_by_role("button", name="Copy Review fixes link").click()
        expect(owner.locator("#share-hint")).to_contain_text("copied")
        self.assertEqual(owner.evaluate("navigator.clipboard.readText()"), link)

        browser = owner.context.browser
        client = browser.new_page(viewport={"width": 390, "height": 750}, has_touch=True, is_mobile=True)
        self.addCleanup(client.close)
        client.goto(link, wait_until="networkidle")
        queue = client.locator("#fix-review-dialog")
        progress = queue.locator("#fix-review-progress")
        expect(progress).to_have_text("Fix 1 of 3")
        expect(queue.locator("#fix-review-note")).to_have_text("Fix heading spacing")
        expect(queue.get_by_role("img")).to_have_count(2)
        before, after = [image.bounding_box() for image in queue.get_by_role("img").all()]
        self.assertGreater(after["x"], before["x"])
        client.set_viewport_size({"width": 1280, "height": 800})
        before, after = [image.bounding_box() for image in queue.get_by_role("img").all()]
        self.assertGreater(after["x"], before["x"])
        client.set_viewport_size({"width": 390, "height": 750})
        expect(queue.get_by_role("heading")).to_be_focused()
        queue.get_by_role("button", name="Looks good").press("Enter")
        client.get_by_role("textbox", name="Your name").fill("Review tester")
        client.locator("#confirm-action").press("Enter")
        expect(progress).to_have_text("Fix 2 of 3")
        client.reload(wait_until="networkidle")
        expect(progress).to_have_text("Fix 2 of 3")
        expect(queue.locator("#fix-review-note")).to_have_text("Fix button alignment")
        queue.get_by_role("button", name="Needs more work").click()
        client.get_by_role("textbox", name="What still needs work?").fill("Align it with the heading.")
        client.locator("#confirm-action").click()
        expect(progress).to_have_text("Fix 3 of 3")

        operations = []

        def drop_first_ack(route):
            operations.append(route.request.post_data_json["operationId"])
            if len(operations) == 1:
                self.assertTrue(route.fetch().ok)
                route.abort()
            else:
                route.continue_()

        client.route("**/notes/" + notes[2]["id"], drop_first_ack)
        queue.get_by_role("button", name="Looks good").click()
        expect(client.get_by_role("textbox", name="Your name")).to_have_value("Review tester")
        client.locator("#confirm-action").click()
        expect(client.locator("#action-error")).to_contain_text("Check your connection")
        expect(progress).to_have_text("Fix 3 of 3")
        client.locator("#confirm-action").click()
        expect(queue.get_by_role("heading", name="Review complete")).to_be_visible()
        expect(progress).to_have_text("2 approved · 1 reopened")
        expect(queue.get_by_role("listitem").nth(1)).to_contain_text("Reopened")
        self.assertEqual(operations, [operations[0]] * 2)
        current = {note["id"]: note for note in owner.request.get(api).json()["notes"]}
        self.assertEqual([current[note["id"]]["status"] for note in notes], ["approved", "open", "approved", "fixed"])
        self.assertEqual(current[notes[1]["id"]]["history"][-1]["feedback"], "Align it with the heading.")

        queue.get_by_role("button", name="Back to notebook").click()
        expect(queue).to_be_hidden()
        expect(client.locator("#client-notes")).to_be_focused()
        self.assertNotIn("review=fixes", client.url)
        client.goto(link, wait_until="networkidle")
        expect(queue.get_by_role("heading", name="No fixes ready to review")).to_be_visible()

    def test_create_form_adapts_to_short_and_narrow_viewports(self):
        page = self.page
        page.goto(self.origin + "/?homeMode=classic")
        create = page.locator("#create-button")
        for width, height in [(1350, 745), (1280, 640), (1024, 600), (768, 1024),
                              (390, 844), (419, 844), (420, 844), (421, 844), (480, 844)]:
            with self.subTest(width=width, height=height):
                page.set_viewport_size({"width": width, "height": height})
                self.assertTrue(page.evaluate("document.documentElement.scrollWidth === innerWidth"))
                expect(create).to_be_in_viewport(ratio=1)

        page.set_viewport_size({"width": 320, "height": 568})
        page.locator('#create').get_by_text("Localhost", exact=True).click()
        port = page.locator("#create").get_by_label("Local port")
        expect(port).to_be_visible()
        self.assertTrue(page.evaluate("document.documentElement.scrollWidth === innerWidth"))
        port.focus()
        page.keyboard.press("Tab")
        expect(create).to_be_focused()
        expect(create).to_be_in_viewport(ratio=1)

    def test_existing_express_notebook_appears_once_with_its_note_count(self):
        page = self.page
        owner_url = page.url
        owner = owner_url.rsplit("/", 1)[-1]
        for index in range(3):
            response = page.request.post(self.origin + "/api/session/" + owner + "/notes", data={
                "operationId": str(uuid4()), "text": "Earlier note " + str(index + 2),
                "viewport": {"width": 320, "height": 568}, "strokes": [],
            })
            self.assertTrue(response.ok)
        page.reload(wait_until="networkidle")
        expect(page.locator("#notes-count")).to_have_text("4")
        page.goto(self.origin + "/?homeMode=classic", wait_until="networkidle")
        page.get_by_role("button", name="Saved notebooks").click()
        expect(page.get_by_role("option")).to_have_count(1)
        expect(page.get_by_role("option")).to_contain_text("4 notes")
        page.get_by_role("combobox", name="Project name").press("ArrowDown")
        page.get_by_role("combobox", name="Project name").press("Enter")
        expect(page.locator("#create-button")).to_have_text("Resume Zephyr")
        page.locator("#create-button").click()
        page.wait_for_url(owner_url)
        expect(page.locator("#notes-count")).to_have_text("4")

    def test_reposition_text_with_mouse_and_touch(self):
        # Match the browser compositor's device scale to the viewport's device scale for cross-origin frames.
        browser = self.playwright.chromium.launch(channel="chromium", args=[
            "--auto-select-tab-capture-source-by-title=SiteNote Test Capture", "--force-device-scale-factor=2"])
        self.addCleanup(browser.close)
        desktop = browser.new_page(viewport={"width": 1100, "height": 850}, device_scale_factor=2)
        desktop.add_init_script("""window.capturePrompts = 0;
            const getDisplayMedia = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
            navigator.mediaDevices.getDisplayMedia = (...args) => {
                window.capturePrompts++;
                if (window.denyTabCapture) return Promise.reject(new DOMException('Denied', 'NotAllowedError'));
                return getDisplayMedia(...args);
            };""")
        phone = browser.new_page(viewport={"width": 390, "height": 780}, has_touch=True, is_mobile=True)
        self.addCleanup(desktop.close)
        self.addCleanup(phone.close)
        real_target = os.getenv("SITENOTE_TEST_REAL_LIVE")
        preview_url = real_target or "https://example.com/text-move"
        if not real_target:
            desktop.add_init_script("Object.defineProperty(window, 'CropTarget', { value: undefined })")
        for page in (desktop, phone):
            if not real_target:
                page.route(preview_url, lambda route: route.fulfill(content_type="text/html", body="""
                    <style>body{margin:0;background:#e2f2ed;color:#172838;font:22px system-ui}
                    header{padding:34px;background:#24425b;color:white} section{height:110vh;padding:28px}
                    /* Keep the second capture distinct from a blank single-colour frame. */
                    section + section{background:#d4e0ed}
                    aside{position:absolute;left:44%;top:35%;width:12%;height:8%;background:#9d720d}</style>
                    <header><strong>SiteNote capture fixture</strong></header>
                    <section><h1>Visible webpage content</h1><p>Captured from a separate origin.</p></section>
                    <section>Scrolled content</section><aside></aside>"""))
        keys = desktop.request.post(self.origin + "/api/sessions", data={
            "name": "SiteNote Test Capture", "source": "url", "url": preview_url,
        }).json()
        room = self.origin + "/api/session/" + keys["owner"]

        def mouse_drag(x, y, dx, dy):
            desktop.mouse.move(x, y)
            desktop.mouse.down()
            desktop.mouse.move(x + dx, y + dy, steps=5)
            desktop.mouse.up()

        def middle(locator):
            bounds = locator.bounding_box()
            return bounds["x"] + bounds["width"] / 2, bounds["y"] + bounds["height"] / 2

        desktop.goto(self.origin + "/owner/" + keys["owner"], wait_until="networkidle")
        self.assertTrue(desktop.locator("#preview").evaluate("frame => frame.contentDocument === null"))
        frame = desktop.frame_locator("#preview").locator("body")
        if real_target:
            self.assertEqual(frame.evaluate("() => location.protocol"), "https:")
        if real_target and "syedhasir-portfolio.vercel.app" in real_target:
            project = desktop.frame_locator("#preview").get_by_role(
                "heading", name="Operations and MIS Portfolio with AI Assistant")
            expect(project).to_be_attached()
            project.evaluate("""async heading => {
                await document.fonts.ready;
                scrollBy({top: heading.getBoundingClientRect().top - 135, behavior: 'instant'});
            }""")
            expect(project).to_be_in_viewport()
            project.evaluate("""async heading => {
                const deadline = performance.now() + 4000;
                do {
                    await new Promise(requestAnimationFrame);
                    let element = heading;
                    while (element && Number(getComputedStyle(element).opacity) > .98) element = element.parentElement;
                    if (!element) return;
                } while (performance.now() < deadline);
                throw Error('The portfolio section did not finish revealing');
            }""")
            self.assertGreater(frame.evaluate("() => scrollY"), 2000)
        if output := os.getenv("SITENOTE_TEST_SCREENSHOT"):
            desktop.locator("#preview").screenshot(path=output + ".source.png")
        canvas = desktop.locator(".shape-canvas")
        desktop.locator("#marker").click()
        expect(desktop.locator("#marker")).to_have_attribute("aria-pressed", "true")
        bounds = canvas.bounding_box()
        mouse_drag(bounds["x"] + 650, bounds["y"] + 350, 100, 120)
        desktop.locator("#text-mode").click()
        canvas.click(position={"x": 120, "y": 190})
        editor = desktop.get_by_role("textbox", name="Drawing text")
        editor.fill("Move this drawing text")
        original = editor.bounding_box()
        mouse_drag(*middle(desktop.get_by_role("button", name="Move text")), 80, 55)
        self.assertAlmostEqual(editor.bounding_box()["x"] - original["x"], 80, delta=2)
        self.assertAlmostEqual(editor.bounding_box()["y"] - original["y"], 55, delta=2)
        editor.press("Control+Enter")
        expect(editor).to_be_hidden()
        mouse_drag(bounds["x"] + 220, bounds["y"] + 260, 75, 65)
        expect(editor).to_be_hidden()
        marked_scroll = frame.evaluate("() => scrollY")
        if not real_target:
            desktop.evaluate("window.denyTabCapture = true")
        desktop.locator("#client-batch-share").click()
        locked = desktop.locator(".captured-preview")
        if not real_target:
            expect(desktop.locator("#client-batch-message")).to_contain_text("Draft not shared", timeout=18000)
            self.assertEqual(desktop.request.get(room).json()["notes"], [])
            desktop.evaluate("window.denyTabCapture = false")
            desktop.get_by_role("button", name="Retry capture").click()
        expect(locked).to_be_visible(timeout=20000)
        expect(desktop.locator("#notes-count")).to_have_text("1")
        captured_note, = desktop.request.get(room).json()["notes"]
        self.assertGreater(captured_note["before"]["bytes"], 0)
        shape_route = re.sub(r"^https://[^/]+", "", preview_url) or "/"
        shapes = desktop.request.get(room + "/canvas", params={"route": shape_route}).json()["shapes"]
        shape, = [shape for shape in shapes if shape["type"] == "text"]
        self.assertEqual(shape["props"]["text"], "Move this drawing text")
        self.assertAlmostEqual(shape["x"] * bounds["width"] / 100, 275, delta=4)
        self.assertAlmostEqual(shape["y"] * bounds["height"] / 100, 310, delta=4)
        offset = frame.evaluate("() => scrollY")
        self.assertEqual(offset, marked_scroll)
        image_src = locked.get_attribute("src")
        locked.hover()
        desktop.mouse.wheel(0, 650)
        desktop.wait_for_timeout(250)
        self.assertEqual(frame.evaluate("() => scrollY"), offset)
        desktop.mouse.wheel(0, -650)
        desktop.wait_for_timeout(250)
        self.assertEqual(frame.evaluate("() => scrollY"), offset)
        self.assertEqual(locked.get_attribute("src"), image_src)
        desktop.locator("#browse").click()
        expect(locked).to_be_hidden()
        live_frame = desktop.locator("#preview")
        self.assertFalse(live_frame.evaluate("frame => frame.inert"))
        live_frame.hover(position={"x": 25, "y": 300})
        desktop.mouse.wheel(0, 650)
        scrollable = frame.evaluate("() => document.documentElement.scrollHeight > innerHeight")
        if scrollable:
            for _ in range(50):
                if frame.evaluate("() => scrollY") > offset:
                    break
                desktop.wait_for_timeout(100)
            self.assertGreater(frame.evaluate("() => scrollY"), offset)
        ink = """canvas => canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
            .data.some((value, index) => index % 4 === 3 && value > 0)"""
        # Only a scroll beyond the lowest mark (470px) should clear all ink.
        displacement = frame.evaluate("() => scrollY") - offset
        if displacement > 500:
            desktop.wait_for_function("canvas => !(" + ink + ")(canvas)",
                                      arg=canvas.element_handle(), timeout=3000)
        else:
            frame.evaluate("y => scrollTo({top: y, behavior: 'instant'})", offset)
            self.assertEqual(frame.evaluate("() => scrollY"), offset)
            desktop.wait_for_function(ink, arg=canvas.element_handle(), timeout=3000)
        desktop.locator("#marker").click()
        mouse_drag(bounds["x"] + 550, bounds["y"] + 320, 70, 60)
        # Share explicitly to hold this view even if live matching succeeds.
        desktop.locator("#client-batch-share").click()
        expect(desktop.locator("#notes-count")).to_have_text("2")
        expect(locked).to_be_visible()
        expect(desktop.get_by_role("button", name="More drawing tools")).to_be_disabled()
        self.assertTrue(live_frame.evaluate("frame => frame.inert"))
        self.assertEqual(desktop.evaluate("window.capturePrompts"), 1 if real_target else 2)
        desktop.keyboard.press("i")
        expect(locked).to_be_hidden()
        expect(desktop.get_by_role("button", name="More drawing tools")).to_be_enabled()
        self.assertFalse(live_frame.evaluate("frame => frame.inert"))
        desktop.locator("#toggle-notes").click()
        card = desktop.locator(".note-card").filter(has_text="Move this drawing text")
        def evidence(page=desktop):
            image = page.locator("#compare-body img")
            expect(image).to_be_visible()
            return image.evaluate("""image => {
              const canvas = document.createElement('canvas');
              canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
              const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0);
              const ar = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
              const center = ctx.getImageData(Math.floor(canvas.width * .5), Math.floor(canvas.height * .39), 1, 1).data;
              return {width: canvas.width, height: canvas.height, center: [...center.slice(0, 3)],
                hash: ar.reduce((n, v) => (Math.imul(n, 31) + v) | 0, 0), header: [...ar.slice(0, 3)]};
            }""")

        card.get_by_role("button", name="Locate pin").click()
        original_image = evidence()
        desktop.get_by_role("button", name="Close comparison").click()
        expect(locked).to_be_visible()
        expect(locked).to_have_js_property("naturalWidth", original_image["width"])
        self.assertTrue(live_frame.evaluate("frame => frame.inert"))
        self.assertGreaterEqual(original_image["width"], round(bounds["width"] * 1.85))
        if not real_target:
            self.assertTrue(all(abs(a - b) < 15 for a, b in zip(original_image["header"], (36, 66, 91))), original_image)
            self.assertTrue(all(abs(a - b) < 15 for a, b in zip(original_image["center"], (157, 114, 13))), original_image)
        reload = desktop.context.new_cdp_session(desktop)
        with desktop.expect_navigation(wait_until="networkidle"):
            reload.send("Page.reload", {"ignoreCache": True})
        reload.detach()
        expect(locked).to_be_visible()
        expect(locked).to_have_js_property("naturalWidth", original_image["width"])
        desktop.locator("#toggle-notes").click()
        card.locator(".note-description").click()
        self.assertEqual(evidence(), original_image)
        if output := os.getenv("SITENOTE_TEST_SCREENSHOT"):
            desktop.locator("#compare-body img").screenshot(path=output)
            print(f"Visual check: {original_image['width']} × {original_image['height']} stored pixels at scrollY={offset}")
        desktop.keyboard.press("Escape")
        desktop.locator("#browse").click()
        expect(locked).to_be_hidden()
        desktop.reload(wait_until="networkidle")
        expect(locked).to_be_hidden()

        phone.goto(self.origin + "/r/" + keys["guest"])
        phone_image = phone.locator("#preview").screenshot()
        phone.locator("#client-text").tap()
        phone.locator("#place-text").tap(position={"x": 70, "y": 180})
        editor = phone.get_by_role("textbox", name="Canvas text")
        editor.fill("Move this touch label")
        touch = phone.context.new_cdp_session(phone)

        def touch_drag(locator, dx, dy):
            x, y = middle(locator)
            touch.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x, "y": y}]})
            for step in range(1, 5):
                touch.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [
                    {"x": x + dx * step / 4, "y": y + dy * step / 4}]})
            touch.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})

        original = editor.bounding_box()
        touch_drag(phone.get_by_role("button", name="Move text"), 55, 65)
        self.assertAlmostEqual(editor.bounding_box()["x"] - original["x"], 55, delta=2)
        self.assertAlmostEqual(editor.bounding_box()["y"] - original["y"], 65, delta=2)
        editor.press("Enter")
        label = phone.get_by_role("button", name="Move this touch label")
        original = label.bounding_box()
        touch_drag(label, 35, 45)
        self.assertAlmostEqual(label.bounding_box()["x"] - original["x"], 35, delta=2)
        self.assertAlmostEqual(label.bounding_box()["y"] - original["y"], 45, delta=2)
        position = label.evaluate("el => [parseFloat(el.parentElement.style.left), parseFloat(el.parentElement.style.top)]")
        phone.locator("#client-batch-options summary").press("Enter")
        phone.get_by_role("button", name="Add screenshot").click()
        phone.locator("#snapshot-file").set_input_files({
            "name": "preview.png", "mimeType": "image/png", "buffer": phone_image})
        phone.locator("#apply-crop").tap()
        phone.locator("#confirm-crop").check()
        with phone.expect_response(lambda response: response.request.method == "POST" and
                                   response.url.endswith("/notes"), timeout=8000) as shared:
            phone.locator("#confirm-action").tap()
        self.assertTrue(shared.value.ok, shared.value.text())
        saved = shared.value.json()["note"]["textAnnotations"][0]
        self.assertEqual(saved["text"], "Move this touch label")
        for actual, expected in zip(saved["position"], position):
            self.assertAlmostEqual(actual, expected, places=2)
        expect(phone.locator(".saved-markup")).to_have_count(0)
        phone.locator("#client-notes").tap()
        phone.locator(".note-card").filter(has_text="Move this drawing text").get_by_role("button", name="View snapshot").tap()
        self.assertEqual(evidence(phone), original_image)
        phone.keyboard.press("Escape")
        phone.locator(".note-card").filter(has_text="Move this touch label").get_by_role("button", name="Locate pin").tap()
        self.assertNotEqual(evidence(phone)["hash"], original_image["hash"])

    def test_desktop_shapes_and_original_phone_pill_share_the_same_local_notebook(self):
        browser = self.page.context.browser
        desktop = browser.new_page(viewport={"width": 1280, "height": 800})
        self.addCleanup(desktop.close)
        phone = browser.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True,
                                 device_scale_factor=2)
        self.addCleanup(phone.close)
        desktop.add_init_script("Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {value: undefined})")
        preview = "https://example.com/review-fixture"
        for page in (desktop, phone):
            page.route(preview, lambda route: route.fulfill(
                content_type="text/html", body="<h1>Review fixture</h1>"))

        session = desktop.request.post(self.origin + "/api/sessions", data={
            "name": "Shape review", "source": "url", "url": preview,
        })
        self.assertTrue(session.ok, session.text())
        keys = session.json()
        room = self.origin + "/api/session/" + keys["owner"]
        desktop.goto(self.origin + "/owner/" + keys["owner"])
        expect(desktop.frame_locator("#preview").get_by_role("heading", name="Review fixture")).to_be_visible()
        desktop.locator("#toggle-notes").click()
        preview = desktop.locator("#preview").bounding_box()
        notes = desktop.locator("#review-panel").bounding_box()
        self.assertLessEqual(preview["x"] + preview["width"], notes["x"] + 1)
        desktop.locator("#close-notes").press("Escape")
        tools = desktop.get_by_role("group", name="Preview mode")
        for name in ("Browse", "Mark", "Text", "Shapes"):
            expect(tools.get_by_role("button", name=name, exact=True)).to_have_count(1)
        more = tools.get_by_role("button", name="More drawing tools")
        more.press("Enter")
        erase = tools.get_by_role("button", name="Eraser")
        expect(erase).to_be_visible()
        expect(tools.get_by_role("button", name="Select", exact=True)).to_be_focused()
        desktop.keyboard.press("ArrowDown")
        expect(tools.get_by_role("button", name="Highlighter")).to_be_focused()
        desktop.keyboard.press("Escape")
        expect(erase).to_be_hidden()
        expect(more).to_be_focused()
        more.click()
        desktop.frame_locator("#preview").get_by_role("heading", name="Review fixture").click()
        expect(erase).to_be_hidden()
        tools.get_by_role("button", name="Shapes").click()
        desktop.get_by_role("button", name="Rectangle", exact=True).click()
        canvas = desktop.locator(".shape-canvas").bounding_box()
        desktop.mouse.move(canvas["x"] + 80, canvas["y"] + 120)
        desktop.mouse.down()
        desktop.mouse.move(canvas["x"] + 210, canvas["y"] + 200, steps=8)
        desktop.mouse.up()
        expect(desktop.locator("#client-batch")).to_have_attribute("data-phase", "MARKUP_DIRTY")
        desktop.get_by_role("button", name="Clear canvas").click()
        expect(desktop.locator("#client-batch")).to_be_hidden()
        desktop.get_by_role("button", name="Undo clear").click()
        expect(desktop.locator("#client-batch")).to_have_attribute("data-phase", "MARKUP_DIRTY")
        self.assertEqual(desktop.request.get(room + "/canvas").json()["shapes"], [])
        note_path = "/api/session/" + keys["owner"] + "/notes"
        screenshot = desktop.locator("#preview").screenshot()
        desktop.locator("#client-batch-options summary").click()
        desktop.locator("#attach-note-image").click()
        expect(desktop.locator("#action-title")).to_have_text("Add a screenshot")
        self.assertEqual(desktop.request.get(room + "/canvas").json()["shapes"], [])
        desktop.locator("#snapshot-file").set_input_files({"name": "preview.png", "mimeType": "image/png", "buffer": screenshot})
        desktop.locator("#apply-crop").click()
        desktop.locator("#confirm-crop").check()
        with desktop.expect_response(lambda response: response.request.method == "POST" and
                                     response.url.endswith(note_path), timeout=10000) as saved:
            desktop.locator("#confirm-action").click()
        self.assertTrue(saved.value.ok, saved.value.text())
        self.assertGreater(saved.value.json()["note"]["before"]["bytes"], 0)
        self.assertEqual(desktop.request.get(room + "/canvas").json()["shapes"][0]["geo_kind"], "rect")
        desktop.locator("#browse").click()

        fullscreen = desktop.get_by_role("button", name="Fullscreen preview", exact=True)
        dock = desktop.locator(".preview-tools")
        exit_fullscreen = dock.get_by_role("button", name="Exit fullscreen", exact=True)
        fullscreen.click()
        expect(exit_fullscreen).to_be_visible()
        self.assertEqual(dock.evaluate("element => getComputedStyle(element).position"), "absolute")
        frame = desktop.locator("#preview").bounding_box()
        bounds = dock.bounding_box()
        self.assertAlmostEqual(bounds["x"] + bounds["width"] / 2, frame["x"] + frame["width"] / 2, delta=1)
        self.assertLess(bounds["y"] + bounds["height"], frame["y"] + frame["height"])
        expect(dock.get_by_role("button", name="Clear canvas")).to_be_visible()
        expect(dock.get_by_role("button", name="Send to AI")).to_be_visible()
        expect(dock.get_by_role("button", name="Arrow", exact=True)).to_be_visible()
        tools.get_by_role("button", name="Shapes").click()
        expect(tools.get_by_role("button", name="Rectangle", exact=True)).to_be_in_viewport(ratio=1)
        self.assertEqual(dock.evaluate("element => getComputedStyle(element).position"), "absolute")
        desktop.keyboard.press("Escape")
        expect(tools.get_by_role("button", name="Rectangle", exact=True)).to_be_hidden()
        dock.get_by_role("button", name="Add note").click()
        expect(desktop.locator("#note")).to_be_focused()
        desktop.keyboard.press("Escape")
        expect(desktop.locator("#review-panel")).to_be_hidden()
        exit_fullscreen.click()
        expect(fullscreen).to_be_visible()
        expect(dock).to_have_css("position", "static")

        desktop.set_viewport_size({"width": 390, "height": 700})
        desktop.evaluate("Object.defineProperty(document, 'fullscreenEnabled', {value:false})")
        fullscreen.click()
        expect(exit_fullscreen).to_be_in_viewport(ratio=1)
        expect(dock.get_by_role("button", name="Clear canvas")).to_be_in_viewport(ratio=1)
        more.click()
        expect(erase).to_be_in_viewport(ratio=1)
        desktop.keyboard.press("Escape")
        for width in (300, 310, 315, 320):
            desktop.set_viewport_size({"width": width, "height": 250})
            self.assertLess(dock.bounding_box()["height"], 140)
            controls = dock.locator("button:visible").all()
            self.assertGreaterEqual(len(controls), 10)
            for control in controls:
                expect(control).to_be_in_viewport(ratio=1)
                bounds = control.bounding_box()
                self.assertGreaterEqual(min(bounds["width"], bounds["height"]), 44)
        tools.get_by_role("button", name="Shapes").click()
        picker = tools.locator(".shape-picker")
        self.assertGreaterEqual(picker.bounding_box()["y"], 4)
        desktop.keyboard.press("End")
        line = picker.get_by_role("button", name="Line", exact=True)
        expect(line).to_be_focused()
        expect(line).to_be_in_viewport(ratio=.95)
        desktop.keyboard.press("Escape")
        tools.get_by_role("button", name="Mark", exact=True).click()
        desktop.mouse.move(48, 70)
        desktop.mouse.down()
        desktop.mouse.move(105, 96, steps=5)
        desktop.mouse.up()
        expect(desktop.locator("#client-batch")).to_have_attribute("data-phase", "MARKUP_DIRTY")
        more.click()
        expect(desktop.locator("#client-batch")).to_be_hidden()
        tools.get_by_role("button", name="Highlighter").click()
        expect(erase).to_be_hidden()
        desktop.get_by_role("button", name="Discard draft").click()
        exit_fullscreen.click()
        expect(fullscreen).to_be_visible()
        desktop.set_viewport_size({"width": 1280, "height": 800})

        desktop.goto(self.origin + "/r/" + keys["guest"])
        pill = desktop.get_by_role("group", name="Review tools")
        for name in ("Browse", "Mark", "Text", "Shapes"):
            expect(pill.get_by_role("button", name=name, exact=True)).to_have_count(1)
        pill.get_by_role("button", name="Mark", exact=True).click()
        expect(pill.get_by_role("button", name="Mark", exact=True)).to_have_attribute("aria-pressed", "true")
        desktop.keyboard.press("t")
        expect(pill.get_by_role("button", name="Text", exact=True)).to_have_attribute("aria-pressed", "true")
        expect(pill.get_by_role("button", name="Mark", exact=True)).to_have_attribute("aria-pressed", "false")
        pill.get_by_role("button", name="More drawing tools").click()
        pill.get_by_role("button", name="Comment pin").click()
        expect(pill.get_by_role("button", name="Text", exact=True)).to_have_attribute("aria-pressed", "false")
        expect(desktop.locator("#place-text")).to_be_focused()
        pill.get_by_role("button", name="Browse", exact=True).click()
        expect(pill.get_by_role("button", name="Browse", exact=True)).to_have_attribute("aria-pressed", "true")

        phone.goto(self.origin + "/r/" + keys["guest"])
        pill = phone.locator("#client-controls")
        for size in ({"width": 390, "height": 844}, {"width": 844, "height": 390}):
            phone.set_viewport_size(size)
            expect(phone.frame_locator("#preview").get_by_role("heading", name="Review fixture")).to_be_visible()
            expect(phone.locator(".simple-client-controls")).to_be_attached()
            expect(pill.get_by_role("button", name="More drawing tools")).to_be_hidden()
            for name in ("Browse", "Mark", "Text", "Notes"):
                expect(pill.get_by_role("button", name=re.compile("^" + name))).to_be_visible()
        phone.keyboard.press("r")
        expect(pill.get_by_role("button", name="Browse")).to_have_attribute("aria-pressed", "true")
        expect(phone.locator(".shape-picker")).to_be_hidden()
        phone.locator("#client-notes").click()
        expect(phone.locator("#review-panel")).to_be_visible()
        expect(phone.locator("#client-notes-count")).to_have_text("1")

    def test_localhost_and_files_open_separate_bridge_setup(self):
        page = self.page
        page.locator("#close-notes").click()
        page.locator("#open-setup").click()
        expect(page.locator("#bridge-port")).to_be_visible()
        page.get_by_label("Run the bridge in the background").check()
        expect(page.locator("#command")).to_have_value(re.compile(r" -- --background 3210 "))
        expect(page.locator("#bridge-file-fields")).to_be_hidden()
        expect(page.locator("#bridge-source")).to_be_hidden()

        page.goto(self.origin + "/?workspace&create")
        page.locator('#create').get_by_text("File / folder", exact=True).click()
        expect(page.locator("#local-fields")).to_be_hidden()
        expect(page.locator("#url-fields")).to_be_hidden()
        page.get_by_label("Project name").fill("Static site review")
        page.locator("#create-button").click()
        page.wait_for_url("**/owner/*")
        page.reload()
        page.locator("#open-setup").click()
        expect(page.locator("#bridge-port-fields")).to_be_hidden()
        expect(page.locator("#bridge-source")).to_be_hidden()
        expect(page.locator("#command")).to_have_value(re.compile(r" -- --pick "))
        page.locator("#bridge-file-kind").select_option("--dir")
        expect(page.locator("#copy-command")).to_be_disabled()
        page.get_by_label("Folder path").fill("./static site")
        expect(page.locator("#command")).to_have_value(re.compile(r" -- --dir "))

    def test_reply_recovery_across_filters_and_a_lost_acknowledgment(self):
        page = self.page
        page.get_by_text("Reply", exact=True).click()
        draft = page.get_by_role("textbox", name="Reply to note")
        draft.fill("Check the mobile heading")
        page.locator('[data-filter="approved"]').click()
        page.get_by_role("button", name="Show all notes").click()
        expect(draft).to_have_value("Check the mobile heading")

        operations = []

        def delayed_reply(route):
            operations.append(route.request.post_data_json["operationId"])
            response = route.fetch()
            if len(operations) == 1:
                # The room committed and broadcast the reply, but this tab lost the response.
                route.abort()
            else:
                route.fulfill(response=response)

        page.route("**/replies", delayed_reply)
        draft.press("Enter")
        expect(page.locator(".reply-row")).to_have_count(1)
        expect(page.locator(".reply-thread .error")).to_contain_text("try again")
        draft.press("Enter")
        expect(draft).to_have_value("")
        expect(page.locator(".reply-row")).to_have_count(1)
        self.assertEqual(len(operations), 2)
        self.assertEqual(operations[0], operations[1])
        page.locator("#search").fill("mobile heading")
        expect(page.locator(".note-card")).to_have_count(1)

    def test_small_sheet_focus_and_unconfirmed_image_replacement(self):
        page = self.page
        sheet = page.locator("#review-panel")
        expect(sheet).to_have_attribute("aria-modal", "true")
        self.assertGreater(sheet.bounding_box()["height"], 450)
        self.assertTrue(page.evaluate("document.documentElement.scrollWidth === innerWidth"))
        page.locator("#close-notes").press("Escape")
        expect(page.locator("#toggle-notes")).to_be_focused()
        page.locator("#focus-note").click()
        expect(page.locator("#note")).to_be_focused()
        page.locator("#note").fill("Check this view")
        page.locator("#close-notes").click()
        page.locator("#client-batch-options summary").click()
        page.locator("#attach-note-image").click()
        picker = page.locator("#snapshot-file")
        image = {"name": "preview.png", "mimeType": "image/png", "buffer": page.locator("#preview-empty-title").screenshot()}
        picker.set_input_files(image)
        confirm = page.locator("#confirm-action")
        expect(confirm).to_be_disabled()
        page.locator("#apply-crop").click()
        page.locator("#confirm-crop").check()
        expect(confirm).to_be_enabled()
        picker.set_input_files(image)
        expect(confirm).to_be_disabled()
        page.locator("#remove-image").click()
        expect(confirm).to_have_text("Share with screenshot")
        expect(confirm).to_be_disabled()

    def test_client_switching_to_browse_saves_marker_and_text_notes_immediately(self):
        site_dir = Path(self.enterContext(tempfile.TemporaryDirectory()))
        (site_dir / "index.html").write_text(
            "<!doctype html><html><body><h1 style='margin:40px'>Landing headline</h1></body></html>",
            encoding="utf-8",
        )
        session = self.page.request.post(
            self.origin + "/api/sessions",
            data={"name": "Client browse flush", "source": "file"},
        ).json()
        bridge = subprocess.Popen(
            ["node", "public/bridge.js", "--dir", str(site_dir), session["owner"], self.origin],
            cwd=Path(__file__).resolve().parents[1],
            stdout=subprocess.PIPE, text=True,
        )
        self.addCleanup(bridge.stdout.close)
        self.addCleanup(bridge.wait)
        self.addCleanup(bridge.terminate)
        ready = bridge.stdout.readline()
        self.assertIn("Preview connected", ready)

        page = self.page
        page.set_viewport_size({"width": 390, "height": 844})
        page.goto(self.origin + "/r/" + session["guest"])
        mark_btn = page.locator("#client-mark")
        expect(mark_btn).to_be_enabled(timeout=10000)
        self.assertAlmostEqual(page.locator("#client-browse").bounding_box()["y"],
                               page.locator("#client-notes").bounding_box()["y"], delta=3)

        mark_btn.click()
        box = page.locator("#canvas").bounding_box()
        page.mouse.move(box["x"] + 60, box["y"] + 80)
        page.mouse.down()
        page.mouse.move(box["x"] + 180, box["y"] + 120)
        page.mouse.up()
        expect(page.locator("#client-batch-share")).to_be_visible()

        page.locator("#client-browse").click()
        expect(page.locator("#client-notes-count")).to_have_text("1", timeout=5000)
        expect(page.locator("#client-mark")).to_have_attribute("aria-pressed", "false")
        expect(page.locator("#client-browse")).to_have_attribute("aria-pressed", "true")
        saved_notes = page.request.get(self.origin + "/api/session/" + session["owner"]).json()["notes"]
        self.assertGreater(saved_notes[0]["before"]["bytes"], 0)

        page.locator("#client-text").click()
        page.locator("#place-text").click()
        editor = page.locator(".canvas-note-editor").first
        expect(editor).to_be_visible()
        editor.fill("Tighten this heading")
        expect(page.locator("#client-batch-share")).to_be_visible()

        page.locator("#client-batch-share").click()
        expect(page.locator("#client-notes-count")).to_have_text("2", timeout=5000)
        saved_notes = page.request.get(self.origin + "/api/session/" + session["owner"]).json()["notes"]
        self.assertGreater(saved_notes[1]["before"]["bytes"], 0)
        page.locator("#client-notes").click()
        expect(page.locator("#notes")).to_contain_text("Tighten this heading")
        expect(page.locator("#identity-banner")).to_be_hidden()
        page.locator("#close-notes").click()
        page.locator("#identity-chip").click()
        expect(page.locator("#guest-name")).to_be_focused()


if __name__ == "__main__":
    unittest.main()
