"""Regenerate the extension's PNG icons from src/icons/logo.svg (run after editing the logo).

Run: python3 tests/render_icons.py
"""
import os
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ICONS = os.path.join(ROOT, "src", "icons")

svg = open(os.path.join(ICONS, "logo.svg"), encoding="utf-8").read()
with sync_playwright() as p:
    browser = p.chromium.launch()
    for size in (16, 48, 128):
        page = browser.new_page(viewport={"width": size, "height": size}, device_scale_factor=1)
        sized = svg.replace("<svg ", f'<svg width="{size}" height="{size}" style="display:block" ', 1)
        page.set_content(f"<body style='margin:0'>{sized}</body>")
        page.locator("svg").screenshot(path=os.path.join(ICONS, f"icon{size}.png"), omit_background=True)
        page.close()
    browser.close()
print("wrote icon16.png, icon48.png, icon128.png")
