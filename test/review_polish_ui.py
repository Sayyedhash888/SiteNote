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

    def enter_review(self, *, mode="client", actor="owner", phone=True, width=390):
        page = self.browser.new_page(is_mobile=phone, has_touch=phone,
            viewport={"width": width if phone else 1440, "height": 780 if phone else 900})
        self.addCleanup(page.close)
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
