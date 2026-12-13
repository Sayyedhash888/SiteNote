"""Android-emulated Chromium, a disposable local Worker, and a synthetic renderer.

Set SITENOTE_TEST_ORIGIN to the local Wrangler origin (DISABLE_AUTH=true and
dummy BROWSER_WORKER_URL/TOKEN). Only the browser's room-capture endpoint is
intercepted: the invite, note writes and authenticated WebP reads are real
local Worker requests. No public website or rendering service is contacted.
"""
import base64
import io
import os
import secrets
import unittest
from uuid import uuid4

from PIL import Image
from playwright.sync_api import expect, sync_playwright


class GuestCloudCapture(unittest.TestCase):
    def setUp(self):
        self.origin = os.environ.get("SITENOTE_TEST_ORIGIN", "http://127.0.0.1:8794")
        self.assertRegex(self.origin, r"^http://127\.0\.0\.1:[0-9]+$")
        self.target = "https://preview.example.org/guest-cloud"
        pw = self.enterContext(sync_playwright())
        self.browser = pw.chromium.launch(executable_path=os.environ.get("SITENOTE_TEST_CHROMIUM"))
        self.addCleanup(self.browser.close)
        self.phone = page = self.browser.new_page(
            viewport={"width": 436, "height": 848}, has_touch=True, is_mobile=True,
            user_agent="Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36")
        page.set_default_timeout(8000)
        page.add_init_script("""window.tabPrompts = 0;
            Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:async () => {
                window.tabPrompts++; throw new DOMException('Unsupported','NotSupportedError');
            }});
            Object.defineProperty(navigator.mediaDevices,'setCaptureHandleConfig',{value:()=>{}});
            window.ImageCapture ??= class {};
        """)
        response = page.request.post(self.origin + "/api/notebooks/open-or-create",
            headers={"Authorization": "Bearer sn_dev_" + secrets.token_urlsafe(32), "Idempotency-Key": str(uuid4())},
            data={"project_name": "Disposable Cloud Render consent", "mode": "client_review",
                  "preview_source": "live_url", "raw_source": self.target})
        self.assertTrue(response.ok)
        self.room = response.json()
        page.route(self.target, lambda r: r.fulfill(content_type="text/html",
            body='<meta name="viewport" content="width=device-width"><h1>Guest Cloud Render test</h1>'))
        self.calls, self.posted = [], []
        self.fail_next = False
        self.color = (23, 70, 184)

        def capture(route):
            request = route.request
            self.assertEqual(request.method, "POST")
            self.assertTrue(request.url.endswith("/api/rooms/" + self.room["notebook_id"] + "/capture"))
            self.assertEqual(request.post_data_json["url"], self.target)
            self.calls.append(request.post_data_json)
            if self.fail_next:
                self.fail_next = False
                return route.fulfill(status=503, json={"message": "Fixture render unavailable"})
            data = io.BytesIO()
            Image.new("RGB", (self.calls[-1]["width"], self.calls[-1]["height"]), self.color).save(data, "PNG")
            route.fulfill(json={"screenshotBase64": base64.b64encode(data.getvalue()).decode()})

        page.route("**/api/rooms/*/capture", capture)
        def log_post(req):
            if req.method == "POST" and req.url.endswith("/notes"):
                self.posted.append(req)
        page.on("request", log_post)
        page.goto(self.origin + "/r/" + self.room["guest"], wait_until="networkidle")
        expect(page.frame_locator("#preview").get_by_role("heading")).to_have_text("Guest Cloud Render test")
        self.permission = page.locator("#cloud-permission")
        self.confirm = page.locator("#cloud-confirm")
        self.touch = page.context.new_cdp_session(page)
        self.addCleanup(self.touch.detach)

    def draw_and_share(self, offset=0):
        page = self.phone
        if page.locator(".captured-preview").is_visible():
            page.locator("#client-browse").tap()
        page.locator("#client-mark").tap()
        box = page.locator(".shape-canvas").bounding_box()
        for kind, points in (("touchStart", [(65, 130)]), ("touchMove", [(108, 155)]),
                             ("touchMove", [(150, 143)]), ("touchEnd", [])):
            self.touch.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": [
                {"x": box["x"] + x, "y": box["y"] + y + offset} for x, y in points]})
        expect(page.locator("#client-batch-share")).to_be_visible()
        # Marking uses real touch samples. Activate the consent entry point with
        # Playwright's trusted click so disjoint CDP input sessions do not suppress it.
        page.locator("#client-batch-share").click()

    def first_permission(self):
        expect(self.permission).to_be_hidden()
        self.assertEqual(self.calls, [])
        self.draw_and_share()
        expect(self.permission).to_be_visible()
        expect(self.confirm).to_be_hidden()
        self.assertEqual(self.calls, [], "Cloud capture started before the reviewer chose Allow")
        self.assertEqual(self.posted, [])
        return self.permission.get_by_role("button", name="Allow Cloud Render", exact=True)

    def confirm_and_read(self, previous_notes=0):
        page = self.phone
        expect(self.confirm).to_be_visible()
        expect(self.permission).to_be_hidden()
        self.assertEqual(len(self.posted), previous_notes, "Note shared before the reviewer chose Use snapshot")
        preview = self.confirm.locator("img").get_attribute("src")
        self.assertTrue(preview.startswith("data:image/webp;"))
        with page.expect_response(lambda r: r.url.endswith("/notes") and r.request.method == "POST") as saved:
            self.confirm.get_by_role("button", name="Use snapshot", exact=True).click()
        self.assertTrue(saved.value.ok)
        note = saved.value.json()["note"]
        before = note["before"]
        image = page.request.get(self.origin + f'/api/rooms/{self.room["notebook_id"]}/snapshots/{before["id"]}',
                                 headers={"Authorization": "Bearer " + self.room["guest"]})
        self.assertTrue(image.ok)
        decoded = Image.open(io.BytesIO(image.body()))
        self.assertEqual(decoded.format, "WEBP")
        self.assertEqual(decoded.size, (before["width"], before["height"]))
        # Sample a region outside the synthetic stroke. The color must come from
        # the renderer and not from a transparent markup-only fallback.
        pixel = decoded.convert("RGB").getpixel((15, 15))
        for channel, expected in zip(pixel, self.color):
            self.assertAlmostEqual(channel, expected, delta=10)
        return note["id"]

    def test_first_allow_runs_pending_capture_and_reuses_permission(self):
        allow = self.first_permission()
        with self.phone.expect_request(lambda r: r.method == "POST" and r.url.endswith("/capture")):
            allow.click()
        first = self.confirm_and_read()
        self.assertEqual(len(self.calls), 1)
        self.color = (55, 170, 56)
        self.draw_and_share(offset=43)
        # No second permission click. The image confirmation is still required.
        second = self.confirm_and_read(previous_notes=1)
        self.assertNotEqual(first, second)
        self.assertEqual(len(self.calls), 2)
        self.assertEqual(len(self.posted), 2)
        self.assertEqual(self.phone.evaluate("window.tabPrompts"), 0)

    def test_decline_keeps_the_draft_and_never_calls_cloud_or_mobile_tab_capture(self):
        self.first_permission()
        self.permission.get_by_role("button", name="Not now / Use local capture", exact=True).click()
        expect(self.permission).to_be_hidden()
        expect(self.confirm).to_be_hidden()
        expect(self.phone.locator("#client-batch-message")).to_contain_text("Draft not shared")
        expect(self.phone.locator("#client-batch-attach")).to_be_visible()
        self.assertEqual(self.calls, [])
        self.assertEqual(self.posted, [])
        self.assertEqual(self.phone.evaluate("window.tabPrompts"), 0)
        notes = self.phone.request.get(self.origin + "/api/session/" + self.room["owner"])
        self.assertEqual(notes.json()["notes"], [])

    def test_allowed_render_failure_remains_private_and_retry_needs_no_second_permission(self):
        self.fail_next = True
        self.first_permission().click()
        expect(self.phone.locator("#client-batch-message")).to_contain_text("Draft not shared")
        expect(self.phone.locator("#client-batch-attach")).to_be_visible()
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(self.posted, [])
        self.phone.locator("#client-batch-retry-capture").click()
        self.confirm_and_read()
        self.assertEqual(len(self.calls), 2)
        self.assertEqual(len(self.posted), 1)
        self.assertEqual(self.phone.evaluate("window.tabPrompts"), 0)
