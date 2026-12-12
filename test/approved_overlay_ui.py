"""Run with Python Playwright's Chromium: python test/approved_overlay_ui.py."""

import os
import subprocess
import tempfile
import unittest
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright


class ApprovedOverlayTests(unittest.TestCase):
    def test_fixed_and_approved_notes_leave_live_preview_but_keep_evidence(self):
        directory = Path(self.enterContext(tempfile.TemporaryDirectory()))
        (directory / "index.html").write_text("<!doctype html><h1>Local bridge review fixture</h1>")
        upstream = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0),
                                                        partial(SimpleHTTPRequestHandler, directory=directory)))
        thread = Thread(target=upstream.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(upstream.shutdown)
        repo = Path(__file__).resolve().parents[1]

        def start(command, **env):
            process = subprocess.Popen(command, cwd=repo, env={**os.environ, **env},
                                       stdout=subprocess.PIPE, text=True)
            self.addCleanup(process.stdout.close)
            self.addCleanup(process.wait, 10)
            self.addCleanup(process.terminate)
            return process

        app = start(["node", "server.js"], PORT="0", DATA_FILE=str(directory / "review.json"))
        origin = "http://127.0.0.1:" + app.stdout.readline().split()[-1]
        playwright = self.enterContext(sync_playwright())
        chromium = os.getenv("SITENOTE_TEST_CHROMIUM")
        browser = playwright.chromium.launch(**({"executable_path": chromium} if chromium else {}))
        self.addCleanup(browser.close)

        owner, guest = (browser.new_page(viewport={"width": 1280, "height": 800}) for _ in range(2))
        response = owner.request.post(origin + "/api/sessions", data={
            "name": "Approved overlay test", "source": "local", "port": upstream.server_port,
        })
        self.assertTrue(response.ok, response.text())
        keys = response.json()
        bridge = start(["node", "-e", "fetch(process.argv[3] + '/bridge.js').then(r => r.text()).then(eval)",
                        "--", str(upstream.server_port), keys["owner"], origin])
        self.assertIn("Preview connected", bridge.stdout.readline())
        owner_path, guest_path = origin + "/owner/" + keys["owner"], origin + "/r/" + keys["guest"]
        owner_api, guest_api = (origin + "/api/session/" + keys[role] for role in ["owner", "guest"])

        # Simulate the Worker rejecting an expired Clerk session on browser API
        # calls; the guest credential in the URL should be enough.
        guest.context.add_cookies([{"name": "__session", "value": "stale-clerk-session", "url": origin}])
        def reject_stale_session(route):
            if "__session=" in route.request.all_headers().get("cookie", ""):
                return route.fulfill(status=401, json={"code": "INVALID_SESSION", "message": "Sign-in expired."})
            route.continue_()
        guest.route("**/__sitenote_notebook/api/**", reject_stale_session)

        def open_review(page, url, reload=False):
            page.reload() if reload else page.goto(url)
            expect(page.frame_locator("#preview").get_by_role("heading", name="Local bridge review fixture")).to_be_visible()
            expect(page.locator("[data-tool=browse]")).to_have_attribute("aria-pressed", "true")

        open_review(owner, owner_path)
        open_review(guest, guest_path)
        canvas = guest.locator(".shape-canvas")
        labels = ("Resolve this label", "Keep this label open")
        for j, label in enumerate(labels, 1):
            guest.locator("[data-tool=text]").click()
            canvas.click(position={"x": 145, "y": 105 + 135 * j})
            guest.get_by_role("textbox", name="Drawing text").fill(label)
            guest.locator("[data-tool=browse]").click()
            expect(guest.locator("#client-notes-count")).to_have_text(str(j))

        note, control = owner.request.get(owner_api).json()["notes"]
        self.assertEqual([note["text"], control["text"]], list(labels))
        self.assertTrue(note.get("before"), "The local bridge must retain Before evidence")
        response = owner.request.post(f"{owner_api}/notes/{note['id']}/replies", data={"text": "Evidence stays available."})
        self.assertTrue(response.ok, response.text())

        shapes = owner.request.get(owner_api + "/canvas", params={"route": "/"}).json()["shapes"]
        positions = {shape["props"]["text"]: [shape[k] for k in ["x", "y", "w", "h"]] for shape in shapes}

        def check_marks(page, first_visible):
            # The label is painted into a shared canvas rather than exposed as a DOM message.
            page.wait_for_function("""([positions, firstVisible]) => {
                const c = document.querySelector('.shape-canvas');
                if (!(c?.width && c?.clientWidth)) return false;
                const pixels = ([x, y, w, h]) => c.getContext('2d')
                    .getImageData(x * c.width / 100, y * c.height / 100, w * c.width / 100, h * c.height / 100)
                    .data.some((value, index) => index % 4 === 3 && value > 0);
                return pixels(positions[0]) === firstVisible && pixels(positions[1]);
            }""", arg=[[positions[label] for label in labels], first_visible], timeout=6000)

        check_marks(guest, True)
        check_marks(owner, True)
        webp = "UklGRjIAAABXRUJQVlA4ICYAAADQAgCdASogACAAPm00lkekIyIhKAgAgA2JaQAAPaOgAP77nMAAAA=="
        viewport = {"width": 32, "height": 32}
        response = owner.request.post(f"{owner_api}/notes/{note['id']}", data={
            "operationId": str(uuid4()), "version": note["version"], "status": "fixed", "viewport": viewport,
            "snapshot": {"id": str(uuid4()), **viewport, "data": webp},
        })
        self.assertTrue(response.ok, response.text())
        fixed = response.json()["note"]
        check_marks(guest, False)
        check_marks(owner, False)
        owner.locator("[data-tool=text]").click()
        check_marks(owner, False)
        owner.locator("[data-tool=browse]").click()
        open_review(guest, guest_path, reload=True)
        check_marks(guest, False)
        guest.locator("#client-notes").click()
        card_selector = f'.note-card[data-id="{note["id"]}"]'
        expect(guest.locator(card_selector)).to_contain_text("Fixed")
        expect(guest.locator(card_selector).get_by_role("button", name="Compare snapshots")).to_be_visible()
        guest.locator(card_selector).get_by_role("button", name="Looks good").click()
        guest.get_by_role("textbox", name="Your name").fill("Fixture reviewer")
        guest.locator("#confirm-action").click()
        expect(guest.locator(card_selector)).to_contain_text("Approved")
        approved = guest.request.get(guest_api).json()["notes"][0]
        guest.locator("#close-notes").click()

        check_marks(guest, False)
        check_marks(owner, False)
        open_review(guest, guest_path, reload=True)
        check_marks(guest, False)
        fresh_guest = browser.new_page(viewport={"width": 1280, "height": 800})
        open_review(fresh_guest, guest_path)
        check_marks(fresh_guest, False)
        fresh_guest.locator("#client-notes").click()
        card = fresh_guest.locator(card_selector)
        expect(card).to_contain_text("Approved")
        expect(card).to_contain_text("Evidence stays available.")
        expect(card.get_by_role("button", name="Compare snapshots")).to_be_visible()
        self.assertEqual(approved["before"]["id"], note["before"]["id"])
        self.assertEqual(approved["after"]["id"], fixed["after"]["id"])


if __name__ == "__main__":
    unittest.main()
