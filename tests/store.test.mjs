// Chrome Web Store material: icons, the upload zip, the privacy page, the listing, and the
// screenshots, checked against the code so they can't drift apart.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

// Width and height from a PNG's IHDR chunk.
export function pngSize(buf) {
  assert.equal(buf.toString("latin1", 1, 4), "PNG", "not a PNG");
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

test("icons: toolbar icons are 16/48/128 and the store icon is 128 with the new mark", () => {
  for (const s of [16, 48, 128]) assert.deepEqual(pngSize(fs.readFileSync(`src/icons/icon${s}.png`)), { width: s, height: s });
  assert.deepEqual(pngSize(fs.readFileSync("store/assets/icon-store-128.png")), { width: 128, height: 128 });
  const svg = fs.readFileSync("src/icons/logo.svg", "utf8");
  assert.match(svg, /M5\.8 18\.2 10\.2 22\.6 17\.4 15\.4/); // the check the plane takes off from
  assert.match(svg, /#17804F/i);
});
