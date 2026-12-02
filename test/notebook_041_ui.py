"""Run against a local Worker with SITENOTE_TEST_ORIGIN set."""
import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright


class PersistentNotebookBrowserTest(unittest.TestCase):
    def test_relay_capture_cross_browser_history_and_regeneration(self):
        origin = os.getenv("SITENOTE_TEST_ORIGIN", "http://127.0.0.1:8787")
        with sync_playwright() as playwright, tempfile.TemporaryDirectory() as temp:
            browser = playwright.chromium.launch()
            owner = browser.new_page(viewport={"width": 1350, "height": 850})
            errors = []
            owner.on("pageerror", lambda error: errors.append(str(error)))
            owner.goto(origin, wait_until="networkidle")
            expect(owner.locator("#developer-sync")).to_be_visible()
            name = "Studio " + uuid4().hex[:8]
            owner.get_by_label("Project name").fill(name)
            owner.get_by_text("File / folder", exact=True).click()
            owner.get_by_label("File or folder name").fill(name)
            owner.locator("#create-button").click()
            owner.wait_for_url("**/owner/*")
            owner_url = owner.url
            key = owner_url.rsplit("/", 1)[-1]
            notebook = key[:32]
            expect(owner.locator("#mcp-connection")).to_have_text("MCP Ready")
            owner.locator("#share").click()
            share_url = owner.locator("#share-link").input_value()
            owner.keyboard.press("Escape")
            owner.goto(origin, wait_until="networkidle")
            combobox = owner.get_by_role("combobox", name="Project name")
            combobox.fill(name.lower())
            combobox.press("ArrowDown")
            combobox.press("Enter")
            expect(owner.locator("#create-button")).to_contain_text("Resume client review")
            owner.locator("#create-button").click()
            owner.wait_for_url(owner_url)
            owner.locator("#share").click()
            expect(owner.locator("#share-link")).to_have_value(share_url)
            owner.keyboard.press("Escape")

            folder = Path(temp) / "site"
            folder.mkdir()
            (folder / "index.html").write_text(
                "<!doctype html><meta charset=utf-8><title>Relay fixture</title>"
                "<style>body{margin:0;background:#fff}h1{padding:30px;margin:0;background:#222;color:white}</style>"
                "<main><h1 data-testid='main-title'>Review the spacing</h1><p>Direct browser rendering through the bridge.</p></main>",
                encoding="utf-8",
            )
            bridge_js = Path(temp) / "bridge.cjs"
            bridge_js.write_bytes(owner.request.get(origin + "/bridge.js").body())
            bridge = subprocess.Popen(["node", str(bridge_js), "--dir", str(folder), key, origin],
                                      stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
            self.addCleanup(bridge.stderr.close)
            self.addCleanup(bridge.wait)
            self.addCleanup(bridge.terminate)
            expect(owner.frame_locator("#preview").get_by_role("heading", name="Review the spacing")).to_be_visible(timeout=15000)
            client = browser.new_page(viewport={"width": 390, "height": 720}, device_scale_factor=3, has_touch=True)
            client.on("pageerror", lambda error: errors.append(str(error)))
            client.goto(share_url, wait_until="networkidle")
            expect(client.frame_locator("#preview").get_by_role("heading", name="Review the spacing")).to_be_visible()
            client.locator("#client-text").click()
            client.locator("#place-text").click(position={"x": 60, "y": 50})
            client.get_by_role("textbox", name="Canvas text").fill("Give the heading more room")
            client.locator("#client-browse").click()
            owner.locator("#toggle-notes").click()
            expect(owner.locator(".note-description")).to_have_text("Give the heading more room", timeout=20000)
            expect(owner.locator(".snapshot-thumb img")).to_be_visible(timeout=25000)
            expect(owner.locator(".pin-status")).to_have_text(re.compile(r"Captured at \d+×\d+"))
            owner.locator("#viewport-size").select_option("mobile")
            expect(owner.locator("[data-live-pin]")).to_have_attribute("data-match-state", "exact", timeout=12000)
            file = folder / "index.html"
            file.write_text(file.read_text(encoding="utf-8").replace("<main>", "<main><section style='padding-top:35px'>")
                            .replace("</main>", "</section></main>"), encoding="utf-8")
            owner.locator("#refresh").click()
            expect(owner.locator("[data-live-pin]")).to_have_attribute("data-match-state", "exact", timeout=12000)
            owner.locator("#viewport-size").select_option("fit")

            clean = browser.new_page(viewport={"width": 1350, "height": 850})
            requests = []
            clean.on("response", lambda response: requests.append(response.url) if response.ok else None)
            clean.on("pageerror", lambda error: errors.append(str(error)))
            clean.goto(owner_url, wait_until="networkidle")
            clean.locator("#toggle-notes").click()
            expect(clean.locator(".snapshot-thumb img")).to_be_visible()
            clean.get_by_role("button", name="View snapshot").click()
            expect(clean.locator("#compare-body img")).to_be_visible()
            expect(clean.locator("#compare-body .historical-pin")).to_be_visible()
            self.assertGreaterEqual(sum("/api/notebooks/" + notebook + "/assets/" in url for url in requests), 2)
            clean.keyboard.press("Escape")

            client.locator("#client-text").click()
            client.locator("#place-text").click(position={"x": 90, "y": 90})
            client.get_by_role("textbox", name="Canvas text").fill("Keep this unsent draft")
            owner.locator("#share").click()
            owner.get_by_role("button", name="Regenerate link").click()
            owner.get_by_role("button", name="Regenerate link now").click()
            expect(owner.locator("#share-link")).not_to_have_value(share_url)
            expect(client.locator("#session-title")).to_have_text("Client link revoked")
            expect(client.locator("#expired-draft-text")).to_have_value("Keep this unsent draft")
            self.assertEqual(errors, [])

    def test_live_url_is_loaded_directly_and_feedback_reaches_owner(self):
        origin = os.getenv("SITENOTE_TEST_ORIGIN", "http://127.0.0.1:8787")
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch()
            owner = browser.new_page(viewport={"width": 1350, "height": 850})
            owner.goto(origin, wait_until="networkidle")
            owner.get_by_label("Project name").fill("Direct preview " + uuid4().hex[:8])
            real_site = os.getenv("SITENOTE_TEST_REAL_LIVE") == "1"
            target = "https://httpbin.org/html" if real_site else "https://example.com/review"
            heading = "Herman Melville - Moby-Dick" if real_site else "Live URL fixture"
            owner.get_by_label("Website URL").fill(target)
            direct = []
            fixture = "<!doctype html><h1>Live URL fixture</h1><p>Same markup in both browsers.</p>"

            def serve(route):
                route.fulfill(content_type="text/html", body=fixture)

            def watch(page):
                page.on("request", lambda request: direct.append(request.url) if request.url == target else None)
                if not real_site:
                    page.route(target, serve)

            watch(owner)
            owner.locator("#create-button").click()
            owner.wait_for_url("**/owner/*")
            expect(owner.frame_locator("#preview").get_by_role("heading", name=heading)).to_be_visible(timeout=15000)
            owner.locator("#share").click()
            share_url = owner.locator("#share-link").input_value()
            owner.keyboard.press("Escape")
            client = browser.new_page(viewport={"width": 390, "height": 720})
            watch(client)
            # Exercise the supported no-capture path without an interactive chooser.
            client.add_init_script("Object.defineProperty(window,'RestrictionTarget',{value:undefined})")
            client.goto(share_url, wait_until="networkidle")
            expect(client.frame_locator("#preview").get_by_role("heading", name=heading)).to_be_visible(timeout=15000)
            client.locator("#client-text").click()
            client.locator("#place-text").click()
            client.get_by_role("textbox", name="Canvas text").fill("Feedback from the live URL")
            client.locator("#client-browse").click()
            owner.locator("#toggle-notes").click()
            expect(owner.locator(".note-description")).to_have_text("Feedback from the live URL", timeout=10000)
            self.assertEqual(direct, [target, target])


if __name__ == "__main__":
    unittest.main()
