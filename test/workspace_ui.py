"""Mobile Workspace regressions. Run with python test/workspace_ui.py."""

import json
import os
import re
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
        expect(self.page.locator("#ds-create-title")).to_be_focused()

    def test_back_from_create_returns_to_the_workspace_and_stays_there(self):
        self.page.goto(self.origin + "/workspace?create=1")
        expect(self.page.locator("#name")).to_be_visible()
        self.page.get_by_role("button", name="Back to Workspace").tap()
        expect(self.page).to_have_url(self.origin + "/workspace")
        expect(self.page.locator("#shelf-root")).to_be_visible()
        expect(self.page.locator("#shelf-workspace-btn")).to_be_focused()
        self.page.reload()
        expect(self.page.locator("#shelf-root")).to_be_visible()
        expect(self.page.locator("#name")).to_be_hidden()

    def test_setup_leads_with_the_project_and_reveals_source_specific_fields(self):
        self.page.goto(self.origin + "/workspace?create=1")
        name = self.page.get_by_role("combobox", name="Project name")
        audience = self.page.get_by_role("group", name="Who is the review for?")
        sources = self.page.get_by_role("group", name="Where is the preview?")
        self.assertLess(name.bounding_box()["y"], audience.bounding_box()["y"])
        expect(self.page.locator("#url")).to_be_visible()
        sources.locator("label").filter(has_text="Localhost").tap()
        expect(self.page.locator("#port")).to_be_visible()
        expect(self.page.locator("#url")).to_be_hidden()
        sources.locator("label").filter(has_text="File / folder").tap()
        expect(self.page.locator("#folder-label")).to_be_visible()
        expect(self.page.locator("#port")).to_be_hidden()
        sources.locator("label").filter(has_text="Live URL").tap()
        name.fill("Setup path test")
        self.page.locator("#url").fill("https://example.com/")
        self.page.get_by_role("button", name="Create Zephyr").tap()
        expect(self.page.locator("#project-title")).to_have_text("Setup path test")

    def test_workspace_create_starts_with_the_form_on_a_small_phone(self):
        self.page.set_viewport_size({"width": 320, "height": 568})
        self.page.goto(self.origin + "/workspace?create=1")
        expect(self.page.locator("#home .intro")).to_be_hidden()
        heading = self.page.get_by_role("heading", name="Start a notebook")
        expect(heading).to_be_visible()
        self.assertLess(heading.bounding_box()["y"], 165)
        source = self.page.locator("#url").bounding_box()
        self.assertLess(source["y"] + source["height"], 568)
        self.page.goto(self.origin + "/?homeMode=classic")
        expect(self.page.locator("#home .intro")).to_be_visible()

    def test_inspect_action_is_named_for_the_selected_book_and_next_to_its_title(self):
        self.seed_shelf()
        caption = self.page.locator(".shelf-caption")
        expect(caption.get_by_role("button", name="Inspect Alpha")).to_be_visible()
        self.page.get_by_role("button", name="Next notebook").tap()
        inspect = caption.get_by_role("button", name="Inspect Beta")
        expect(inspect).to_be_visible()
        inspect.tap()
        expect(self.page.get_by_role("dialog", name="Beta")).to_be_visible()

    def test_detail_opens_with_controls_and_no_clipped_overlay(self):
        self.seed_shelf()
        trigger = self.page.locator("#shelf-play-ring")
        trigger.tap()
        details = self.page.get_by_role("dialog", name="Alpha")
        close = details.get_by_role("button", name="CLOSE")
        expect(close).to_be_visible()
        expect(close).to_be_focused()
        expect(self.page.locator(".shelf-topbar")).to_be_hidden()
        expect(details).to_have_css("clip-path", "none")
        expect(details).to_have_css("transform", "none")
        self.assertIsNone(details.locator("#ds-poster-art").get_attribute("mask"))
        close.tap()
        expect(details).to_be_hidden()
        expect(self.page.locator(".shelf-topbar")).to_be_visible()
        expect(trigger).to_be_focused()

    def test_saved_workspace_has_an_explicit_primary_creation_action(self):
        self.seed_shelf()
        header = self.page.locator(".shelf-topbar")
        create = header.get_by_role("button", name="Create notebook")
        expect(create).to_be_visible()
        expect(header.get_by_role("button", name="View list")).to_be_visible()
        expect(self.page.locator(".shelf-footer").get_by_role("link", name="GitHub")).to_have_attribute(
            "href", "https://github.com/Sayyedhash888/SiteNote"
        )
        create.tap()
        dialog = self.page.get_by_role("dialog", name="New Notebook")
        expect(dialog).to_be_visible()
        expect(self.page.locator("#ds-create-title")).to_be_focused()
        expect(self.page.locator("#name")).to_be_hidden()
        expect(self.page).to_have_url(self.origin + "/workspace")
        dialog.get_by_role("button", name="Close").tap()
        expect(dialog).to_be_hidden()
        expect(create).to_be_focused()

    def test_saved_notebooks_have_a_readable_list_and_keep_filters(self):
        self.seed_shelf()
        toggle = self.page.get_by_role("button", name="View list")
        toggle.tap()
        listed = self.page.get_by_role("region", name="Your notebooks")
        expect(listed).to_be_visible()
        expect(listed.get_by_role("button", name="Open Alpha")).to_be_visible()
        expect(listed.get_by_role("button", name="Open Beta")).to_be_visible()
        expect(self.page.locator("#shelf-stage")).to_be_hidden()
        self.page.get_by_role("tab", name="ARCHIVED").tap()
        expect(listed.get_by_text("No notebooks match this filter.")).to_be_visible()
        self.page.get_by_role("tab", name="ALL", exact=True).tap()
        expect(listed.get_by_role("button", name="Open Beta")).to_be_visible()
        self.page.get_by_role("button", name="View shelf").tap()
        expect(listed).to_be_hidden()
        expect(self.page.locator("#shelf-stage")).to_be_visible()

    def test_list_can_open_a_genuine_local_notebook(self):
        title = "Actual list project"
        room = self.page.request.post(self.origin + "/api/sessions",
            data={"name": title, "url": "https://example.com/"}).json()
        row = {"notebook_id": "list-project", "project_name": title, "owner_key": room["owner"],
               "last_opened_at": 100, "mode": "client_review", "preview_source": "live_url",
               "raw_source": "https://example.com", "total_count": 0}
        self.page.add_init_script("localStorage.setItem('sitenote.local-notebook:list-project', " +
                                  json.dumps(json.dumps(row)) + ")")
        self.page.goto(self.origin + "/workspace")
        self.page.get_by_role("button", name="View list").tap()
        self.page.get_by_role("button", name="Open " + title).tap()
        expect(self.page).to_have_url(self.origin + "/owner/" + room["owner"])
        expect(self.page.locator("#project-title")).to_have_text(title)

    def test_short_shelf_keeps_inspect_tappable_and_survives_rotation(self):
        self.page.set_viewport_size({"width": 320, "height": 568})
        self.page.goto(self.origin + "/workspace")
        self.page.locator("#shelf-workspace-btn").tap()
        expect(self.page.locator("#ds-create-submit")).to_be_in_viewport(ratio=1)
        title = "Northwind mobile checkout review"
        self.page.locator("#ds-create-title").fill(title)
        self.page.locator("#ds-create-url").fill("https://example.org")
        self.page.locator("#ds-create-submit").tap()
        inspect = self.page.locator("#shelf-play-ring")
        expect(inspect).to_be_in_viewport(ratio=1)
        inspect.tap()
        expect(self.page.locator("#ds-cta")).to_be_in_viewport(ratio=1)
        self.page.locator("#ds-close").tap()
        self.page.set_viewport_size({"width": 844, "height": 390})
        row = self.page.get_by_role("button", name="Open " + title)
        expect(row).to_be_in_viewport(ratio=1)
        row.tap(trial=True)
        self.page.set_viewport_size({"width": 390, "height": 844})
        inspect.tap(trial=True)

    def test_saved_shelf_controls_are_touch_sized(self):
        self.seed_shelf()
        for width, height in ((390, 780), (320, 568)):
            with self.subTest(width=width):
                self.page.set_viewport_size({"width": width, "height": height})
                for control in (
                    self.page.locator("#shelf-workspace-btn"),
                    self.page.locator("#shelf-add-group"),
                    self.page.get_by_role("tab", name="SLATE"),
                    self.page.locator("#shelf-next"),
                ):
                    rect = control.bounding_box()
                    self.assertGreaterEqual(rect["height"], 44, rect)
                    self.assertLessEqual(rect["x"] + rect["width"], width + 1, rect)

    def test_empty_shelf_has_one_clear_creation_action(self):
        self.page.goto(self.origin + "/workspace")
        expect(self.page.get_by_role("heading", name="Start your first review")).to_be_visible()
        create = self.page.get_by_role("button", name="Create notebook", exact=True)
        expect(create).to_have_count(1)
        expect(self.page.locator("#shelf-play-ring")).to_be_hidden()
        expect(self.page.locator("#shelf-tabs")).to_be_hidden()
        create.tap()
        expect(self.page.locator("#ds-create-title")).to_be_focused()
        dialog = self.page.get_by_role("dialog", name="New Notebook")
        dialog.get_by_label("Site title").fill("First Shelf review")
        dialog.get_by_label("Target URL").fill("https://example.com/")
        dialog.get_by_role("button", name="Create notebook").tap()
        expect(dialog).to_be_hidden()
        expect(self.page.locator("#shelf-cap-title")).to_have_text("First Shelf review")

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

    def test_normal_auth_uses_the_onboarding_book_for_both_forms(self):
        self.page.route("**/api/auth/config", lambda route: route.fulfill(json={
            "mode": "clerk", "publishableKey": "test", "frontend": self.origin,
        }))
        self.page.route("**/npm/@clerk/ui@1/dist/ui.browser.js", lambda route: route.fulfill(
            body="", content_type="text/javascript",
        ))
        # Exercise the real account module and navigation without creating a Clerk account.
        self.page.route("**/clerk.bundle.js", lambda route: route.fulfill(
            content_type="text/javascript", body="""export class Clerk {
              async load() { this.loaded = true; }
              addListener() { return () => {}; }
              mountSignIn(host, { signUpUrl }) {
                host.classList.add('account-clerk');
                const link = document.createElement('a');
                link.href = signUpUrl;
                link.textContent = 'Sign up';
                host.append(link);
              }
              mountSignUp(host, { signInUrl }) {
                const link = document.createElement('a');
                link.href = signInUrl;
                link.textContent = 'Sign in';
                host.append(link);
              }
            }""",
        ))
        self.page.goto(self.origin + "/?auth=signin")
        dialog = self.page.get_by_role("dialog", name="Workspace onboarding")
        form = dialog.locator("#ob-clerk-host")
        expect(form.get_by_role("link", name="Sign up")).to_be_visible()
        expect(self.page.locator("#account-screen")).to_be_hidden()
        self.page.emulate_media(reduced_motion="reduce")
        book = dialog.locator(".ob-book.is-open")
        for width, height in ((1440, 900), (390, 844)):
            self.page.set_viewport_size({"width": width, "height": height})
            initial = book.bounding_box()
            for button, step in (("ob-guest-skip", 2), ("ob-p2-next", 3),
                                 ("ob-p3-back", 2), ("ob-p2-back", 1)):
                dialog.locator("#" + button).tap()
                expect(dialog.locator('.ob-sheet[data-pos="front"]')).to_have_attribute("data-page", str(step))
                self.assertEqual(book.bounding_box(), initial, (width, step))
        self.page.emulate_media(reduced_motion="no-preference")
        form.get_by_role("link", name="Sign up").tap()
        expect(self.page).to_have_url(self.origin + "/?auth=signup")
        expect(form.get_by_role("link", name="Sign in")).to_be_visible()
        expect(self.page.locator("#account-screen")).to_be_hidden()
        self.page.goto(self.origin + "/workspace?auth=signup")
        expect(self.page).to_have_url(self.origin + "/?auth=signup")
        expect(form.get_by_role("link", name="Sign in")).to_be_visible()
        self.page.goto(self.origin + "/?homeMode=classic&auth=signup")
        expect(self.page.locator("#account-form").get_by_role("link", name="Sign in")).to_be_visible()
        expect(dialog).to_be_hidden()

    def test_delayed_sign_in_and_sign_up_clear_workspace_feedback(self):
        for path in ("/workspace?auth=signin", "/?workspace&auth=signup"):
            with self.subTest(path=path):
                pending = []
                self.page.route("**/api/auth/config", lambda route: pending.append(route), times=1)
                self.page.goto(self.origin + path, wait_until="domcontentloaded")
                try:
                    expect(self.page.locator("#workspace-boot").get_by_role("status")).to_have_text("Opening Workspace…")
                    expect(self.page.locator("#sn-boot")).to_have_count(0)
                    self.assertEqual(len(pending), 1)
                finally:
                    for request in pending:
                        request.fulfill(json={"mode": "unconfigured"})
                expect(self.page.locator("#workspace-boot")).to_have_count(0)
                expect(self.page.locator("#account-screen")).to_be_visible()
                expect(self.page.locator("#account-status")).to_have_text("SiteNote sign-in is not configured.")

    def test_handled_account_startup_error_replaces_workspace_feedback(self):
        pending = []
        self.page.route("**/account.js", lambda route: pending.append(route), times=1)
        self.page.goto(self.origin + "/workspace", wait_until="domcontentloaded")
        try:
            expect(self.page.locator("#workspace-boot").get_by_role("status")).to_have_text("Opening Workspace…")
            self.assertEqual(len(pending), 1)
        finally:
            for request in pending:
                request.abort()
        expect(self.page.locator("#workspace-boot")).to_have_count(0)
        expect(self.page.get_by_role("heading", name="Could not load SiteNote")).to_be_visible()

    def seed_shelf(self):
        self.page.add_init_script("""(() => {
          const firstOpen = Date.now();
          ['Alpha', 'Beta'].forEach((name, index) => localStorage.setItem('sitenote.local-notebook:' + name,
            JSON.stringify({notebook_id: name, project_name: name, owner_key: 'a'.repeat(32),
              last_opened_at: firstOpen - index, mode: 'client_review', preview_source: 'live_url',
              raw_source: 'https://example.com', total_count: 0})));
        })()""")
        self.page.goto(self.origin + "/workspace")
        title = self.page.locator("#shelf-cap-title")
        expect(title).to_have_text("Alpha")
        return title

    def test_idle_shelf_does_not_rewrite_book_attributes(self):
        self.seed_shelf()
        mutations = self.page.locator("#shelf-track").evaluate("""track => new Promise(resolve => {
          let frames = 0;
          let mutations = 0;
          const observer = new MutationObserver(records => { mutations += records.length; });
          observer.observe(track, {subtree: true, attributes: true, attributeFilter: ['data-active', 'style']});
          // Force a same-size layout check even if Chrome has already delivered its first frame.
          window.dispatchEvent(new Event('resize'));
          function step() {
            if (++frames < 30) requestAnimationFrame(step);
            else {
              mutations += observer.takeRecords().length;
              observer.disconnect();
              resolve(mutations);
            }
          }
          requestAnimationFrame(step);
        })""")
        self.assertEqual(mutations, 0)

    def test_resize_updates_geometry_and_next_cover_without_rewriting_active_state(self):
        self.seed_shelf()
        active = self.page.locator('#shelf-track .cv[data-active="true"] .cv-title')
        expect(active).to_have_text("Alpha")
        cover = self.page.locator('#shelf-track .cv[data-active="true"]')
        before = cover.evaluate("el => getComputedStyle(el).width")
        self.page.locator("#shelf-track").evaluate("""track => {
          window.shelfActiveWrites = 0;
          new MutationObserver(records => { window.shelfActiveWrites += records.length; })
            .observe(track, {subtree: true, attributes: true, attributeFilter: ['data-active']});
        }""")
        self.page.set_viewport_size({"width": 600, "height": 440})
        expect(self.page.locator("#shelf-list")).to_be_visible()
        self.page.set_viewport_size({"width": 600, "height": 740})
        expect(cover).not_to_have_css("width", before)
        self.assertEqual(self.page.evaluate("window.shelfActiveWrites"), 0)
        expect(active).to_have_text("Alpha")
        self.page.get_by_role("button", name="Next notebook").tap()
        expect(active).to_have_text("Beta")

    def test_shelf_drag_keeps_caption_stable_until_selection(self):
        title = self.seed_shelf()
        stage = self.page.locator("#shelf-stage")
        geometry = stage.evaluate("""stage => {
          const box = stage.getBoundingClientRect();
          const root = getComputedStyle(stage.closest('#shelf-root'));
          const pitch = parseFloat(root.getPropertyValue('--ws')) + .03 * parseFloat(root.getPropertyValue('--H-px'));
          return {x: box.x + box.width / 2, y: box.y + box.height / 2, pitch: Math.max(40, pitch)};
        }""")
        touch = self.page.context.new_cdp_session(self.page)

        def point(delta):
            return {"x": geometry["x"] - geometry["pitch"] * delta, "y": geometry["y"]}

        touch.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [point(0)]})
        for delta in [.30, .85, .30, .85]:
            touch.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [point(delta)]})
            expect(stage).to_have_class(re.compile(r"\bis-dragging\b"))
            self.page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
            self.assertEqual(title.locator(".cap-span").last.text_content(), "Alpha")
        touch.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        expect(title).to_have_text("Beta")
        self.page.get_by_role("button", name="Previous notebook").tap()
        expect(title).to_have_text("Alpha")


if __name__ == "__main__":
    unittest.main()
