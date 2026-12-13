"""Run against a local Worker with SITENOTE_TEST_ORIGIN set."""
import base64
import json
import os
import queue
import re
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright


def attach_screenshot(page, screenshot):
    page.locator("#snapshot-file").set_input_files({"name": "preview.png", "mimeType": "image/png", "buffer": screenshot})
    page.locator("#apply-crop").click()
    page.locator("#confirm-crop").check()
    page.locator("#confirm-action").click()


def draw_marker(page, x, y):
    page.locator("#client-mark").click()
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + 90, y + 10, steps=7)
    page.mouse.up()


def make_pdf(color):
    content = f"{color} rg 0 0 240 140 re f\n".encode()
    objects = [b"<< /Type /Catalog /Pages 2 0 R >>",
               b"<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
               b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 140] /Contents 4 0 R >>",
               f"<< /Length {len(content)} >>\nstream\n".encode() + content + b"endstream"]
    pdf = b"%PDF-1.4\n"
    offsets = []
    for index, item in enumerate(objects, 1):
        offsets.append(len(pdf))
        pdf += f"{index} 0 obj\n".encode() + item + b"\nendobj\n"
    xref = len(pdf)
    pdf += b"xref\n0 5\n0000000000 65535 f \n" + b"".join(f"{offset:010} 00000 n \n".encode() for offset in offsets)
    return pdf + f"trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()


# These scenarios exercise the original create form and saved-notebook list.
CLASSIC_HOME = "/?homeMode=classic"


