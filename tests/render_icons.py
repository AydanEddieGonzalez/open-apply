"""Regenerate the extension's PNG icons from src/icons/logo.svg (run after editing the logo).
Also writes the Chrome Web Store icon: the mark at 96x96 inside a transparent 128x128 canvas,
as the store asks.

Run: python3 tests/render_icons.py
"""
import os
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ICONS = os.path.join(ROOT, "src", "icons")
STORE_ASSETS = os.path.join(ROOT, "store", "assets")

svg = open(os.path.join(ICONS, "logo.svg"), encoding="utf-8").read()
sized = lambda size: svg.replace("<svg ", f'<svg width="{size}" height="{size}" style="display:block" ', 1)
with sync_playwright() as p:
    browser = p.chromium.launch()
    for size in (16, 48, 128):
        page = browser.new_page(viewport={"width": size, "height": size}, device_scale_factor=1)
        page.set_content(f"<body style='margin:0'>{sized(size)}</body>")
        page.locator("svg").screenshot(path=os.path.join(ICONS, f"icon{size}.png"), omit_background=True)
        page.close()
    os.makedirs(STORE_ASSETS, exist_ok=True)
    page = browser.new_page(viewport={"width": 128, "height": 128}, device_scale_factor=1)
    page.set_content(f"<body style='margin:0'><div id='c' style='width:128px;height:128px;padding:16px;box-sizing:border-box'>{sized(96)}</div></body>")
    page.locator("#c").screenshot(path=os.path.join(STORE_ASSETS, "icon-store-128.png"), omit_background=True)
    browser.close()
print("wrote icon16.png, icon48.png, icon128.png, and store/assets/icon-store-128.png")
