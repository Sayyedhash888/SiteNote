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
        playwright = self.enterContext(sync_playwright())
        browser = playwright.chromium.launch()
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

    def test_create_form_adapts_to_short_and_narrow_viewports(self):
        page = self.page
        page.goto(self.origin)
        create = page.locator("#create-button")
        for width, height in [(1350, 745), (1280, 640), (1024, 600), (768, 1024), (390, 844)]:
            with self.subTest(width=width, height=height):
                page.set_viewport_size({"width": width, "height": height})
                self.assertTrue(page.evaluate("document.documentElement.scrollWidth === innerWidth"))
                expect(create).to_be_in_viewport(ratio=1)

        page.set_viewport_size({"width": 320, "height": 568})
        page.get_by_text("Localhost", exact=True).click()
        port = page.locator("#create").get_by_label("Local port")
        expect(port).to_be_visible()
        self.assertTrue(page.evaluate("document.documentElement.scrollWidth === innerWidth"))
        port.focus()
        page.keyboard.press("Tab")
        expect(create).to_be_focused()
        expect(create).to_be_in_viewport(ratio=1)

    def test_localhost_and_files_open_separate_bridge_setup(self):
        page = self.page
        page.locator("#close-notes").click()
        page.locator("#open-setup").click()
        expect(page.locator("#bridge-port")).to_be_visible()
        expect(page.locator("#bridge-file-fields")).to_be_hidden()
        expect(page.locator("#bridge-source")).to_be_hidden()

        page.goto(self.origin)
        page.get_by_text("File / folder", exact=True).click()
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
        expect(confirm).to_have_text("Send without snapshot")
        expect(confirm).to_be_enabled()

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

        mark_btn.click()
        box = page.locator("#canvas").bounding_box()
        page.mouse.move(box["x"] + 60, box["y"] + 80)
        page.mouse.down()
        page.mouse.move(box["x"] + 180, box["y"] + 120)
        page.mouse.up()
        expect(page.locator("#client-batch-message")).to_contain_text(re.compile(r"Saving in \d+s"))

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
        expect(page.locator("#client-batch-message")).to_contain_text(re.compile(r"Saving in \d+s|Saving when you finish"))

        page.locator("#client-browse").click()
        expect(page.locator("#client-notes-count")).to_have_text("2", timeout=5000)
        saved_notes = page.request.get(self.origin + "/api/session/" + session["owner"]).json()["notes"]
        self.assertGreater(saved_notes[1]["before"]["bytes"], 0)
        page.locator("#client-notes").click()
        expect(page.locator("#notes")).to_contain_text("Tighten this heading")


if __name__ == "__main__":
    unittest.main()
