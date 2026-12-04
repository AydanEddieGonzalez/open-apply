// Builds the Chrome Web Store upload: dist/open-apply-<version>.zip with manifest.json, LICENSE,
// and src/, nothing else. Run: npm run package
//
// It refuses to build when the manifest and package.json versions differ, or while the privacy
// policy (docs/privacy.html) still has the CONTACT_EMAIL placeholder: the store links that page.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { zip } from "./zip.mjs";

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function filesUnder(root, dir) {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((d) => {
    const rel = `${dir}/${d.name}`;
    return d.isDirectory() ? filesUnder(root, rel) : [rel];
  });
}

export async function packageExtension({ root = REPO, outDir = path.join(REPO, "dist") } = {}) {
  const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
  const { version } = JSON.parse(read("manifest.json"));
  const pkgVersion = JSON.parse(read("package.json")).version;
  if (version !== pkgVersion) throw new Error(`Version mismatch: manifest.json says ${version}, package.json says ${pkgVersion}.`);
  const privacy = path.join(root, "docs", "privacy.html");
  if (!fs.existsSync(privacy)) throw new Error("docs/privacy.html is missing. The store listing links the privacy policy.");
  if (fs.readFileSync(privacy, "utf8").includes("CONTACT_EMAIL")) {
    throw new Error("docs/privacy.html still says CONTACT_EMAIL. Put the OpenApply contact email in first.");
  }
  const names = ["manifest.json", "LICENSE", ...filesUnder(root, "src").sort()];
  const buf = zip(names.map((name) => ({ name, data: fs.readFileSync(path.join(root, name)) })));
  fs.mkdirSync(outDir, { recursive: true });
  const out = path.join(outDir, `open-apply-${version}.zip`);
  fs.writeFileSync(out, buf);
  return out;
}

if (import.meta.main) {
  packageExtension().then(
    (out) => console.log(`${path.relative(REPO, out)} (${(fs.statSync(out).size / 1024).toFixed(0)} KB)`),
    (e) => {
      console.error(e.message);
      process.exit(1);
    }
  );
}
