#!/usr/bin/env python3
"""Checks that the installable site's files agree with each other (V6.0, Gate 1).

    python -m unittest discover -s scripts -p "test_*.py"

The app manifest must parse and point at icons that exist at the sizes it claims; the page must
link it; the service worker's core list must name files that exist; and the Pages deploy must
copy every one of them, or the installed app would break only once it is live.
"""

from __future__ import annotations

import json
import re
import struct
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def png_size(path: Path) -> tuple[int, int]:
    data = path.read_bytes()[:24]
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError(f"{path.name} is not a PNG")
    return struct.unpack(">II", data[16:24])


class InstallableSite(unittest.TestCase):
    def test_the_manifest_parses_and_its_icons_exist_at_their_sizes(self):
        manifest = json.loads((ROOT / "manifest.webmanifest").read_text(encoding="utf-8"))
        self.assertEqual((manifest["start_url"], manifest["scope"], manifest["display"]), ("./", "./", "standalone"))
        purposes = set()
        for icon in manifest["icons"]:
            width, height = (int(part) for part in icon["sizes"].split("x"))
            self.assertEqual(png_size(ROOT / icon["src"]), (width, height), icon["src"])
            purposes.add(icon["purpose"])
        self.assertEqual(purposes, {"any", "maskable"})
        self.assertTrue({"192x192", "512x512"} <= {icon["sizes"] for icon in manifest["icons"]})
        for shortcut in manifest.get("shortcuts", []):
            self.assertRegex(shortcut["url"], r"^\./\?view=(compare|leaderboard|portfolio|rotation|news)$")

    def test_the_page_links_the_manifest_and_the_touch_icon(self):
        page = (ROOT / "index.html").read_text(encoding="utf-8")
        self.assertIn('<link rel="manifest" href="./manifest.webmanifest">', page)
        touch = re.search(r'<link rel="apple-touch-icon" href="\./([^"]+)">', page)
        self.assertIsNotNone(touch)
        self.assertEqual(png_size(ROOT / touch.group(1)), (180, 180))

    def test_the_service_worker_caches_only_files_that_exist(self):
        worker = (ROOT / "sw.js").read_text(encoding="utf-8")
        core = json.loads(re.search(r"const CORE = (\[[^\]]*\]);", worker).group(1).replace("'", '"'))
        for item in core:
            target = ROOT / (item[2:] or "index.html")
            self.assertTrue(target.exists(), item)
        self.assertIn("new URL(request.url).origin !== self.location.origin", worker, "other origins are never cached")
        self.assertIn("navigator.serviceWorker.register('./sw.js')", (ROOT / "src" / "main.js").read_text(encoding="utf-8"))

    def test_the_pages_deploy_copies_every_file_the_installed_app_needs(self):
        workflow = (ROOT / ".github" / "workflows" / "update-market-data.yml").read_text(encoding="utf-8")
        copied = set(re.search(r"for item in ([^;]+); do", workflow).group(1).split())
        self.assertTrue({"index.html", "styles", "src", "data", "manifest.webmanifest", "sw.js", "icons"} <= copied, copied)


if __name__ == "__main__":
    unittest.main()
