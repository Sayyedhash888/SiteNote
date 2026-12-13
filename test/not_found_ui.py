"""Real WebGL geometry and interaction of the missing-page shelf (disposable localhost)."""
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


# Measure the scene Chromium actually rendered, including animated mesh transforms.
# No application debug API, synthetic canvas hit or screenshot colour assumptions.
MEASURE = """async frames => {
  const { Scene, Vector3 } = await import('/vendor/three-r160.mjs');
  const original = Scene.prototype.onAfterRender;
  const canvas = document.querySelector('#nf-canvas');
  const ext = {left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity};
  const v = new Vector3();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      Scene.prototype.onAfterRender = original;
      reject(Error('No rendered book frames; check that Chromium has a WebGL context.'));
    }, 12000);
    Scene.prototype.onAfterRender = function(renderer, scene, camera, ...args) {
      original.call(this, renderer, scene, camera, ...args);
      const books = scene.children.filter(o => Number.isInteger(o.userData.bookIndex));
      if (!books.length) return;
      const r = canvas.getBoundingClientRect();
      for (const book of books) {
        const p = book.geometry.attributes.position;
        for (let i = 0; i < p.count; ++i) {
          v.fromBufferAttribute(p, i).applyMatrix4(book.matrixWorld).project(camera);
          const x = r.left + (1 + v.x) * r.width / 2, y = r.top + (1 - v.y) * r.height / 2;
          ext.left = Math.min(ext.left, x); ext.right = Math.max(ext.right, x);
          ext.top = Math.min(ext.top, y); ext.bottom = Math.max(ext.bottom, y);
        }
      }
      if (--frames > 0) return;
      clearTimeout(timeout);
      Scene.prototype.onAfterRender = original;
      const frontBook = books.find(o => o.userData.bookIndex === 0);
      v.set(0, 0, .1).applyMatrix4(frontBook.matrixWorld).project(camera);
      resolve({ ...ext, count: books.length, draws: renderer.info.render.calls, triangles: renderer.info.render.triangles,
        front: [r.left + (1 + v.x) * r.width / 2, r.top + (1 - v.y) * r.height / 2],
        stage: r.toJSON(), sub: document.querySelector('.nf-sub').getBoundingClientRect().toJSON(),
        title: document.querySelector('.nf-wordmark').getBoundingClientRect().toJSON() });
    };
  });
}"""


class MissingPageLayout(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.origin = os.environ.get("SITENOTE_TEST_ORIGIN")
        if not cls.origin:
            data = cls.enterClassContext(tempfile.TemporaryDirectory())
            server = subprocess.Popen(["node", "server.js"], cwd=Path(__file__).resolve().parents[1],
                                      env={**os.environ, "PORT": "0", "DATA_FILE": str(Path(data) / "db.json")},
                                      stdout=subprocess.PIPE, text=True)
            cls.addClassCleanup(server.stdout.close)
            cls.addClassCleanup(server.wait, 10)
            cls.addClassCleanup(server.terminate)
            cls.origin = "http://127.0.0.1:" + server.stdout.readline().split()[-1]
        pw = cls.enterClassContext(sync_playwright())
        cls.browser = pw.chromium.launch(executable_path=os.getenv("SITENOTE_TEST_CHROMIUM"),
                                        args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
        cls.addClassCleanup(cls.browser.close)

    def check_frame(self, page, width, height):
        m = page.evaluate(MEASURE, 5)
        self.assertEqual(m["count"], 32)
        self.assertEqual(m["triangles"], 32 * 12)  # Every original box face, including edges, still renders.
        self.assertLessEqual(m["draws"], 32 * 3)
        self.assertLessEqual(m["title"]["bottom"], m["sub"]["top"])
        self.assertGreaterEqual(m["stage"]["top"], m["sub"]["bottom"] + 6)
        self.assertGreaterEqual(m["left"], 3)
        self.assertLessEqual(m["right"], width - 3)
        self.assertGreaterEqual(m["top"], m["stage"]["top"] + 3)
        self.assertLessEqual(m["bottom"], height - 3)
        # A postage-stamp shelf also "fits" but loses its bold, legible covers.
        self.assertGreater(m["right"] - m["left"], width * (.78 if width < height else .59))
        return m["front"]

    def test_zoom_phone_rotation_and_book_reader(self):
        # The second context emulates native 80% desktop zoom: same physical
        # 1280x720 surface, 1.25x the CSS viewport, devicePixelRatio 0.8.
        for width, height, dpr, phone in ((1280, 720, 1, False), (1600, 900, .8, False), (390, 780, 1, True)):
            with self.subTest(width=width), self.browser.new_context(
                    viewport={"width": width, "height": height}, device_scale_factor=dpr,
                    is_mobile=phone, has_touch=phone) as context:
                page = context.new_page()
                page.route("https://fonts.googleapis.com/**", lambda route: route.abort())
                errors = []
                page.on("pageerror", lambda error: errors.append(str(error)))
                page.goto(self.origin + "/404")
                expect(page.get_by_role("heading", name="404")).to_be_visible()
                self.assertEqual(page.evaluate("window.innerWidth"), width)
                self.assertAlmostEqual(page.evaluate("window.devicePixelRatio"), dpr, places=3)
                self.check_frame(page, width, height)
                if not phone:
                    burst = page.evaluate("""async () => {
                      const { Raycaster } = await import('/vendor/three-r160.mjs');
                      const canvas = document.querySelector('#nf-canvas'), r = canvas.getBoundingClientRect();
                      const original = Raycaster.prototype.intersectObjects;
                      let hits = 0;
                      Raycaster.prototype.intersectObjects = function(...args) {
                        hits++; return original.apply(this, args);
                      };
                      try {
                        for (let i = 0; i < 100; i++) canvas.dispatchEvent(new PointerEvent('pointermove', {
                          clientX: r.left + 10 + i, clientY: r.top + 20, pointerType: 'mouse'
                        }));
                        const immediate = hits;
                        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
                        return [immediate, hits];
                      } finally { Raycaster.prototype.intersectObjects = original; }
                    }""")
                    self.assertEqual(burst, [0, 1])
                page.wait_for_timeout(1750)
                front = self.check_frame(page, width, height)
                if phone:
                    page.touchscreen.tap(*front)
                else:
                    page.mouse.move(*front)
                    front = self.check_frame(page, width, height)
                    page.mouse.click(*front)
                reader = page.get_by_role("dialog")
                expect(reader).to_be_visible()
                reader.locator('[data-pos="front"] .nf-btn-next').click()
                expect(reader.locator('[data-pos="front"]')).to_have_attribute("data-page", "2")
                reader.get_by_role("button", name="Close book reader").click()
                expect(reader).to_be_hidden()
                if phone:
                    page.set_viewport_size({"width": 844, "height": 390})
                    self.check_frame(page, 844, 390)
                self.assertFalse(errors, errors)


if __name__ == "__main__":
    unittest.main()
