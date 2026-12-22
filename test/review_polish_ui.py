"""Visual review interactions using a disposable local server and a synthetic HTTPS preview."""
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


class ReviewPolishTests(unittest.TestCase):
    def setUp(self):
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        repo = Path(__file__).resolve().parents[1]
        server = subprocess.Popen(
            ["node", "server.js"], cwd=repo, stdout=subprocess.PIPE, text=True,
            env={**os.environ, "PORT": "0", "DATA_FILE": str(tmp / "review.json")},
        )
        self.addCleanup(server.stdout.close)
        self.addCleanup(server.wait, 10)
        self.addCleanup(server.terminate)
        self.origin = "http://127.0.0.1:" + server.stdout.readline().split()[-1]
        playwright = self.enterContext(sync_playwright())
        self.browser = playwright.chromium.launch(executable_path=os.getenv("SITENOTE_TEST_CHROMIUM"))
        self.addCleanup(self.browser.close)

    def enter_review(self, *, mode="client", actor="owner", phone=True, width=390, no_capture=False):
        page = self.browser.new_page(is_mobile=phone, has_touch=phone,
            viewport={"width": width if phone else 1440, "height": 780 if phone else 900})
        self.addCleanup(page.close)
        if no_capture:
            page.add_init_script("""if (navigator.mediaDevices) {
                Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia',
                    { configurable: true, value: undefined });
            }""")
        page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
        page.route("https://example.com/**", lambda route: route.fulfill(
            content_type="text/html",
            body='<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">'
                 '<style>body{margin:0;font:18px system-ui}header{padding:24px}article{padding:32px;'
                 'background:#e6ece9;min-height:350px}</style><header>Northline Studio</header>'
                 '<article><h1>A page worth reviewing</h1><p>Sample preview for the local review.</p></article>',
        ))
        result = page.request.post(self.origin + "/api/sessions",
            data={"name": "Northline Studio", "url": "https://example.com/", "mode": mode})
        self.assertTrue(result.ok, result.text())
        room = result.json()
        path = "/owner/" if actor == "owner" else "/r/"
        page.goto(self.origin + path + room[actor])
        expect(page.locator("#workspace")).to_be_visible()
        return page

    def draw_guest_mark(self, page):
        mark = page.locator("#client-mark")
        expect(mark).to_be_enabled()
        mark.tap()
        viewport = page.locator(".preview-stage").bounding_box()
        x, y = int(viewport["x"] + 26), int(viewport["y"] + 140)
        input_device = page.context.new_cdp_session(page)
        self.addCleanup(input_device.detach)
        for event, points in (
            ("touchStart", [{"x": x, "y": y}]),
            ("touchMove", [{"x": x + 80, "y": y + 3}]),
            ("touchMove", [{"x": x + 130, "y": y + 5}]),
            ("touchEnd", []),
        ):
            # Space the samples like a drawn line. An instantaneous swipe can
            # suppress the following tap as a fling cancellation in Chromium.
            page.wait_for_timeout(60)
            input_device.send("Input.dispatchTouchEvent", {"type": event, "touchPoints": points})

    def test_guest_draft_is_below_the_preview_without_resizing_the_marked_view(self):
        for width in (390, 320):
            with self.subTest(width=width):
                page = self.enter_review(actor="guest", width=width)
                viewport = page.locator(".preview-stage")
                before = viewport.bounding_box()
                self.draw_guest_mark(page)
                batch = page.locator("#client-batch")
                expect(batch).to_be_visible()
                expect(batch.get_by_role("button", name="Share note")).to_be_visible()
                self.assertEqual(viewport.bounding_box(), before)
                self.assertGreaterEqual(batch.bounding_box()["y"], before["y"] + before["height"])
                notes = page.locator("#client-notes").bounding_box()
                self.assertLess(batch.bounding_box()["y"] + batch.bounding_box()["height"], notes["y"] + 2)

    def test_guest_draft_and_tool_docks_fit_on_compact_screens(self):
        for width, height in ((320, 568), (351, 640), (360, 640), (375, 667), (390, 780), (568, 320)):
            with self.subTest(width=width, height=height):
                page = self.enter_review(actor="guest", width=width, no_capture=True)
                page.set_viewport_size({"width": width, "height": height})
                stage = page.locator(".preview-stage")
                before = stage.bounding_box()
                self.draw_guest_mark(page)
                share = page.locator("#client-batch-share")
                expect(share).to_be_visible()
                self.assertEqual(stage.bounding_box(), before)
                batch = page.locator("#client-batch").bounding_box()
                tools = page.locator(".client-tools").bounding_box()
                self.assertGreaterEqual(batch["y"], before["y"] + before["height"])
                self.assertLessEqual(batch["y"] + batch["height"], tools["y"])
                for selector in ("#client-batch-share", "#client-batch-undo", "#client-batch-options summary"):
                    button = page.locator(selector)
                    expect(button).to_be_in_viewport()
                    self.assertGreaterEqual(button.bounding_box()["height"], 44)
                    self.assertTrue(button.evaluate("""el => {
                      const r = el.getBoundingClientRect();
                      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
                    }"""))

    def test_plain_mobile_url_declares_snapshot_limit_before_marking(self):
        owner = self.enter_review(mode="solo", width=320, no_capture=True)
        owner_status = owner.locator("#preview-capture-status")
        expect(owner_status).to_have_text("Add a screenshot to attach a page image")
        expect(owner_status).to_be_visible()
        expect(owner.locator("#marker")).to_be_enabled()
        self.assertLessEqual(owner.locator(".preview-toolbar").evaluate("e => e.scrollWidth"), 320)

        guest = self.enter_review(actor="guest", width=320, no_capture=True)
        guest_status = guest.locator("#client-capture-status")
        expect(guest_status).to_have_text("Add a screenshot to attach a page image")
        expect(guest_status).to_be_visible()
        stage = guest.locator(".preview-stage")
        before = stage.bounding_box()
        self.assertGreaterEqual(guest_status.bounding_box()["y"], before["y"] + before["height"])
        self.draw_guest_mark(guest)
        expect(guest_status).to_be_hidden()
        expect(guest.locator("#client-batch-message")).to_have_text("Draft · No snapshot")
        expect(guest.locator("#client-batch-share")).to_be_visible()
        self.assertEqual(stage.bounding_box(), before)
        guest.wait_for_timeout(500)
        guest.locator("#client-batch-share").tap()
        expect(guest.locator("#client-batch-message")).to_contain_text("Draft not shared")
        expect(guest.locator("#client-batch-retry-capture")).to_be_visible()
        expect(guest.locator("#client-batch-attach")).to_be_visible()

    def test_send_to_ai_appears_when_there_is_something_to_send(self):
        page = self.enter_review(mode="solo", phone=False)
        action = page.locator("#send-note-to-ai")
        expect(action).to_be_hidden()
        page.locator("#focus-note").click()
        note = page.locator("#note")
        expect(note).to_be_visible()
        note.fill("Adjust the headline contrast.")
        expect(action).to_be_visible()
        note.fill("")
        expect(action).to_be_hidden()

    def test_header_distinguishes_sync_connection_from_client_presence(self):
        page = self.enter_review(actor="owner", phone=False)
        expect(page.locator("#connection")).to_have_text("Sync live")
        expect(page.locator("#connection")).to_have_attribute("title", "Review sync connection")
        expect(page.locator("#client-presence")).to_have_text("Client offline")
        expect(page.locator("#preview-status")).to_have_text("Live URL preview")

    def test_dirty_fullscreen_transitions_follow_draft_guard(self):
        owner = self.enter_review(mode="solo", no_capture=True)
        body = owner.locator("body")
        switch = owner.locator("#switch-view-dialog")
        def draft(text):
            owner.locator("#focus-note").tap()
            owner.locator("#note").fill(text)
            owner.locator("#close-notes").tap()
            expect(owner.locator("#client-batch-share")).to_be_visible()
        draft("Keep the original viewport draft.")
        owner.locator("#enter-fullscreen").tap()
        expect(switch).to_be_visible(timeout=2500)
        expect(body).not_to_have_class("preview-fullscreen")
        switch.get_by_role("button", name="Cancel", exact=True).tap()
        expect(switch).to_be_hidden()
        expect(owner.locator("#note")).to_have_value("Keep the original viewport draft.")
        owner.locator("#enter-fullscreen").tap()
        switch.get_by_role("button", name="Save & Switch", exact=True).tap()
        # Without evidence Save & Switch must neither publish nor change view.
        expect(owner.locator("#client-batch-message")).to_contain_text("Draft not shared")
        expect(body).not_to_have_class("preview-fullscreen")
        expect(owner.locator("#notes-count")).to_have_text("0")
        expect(owner.locator("#note")).to_have_value("Keep the original viewport draft.")
        owner.locator("#enter-fullscreen").tap()
        expect(switch).to_be_visible()
        switch.get_by_role("button", name="Discard & Switch", exact=True).tap()
        expect(body).to_have_class("preview-fullscreen")
        expect(owner.locator("#note")).to_have_value("")
        owner.locator("#exit-fullscreen").tap()
        expect(body).not_to_have_class("preview-fullscreen")
        expect(owner.locator("#notes-count")).to_have_text("0")
        owner.locator("#enter-fullscreen").tap()
        expect(body).to_have_class("preview-fullscreen")
        expect(switch).to_be_hidden()
        owner.locator("#exit-fullscreen").tap()
        expect(body).not_to_have_class("preview-fullscreen")
        expect(switch).to_be_hidden()

    def test_owner_preview_groups_navigation_separately_from_review_notes(self):
        for phone in (False, True):
            with self.subTest(phone=phone):
                page = self.enter_review(mode="solo", phone=phone, width=320)
                tools = page.get_by_role("group", name="Preview navigation")
                for name in ("Reload preview", "Fullscreen preview"):
                    expect(tools.get_by_role("button", name=name)).to_be_visible()
                width = tools.get_by_role("combobox", name="Preview width")
                expect(width).to_be_visible()
                expect(tools.get_by_role("link", name="Open site in a new tab")).to_be_visible()
                expect(tools.get_by_role("button", name="Notes")).to_have_count(0)
                notes = page.get_by_role("group", name="Review notes controls").get_by_role("button", name="Notes")
                if phone:
                    self.assertAlmostEqual(notes.bounding_box()["y"], width.bounding_box()["y"], delta=1)
                    self.assertGreaterEqual(notes.bounding_box()["height"], 44)
                    self.assertGreaterEqual(width.bounding_box()["height"], 44)
                notes.click()
                expect(page.locator("#review-panel")).to_be_visible()

    def test_owner_and_guest_use_the_same_mark_label_and_active_treatment(self):
        for actor, selector in (("owner", "#marker"), ("guest", "#client-mark")):
            with self.subTest(actor=actor):
                page = self.enter_review(actor=actor)
                control = page.locator(selector)
                expect(control).to_have_accessible_name("Mark")
                expect(control).to_have_css("border-radius", "999px")
                control.tap()
                expect(control).to_have_attribute("aria-pressed", "true")

    def test_notes_distinguish_an_unsent_guest_draft_from_shared_notes(self):
        page = self.enter_review(actor="guest")
        self.draw_guest_mark(page)
        expect(page.locator("#client-batch-share")).to_be_visible()
        # Chromium suppresses synthetic taps immediately after an injected touch drag.
        page.wait_for_timeout(500)
        page.locator("#client-notes").tap()
        panel = page.locator("#review-panel")
        expect(panel.get_by_text("No shared notes yet")).to_be_visible()
        expect(panel.get_by_text("Your draft is not shared.", exact=False)).to_be_visible()
        page.locator("#close-notes").tap()
        expect(page.locator("#client-batch-share")).to_be_visible()

    def test_guest_notes_clear_the_toolbar_after_rotation(self):
        page = self.enter_review(actor="guest", width=320)
        page.set_viewport_size({"width": 320, "height": 568})
        self.draw_guest_mark(page)
        page.wait_for_timeout(500)
        page.tap("#client-notes")
        sheet = page.locator("#review-panel")
        for width, height in ((320, 568), (568, 320), (844, 390), (390, 844)):
            page.set_viewport_size({"width": width, "height": height})
            expect(sheet).to_have_attribute("aria-modal", "true")
            expect(page.locator("#close-notes")).to_be_in_viewport(ratio=1)
            box = sheet.bounding_box()
            self.assertAlmostEqual(box["y"] + box["height"], height, delta=1)
            if width > height:
                self.assertGreater(box["height"], height * .6)
            self.assertEqual(sheet.evaluate("el => el.scrollWidth"), sheet.evaluate("el => el.clientWidth"))
            self.assertTrue(page.locator("#client-controls").evaluate("el => el.inert"))
        page.tap("#close-notes")
        expect(page.locator("#client-batch-share")).to_be_visible()

    def test_managed_review_header_and_tools_fit_with_account_and_ai(self):
        page = self.enter_review(width=320)
        expect(page.locator("#connection")).to_have_text("Sync live")
        # Include the controls normally supplied by the signed-in Worker.
        page.evaluate("""() => {
          document.querySelector('#project-title').textContent = 'Northwind mobile checkout review';
          document.querySelector('#account-button').append(document.createElement('button'));
          document.querySelector('#account-button button').style.width = '44px';
          document.querySelector('#mcp-connection').hidden = false;
          const ai = document.querySelector('#send-note-to-ai');
          ai.hidden = false;
          ai.lastChild.textContent = 'Browse & send to AI';
        }""")
        for width, height in ((320, 568), (390, 844), (568, 320), (640, 360), (960, 640)):
            page.set_viewport_size({"width": width, "height": height})
            self.assertGreater(page.locator("#project-title").bounding_box()["width"], 100)
            for selector in ("#share", "#send-note-to-ai", "#focus-note", "#owner-drawing-tools-more"):
                expect(page.locator(selector)).to_be_in_viewport(ratio=1)

    def test_owner_tools_fit_short_portrait_and_landscape(self):
        page = self.enter_review(width=320)
        for width, height in ((320, 568), (568, 320), (640, 360), (844, 390)):
            page.set_viewport_size({"width": width, "height": height})
            for selector in ("#marker", "#focus-note"):
                expect(page.locator(selector)).to_be_in_viewport(ratio=1)
            title = page.locator("#project-title").bounding_box()
            status = page.locator(".header-status").bounding_box()
            self.assertTrue(title["x"] + title["width"] <= status["x"] or
                            title["y"] + title["height"] <= status["y"])

    def test_signed_out_slate_notice_leaves_room_for_tools(self):
        page = self.enter_review(mode="solo", width=320, no_capture=True)
        expect(page.locator("#connection")).to_have_text("Sync live")
        # The local Node runtime has no temporary rooms. Use the hosted controls.
        page.evaluate("""() => {
            document.querySelector('#temporary-review-note').hidden = false;
            document.querySelector('#save-temporary-notebook').textContent = 'Sign in to save';
            const share = document.querySelector('#share');
            share.hidden = false;
            share.lastChild.textContent = 'Sign in for a client link';
        }""")
        for width, height in ((320, 568), (390, 844), (568, 320), (640, 360), (844, 390)):
            page.set_viewport_size({"width": width, "height": height})
            for selector in ("#save-temporary-notebook", "#marker", "#focus-note"):
                expect(page.locator(selector)).to_be_in_viewport(ratio=1)

    def test_phone_slate_settings_are_in_line_without_losing_preview_height(self):
        for width in (390, 320):
            with self.subTest(width=width):
                page = self.enter_review(mode="solo", width=width)
                gear = page.locator("#owner-settings-open")
                expect(gear).to_be_visible()
                bounds = gear.bounding_box()
                self.assertLess(bounds["y"] + bounds["height"], 75)
                self.assertLessEqual(bounds["x"] + bounds["width"], width)
                self.assertGreaterEqual(page.locator(".preview-stage").bounding_box()["height"], 460)
        client = self.enter_review(mode="client")
        expect(client.get_by_role("button", name="Invite client")).to_be_visible()
        expect(client.locator("#owner-settings-open")).to_be_visible()


if __name__ == "__main__":
    unittest.main()
