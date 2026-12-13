"""Real Chromium redirect check. The fixture proxy answers locally and never forwards."""
from pathlib import Path
import subprocess
import unittest

import playwright


class BrowserNetworkTests(unittest.TestCase):
    def test_private_redirect_and_subresource(self):
        driver = Path(playwright.__file__).parent / "driver" / "package"
        subprocess.run(["node", "test/private-redirect.cjs", str(driver)], check=True, timeout=45)