class PersistentNotebookBrowserTest(unittest.TestCase):
    def test_home_settings_copies_remote_mcp_config_and_saves_defaults(self):
        origin = os.getenv('SITENOTE_TEST_ORIGIN', 'http://127.0.0.1:8787')
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch()
            page = browser.new_page(viewport={'width': 1280, 'height': 900},
                                    permissions=['clipboard-read', 'clipboard-write'])
            page.goto(origin + CLASSIC_HOME, wait_until='networkidle')
            page.get_by_role('button', name='Settings', exact=True).click()
            dialog = page.get_by_role('dialog', name='Settings')
            expect(dialog.get_by_role('tab', name='MCP setup')).to_be_focused()
            expect(dialog.get_by_label('Streamable HTTP endpoint')).to_have_value(origin + '/mcp')
            dialog.get_by_role('button', name='Copy config').click()
            expect(dialog.get_by_role('status')).to_have_text('Config copied. Keep it private.')
            config = json.loads(page.evaluate('navigator.clipboard.readText()'))['mcpServers']['sitenote']
            self.assertEqual(config['url'], origin + '/mcp')
            self.assertEqual(config['type'], 'http')
            self.assertTrue(config['headers']['Authorization'].startswith('Bearer sn_agent_'))

            dialog.get_by_role('tab', name='MCP setup').focus()
            page.keyboard.press('ArrowRight')
            expect(dialog.get_by_role('tab', name='Notebook defaults')).to_have_attribute('aria-selected', 'true')
            expect(dialog.locator('#home-default-port')).to_be_hidden()
            dialog.get_by_label('Notebook mode').select_option('solo')
            dialog.get_by_label('Preview source').select_option('local')
            expect(dialog.locator('#home-default-port')).to_be_visible()
            dialog.get_by_label('Local port').fill('3210')
            dialog.get_by_role('button', name='Save defaults').click()
            expect(dialog.get_by_role('status')).to_have_text('Saved for new notebooks in this browser.')
            page.keyboard.press('Escape')
            expect(dialog).to_be_hidden()
            page.set_viewport_size({'width': 390, 'height': 760})
            page.reload(wait_until='networkidle')
            expect(page.locator('#create input[name=mode][value=solo]')).to_be_checked()
            expect(page.locator('#create input[name=source][value=local]')).to_be_checked()
            expect(page.locator('#port')).to_have_value('3210')
            page.get_by_role('button', name='Settings', exact=True).click()
            expect(dialog).to_be_visible()
            self.assertTrue(dialog.evaluate('el => el.scrollWidth <= el.clientWidth'))

    def test_single_file_formats_save_marker_and_both_snapshots(self):
        origin = os.getenv("SITENOTE_TEST_ORIGIN", "http://127.0.0.1:8787")
        with sync_playwright() as playwright, tempfile.TemporaryDirectory() as temp:
            browser = playwright.chromium.launch()
            owner = browser.new_page(viewport={"width": 1250, "height": 830})
            client = browser.new_page(viewport={"width": 390, "height": 750}, has_touch=True)
            launcher = Path(temp) / "bridge.cjs"
            bundle = owner.request.get(origin + "/bridge.js")
            self.assertTrue(bundle.ok and bundle.body(), "Worker did not serve the bridge script")
            launcher.write_bytes(bundle.body())

            def content(extension, fixed=False):
                color = "#1450da" if fixed else "#db2814"
                if extension in ("html", "htm"):
                    return f"<!doctype html><body style='background:{color}'><h1>File fixture</h1>".encode()
                if extension == "pdf":
                    return make_pdf(".08 .31 .85" if fixed else ".86 .16 .08")
                if extension == "svg":
                    return f"<svg xmlns='http://www.w3.org/2000/svg' width='240' height='140'><rect width='240' height='140' fill='{color}'/></svg>".encode()
                uri = owner.evaluate("""([color, type]) => {
                  const canvas = document.createElement('canvas');
                  canvas.width = 240; canvas.height = 140;
                  const ctx = canvas.getContext('2d');
                  ctx.fillStyle = color; ctx.fillRect(0, 0, 240, 140);
                  return canvas.toDataURL(type);
                }""", [color, "image/" + ("jpeg" if extension == "jpg" else extension)])
                return base64.b64decode(uri.split(",", 1)[1])

            def webp_contains_color(snapshot, channel):
                return snapshot.evaluate("""(img, channel) => {
                  const canvas = document.createElement('canvas');
                  canvas.width = canvas.height = 32;
                  const ctx = canvas.getContext('2d');
                  ctx.drawImage(img, 0, 0, 32, 32);
                  const { data } = ctx.getImageData(0, 0, 32, 32);
                  for (let i = 0; i < data.length; i += 4) {
                    if (data[i + channel] > 150 && data[i + 1] < 130 && data[i + (2 - channel)] < 110) return true;
                  }
                  return false;
                }""", channel)

            owner.goto(origin + CLASSIC_HOME)
            for extension in ("html", "htm", "pdf", "png", "jpg", "jpeg", "webp", "svg"):
                with self.subTest(extension=extension):
                    html = extension in ("html", "htm")
                    file = Path(temp) / ("fixture." + extension)
                    file.write_bytes(content(extension))
                    owner.goto(origin + CLASSIC_HOME, wait_until="networkidle")
                    owner.get_by_label("Project name").fill("Format " + extension + " " + uuid4().hex[:8])
                    owner.locator('#create').get_by_text("File / folder", exact=True).click()
                    owner.get_by_label("File or folder name").fill(file.name)
                    owner.locator("#create-button").click()
                    owner.wait_for_url("**/owner/*")
                    owner_url = owner.url
                    owner.locator("#share").click()
                    share_url = owner.locator("#share-link").input_value()
                    owner.keyboard.press("Escape")
                    bridge = subprocess.Popen(["node", str(launcher), "--file", str(file), owner_url.rsplit("/", 1)[-1], origin],
                                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
                    try:
                        output = queue.Queue()
                        threading.Thread(target=lambda: output.put(bridge.stdout.readline()), daemon=True).start()
                        self.assertIn("Preview connected", output.get(timeout=15))
                        client.goto(share_url, wait_until="networkidle")
                        frame = client.frame_locator("#preview")
                        name = "Page 1 of 1" if extension == "pdf" else "Selected image"
                        element = frame.get_by_role("heading", name="File fixture") if html else frame.get_by_role("img", name=name)
                        expect(element).to_be_visible(timeout=15000)
                        if not html:
                            expect(frame.locator("#status")).to_be_hidden(timeout=15000)
                        box = element.bounding_box()
                        draw_marker(client, box["x"] + 45, box["y"] + 20)
                        client.locator("#client-browse").click()
                        owner.locator("#toggle-notes").click()
                        expect(owner.get_by_role("button", name="View snapshot")).to_be_visible(timeout=18000)

                        client.reload(wait_until="networkidle")
                        expect(client.locator(".saved-markup polyline").last).to_be_visible(timeout=12000)
                        file.write_bytes(content(extension, fixed=True))
                        with owner.expect_event("framenavigated", predicate=lambda frame:
                                                frame.parent_frame == owner.main_frame and "/preview/" in frame.url):
                            owner.locator("#refresh").click()
                        owner_frame = owner.frame_locator("#preview")
                        if html:
                            expect(owner_frame.locator("body")).to_have_css("background-color", "rgb(20, 80, 218)")
                        else:
                            expect(owner_frame.locator("#status")).to_be_hidden(timeout=15000)
                            owner_frame.get_by_role("img", name=name).evaluate("""canvas => new Promise((resolve, reject) => {
                              const ctx = canvas.getContext('2d');
                              const timer = setTimeout(() => { clearInterval(poll); reject(Error('Updated page is not visible')); }, 5000);
                              const poll = setInterval(() => {
                                if (ctx.getImageData(20, 20, 1, 1).data[2] > 150) { clearTimeout(timer); clearInterval(poll); resolve(); }
                              }, 50);
                            })""")
                        owner.get_by_role("button", name="Mark fixed", exact=True).click()
                        owner.locator("#confirm-action").click()
                        expect(owner.get_by_role("button", name="Compare snapshots")).to_be_visible(timeout=25000)
                        client.reload(wait_until="networkidle")
                        client.locator("#client-notes").click()
                        client.get_by_role("button", name="Review fixes (1)").click()
                        images = client.locator("#fix-review-comparison img")
                        expect(images).to_have_count(2)
                        self.assertTrue(webp_contains_color(images.nth(0), 0), f"before pixels missing for {extension}")
                        self.assertTrue(webp_contains_color(images.nth(1), 2), f"after pixels missing for {extension}")
                    finally:
                        try:
                            bridge.terminate()
                            bridge.wait(timeout=2)
                        except subprocess.TimeoutExpired:
                            # A local Workerd WebSocket can outlive this fixture's
                            # close handshake. Reap only its disposable bridge.
                            bridge.kill()
                            bridge.wait(timeout=10)
                        finally:
                            bridge.stdout.close()

    def test_relay_capture_cross_browser_history_and_regeneration(self):
        origin = os.getenv("SITENOTE_TEST_ORIGIN", "http://127.0.0.1:8787")
        with sync_playwright() as playwright, tempfile.TemporaryDirectory() as temp:
            browser = playwright.chromium.launch()
            owner = browser.new_page(viewport={"width": 1350, "height": 850})
            errors = []
            owner.on("pageerror", lambda error: errors.append(str(error)))
            owner.goto(origin + CLASSIC_HOME, wait_until="networkidle")
            expect(owner.locator("#developer-sync")).to_be_visible()
            name = "Studio " + uuid4().hex[:8]
            owner.get_by_label("Project name").fill(name)
            owner.locator('#create').get_by_text("File / folder", exact=True).click()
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
            owner.goto(origin + CLASSIC_HOME, wait_until="networkidle")
            combobox = owner.get_by_role("combobox", name="Project name")
            combobox.fill(name.lower())
            combobox.press("ArrowDown")
            combobox.press("Enter")
            expect(owner.locator("#create-button")).to_contain_text("Resume Zephyr")
            owner.locator("#create-button").click()
            owner.wait_for_url(owner_url)
            expect(owner.locator("#role-label")).to_have_text("Zephyr · Developer")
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
            owner.goto(origin + CLASSIC_HOME, wait_until="networkidle")
            owner.get_by_label("Project name").fill("Direct preview " + uuid4().hex[:8])
            real_site = os.getenv("SITENOTE_TEST_REAL_LIVE") == "1"
            target = "https://httpbin.org/html" if real_site else "https://example.com/review"
            heading = "Herman Melville - Moby-Dick" if real_site else "Live URL fixture"
            owner.get_by_label("Website URL").fill(target)
            direct = []
            fixture = "<!doctype html><style>body{min-height:300vh}</style><h1>Live URL fixture</h1><p>Same markup in both browsers.</p>"

            def serve(route):
                route.fulfill(content_type="text/html", body=fixture)

            def watch(page):
                page.add_init_script("Object.defineProperty(window,'RestrictionTarget',{value:undefined})")
                page.on("request", lambda request: direct.append(request.url) if request.url == target else None)
                if not real_site:
                    page.route(target, serve)

            watch(owner)
            owner.locator("#create-button").click()
            owner.wait_for_url("**/owner/*")
            expect(owner.frame_locator("#preview").get_by_role("heading", name=heading)).to_be_visible(timeout=15000)
            owner.locator("#share").click()
            share_url = owner.locator("#share-link").input_value()
            fix_review_url = owner.locator("#fix-review-link").input_value()
            owner.keyboard.press("Escape")
            client = browser.new_page(viewport={"width": 390, "height": 720})
            watch(client)
            client.goto(share_url, wait_until="networkidle")
            expect(client.frame_locator("#preview").get_by_role("heading", name=heading)).to_be_visible(timeout=15000)
            screenshot = client.locator("#preview").screenshot()
            box = client.locator("#preview").bounding_box()
            draw_marker(client, box["x"] + 45, box["y"] + 85)
            client.locator("#client-text").click()
            client.locator("#place-text").click()
            client.get_by_role("textbox", name="Canvas text").fill("Feedback from the live URL")
            client.locator("#client-batch-options summary").click()
            client.get_by_role("button", name="Add screenshot").click()
            attach_screenshot(client, screenshot)
            expect(client.locator("#action-dialog")).to_be_hidden()
            owner.locator("#toggle-notes").click()
            expect(owner.locator(".note-description")).to_have_text("Feedback from the live URL", timeout=10000)
            self.assertEqual(direct, [target, target])
            client.reload(wait_until="networkidle")
            expect(client.locator(".saved-markup").first).to_be_hidden()
            client.locator("#client-notes").click()
            client.get_by_role("button", name="View snapshot").click()
            expect(client.locator("#compare-body img")).to_have_count(1)
            expect(client.locator("#compare-note")).to_have_text("Feedback from the live URL")
            client.keyboard.press("Escape")
            expect(client.locator(".captured-preview")).to_be_visible()
            client.locator("#close-notes").click()
            expect(client.locator(".captured-preview")).to_be_visible()
            client.reload(wait_until="networkidle")
            expect(client.locator(".captured-preview")).to_be_visible()
            client.locator("#client-browse").click()
            expect(client.locator(".captured-preview")).to_be_hidden()
            if not real_site:
                client.frame_locator("#preview").locator("body").evaluate("() => window.scrollTo(0, 650)")
            expect(client.locator(".saved-markup")).to_have_count(0)
            expect(client.locator("#preview")).not_to_have_attribute("inert", "")
            after = owner.locator("#preview").screenshot()
            owner.get_by_role("button", name="Mark fixed", exact=True).click()
            expect(owner.locator("#confirm-action")).to_be_disabled()
            attach_screenshot(owner, after)
            expect(owner.get_by_role("button", name="Compare snapshots")).to_be_visible()
            client.locator("#client-notes").click()
            expect(client.get_by_role("button", name="Compare snapshots")).to_be_visible()
            client.locator(".snapshot-thumbs").scroll_into_view_if_needed()
            expect(client.locator(".snapshot-thumb img")).to_have_count(2)
            client.get_by_role("button", name="Compare snapshots").click()
            expect(client.locator("#compare-body img")).to_have_count(2)
            client.keyboard.press("Escape")
            client.goto(fix_review_url, wait_until="networkidle")
            expect(client.locator("#fix-review-progress")).to_have_text("Fix 1 of 1")
            expect(client.locator("#fix-review-comparison img")).to_have_count(2)
            client.locator("#fix-review-approve").click()
            client.locator("#reviewer-name").fill("Review tester")
            client.locator("#confirm-action").click()
            expect(client.locator("#fix-review-title")).to_have_text("Review complete")
            expect(owner.locator(".note-card")).to_contain_text("Approved")


if __name__ == "__main__":
    unittest.main()
