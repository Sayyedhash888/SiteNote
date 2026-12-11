"""Mobile Workspace regressions. Run with python test/workspace_ui.py."""

import os
import subprocess
import tempfile
import unittest
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


class WorkspaceTests(unittest.TestCase):
    def setUp(self):
        origin = os.environ.get("SITENOTE_TEST_ORIGIN")
        if not origin:
            directory = self.enterContext(tempfile.TemporaryDirectory())
            repo = Path(__file__).resolve().parents[1]
            server = subprocess.Popen(
                ["node", "server.js"], cwd=repo, stdout=subprocess.PIPE, text=True,
                env={**os.environ, "PORT": "0", "DATA_FILE": str(Path(directory) / "review.json")},
            )
            self.addCleanup(server.stdout.close)
            self.addCleanup(server.wait, 10)
            self.addCleanup(server.terminate)
            origin = "http://127.0.0.1:" + server.stdout.readline().split()[-1]
        self.origin = origin
        playwright = self.enterContext(sync_playwright())
        browser = playwright.chromium.launch(executable_path=os.environ.get("SITENOTE_CHROMIUM"))
        self.addCleanup(browser.close)
        self.page = browser.new_page(is_mobile=True, has_touch=True, viewport={"width": 390, "height": 844})
        self.page.route("https://fonts.googleapis.com/**", lambda route: route.abort())

    def check_slow_workspace(self, path, enter_from_home=False):
        pending = []
        if enter_from_home:
            self.page.goto(self.origin)
            link = self.page.get_by_role("link", name="Enter Workspace", exact=True)
            expect(link).to_be_visible()
            self.page.route(path, lambda route: pending.append(route))
            link.tap()
            self.page.wait_for_url(self.origin + "/workspace", wait_until="domcontentloaded")
        else:
            self.page.route(path, lambda route: pending.append(route))
            self.page.goto(self.origin + "/workspace", wait_until="domcontentloaded")
        try:
            expect(self.page.locator("#workspace-boot").get_by_role("status")).to_have_text("Opening Workspace…")
            expect(self.page.locator("#shelf-root")).to_be_hidden()
            expect(self.page.locator("#sn-boot")).to_have_count(0)
            self.assertEqual(len(pending), 1)
        finally:
            for request in pending:
                request.continue_()
        expect(self.page.locator("#workspace-boot")).to_have_count(0)
        expect(self.page.locator("#shelf-root")).to_be_visible()
        self.page.locator("#shelf-workspace-btn").tap()
        expect(self.page.locator("#name")).to_be_focused()

    def test_auth_delay_shows_workspace_feedback(self):
        self.check_slow_workspace("**/api/auth/config")

    def test_enter_workspace_waits_for_shelf_with_feedback(self):
        self.check_slow_workspace("**/shelf-hero.js", enter_from_home=True)

    def test_shelf_failure_offers_retry(self):
        self.page.route("**/shelf-hero.js", lambda route: route.abort(), times=1)
        self.page.goto(self.origin + "/workspace")
        expect(self.page.get_by_text("Could not open Workspace.")).to_be_visible()
        expect(self.page.locator("#sn-boot")).to_have_count(0)
        self.page.get_by_role("link", name="Try again", exact=True).tap()
        expect(self.page.locator("#workspace-boot")).to_have_count(0)
        expect(self.page.locator("#shelf-root")).to_be_visible()


if __name__ == "__main__":
    unittest.main()
