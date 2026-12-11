"""Public sample handoff, using temporary browser data and a disposable localhost server."""
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


class DemoWorkspaceTests(unittest.TestCase):
    def setUp(self):
        self.origin = os.getenv("SITENOTE_TEST_ORIGIN")
        if not self.origin:
            temp = self.enterContext(tempfile.TemporaryDirectory())
            server = subprocess.Popen(["node", "server.js"], cwd=Path(__file__).resolve().parents[1],
                                      env={**os.environ, "PORT": "0", "DATA_FILE": str(Path(temp) / "review.json")},
                                      stdout=subprocess.PIPE, text=True)
            self.addCleanup(server.stdout.close)
            self.addCleanup(server.wait, 10)
            self.addCleanup(server.terminate)
            self.origin = "http://127.0.0.1:" + server.stdout.readline().split()[-1]
        pw = self.enterContext(sync_playwright())
        self.browser = pw.chromium.launch(executable_path=os.getenv("SITENOTE_TEST_CHROMIUM"))
        self.addCleanup(self.browser.close)

    def test_selected_demos_keep_their_cover_note_and_illustrated_change(self):
        for mobile, slug, title, category, note, visual, prop in (
            (True, "oakhaven-law", "Oakhaven Law", "Zephyr", "Partner Bio Grid", ".practice-tag", "minHeight"),
            (False, "kestrel-cloud", "Kestrel Cloud", "Slate", "Latency Badge Contrast", ".latency", "borderTopWidth"),
        ):
            with self.subTest(slug=slug), self.browser.new_context(
                is_mobile=mobile, has_touch=mobile, reduced_motion="reduce",
                viewport={"width": 390 if mobile else 1280, "height": 780},
            ) as context:
                page = context.new_page()
                page.route("https://fonts.googleapis.com/**", lambda r: r.abort())
                if mobile:  # Real sign-in stays available on Home; no sign-in is needed to try a sample.
                    page.route("**/api/auth/config", lambda r: r.fulfill(json={"mode": "unconfigured"}))
                page.goto(self.origin + "/?homeMode=orbit")
                if mobile:
                    expect(page.locator("#orbit-acct-label")).to_have_text("Sign in")
                page.get_by_role("searchbox").fill(title)
                hit = page.locator("#orbit-search-results button").filter(has_text=title)
                hit.tap() if mobile else hit.click()
                expect(page.locator("#orbit-focus-title")).to_have_text(title)
                style = "el => ['--cov-bg','--cov-ink','--cov-accent'].map(k => el.style.getPropertyValue(k))"
                front = page.locator(f".book[aria-label^='{title}'] .front-face")
                palette = front.evaluate(style)
                expect(front.locator(".cov-grid-cell")).to_have_count(4)
                expect(front.locator(".cov-grid-cell.is-accent")).to_have_count(1)
                expect(front.locator(".cov-pin")).to_have_count(1)
                expect(page.locator("#orbit-stage .cov-art")).to_have_count(0)
                link = page.get_by_role("link", name="Try in Workspace")
                dest = self.origin + "/workspace?demo=" + slug
                expect(link).to_have_attribute("href", "/workspace?demo=" + slug)
                saved = page.evaluate("JSON.stringify(localStorage)")
                requests = []
                page.on("request", lambda request: requests.append((request.method, request.url)))
                link.tap() if mobile else link.click()
                expect(page).to_have_url(dest)
                expect(page.get_by_role("heading", name=title, exact=True)).to_be_visible()
                expect(page.get_by_text("Workspace / Sample review")).to_be_visible()
                expect(page.locator("#mode")).to_contain_text(category)
                expect(page.locator("#note-title")).to_have_text(note)
                expect(page.locator("#note-body")).to_have_text(
                    "Client requested higher contrast on practice tags and larger mobile tap targets." if mobile else
                    "Increase badge border contrast on dark rows and verify keyboard focus ring.")
                self.assertEqual(page.locator("#cover .front-face").evaluate(style), palette)
                expect(page.locator("#cover .cov-grid-cell")).to_have_count(4)
                expect(page.locator("#cover .cov-pin")).to_have_count(1)
                self.assertEqual(page.locator("#sample iframe").count(), 0)
                field = page.locator("#scene " + visual).first
                initial = field.evaluate("(el,p) => getComputedStyle(el)[p]", prop)
                compare = page.get_by_role("button", name="Show suggested change")
                if mobile:
                    compare.tap()
                else:
                    compare.focus()
                    page.keyboard.press("Enter")
                expect(page.locator("#version")).to_have_text("Suggested")
                expect(page.locator("#change-status")).not_to_be_empty()
                self.assertNotEqual(field.evaluate("(el,p) => getComputedStyle(el)[p]", prop), initial)
                page.get_by_role("button", name="Show original").click()
                self.assertEqual(field.evaluate("(el,p) => getComputedStyle(el)[p]", prop), initial)
                page.reload()
                expect(page).to_have_url(dest)
                expect(page.locator("#title")).to_have_text(title)
                expect(page.locator("#version")).to_have_text("Original")
                self.assertEqual(page.evaluate("JSON.stringify(localStorage)"), saved)
                self.assertTrue(requests)
                for method, url in requests:
                    self.assertIn(method, ("GET", "HEAD"))
                    self.assertTrue(url.startswith(self.origin + "/"), url)
                    self.assertNotIn("/api/", urlsplit(url).path)
                page.get_by_role("link", name="Back to Workspace").click()
                expect(page).to_have_url(self.origin + "/workspace")
                expect(page.locator("#shelf-root")).to_be_visible()
                expect(page.locator("#sample")).to_have_count(0)

    def test_failed_sample_retries_the_same_book_with_a_fresh_module_graph(self):
        for asset, title, slug in (("sample.mjs", "Oakhaven Law", "oakhaven-law"),
                                   ("orbit-cover.mjs", "Kestrel Cloud", "kestrel-cloud")):
            with self.subTest(asset=asset), self.browser.new_context(reduced_motion="reduce") as context:
                page = context.new_page()
                page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
                page.goto(self.origin)
                page.locator("#app:not([inert])").wait_for(state="attached")
                page.get_by_role("searchbox").fill(title)
                page.locator("#orbit-search-results button").first.click()
                pending = []
                pattern = "**/" + asset
                page.route(pattern, lambda route: pending.append(route))
                with page.expect_request(pattern):
                    page.get_by_role("link", name="Try in Workspace").click(no_wait_after=True)
                status = page.locator("#fallback")
                retry = page.get_by_role("link", name="Retry sample review")
                back = page.get_by_role("link", name="Back to Workspace")
                expect(status).to_have_text("Opening sample review…")
                expect(retry).to_be_hidden()
                pending[0].abort()
                expect(status).to_have_text("The sample review could not load.")
                expect(retry).to_be_visible()
                back.focus()
                page.keyboard.press("Tab")
                expect(retry).to_be_focused()
                with page.expect_request(pattern):
                    page.keyboard.press("Enter")
                expect(status).to_have_text("Opening sample review…")
                self.assertEqual(len(pending), 2)
                pending[1].continue_()
                expect(page.get_by_role("heading", name=title, exact=True)).to_be_visible()
                expect(page).to_have_url(self.origin + "/workspace?demo=" + slug)
                expect(page.locator("#fallback")).to_be_hidden()
                expect(retry).to_be_hidden()
                page.get_by_role("button", name="Show suggested change").click()
                expect(page.locator("#version")).to_have_text("Suggested")

    def test_compact_comparison_reaches_the_detail_and_returns_focus_to_the_toggle(self):
        cases = (
            (320, 568, True, "reduce", "Oakhaven Law", ".practice-tag"),
            (568, 320, False, "reduce", "Oakhaven Law", ".practice-tag"),
            (568, 320, True, "no-preference", "Looma Archive", ".gallery-plate"),
            (320, 568, False, "no-preference", "Kestrel Cloud", ".latency"),
        )
        for width, height, touch, motion, title, selector in cases:
            with self.subTest(width=width, book=title), self.browser.new_context(
                viewport={"width": width, "height": height}, has_touch=touch, is_mobile=touch,
                reduced_motion=motion
            ) as context:
                page = context.new_page()
                page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
                page.goto(self.origin)
                page.locator("#app:not([inert])").wait_for(state="attached")
                page.get_by_role("searchbox").fill(title)
                hit = page.locator("#orbit-search-results button").first
                hit.tap() if touch else hit.press("Enter")
                link = page.get_by_role("link", name="Try in Workspace")
                link.tap() if touch else link.press("Enter")
                expect(page.get_by_role("heading", name=title, exact=True)).to_be_visible()
                sample_url = page.url
                detail = page.locator("#scene " + selector).first
                compare = page.locator("#compare")
                back = page.get_by_role("button", name="Back to comparison")
                expect(back).to_be_hidden()
                transfers = 0
                for version in ("Suggested", "Original", "Suggested", "Original"):
                    compare.tap() if touch else compare.press("Enter")
                    expect(page.locator("#version")).to_have_text(version)
                    expect(detail).to_be_in_viewport(ratio=1)
                    if detail.evaluate("el => el === document.activeElement"):
                        transfers += 1
                        expect(back).to_be_in_viewport(ratio=1)
                        if touch:
                            back.tap()
                        else:
                            page.keyboard.press("Tab")
                            expect(back).to_be_focused()
                            page.keyboard.press("Enter")
                    expect(compare).to_be_focused()
                    expect(compare).to_be_in_viewport(ratio=1)
                    expect(page).to_have_url(sample_url)
                self.assertGreater(transfers, 0)

    def test_demo_filters_describe_the_examples_not_product_modes(self):
        page = self.browser.new_page(reduced_motion="reduce")
        self.addCleanup(page.close)
        page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
        page.goto(self.origin + "/?homeMode=orbit")
        filters = page.get_by_role("group", name="Filter demo examples")
        expect(filters.get_by_role("button")).to_have_count(4)
        self.assertEqual(filters.get_by_role("button").all_text_contents(),
                         ["Clients", "Solo", "With an agent", "UI audits"])
        agent = filters.get_by_role("button", name="With an agent")
        agent.click()
        expect(agent).to_have_attribute("aria-pressed", "true")
        expect(page.locator("#orbit-stage .book[aria-label^=Vespera]")).to_have_css("opacity", "1")
        expect(page.locator("#orbit-stage .book[aria-label^=Oakhaven]")).to_have_css("opacity", "0")
        agent.click()
        expect(page.locator("#orbit-stage .book[aria-label^=Oakhaven]")).to_have_css("opacity", "1")

    def test_sample_does_not_replace_other_routes_or_genuine_notebooks(self):
        page = self.browser.new_page(reduced_motion="reduce")
        self.addCleanup(page.close)
        page.route("https://fonts.googleapis.com/**", lambda r: r.abort())
        for query in ("?demo=not-a-demo", "?demo=oakhaven-law&create=1", "?demo=oakhaven-law&auth=signin"):
            resp = page.request.get(self.origin + "/workspace" + query)
            self.assertTrue(resp.ok)
            self.assertIn('id="shelf-root"', resp.text())
            self.assertNotIn('id="change-status"', resp.text())

        # Use actual room keys: the Worker correctly redirects nonexistent owner links.
        rows = []
        for i in range(1, 4):
            title = "Local notebook " + str(i)
            room = page.request.post(self.origin + "/api/sessions",
                data={"name": title, "url": "https://example.com/", "mode": "client"})
            self.assertTrue(room.ok, room.text())
            rows.append({"notebook_id": str(i), "project_name": title, "owner_key": room.json()["owner"],
                         "last_opened_at": 100 + i, "mode": "client_review", "preview_source": "live_url",
                         "raw_source": "https://example.com", "total_count": 0})
        # Use the browser library on both backends (the Node default) so
        # identical local rows can coexist with real backend owner links.
        page.route("**/api/notebooks", lambda route: route.fulfill(json={"notebooks": [], "storage": "browser"}))
        page.route("https://example.com/**", lambda route: route.fulfill(
            content_type="text/html", body="<h1>Project fixture</h1>"))
        page.goto(self.origin + "/?homeMode=orbit")
        page.evaluate("""rows => rows.forEach(r => localStorage.setItem(
            'sitenote.local-notebook:' + r.notebook_id, JSON.stringify(r)))""", rows)
        page.reload()
        expect(page.locator("#orbit-myshelf-count")).to_have_text("3")
        page.get_by_role("searchbox").fill("Local notebook 2")
        page.locator("#orbit-search-results button").filter(has_text="Local notebook 2").click()
        expect(page).to_have_url(self.origin + "/owner/" + rows[1]["owner_key"])
        expect(page.locator("#workspace")).to_be_visible()



if __name__ == "__main__":
    unittest.main()
