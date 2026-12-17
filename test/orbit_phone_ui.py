"""Responsive Orbit regression against an isolated localhost server."""
import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


class OrbitPhoneTests(unittest.TestCase):
    def setUp(self):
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
        self.origin = origin
        self.browser = browser

    def test_cold_home_status_names_the_landing_page(self):
        for motion in ("no-preference", "reduce"):
            with self.subTest(motion=motion), self.browser.new_context(reduced_motion=motion) as context:
                page = context.new_page()
                page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
                pending = []
                page.route("**/api/auth/config", lambda route: pending.append(route))
                with page.expect_request("**/api/auth/config"):
                    page.goto(self.origin, wait_until="domcontentloaded")
                status = page.locator("#sn-boot").get_by_role("status")
                try:
                    expect(status).to_be_visible()
                    expect(status).to_have_text("Opening SiteNote Home…")
                    expect(page.locator("#workspace-boot")).to_be_hidden()
                finally:
                    for route in pending:
                        route.continue_()
                expect(page.locator("#sn-boot")).to_have_count(0)
                enter = page.get_by_role("link", name="Enter Workspace")
                expect(enter).to_be_visible()
                expect(enter).to_have_attribute("href", "/workspace")

    def test_intro_keeps_notebooks_together_until_landing(self):
        for width, count in ((1350, 3), (390, 3), (390, 5), (390, 6), (1350, 10)):
            with self.subTest(width=width, count=count), self.browser.new_context(viewport={"width": width, "height": 850}) as context:
                page = context.new_page()
                page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
                page.add_init_script("""addEventListener('sitenote:revealing', () => {
                    window.landed = window.flying?.every(book => book.isConnected);
                }, {once: true});""")
                pending = []
                page.route("**/api/notebooks", lambda route: pending.append(route))
                with page.expect_request("**/api/notebooks", timeout=5000):
                    page.goto(self.origin, wait_until="domcontentloaded")
                expect(page.locator(".sn-open-book")).to_be_visible()
                expect(page.locator(".sn-book").first).to_be_hidden()
                progress = page.locator(".sn-loader-track")
                self.assertLess(int(progress.get_attribute("aria-valuenow")), 100)
                # The book is laid out behind the loader while the library is pending.
                self.assertTrue(page.evaluate("""() => {
                    const loader = document.querySelector('.sn-loader');
                    return loader.contains(document.elementFromPoint(innerWidth / 2, innerHeight / 2))
                        && getComputedStyle(loader).opacity === '1'
                        && !document.querySelector('.sn-board').getAnimations().length;
                }"""))
                rows = [{"notebook_id": str(i), "project_name": f"Sample {i}"} for i in range(count)]
                pending.pop().fulfill(json={"notebooks": rows})
                expect(page.locator(".sn-stage > *")).to_have_count(count)
                expect(progress).to_have_attribute("aria-valuenow", "100")
                expect(page.locator(".sn-percent")).to_have_text("100%")
                expect(page.locator(".sn-board .cov-title")).to_have_text("SiteNote")
                self.assertTrue(page.evaluate("""() => {
                    const edges = [...document.querySelectorAll('.sn-paired')].map(book => {
                        const faces = [...book.querySelectorAll('.front-face, .back, .spine, .edge-right')]
                            .map(face => face.getBoundingClientRect());
                        return {left: Math.min(...faces.map(r => r.left)), right: Math.max(...faces.map(r => r.right)),
                                bottom: Math.max(...faces.map(r => r.bottom))};
                    });
                    return edges.every((r,i) => r.left >= 0 && r.right <= innerWidth &&
                        Math.abs(r.bottom - edges[0].bottom) < 2 && (!i || edges[i - 1].right < r.left));
                }"""))
                # Sample on the first reveal frame, before the shortest flight ends.
                page.wait_for_function("() => document.querySelector('#app.sn-reveal')")
                expect(page.locator(".sn-stage")).to_be_hidden()
                expect(page.locator(".sn-loader")).to_have_count(0)
                self.assertEqual(page.evaluate("""() => {
                    window.flying = [...document.querySelectorAll('#orbit-stage .book')]
                        .filter(book => book.getAnimations().length);
                    const titles = selector => [...document.querySelectorAll(selector)]
                        .map(el => el.textContent).sort();
                    return [titles('.sn-paired .spine-title'),
                            flying.map(el => el.querySelector('.spine-title').textContent).sort()];
                }"""), [[row["project_name"] for row in rows]] * 2)
                rows[0]["project_name"] = "Updated"
                page.route("**/api/notebooks", lambda route: route.fulfill(json={"notebooks": rows}))
                with page.expect_response("**/api/notebooks", timeout=3000):
                    page.evaluate("window.dispatchEvent(new Event('focus'))")
                expect(page.locator("#app.sn-reveal")).to_have_count(1)
                expect(page.locator("#sn-boot")).to_have_count(0)
                self.assertTrue(page.evaluate("window.landed"))
                expect(page.locator("#orbit-stage .spine-title").filter(has_text="Updated")).to_have_count(1)
                expect(page.locator("#app[inert]")).to_have_count(0)

    def test_home_reload_shows_intro_but_workspace_round_trip_does_not(self):
        page = self.browser.new_page()
        self.addCleanup(page.close)
        page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
        page.goto(self.origin)
        expect(page.get_by_role("link", name="Enter Workspace")).to_be_visible()
        expect(page.locator("#sn-boot")).to_have_count(0)
        self.assertEqual(page.evaluate("sessionStorage.getItem('sitenote.home-intro-seen')"), "1")

        pending = []
        hold_auth = lambda route: pending.append(route)
        page.route("**/api/auth/config", hold_auth)
        with page.expect_request("**/api/auth/config"):
            page.reload(wait_until="domcontentloaded")
        try:
            expect(page.locator("#sn-boot").get_by_role("status")).to_have_text("Opening SiteNote Home…")
            expect(page.locator("#sn-boot")).to_be_visible()
        finally:
            for route in pending:
                route.continue_()
            page.unroute("**/api/auth/config", hold_auth)
        expect(page.locator("#sn-boot")).to_have_count(0)
        with page.expect_request(lambda request: request.is_navigation_request() and
                                 request.url == self.origin + "/workspace", timeout=650):
            page.get_by_role("link", name="Enter Workspace").click(no_wait_after=True)
        expect(page.locator("#shelf-root")).to_be_visible()
        expect(page.locator("#sn-boot")).to_have_count(0)
        page.locator(".shelf-topbar").get_by_role("link", name="SiteNote home").click()
        expect(page.get_by_role("link", name="Enter Workspace")).to_be_visible()
        expect(page.locator("#sn-boot")).to_have_count(0)

    def test_direct_workspace_entry_does_not_play_an_intro_when_opening_home(self):
        page = self.browser.new_page()
        self.addCleanup(page.close)
        page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
        page.goto(self.origin + "/workspace")
        expect(page.locator("#shelf-root")).to_be_visible()
        expect(page.locator("#sn-boot")).to_have_count(0)
        page.locator(".shelf-topbar").get_by_role("link", name="SiteNote home").click()
        expect(page.get_by_role("link", name="Enter Workspace")).to_be_visible()
        expect(page.locator("#sn-boot")).to_have_count(0)

    def test_workspace_handoff_keeps_the_existing_screen_visible(self):
        page = self.browser.new_page()
        self.addCleanup(page.close)
        page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
        page.goto(self.origin + "/?homeMode=orbit")
        page.evaluate("""() => addEventListener('pagehide', () => {
          const status = document.querySelector('#orbit-navigation-status');
          const hero = document.querySelector('.orbit-hero');
          const cta = document.querySelector('.orbit-cta');
          sessionStorage.setItem('test-handoff', JSON.stringify({
            status: status.hidden ? '' : status.textContent,
            heroOpacity: getComputedStyle(hero).opacity,
            ctaWidth: cta.getBoundingClientRect().width,
            hasBlankZoom: Boolean(document.querySelector('#orbit-zoom-portal'))
          }));
        })""")
        page.get_by_role("link", name="Enter Workspace").click()
        expect(page.locator("#shelf-root")).to_be_visible()
        result = page.evaluate("JSON.parse(sessionStorage.getItem('test-handoff'))")
        self.assertEqual(result["status"], "Opening Workspace…")
        self.assertEqual(result["heroOpacity"], "1")
        self.assertGreater(result["ctaWidth"], 100)
        self.assertFalse(result["hasBlankZoom"])

    def test_reduced_motion_keeps_the_controls_still_and_opens_focus_in_place(self):
        page = self.browser.new_page(reduced_motion="reduce")
        self.addCleanup(page.close)
        page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
        page.goto(self.origin)
        expect(page.get_by_role("button", name="Shuffle notebooks")).to_be_visible()
        page.get_by_role("searchbox").fill("Oakhaven")
        page.locator("#orbit-search-results button").filter(has_text="Oakhaven").click()
        expect(page.locator("#orbit-focus-title")).to_have_text("Oakhaven Law")
        panel = page.locator(".orbit-focus-stagger").first
        self.assertEqual(panel.evaluate("el => getComputedStyle(el).transitionDuration"), "0s")
        page.wait_for_function("""() => Number(document.querySelector('.book[aria-label^=Oakhaven]')
            .style.getPropertyValue('--open')) === .92""", timeout=400)

    def test_orbit_moves_on_desktop_and_phone_and_can_be_paused(self):
        signature = """() => [...document.querySelectorAll('#orbit-stage .book')]
            .map(book => {
              const matrix = new DOMMatrix(getComputedStyle(book).transform);
              return [matrix.m41, matrix.m42];
            })"""
        for width, height in ((1440, 900), (390, 780)):
            with self.subTest(width=width), self.browser.new_context(
                viewport={"width": width, "height": height}, is_mobile=width < 600, has_touch=width < 600,
                reduced_motion="no-preference",
            ) as context:
                page = context.new_page()
                page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
                page.goto(self.origin + "/?homeMode=orbit")
                expect(page.locator("#sn-boot")).to_have_count(0)
                expect(page.locator("#orbit-stage .book").first).to_be_visible()
                page.wait_for_function("(sample) => document.querySelector('.book').style.transform !== sample",
                                       arg=page.locator(".book").first.evaluate("(el) => el.style.transform"), timeout=1200)
                page.get_by_role("button", name="Pause book motion").click()
                expect(page.get_by_role("button", name="Resume book motion")).to_be_visible()
                page.wait_for_timeout(500)
                stationary = page.evaluate(signature)
                page.wait_for_timeout(260)
                drift = max(abs(a - b) for start, end in zip(stationary, page.evaluate(signature))
                            for a, b in zip(start, end))
                self.assertLess(drift, .75, "Only subpixel spring settling is expected after pausing.")
                page.reload(wait_until="domcontentloaded")
                expect(page.get_by_role("button", name="Resume book motion")).to_be_visible()
                page.get_by_role("button", name="Resume book motion").click()
                page.wait_for_function("(sample) => document.querySelector('.book').style.transform !== sample",
                                       arg=page.locator(".book").first.evaluate("(el) => el.style.transform"), timeout=1200)

    def test_reduced_motion_has_no_idle_book_animation(self):
        page = self.browser.new_page(viewport={"width": 390, "height": 780}, has_touch=True,
                                     is_mobile=True, reduced_motion="reduce")
        self.addCleanup(page.close)
        page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
        page.add_init_script("""{
          const next = requestAnimationFrame.bind(window);
          window.orbitFrameRequests = 0;
          window.requestAnimationFrame = callback => {
            if (new Error().stack.includes('/orbit-hero.js:')) window.orbitFrameRequests++;
            return next(callback);
          };
        }""")
        page.goto(self.origin + "/?homeMode=orbit")
        expect(page.locator("#sn-boot")).to_have_count(0)
        expect(page.locator("#orbit-motion")).to_be_hidden()
        book = page.locator("#orbit-stage .book").first
        expect(book).to_be_visible()
        page.evaluate("() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))")
        before = book.evaluate("(el) => el.style.transform")
        frames = page.evaluate("orbitFrameRequests")
        self.assertGreater(frames, 0)
        page.wait_for_timeout(360)
        self.assertEqual(book.evaluate("(el) => el.style.transform"), before)
        self.assertEqual(page.evaluate("orbitFrameRequests"), frames, "Idle Orbit should not schedule more work.")
        page.get_by_role("button", name="Grid", exact=True).tap()
        page.wait_for_function("old => document.querySelector('#orbit-stage .book').style.transform !== old", arg=before)
        page.get_by_role("button", name="Orbit", exact=True).tap()
        page.wait_for_function("old => document.querySelector('#orbit-stage .book').style.transform === old", arg=before)
        page.emulate_media(reduced_motion="no-preference")
        page.wait_for_function("old => document.querySelector('#orbit-stage .book').style.transform !== old", arg=before)

    def test_orbit_exposes_actual_spines_and_page_edges(self):
        for width, height in ((1440, 900), (390, 780)):
            with self.subTest(width=width), self.browser.new_context(
                viewport={"width": width, "height": height}, is_mobile=width < 600, has_touch=width < 600,
                reduced_motion="reduce",
            ) as context:
                page = context.new_page()
                page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
                page.goto(self.origin + "/?homeMode=orbit")
                expect(page.locator("#orbit-stage .book").first).to_be_visible()
                page.wait_for_function("""() => {
                  const visible = selector => Array.from(document.querySelectorAll('#orbit-stage ' + selector)).some(edge => {
                    const r = edge.getBoundingClientRect();
                    if (r.width < 5 || r.height < 3) return false;
                    return [.2, .35, .5, .65, .8].some(x => [.2, .35, .5, .65, .8].some(y =>
                      edge.contains(document.elementFromPoint(r.left + r.width * x, r.top + r.height * y))));
                  });
                  return visible('.spine') && (visible('.edge-right') || visible('.edge-top'));
                }""", timeout=2000)

    def test_reveal_places_opaque_covers_before_showing_the_shelf_art(self):
        for width, height in ((1440, 900), (390, 780)):
            with self.subTest(width=width), self.browser.new_context(
                is_mobile=width < 600, has_touch=width < 600,
                viewport={"width": width, "height": height},
            ) as context:
                page = context.new_page()
                page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
                page.add_init_script("""addEventListener('sitenote:revealing', () => {
                  window.coverFrames = [];
                  function sample() {
                    const hero = document.querySelector('.orbit-hero-inner').getBoundingClientRect();
                    const books = [...document.querySelectorAll('#orbit-stage .book:not([hidden])')]
                      .filter(book => getComputedStyle(book).visibility === 'visible');
                    const crossHero = books.some(book => {
                      const r = book.getBoundingClientRect();
                      const [x, y] = [(r.left + r.right)/2, (r.top + r.bottom)/2];
                      return x > hero.left && x < hero.right && y > hero.top && y < hero.bottom;
                    });
                    window.coverFrames.push([books.length,
                      books.some(book => getComputedStyle(book).opacity !== '1'), crossHero]);
                    if (window.coverFrames.length < 12) requestAnimationFrame(sample);
                  }
                  requestAnimationFrame(sample);
                })""")
                page.goto(self.origin, wait_until="domcontentloaded")
                page.wait_for_function("() => window.coverFrames?.length === 12")
                frames = [f for f in page.evaluate("window.coverFrames") if f[0]]
                self.assertTrue(frames)
                expected = 6 if width < 600 else 10
                self.assertTrue(all(count == expected and not translucent and not crossed
                                    for count, translucent, crossed in frames), frames)

    def test_touch_hides_the_keyboard_hint_but_desktop_slash_still_works(self):
        for touch in (True, False):
            with self.subTest(touch=touch), self.browser.new_context(
                viewport={"width": 390 if touch else 1280, "height": 780},
                is_mobile=touch, has_touch=touch,
            ) as context:
                page = context.new_page()
                page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
                page.goto(self.origin + "/?homeMode=orbit")
                hint = page.locator(".orbit-kbd")
                if touch:
                    expect(hint).to_be_hidden()
                else:
                    expect(hint).to_be_visible()
                    page.keyboard.press("/")
                    expect(page.get_by_role("searchbox")).to_be_focused()

    def test_phone_deck_shows_six_without_losing_the_other_titles(self):
        page = self.browser.new_page(viewport={"width": 390, "height": 780}, is_mobile=True, has_touch=True,
                                     reduced_motion="reduce")
        self.addCleanup(page.close)
        page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
        page.goto(self.origin + "/?homeMode=orbit")
        display = page.locator("#orbit-stage .book:not([hidden])")
        for width, height in ((390, 780), (844, 390), (390, 780)):
            page.set_viewport_size({"width": width, "height": height})
            expect(display).to_have_count(6)
        page.get_by_role("button", name="Grid", exact=True).tap()
        expect(display).to_have_count(6)
        page.get_by_role("button", name="Orbit", exact=True).tap()
        omitted = page.locator("#orbit-stage .book[hidden]").first.get_attribute("aria-label").split(" (")[0]
        page.get_by_role("button", name="Browse notebook titles").tap()
        choices = page.locator("#orbit-search-results button")
        expect(choices).to_have_count(10)
        choices.filter(has_text=omitted).tap()
        expect(page.get_by_role("dialog", name=omitted)).to_be_visible()
        expect(display.filter(has=page.get_by_role("heading", name=omitted, exact=True)).first).to_be_visible()
        page.get_by_role("button", name="Close focus view").tap()
        expect(display).to_have_count(6)
        page.set_viewport_size({"width": 1280, "height": 900})
        expect(display).to_have_count(10)

    def test_phone_can_browse_all_titles_without_reading_the_small_covers(self):
        page = self.browser.new_page(viewport={"width": 390, "height": 780}, is_mobile=True, has_touch=True)
        self.addCleanup(page.close)
        page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
        page.goto(self.origin + "/?homeMode=orbit")
        titles = page.get_by_role("button", name="Browse notebook titles")
        titles.tap()
        expect(titles).to_have_attribute("aria-expanded", "true")
        expect(page.locator("#orbit-search-results button")).to_have_count(10)
        page.locator("#orbit-search-results button").filter(has_text="Oakhaven Law").tap()
        expect(page.locator("#orbit-focus-title")).to_have_text("Oakhaven Law")
        expect(page.locator("#orbit-search-results")).to_be_hidden()

    def test_grid_keeps_the_workspace_button_full_size_and_the_art_below(self):
        for width, height in ((1440, 900), (1024, 600)):
            with self.subTest(width=width), self.browser.new_context(
                viewport={"width": width, "height": height}, reduced_motion="reduce"
            ) as context:
                page = context.new_page()
                page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
                page.goto(self.origin + "/?homeMode=orbit")
                enter = page.get_by_role("link", name="Enter Workspace")
                expect(enter).to_be_visible()
                old_height = enter.bounding_box()["height"]
                page.get_by_role("button", name="Grid", exact=True).click()
                self.assertGreaterEqual(enter.bounding_box()["height"], 44)
                self.assertAlmostEqual(enter.bounding_box()["height"], old_height, delta=1)
                page.wait_for_function("""() => {
                  const hero = document.querySelector('.orbit-hero-inner').getBoundingClientRect();
                  return [...document.querySelectorAll('#orbit-stage .book')].every(
                    book => book.getBoundingClientRect().top >= hero.bottom);
                }""", timeout=2500)

    def test_the_home_description_has_contrast_and_covers_stay_secondary(self):
        page = self.browser.new_page(viewport={"width": 1440, "height": 900})
        self.addCleanup(page.close)
        page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
        page.goto(self.origin + "/?homeMode=orbit")
        expect(page.locator("#orbit-stage .book").first).to_be_visible()
        result = page.evaluate("""() => {
          const luma = color => color.match(/[0-9.]+/g).slice(0, 3).map(Number)
            .map(x => x / 255).map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4)
            .reduce((sum, c, i) => sum + c * [.2126, .7152, .0722][i], 0);
          const fore = luma(getComputedStyle(document.querySelector('.orbit-sub')).color);
          const back = luma(getComputedStyle(document.body).backgroundColor);
          return {
            contrast: (back + .05) / (fore + .05),
            maxCoverWidth: Math.max(...[...document.querySelectorAll('#orbit-stage .book')]
              .map(cover => cover.getBoundingClientRect().width)),
            intrinsicCoverWidth: document.querySelector('#orbit-stage .book').offsetWidth,
          };
        }""")
        self.assertGreaterEqual(result["contrast"], 4.5)
        self.assertLess(result["maxCoverWidth"], result["intrinsicCoverWidth"])

    def test_headline_is_readable_and_shuffle_is_an_explicit_control(self):
        page = self.browser.new_page(viewport={"width": 390, "height": 780}, is_mobile=True, has_touch=True)
        self.addCleanup(page.close)
        page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
        page.goto(self.origin + "/?homeMode=orbit")
        heading = page.get_by_role("heading", name="One Shelf for Every Web Review.")
        expect(heading).to_be_visible()
        expect(heading.get_by_role("button")).to_have_count(0)
        page.get_by_role("button", name="Shuffle notebooks").tap()
        expect(page.get_by_text("Shelf shuffled")).to_be_visible()

    def test_home_above_fold_explains_and_opens_a_sample_review(self):
        page = self.browser.new_page(viewport={"width": 320, "height": 568}, is_mobile=True, has_touch=True)
        self.addCleanup(page.close)
        page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
        page.goto(self.origin + "/?homeMode=orbit")
        expect(page.get_by_text("Mark a page, compare the fix, and approve it in the same notebook.")).to_be_visible()
        demo = page.get_by_role("link", name="See a demo")
        enter = page.get_by_role("link", name="Enter Workspace")
        for link in (demo, enter):
            rect = link.bounding_box()
            self.assertLess(rect["y"] + rect["height"], 568)
        demo.tap()
        expect(page).to_have_url(self.origin + "/workspace?demo=oakhaven-law")
        expect(page.get_by_role("heading", name="Oakhaven Law")).to_be_visible()

    def test_primary_surfaces_keep_the_same_left_aligned_brand(self):
        page = self.browser.new_page(viewport={"width": 390, "height": 780}, is_mobile=True, has_touch=True)
        self.addCleanup(page.close)
        page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
        room = page.request.post(self.origin + "/api/sessions",
            data={"name": "Brand check", "url": "https://example.com/"}).json()
        for route, header in (
            ("/?homeMode=orbit", ".orbit-topbar"),
            ("/workspace", ".shelf-topbar"),
            ("/?homeMode=classic", "header.top"),
            ("/owner/" + room["owner"], "header.top"),
            ("/workspace?demo=oakhaven-law", ".sample-nav"),
        ):
            with self.subTest(header=header):
                page.goto(self.origin + route)
                mark = page.locator(header).get_by_role("link", name="SiteNote home")
                expect(mark).to_be_visible()
                expect(mark.locator("img")).to_have_attribute("src", re.compile(r"/sitenote-logo\.svg$"))
                self.assertLess(mark.bounding_box()["x"], 37)

    def test_appearance_preference_has_the_same_settings_entry_on_workspace_and_classic(self):
        page = self.browser.new_page(viewport={"width": 380, "height": 780}, is_mobile=True, has_touch=True)
        self.addCleanup(page.close)
        page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
        page.goto(self.origin + "/workspace")
        page.locator(".shelf-footer").get_by_role("button", name="Settings").tap()
        dialog = page.get_by_role("dialog", name="Settings")
        dialog.get_by_role("tab", name="Appearance").tap()
        expect(dialog.get_by_role("link", name="Use Orbit")).to_have_attribute("aria-current", "true")
        dialog.get_by_role("link", name="Use Classic UI").tap()
        expect(page).to_have_url(self.origin + "/")
        expect(page.get_by_role("link", name="Switch to Orbit")).to_be_visible()
        page.locator("#home-settings-open").tap()
        dialog.get_by_role("tab", name="Appearance").tap()
        expect(dialog.get_by_role("link", name="Use Classic UI")).to_have_attribute("aria-current", "true")
        dialog.get_by_role("link", name="Use Orbit").tap()
        expect(page.get_by_role("link", name="Enter Workspace")).to_be_visible()

    def test_classic_mode_is_remembered_without_a_separate_page(self):
        context = self.enterContext(self.browser.new_context())
        page = context.new_page()
        page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
        page.goto(self.origin)
        page.locator("#sn-boot").wait_for(state="hidden")
        page.locator("#orbit-acct-btn").click()
        page.get_by_role("menuitem", name="Classic UI").click()
        expect(page).to_have_url(self.origin + "/")
        expect(page.get_by_role("heading", name="Start a notebook")).to_be_visible()
        expect(page.locator("#orbit-root")).to_be_hidden()
        expect(page.locator("#sn-boot")).to_have_count(0)

        page.reload()
        expect(page.get_by_role("link", name="Switch to Orbit")).to_be_visible()
        second_tab = page.context.new_page()
        second_tab.goto(self.origin)
        expect(second_tab.get_by_role("link", name="Switch to Orbit")).to_be_visible()
        second_tab.close()

        page.goto(self.origin + "/workspace")
        expect(page.locator("#shelf-root")).to_be_visible()
        page.get_by_role("link", name="CLASSIC UI").click()
        expect(page).to_have_url(self.origin + "/")
        page.get_by_role("link", name="Switch to Orbit").click()
        expect(page).to_have_url(self.origin + "/")
        expect(page.locator("#sn-boot")).to_have_count(0)
        expect(page.get_by_role("link", name="Enter Workspace")).to_be_visible()
        page.reload()
        page.locator("#sn-boot").wait_for(state="hidden")
        expect(page.get_by_role("link", name="Enter Workspace")).to_be_visible()

        other = self.browser.new_page()
        other.goto(self.origin + "/legacy/?source=bookmark#example")
        expect(other).to_have_url(self.origin + "/?source=bookmark#example")
        expect(other.get_by_role("link", name="Switch to Orbit")).to_be_visible()
        page.goto(self.origin)
        page.locator("#sn-boot").wait_for(state="hidden")
        expect(page.get_by_role("link", name="Enter Workspace")).to_be_visible()

    def test_selected_book_close_receives_pointer_across_its_face(self):
        for width, height in ((768, 600), (820, 1024), (1440, 900)):
            with self.subTest(width=width), self.browser.new_context(
                viewport={"width": width, "height": height}, reduced_motion="reduce"
            ) as context:
                page = context.new_page()
                page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
                page.goto(self.origin + "/?homeMode=orbit")
                page.locator("#app:not([inert])").wait_for(state="attached")
                page.get_by_role("searchbox").fill("Oakhaven")
                page.locator("#orbit-search-results button").filter(has_text="Oakhaven Law").click()
                close = page.get_by_role("button", name="Close focus view")
                navigations = []
                page.on("framenavigated", lambda frame: navigations.append(frame.url)
                        if frame == page.main_frame else None)
                for fx, fy in ((.5, .5), (.22, .22), (.78, .22), (.22, .78), (.78, .78)):
                    expect(page.locator("#orbit-focus-title")).to_have_text("Oakhaven Law")
                    expect(page.locator(".orbit-topbar")).to_be_hidden()
                    box = close.bounding_box()
                    point = [box["x"] + box["width"] * fx, box["y"] + box["height"] * fy]
                    self.assertTrue(close.evaluate(
                        "(button, [x,y]) => button.contains(document.elementFromPoint(x,y))", point
                    ), (width, point))
                    page.mouse.click(*point)
                    expect(page.locator(".orbit-topbar")).to_be_visible()
                    self.assertEqual(navigations, [])
                    page.keyboard.press("Enter")
                    expect(close).to_be_visible()
                    expect(page.locator("#orbit-focus-title")).to_have_text("Oakhaven Law")

    def test_focus_view_contains_the_keyboard_and_returns_to_its_launcher(self):
        for entry, width in (("search", 768), ("cover", 1440), ("titles", 390)):
            with self.subTest(entry=entry), self.browser.new_context(
                viewport={"width": width, "height": 780}, reduced_motion="reduce"
            ) as context:
                page = context.new_page()
                page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
                page.goto(self.origin + "/?homeMode=orbit")
                page.locator("#app:not([inert])").wait_for(state="attached")
                book = page.locator(".book[aria-label^='Oakhaven Law']")
                if entry == "cover":
                    launcher = book
                else:
                    if entry == "search":
                        page.keyboard.press("/")
                        page.get_by_role("searchbox").fill("Oakhaven")
                    else:
                        page.get_by_role("button", name="Browse notebook titles").click()
                    launcher = page.locator("#orbit-search-results button").filter(has_text="Oakhaven Law")
                launcher.press("Enter")
                dialog = page.get_by_role("dialog", name="Oakhaven Law")
                close = dialog.get_by_role("button", name="Close focus view")
                first = dialog.get_by_role("region", name="Notebook details")
                toggle = dialog.get_by_role("button", name="Toggle Cover")
                sample = dialog.get_by_role("link", name="Try in Workspace")
                prev = dialog.get_by_role("button", name="Previous notebook")
                last = dialog.get_by_role("button", name="Next notebook")
                expect(close).to_be_focused()
                book.focus()  # The visibly rendered cover is outside the modal.
                page.keyboard.press("/")
                expect(close).to_be_focused()
                for control in (first, toggle, sample, prev, last, close):
                    page.keyboard.press("Tab")
                    expect(control).to_be_focused()
                for control in (last, prev, sample, toggle, first, close):
                    page.keyboard.press("Shift+Tab")
                    expect(control).to_be_focused()
                page.keyboard.press("ArrowRight")
                expect(page.get_by_role("dialog", name="Meridian Studio")).to_be_visible()
                page.keyboard.press("Escape")
                expect(launcher).to_be_focused()
                if entry == "search":
                    expect(page.get_by_role("searchbox")).to_have_value("Oakhaven")
                launcher.press("Enter")
                sample.press("Enter")
                expect(page.get_by_role("heading", name="Oakhaven Law")).to_be_visible()

    def test_tablet_open_spread_has_a_real_gutter_before_details(self):
        page = self.browser.new_page(viewport={"width": 768, "height": 1024}, is_mobile=True,
                                     has_touch=True, reduced_motion="reduce")
        self.addCleanup(page.close)
        page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
        page.goto(self.origin + "/?homeMode=orbit")
        page.get_by_role("searchbox").fill("Oakhaven")
        page.locator("#orbit-search-results button").filter(has_text="Oakhaven Law").tap()
        expect(page.locator("#orbit-focus-title")).to_have_text("Oakhaven Law")
        page.wait_for_function("""() => {
          const book = document.querySelector('.book[aria-label^=Oakhaven]');
          if (Number(book.style.getPropertyValue('--open')) < .91) return false;
          const panels = [...book.querySelectorAll('.inside, .page1')].map(el => el.getBoundingClientRect());
          const details = document.querySelector('.orbit-focus-panel').getBoundingClientRect();
          return Math.min(...panels.map(page => page.left)) >= 12 &&
            details.left - Math.max(...panels.map(page => page.right)) >= 16;
        }""", timeout=4000)

    def test_open_book_shows_its_position_and_pages_without_losing_it(self):
        page = self.browser.new_page(reduced_motion="reduce")
        self.addCleanup(page.close)
        page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
        page.goto(self.origin + "/?homeMode=orbit")
        page.get_by_role("searchbox").fill("Oakhaven")
        page.locator("#orbit-search-results button").filter(has_text="Oakhaven Law").click()
        position = page.locator("#orbit-focus-position")
        expect(position).to_have_text("10 of 10")
        page.get_by_role("button", name="Next notebook").click()
        expect(position).to_have_text("1 of 10")
        expect(page.locator("#orbit-focus-title")).to_have_text("Meridian Studio")
        page.get_by_role("button", name="Previous notebook").click()
        expect(position).to_have_text("10 of 10")
        expect(page.locator("#orbit-focus-title")).to_have_text("Oakhaven Law")

    def test_compact_details_show_the_entire_description_and_both_actions(self):
        for width, height in ((320, 568), (568, 320)):
            with self.subTest(width=width), self.browser.new_context(
                viewport={"width": width, "height": height}, is_mobile=True, has_touch=True,
                reduced_motion="reduce"
            ) as context:
                page = context.new_page()
                page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
                page.goto(self.origin + "/?homeMode=orbit")
                page.locator("#app:not([inert])").wait_for(state="attached")
                page.get_by_role("searchbox").fill("Oakhaven")
                page.locator("#orbit-search-results button").first.tap()
                details = page.get_by_role("region", name="Notebook details")
                expect(details).to_contain_text("before launch.")
                for index in range(10):
                    bounds = details.evaluate("""region => {
                      const range = document.createRange();
                      range.selectNodeContents(region.querySelector('p'));
                      const text = range.getBoundingClientRect();
                      const box = region.getBoundingClientRect();
                      return [text.top - box.top, box.bottom - text.bottom];
                    }""")
                    self.assertGreaterEqual(min(bounds), -1, (width, index, bounds))
                    for action in page.locator(".orbit-focus-actions > *").all():
                        box = action.bounding_box()
                        self.assertGreaterEqual(box["y"], 0)
                        self.assertLessEqual(box["y"] + box["height"], height)
                    if index % 2 == 0:
                        page.get_by_role("button", name="Next notebook").tap()
                    else:
                        page.keyboard.press("ArrowRight")
                expect(details).to_contain_text("before launch.")
                page.get_by_role("button", name="Toggle Cover").press("Enter")
                page.get_by_role("link", name="Try in Workspace").tap()
                expect(page.get_by_role("heading", name="Oakhaven Law")).to_be_visible()

    def test_small_phone_keeps_open_book_actions_outside_the_scroll_area(self):
        page = self.browser.new_page(viewport={"width": 320, "height": 568}, is_mobile=True,
                                     has_touch=True, reduced_motion="reduce")
        self.addCleanup(page.close)
        page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
        page.goto(self.origin + "/?homeMode=orbit")
        page.get_by_role("searchbox").fill("Oakhaven")
        page.locator("#orbit-search-results button").filter(has_text="Oakhaven Law").tap()
        details = page.get_by_role("region", name="Notebook details")
        toggle = page.get_by_role("button", name="Toggle Cover")
        sample = page.get_by_role("link", name="Try in Workspace")
        for action in (toggle, sample):
            rect = action.bounding_box()
            self.assertGreaterEqual(rect["y"], details.bounding_box()["y"] + details.bounding_box()["height"] - 1)
            self.assertLess(rect["y"] + rect["height"], page.locator(".orbit-focus-nav").bounding_box()["y"])
        toggle.tap()
        expect(sample).to_be_visible()
        sample.tap()
        expect(page.get_by_role("heading", name="Oakhaven Law")).to_be_visible()

    def test_opened_book_fits_narrow_preview_without_covering_controls(self):
        page = self.browser.new_page(viewport={"width": 390, "height": 780}, is_mobile=True, has_touch=True)
        page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
        page.goto(self.origin)
        page.locator("#sn-boot").wait_for(state="hidden")
        page.get_by_role("searchbox", name="Search demo reviews").fill("Oakhaven")
        page.locator("#orbit-search-results button").filter(has_text="Oakhaven Law").tap()
        expect(page.locator("#orbit-focus-title")).to_have_text("Oakhaven Law")
        expect(page.locator(".orbit-topbar")).to_be_hidden()
        book = page.locator("#orbit-stage .book[aria-label^='Oakhaven Law']").element_handle()
        preview = page.locator(".orbit-focus-preview").element_handle()
        for width, height in [(390, 780), (320, 568), (570, 820), (844, 390)]:
            with self.subTest(width=width, height=height):
                page.set_viewport_size({"width": width, "height": height})
                # Check both rendered halves rather than the unopened wrapper.
                page.wait_for_function("""({book, preview}) => {
                  if (Number(book.style.getPropertyValue('--open')) < .91) return false;
                  const slot = preview.getBoundingClientRect();
                  const pages = [...book.querySelectorAll('.inside,.page1')].map(el => el.getBoundingClientRect());
                  const left = Math.min(...pages.map(page => page.left));
                  const right = Math.max(...pages.map(page => page.right));
                  return pages.length === 2 &&
                    pages.every(page => page.top >= slot.top && page.bottom <= slot.bottom) &&
                    left >= slot.left && right <= slot.right &&
                    Math.abs((left + right - slot.left - slot.right) / 2) < 12;
                }""", arg={"book": book, "preview": preview}, timeout=5000)
        toggle = page.get_by_role("button", name="Toggle Cover")
        toggle.tap()
        page.wait_for_function("book => Number(book.style.getPropertyValue('--open')) < .1", arg=book)
        toggle.tap()
        page.wait_for_function("book => Number(book.style.getPropertyValue('--open')) > .9", arg=book)
        page.get_by_role("button", name="Next notebook").tap()
        expect(page.locator("#orbit-focus-title")).not_to_have_text("Oakhaven Law")
        page.get_by_role("button", name="Close focus view").tap()
        expect(page.get_by_role("searchbox", name="Search demo reviews")).to_be_visible()

    def test_settled_open_cover_stays_inside_a_short_phone_slot(self):
        page = self.browser.new_page(viewport={"width": 390, "height": 780}, is_mobile=True,
                                     has_touch=True, reduced_motion="reduce")
        self.addCleanup(page.close)
        page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
        page.goto(self.origin)
        page.get_by_role("searchbox").fill("Oakhaven")
        page.locator("#orbit-search-results button").filter(has_text="Oakhaven Law").tap()
        book = page.locator("#orbit-stage .book[aria-label^='Oakhaven Law']")
        for width, height in ((280, 512), (320, 568), (340, 568), (360, 568), (361, 568),
                              (375, 568), (375, 640), (390, 780)):
            with self.subTest(width=width, height=height):
                page.set_viewport_size({"width": width, "height": height})
                # Reduced motion assigns the settled pose. Don't count a fleeting safe frame mid-spring.
                page.evaluate("() => new Promise(ok => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(ok))))")
                margins = book.evaluate("""b => {
                  const box = document.querySelector('.orbit-focus-preview').getBoundingClientRect();
                  return [...b.querySelectorAll('.inside,.page1')].flatMap(el => {
                    const p = el.getBoundingClientRect();
                    return [p.top-box.top, box.bottom-p.bottom, p.left-box.left, box.right-p.right];
                  });
                }""")
                self.assertEqual(float(book.evaluate("b => b.style.getPropertyValue('--open')")), .92)
                self.assertGreaterEqual(min(margins), 0, margins)

    def test_phone_books_clear_text_during_intro_motion_and_rotation(self):
        page = self.browser.new_page(viewport={"width": 390, "height": 780}, is_mobile=True, has_touch=True)
        page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
        page.goto(self.origin)
        page.locator("#sn-boot").wait_for(state="hidden")
        expect(page.get_by_role("link", name="Enter Workspace")).to_have_attribute("href", "/workspace")
        expect(page.get_by_role("button", name="Orbit", exact=True)).to_have_attribute("aria-pressed", "true")

        # Convey depth without showing one cover through another.
        expect(page.locator("#orbit-stage .book")).not_to_have_count(0)
        page.wait_for_function(
            "() => [...document.querySelectorAll('#orbit-stage .book:not([hidden])')]"
            ".every(book => getComputedStyle(book).opacity === '1')"
        )

        for width, height in [(390, 780), (520, 790), (558, 790), (320, 568), (390, 660), (667, 375), (844, 390), (390, 780)]:
            with self.subTest(width=width, height=height):
                page.set_viewport_size({"width": width, "height": height})
                # Resizing repositions the deck, but it shouldn't send covers through the hero.
                page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
                self.assert_deck_clear(page)
                if width > height:
                    for chip in page.locator(".orbit-chip").all():
                        chip.tap(trial=True, timeout=2000)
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
          const books = [...document.querySelectorAll('#orbit-stage .book:not([hidden])')];
          const controls = ['.orbit-wordmark', '.orbit-search-pill', '.orbit-acct-btn',
            '.orbit-headline', '.orbit-cta', '.orbit-filters', '.orbit-layout-actions'];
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

