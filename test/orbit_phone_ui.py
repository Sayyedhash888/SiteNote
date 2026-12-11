"""Responsive Orbit regression against an isolated localhost server."""
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


class OrbitPhoneTests(unittest.TestCase):
    def test_phone_books_clear_text_during_intro_motion_and_rotation(self):
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        repo = Path(__file__).resolve().parents[1]
        server = subprocess.Popen(
            ["node", "server.js"], cwd=repo, stdout=subprocess.PIPE, text=True,
            env={**os.environ, "PORT": "0", "DATA_FILE": str(tmp / "orbit.json")},
        )
        self.addCleanup(server.stdout.close)
        self.addCleanup(server.wait, 10)
        self.addCleanup(server.terminate)
        origin = "http://127.0.0.1:" + server.stdout.readline().split()[-1]
        playwright = self.enterContext(sync_playwright())
        browser = playwright.chromium.launch(executable_path=os.getenv("SITENOTE_TEST_CHROMIUM"))
        self.addCleanup(browser.close)
        page = browser.new_page(viewport={"width": 390, "height": 780}, is_mobile=True, has_touch=True)
        page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
        page.goto(origin)
        page.locator("#sn-boot").wait_for(state="hidden")
        expect(page.get_by_role("link", name="Enter Workspace")).to_have_attribute("href", "/workspace")
        expect(page.get_by_role("button", name="Orbit", exact=True)).to_have_attribute("aria-pressed", "true")

        # Convey depth without showing one cover through another.
        expect(page.locator("#orbit-stage .book")).not_to_have_count(0)
        page.wait_for_function(
            "() => [...document.querySelectorAll('#orbit-stage .book')]"
            ".every(book => getComputedStyle(book).opacity === '1')"
        )

        for width, height in [(390, 780), (520, 790), (558, 790), (320, 568), (390, 660), (844, 390), (390, 780)]:
            with self.subTest(width=width, height=height):
                page.set_viewport_size({"width": width, "height": height})
                # Resizing repositions the deck, but it shouldn't send covers through the hero.
                page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
                self.assert_deck_clear(page)
                if width > height:
                    self.check_mode_switch(page)

    def check_mode_switch(self, page):
        grid = page.get_by_role("button", name="Grid", exact=True)
        grid.tap()
        expect(grid).to_have_attribute("aria-pressed", "true")
        self.assert_deck_clear(page)
        orbit = page.get_by_role("button", name="Orbit", exact=True)
        orbit.tap()
        expect(orbit).to_have_attribute("aria-pressed", "true")
        self.assert_deck_clear(page)

    def assert_deck_clear(self, page):
        result = page.evaluate("""async () => {
          const books = [...document.querySelectorAll('#orbit-stage .book')];
          const controls = ['.orbit-wordmark', '.orbit-search-pill', '.orbit-acct-btn',
            '.orbit-headline', '.orbit-cta', '.orbit-filters', '.orbit-mode-switch'];
          const overlap = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 3 &&
            Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 3;
          const collisions = new Set();
          let minVisible = Infinity;
          let opaque = true;
          for (let sample = 0; sample < 6; sample++) {
            await new Promise(resolve => setTimeout(resolve, 120));
            opaque &&= books.every(book => getComputedStyle(book).opacity === '1');
            const visible = books.filter(book => Number(book.style.opacity) > .25)
              .map(book => book.getBoundingClientRect());
            minVisible = Math.min(minVisible, visible.length);
            for (const selector of controls) {
              const box = document.querySelector(selector).getBoundingClientRect();
              if (visible.some(book => overlap(book, box))) collisions.add(selector);
            }
          }
          return { collisions: [...collisions], minVisible, opaque };
        }""")
        self.assertTrue(result["opaque"], "Orbit covers should stay opaque after the intro")
        self.assertGreaterEqual(result["minVisible"], 3)
        self.assertEqual(result["collisions"], [])


if __name__ == "__main__":
    unittest.main()

