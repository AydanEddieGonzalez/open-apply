"""Benchmark: how well autofill does on unknown job sites (the generic adapter).

Loads the extension in Chromium, opens each look-alike page in tests/fixtures/sites/ at a host no
adapter knows (apply.oa-bench.test), injects the content scripts the way "Try it anyway" does, and
scores the fill against the page's answer key (<page>.json). The AI provider is mocked: it answers
each question with the key's expected answer, so a missing "ai" field means the question never
reached the AI, or its answer didn't land.

Run: python tests/generic_bench.py [--only NAME] [--update-floors]
Exit 1 when any page falls below its floor in tests/fixtures/sites/floors.json.
"""
import argparse, base64, json, os, re, shutil, sys, tempfile

TESTS = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, TESTS)
import e2e  # noqa: E402  (main() sits behind __name__ == "__main__")
from playwright.sync_api import sync_playwright  # noqa: E402

ROOT = e2e.ROOT
SITES = os.path.join(TESTS, "fixtures", "sites")
FLOORS = os.path.join(SITES, "floors.json")
HOST = "apply.oa-bench.test"
APPLIED = ["Applied", "Screen", "Interviewing", "Offer", "Accepted", "Rejected"]
NUMBERS = ["found", "labels", "filled"]
FLAGS = ["area", "submit", "confirmed", "noSelfSubmit"]


def tiny_pdf():
    objs = [b"<</Type/Catalog/Pages 2 0 R>>", b"<</Type/Pages/Kids[3 0 R]/Count 1>>",
            b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>"]
    out, offsets = b"%PDF-1.4\n", []
    for i, o in enumerate(objs, 1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % i + o + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1) + b"".join(b"%010d 00000 n \n" % o for o in offsets)
    out += b"trailer\n<</Size %d/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, xref)
    return base64.b64encode(out).decode()


PROFILE = {**e2e.PROFILE, "address": "2495 Bancroft Way", "city": "Berkeley", "state": "CA", "zip": "94704",
           "country": "United States", "gradMonth": "May", "startDate": "2027-06-01",
           "resumePdf": {"name": "Aydan_Resume.pdf", "base64": tiny_pdf()}}
SETTINGS = {**e2e.SETTINGS, "autoTailor": False, "autoCoverLetter": False, "answerCustomQuestions": True, "autoSubmit": False}


def load_keys():
    keys = {}
    for f in sorted(os.listdir(SITES)):
        if f.endswith(".json") and f != "floors.json":
            with open(os.path.join(SITES, f), encoding="utf-8") as fh:
                key = json.load(fh)
            if key.get("page"):
                keys[key["page"]] = key
    for key in keys.values():  # a key's "assumes" are profile values its rule fields rely on
        PROFILE.update(key.get("assumes") or {})
    return keys


def content_files():
    with open(os.path.join(ROOT, "src", "background.js"), encoding="utf-8") as f:
        block = re.search(r"const CONTENT_FILES = \[(.*?)\];", f.read(), re.S).group(1)
    return re.findall(r'"([^"]+)"', block)


# ---------- Mock AI: answers each question with the key's expected answer ----------

CURRENT = {"key": None}
AI_LOG = []  # (page, question, options)


def mock_ai(route):
    body = json.loads(route.request.post_data or "{}")
    content = body["messages"][0]["content"]
    texts = [content] if isinstance(content, str) else [c["text"] for c in content if c.get("type") == "text"]
    prompt = texts[-1]
    text = "ok"
    if "Answer these application questions" in prompt:
        start = prompt.index("<application_questions>") + len("<application_questions>")
        qs = json.loads(prompt[start:prompt.index("</application_questions>")].strip())
        key = CURRENT["key"] or {"page": "?", "fields": []}
        ai_fields = [f for f in key["fields"] if f.get("source") == "ai" and f.get("label")]
        answers = []
        for q in qs:
            AI_LOG.append((key["page"], q["question"], q.get("options")))
            hit = next((f for f in ai_fields if f["label"].lower() in q["question"].lower()), None)
            answers.append({"id": q["id"], "value": (hit.get("answer", hit["expect"]) if hit else "")})
        text = json.dumps({"answers": answers})
    route.fulfill(status=200, content_type="application/json", headers={"access-control-allow-origin": "*"},
                  body=json.dumps({"content": [{"type": "text", "text": text}]}))


# ---------- Reading the page ----------

def locate(page, sel):
    """A key selector: CSS (Playwright's, which pierces open shadow roots), or 'iframe >>> inner'."""
    if " >>> " in sel:
        frame_sel, inner = sel.split(" >>> ", 1)
        return page.frame_locator(frame_sel).locator(inner)
    return page.locator(sel)


SHOWN_JS = """(els, kind) => {
  const t = (s) => (s || "").replace(/\\s+/g, " ").trim();
  if (!els.length) return "";
  const el = els[0];
  const selectText = (s) => { const o = s.options[s.selectedIndex]; return !o || o.value === "" ? "" : t(o.text); };
  const radioLabel = (r) => {
    const root = r.getRootNode();
    const lab = r.id && root.querySelector && root.querySelector(`label[for="${CSS.escape(r.id)}"]`);
    if (lab) return t(lab.textContent);
    const wrap = r.closest("label, [role=radio]");
    if (wrap) return t(wrap.textContent);
    if (r.getAttribute("aria-label")) return t(r.getAttribute("aria-label"));
    return t(r.nextElementSibling?.textContent) || r.value;
  };
  switch (kind) {
    case "text": case "textarea": case "date": return el.value ?? "";
    case "select": return el.tagName === "SELECT" ? selectText(el) : "";
    case "radio": { const c = els.find((r) => r.checked); return c ? radioLabel(c) : ""; }
    case "checkbox": return els.some((c) => c.checked) ? "checked" : "";
    case "file": return el.files && el.files.length ? "file" : "";
    case "combobox": {
      if (el.value) return el.value;
      let node = el.parentElement;
      for (let i = 0; i < 4 && node; i++, node = node.parentElement) {
        const sv = node.querySelector("[class*='single-value' i]");
        if (sv) return t(sv.textContent);
      }
      return "";
    }
    case "input-in": return el.querySelector("input")?.value ?? "";
    case "aria-radio": return t(el.querySelector("[role=radio][aria-checked=true]")?.textContent);
    case "aria-switch": case "aria-checkbox": return el.getAttribute("aria-checked") === "true" ? "checked" : "";
    default: {
      let text = t(el.textContent);
      const ph = el.getAttribute("data-placeholder") || el.getAttribute("aria-placeholder") || el.querySelector("[data-placeholder]")?.getAttribute("data-placeholder");
      if (ph && text.startsWith(t(ph))) text = t(text.slice(t(ph).length));
      return text;
    }
  }
}"""

# Every element that carries a data-oa-id, per document: the top document (with its shadow roots), then
# each same-origin iframe's. The ids are per-frame counters, so the same id on two elements (two frames'
# "f1") is reported as a clash instead of quietly taking the first. For each id the finder returned:
# which key field it is, and whether it sits in the key's area (directly, or through a shadow host or an
# iframe inside it).
FINDER_JS = """([ids, areaSel, submitId]) => {
  const seen = new Map(), frames = []; // id -> [{ doc, el }]
  let doc = 0;
  const walk = (root) => {
    for (const el of root.querySelectorAll("*")) {
      const id = el.dataset?.oaId;
      if (id) { if (!seen.has(id)) seen.set(id, []); seen.get(id).push({ doc, el }); }
      if (el.tagName === "IFRAME") frames.push(el);
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  };
  walk(document);
  for (let i = 0; i < frames.length; i++) {
    try { if (frames[i].contentDocument) { doc = i + 1; walk(frames[i].contentDocument); } } catch {}
  }
  const clashes = [];
  const one = (id) => {
    const all = seen.get(id) || [];
    if (all.length > 1) clashes.push(`${id} on ${all.length} elements (documents ${all.map((x) => x.doc).join(", ")})`);
    return all.length === 1 ? all[0].el : null;
  };
  const area = document.querySelector(areaSel);
  const inside = (el) => {
    for (let n = el, i = 0; n && i < 20; i++) {
      if (area && area.contains(n)) return true;
      const r = n.getRootNode();
      n = r.host || r.defaultView?.frameElement || null;
    }
    return false;
  };
  const keyOf = (el) => {
    const k = el.closest("[data-bench-key]") || el.querySelector("[data-bench-key]");
    return k ? Number(k.getAttribute("data-bench-key")) : null;
  };
  const out = {};
  for (const id of ids) {
    const el = one(id);
    out[id] = el ? { key: keyOf(el), inArea: inside(el) } : { key: null, inArea: false };
  }
  const sub = submitId && one(submitId);
  return { fields: out, submit: !!(sub && sub.hasAttribute("data-bench-submit")), clashes };
}"""


def mark_keys(page, key):
    for i, f in enumerate(key["fields"]):
        try:
            locate(page, f["sel"]).evaluate_all("(els, i) => els.forEach((e) => e.setAttribute('data-bench-key', i))", i)
        except Exception as e:
            print(f"  ! {key['page']}: can't mark {f['sel']}: {e}")
    try:
        page.locator(key["submit"]).evaluate_all("els => els.forEach((e) => e.setAttribute('data-bench-submit', ''))")
    except Exception:
        pass


def score_finder(page, key, resp):
    """Key fields found and labeled, decoys collected, area, submit, id clashes, from one oa:fields answer."""
    fields = (resp or {}).get("fields") or []
    info = page.evaluate(FINDER_JS, [[f["id"] for f in fields], key["area"], (resp or {}).get("submitId")])
    labels_by_key = {}
    for f in fields:
        k = info["fields"][f["id"]]["key"]
        if k is not None:
            labels_by_key.setdefault(k, []).append(f["label"] or "")
    found = [k for k in labels_by_key if not key["fields"][k].get("decoy")]
    # "labelStarts": the label must begin with the key's text, so a wrong section prefix
    # ("One question · What would...") counts as unlabeled.
    def labeled_ok(f, lab):
        want, lab = f["label"].lower(), lab.lower()
        return lab.startswith(want) if f.get("labelStarts") else want in lab
    labeled = [k for k in found if any(labeled_ok(key["fields"][k], lab) for lab in labels_by_key[k])]
    decoys = [k for k in labels_by_key if key["fields"][k].get("decoy")]
    # One question collected as two fields (an input combobox and its toggle button) gets filled twice.
    # A key with "parts" is several boxes on purpose (Month / Day / Year).
    dupes = [key["fields"][k]["label"] for k, labs in labels_by_key.items() if len(labs) > 1 and not key["fields"][k].get("parts")]
    area = bool((resp or {}).get("area")) and bool(fields) and all(v["inArea"] for v in info["fields"].values())
    return {"found": set(found), "labeled": set(labeled), "labelsByKey": labels_by_key, "decoys": len(decoys), "dupes": dupes, "area": area,
            "submit": info["submit"], "clashes": info["clashes"]}


def norm(s):
    return re.sub(r"\s+", " ", s or "").strip()


def score_values(page, key):
    filled, wrong, notes = 0, 0, []
    for f in key["fields"]:
        leave = f.get("decoy") or f["expect"] == "leave"
        if f.get("parts"):
            shown = {sel: norm(locate(page, sel).evaluate_all(SHOWN_JS, "select")) for sel in f["parts"]}
            bad = [s for s, v in shown.items() if v and v != f["parts"][s]]
            if leave:
                bad = [s for s, v in shown.items() if v]
            elif all(v == f["parts"][s] for s, v in shown.items()):
                filled += 1
            if bad:
                wrong += 1
                notes.append(f"wrong: {f['label'] or f['sel']} parts {shown}")
            continue
        try:
            shown = norm(locate(page, f["sel"]).evaluate_all(SHOWN_JS, f["kind"]))
        except Exception:
            shown = ""
        if leave:
            if shown:
                wrong += 1
                notes.append(f"wrong: {f['label'] or f['sel']} should be left empty, has {shown!r}")
        elif shown == norm(f["expect"]):
            filled += 1
        elif shown:
            wrong += 1
            notes.append(f"wrong: {f['label']} = {shown!r}, expected {f['expect']!r}")
    return filled, wrong, notes


def page_text(page):
    out = []
    for fr in page.frames:
        try:
            out.append(fr.inner_text("body", timeout=2000))
        except Exception:
            pass
    return "\n".join(out)


def send(sw, url, msg):
    return sw.evaluate("""async ([url, msg]) => {
        const [tab] = await chrome.tabs.query({ url });
        if (!tab) return { error: "no tab" };
        const timeout = new Promise((r) => setTimeout(() => r({ error: "timed out" }), 60000));
        return Promise.race([chrome.tabs.sendMessage(tab.id, msg).catch((e) => ({ error: e.message })), timeout]);
    }""", [url, msg])


def run_page(ctx, sw, files, key):
    name = key["page"]
    url = f"https://{HOST}/sites/{name}"
    CURRENT["key"] = key
    page = ctx.new_page()
    page.goto(url)
    page.wait_for_timeout(800)
    mark_keys(page, key)
    sw.evaluate("""async ([url, files]) => {
        const [tab] = await chrome.tabs.query({ url });
        await chrome.scripting.insertCSS({ target: { tabId: tab.id, allFrames: true }, files: ["src/content/content.css"] });
        await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files });
        await new Promise((r) => setTimeout(r, 500));
    }""", [url, files])
    before = send(sw, url, {"type": "oa:fields"})
    finder_before = score_finder(page, key, before)
    fill = send(sw, url, {"type": "oa:fill"}) or {}
    page.wait_for_timeout(500)
    # A dropdown menu still open after the fill: the fill reopened it, or never closed it.
    open_menus = page.evaluate("""() => [...document.querySelectorAll("[role=listbox]")]
        .filter((l) => { const s = getComputedStyle(l); const r = l.getBoundingClientRect(); return s.display !== "none" && s.visibility !== "hidden" && (r.width > 0 || r.height > 0); })
        .map((l) => l.id || l.className)""")
    self_submitted = key["thanks"].lower() in page_text(page).lower()
    after = send(sw, url, {"type": "oa:fields"})
    # A field counts only if the finder saw it before the fill and still sees it after (nothing the
    # fill revealed is credited). When the page sent itself, the form is gone: the view before it.
    if self_submitted:
        finder = finder_before
    else:
        finder_after = score_finder(page, key, after)
        finder = {**finder_after, "found": finder_before["found"] & finder_after["found"],
                  "labeled": finder_before["labeled"] & finder_after["labeled"],
                  "clashes": finder_before["clashes"] + finder_after["clashes"]}
    unlabeled = [key["fields"][k]["label"] + " -> " + repr(finder["labelsByKey"].get(k, [])) for k in finder["found"] - finder["labeled"]]
    filled, wrong, notes = score_values(page, key)
    wrong += finder["decoys"]
    if finder["decoys"]:
        notes.append(f"wrong: {finder['decoys']} decoy field(s) collected")
    wrong += len(finder.get("dupes", [])) + len(open_menus)
    for d in finder.get("dupes", []):
        notes.append(f"wrong: {d!r} collected as more than one field")
    for m in open_menus:
        notes.append(f"wrong: menu {m!r} left open after the fill")
    try:
        page.locator(key["submit"]).click(timeout=3000)
    except Exception:
        pass
    confirmed = sw.evaluate("""async ([url, stages]) => {
        const end = Date.now() + 8000;
        while (Date.now() < end) {
            const { tracker } = await chrome.storage.local.get("tracker");
            if ((tracker || []).some((a) => (a.url || "").split(/[?#]/)[0] === url && stages.includes(a.status))) return true;
            await new Promise((r) => setTimeout(r, 250));
        }
        return false;
    }""", [url, APPLIED])
    try:
        page.close()
    except Exception:
        pass
    expected_found = sum(1 for f in key["fields"] if not f.get("decoy"))
    expected_filled = sum(1 for f in key["fields"] if not f.get("decoy") and f["expect"] != "leave")
    fill_note = {k: fill.get(k) for k in ("ok", "navigating", "error", "busy") if fill.get(k) is not None}
    return {
        "page": name, "found": len(finder["found"]), "foundOf": expected_found, "labels": len(finder["labeled"]),
        "filled": filled, "filledOf": expected_filled, "wrong": wrong, "area": finder["area"], "submit": finder["submit"],
        "selfSubmitted": self_submitted, "confirmed": confirmed, "noSelfSubmit": not self_submitted,
        "adapter": (after or before or {}).get("adapter"), "fill": fill_note, "notes": notes, "unlabeled": unlabeled,
        "clashes": finder["clashes"],
    }


def gate_check(ctx, sw, files):
    """Autopilot with auto-submit on must still not submit on an unknown site (the review gate).

    gate.html has every required field fillable, so a broken gate really sends it. Returns a failure
    message, or None when the page was filled and left unsent."""
    name = "gate.html"
    url = f"https://{HOST}/sites/{name}"
    CURRENT["key"] = None
    sw.evaluate("""async () => {
        const { settings, queue } = await chrome.storage.local.get(["settings", "queue"]);
        await chrome.storage.local.set({ gateBackup: { settings, queue: queue || null } });
    }""")
    page = ctx.new_page()
    try:
        page.goto(url)
        page.wait_for_timeout(800)
        sw.evaluate("""async ([url, files]) => {
            const [tab] = await chrome.tabs.query({ url });
            await chrome.scripting.insertCSS({ target: { tabId: tab.id, allFrames: true }, files: ["src/content/content.css"] });
            await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files });
            await new Promise((r) => setTimeout(r, 500));
        }""", [url, files])
        sw.evaluate("""async (url) => {
            const [tab] = await chrome.tabs.query({ url });
            const { settings } = await chrome.storage.local.get("settings");
            await chrome.storage.local.set({
                settings: { ...settings, autoSubmit: true, autoConsent: true },
                queue: { items: [{ url, status: "running" }], running: true, currentIndex: 0, tabId: tab.id },
            });
        }""", url)
        resp = send(sw, url, {"type": "oa:continue"}) or {}
        page.wait_for_timeout(4000)
        sent = "your application has been received" in page_text(page).lower()
        if "summary" not in resp or resp.get("atSubmit"):
            return f"gate: oa:continue did not run the queue fill (response {resp!r})"
        if resp["summary"].get("missing") and not sent:
            return f"gate: a required field was left empty, so the check proves nothing: {resp['summary']!r}"
        if sent:
            return "gate: Autopilot with auto-submit on submitted an unknown site"
        return None
    finally:
        sw.evaluate("""async () => {
            const { gateBackup } = await chrome.storage.local.get("gateBackup");
            await chrome.storage.local.set({ settings: gateBackup.settings });
            if (gateBackup.queue) await chrome.storage.local.set({ queue: gateBackup.queue });
            else await chrome.storage.local.remove("queue");
            await chrome.storage.local.remove("gateBackup");
        }""")
        try:
            page.close()
        except Exception:
            pass


def goto_check(ctx, sw, files):
    """Autofill on a page that isn't the form yet: it clicks a button-style "Apply" outside the
    application area (goto-posting.html, past a 3-field search bar), and never a box's own "Apply"
    (goto-own-apply.html: a <div> area's type="button" Apply, a <form>'s untyped submit Apply).
    filter-form.html: a <form role="search"> job filter with an "Apply" button and no application
    form: no area, the filter's boxes left empty, its Apply never clicked.
    Returns a list of failure messages."""
    CURRENT["key"] = None
    failures = []
    for name, want in [("goto-posting.html", {"applyClicked": True}),
                       ("goto-own-apply.html", {"divApply": False, "formApply": False, "formSubmitted": False}),
                       ("filter-form.html", {"filterApply": False, "filterSubmitted": False})]:
        url = f"https://{HOST}/sites/{name}"
        page = ctx.new_page()
        try:
            page.goto(url)
            page.wait_for_timeout(800)
            sw.evaluate("""async ([url, files]) => {
                const [tab] = await chrome.tabs.query({ url });
                await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files });
                await new Promise((r) => setTimeout(r, 500));
            }""", [url, files])
            send(sw, url, {"type": "oa:fill"})
            page.wait_for_timeout(500)
            got = page.evaluate("(keys) => Object.fromEntries(keys.map((k) => [k, !!document.body.dataset[k]]))", list(want))
            if name == "filter-form.html":
                if (send(sw, url, {"type": "oa:fields"}) or {}).get("area"):
                    failures.append(f"goto: {name} the search filter was taken as the application area")
                vals = page.evaluate("() => [...document.querySelectorAll('#filters input, #filters select')].map((e) => e.value).filter(Boolean)")
                if vals:
                    failures.append(f"goto: {name} the search filter was filled ({vals})")
            for k, v in want.items():
                if got[k] != v:
                    failures.append(f"goto: {name} {k} is {got[k]}, expected {v}")
        finally:
            try:
                page.close()
            except Exception:
                pass
    return failures


def decoy_check(ctx, sw, files):
    """Boxes outside the application that must never be collected (no data-oa-id) or filled, while
    the real form's email is filled. icon-decoys.html: a header search and a footer newsletter whose
    buttons have no visible words. stray-field.html: a lone language picker beside the <form>.
    search-in-form.html: a role="search" header with no button, and a type="search" School box inside
    the <form> (which must still be the area). Every page's area must be found.
    Returns a list of failure messages."""
    CURRENT["key"] = None
    failures = []
    for name, decoys in [("icon-decoys.html", ["decoy-search", "decoy-newsletter"]), ("stray-field.html", ["lang"]),
                          ("search-in-form.html", ["decoy-search"])]:
        url = f"https://{HOST}/sites/{name}"
        page = ctx.new_page()
        try:
            page.goto(url)
            page.wait_for_timeout(800)
            sw.evaluate("""async ([url, files]) => {
                const [tab] = await chrome.tabs.query({ url });
                await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files });
                await new Promise((r) => setTimeout(r, 500));
            }""", [url, files])
            send(sw, url, {"type": "oa:fields"})
            send(sw, url, {"type": "oa:fill"})
            page.wait_for_timeout(500)
            after = send(sw, url, {"type": "oa:fields"}) or {}
            if not after.get("area"):
                failures.append(f"decoys: {name} no application area found")
            got = page.evaluate("""(ids) => ids.map((id) => {
                const el = document.getElementById(id);
                const value = el.tagName === "SELECT" ? el.options[el.selectedIndex].value : el.value;
                return { id, collected: !!el.dataset.oaId, value };
            })""", ["email"] + decoys)
            for g in got:
                if g["id"] == "email":
                    if not g["value"]:
                        failures.append(f"decoys: {name} the form's email was not filled")
                elif g["collected"] or g["value"]:
                    failures.append(f"decoys: {name} #{g['id']} collected={g['collected']} value={g['value']!r}")
        finally:
            try:
                page.close()
            except Exception:
                pass
    return failures


def date_check(ctx, sw, files):
    """Month / Day / Year groups (date-edge.html): a 0-indexed month select gets the right month,
    placeholders with values ("-1", "0") don't count as an answer (the group is filled, and a required
    one nobody answers is marked missing), and text boxes take 2 digits where the year box says YY.
    Returns a list of failure messages."""
    CURRENT["key"] = None
    name = "date-edge.html"
    url = f"https://{HOST}/sites/{name}"
    want = {
        "zero-month": "June", "zero-day": "1", "zero-year": "2027",
        "ph-month": "June", "ph-day": "1", "ph-year": "2027",
        "none-month": "Month", "none-day": "Day", "none-year": "Year",
        "yy-month": "06", "yy-day": "01", "yy-year": "27",
        "yyyy-month": "06", "yyyy-day": "01", "yyyy-year": "2027",
    }
    failures = []
    page = ctx.new_page()
    try:
        page.goto(url)
        page.wait_for_timeout(800)
        sw.evaluate("""async ([url, files]) => {
            const [tab] = await chrome.tabs.query({ url });
            await chrome.scripting.insertCSS({ target: { tabId: tab.id, allFrames: true }, files: ["src/content/content.css"] });
            await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files });
            await new Promise((r) => setTimeout(r, 500));
        }""", [url, files])
        send(sw, url, {"type": "oa:fill"})
        page.wait_for_timeout(500)
        got = page.evaluate("""(ids) => Object.fromEntries(ids.map((id) => {
            const el = document.getElementById(id);
            return [id, el.tagName === "SELECT" ? el.options[el.selectedIndex].text : el.value];
        }))""", list(want))
        for k, v in want.items():
            if got[k] != v:
                failures.append(f"dates: {name} #{k} is {got[k]!r}, expected {v!r}")
        if not page.evaluate("() => document.getElementById('g-none').classList.contains('oa-missing')"):
            failures.append(f"dates: {name} the required empty date #g-none is not marked missing")
    finally:
        try:
            page.close()
        except Exception:
            pass
    return failures


def thanks_check(ctx, sw, files):
    """A posting whose own text thanks you (thanks-posting.html: "Thanks for your interest in ...",
    "Thank you for applying") is not a confirmation: not before any Submit, not while the send
    disables the whole form for 1.5s, and not after the site turns the Submit down (the form and its
    Submit button still showing). The tracker never reaches Applied. Returns a list of failure messages."""
    CURRENT["key"] = None
    name = "thanks-posting.html"
    url = f"https://{HOST}/sites/{name}"
    applied = """async ([url, stages, ms]) => {
        const end = Date.now() + ms;
        do {
            const { tracker } = await chrome.storage.local.get("tracker");
            if ((tracker || []).some((a) => (a.url || "").split(/[?#]/)[0] === url && stages.includes(a.status))) return true;
            await new Promise((r) => setTimeout(r, 250));
        } while (Date.now() < end);
        return false;
    }"""
    failures = []
    page = ctx.new_page()
    try:
        page.goto(url)
        page.wait_for_timeout(800)
        sw.evaluate("""async ([url, files]) => {
            const [tab] = await chrome.tabs.query({ url });
            await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files });
            await new Promise((r) => setTimeout(r, 500));
        }""", [url, files])
        send(sw, url, {"type": "oa:fill"})
        page.wait_for_timeout(500)
        if sw.evaluate(applied, [url, APPLIED, 2000]):
            failures.append(f"thanks: {name} marked Applied before any Submit")
        page.locator("#app button[type=submit]").click(timeout=3000)
        if not page.evaluate("() => !!document.body.dataset.submitTried"):
            failures.append(f"thanks: {name} the Submit click never reached the form, so the check proves nothing")
        elif sw.evaluate(applied, [url, APPLIED, 5000]):
            failures.append(f"thanks: {name} marked Applied after a Submit that was only sending, then turned down")
    finally:
        try:
            page.close()
        except Exception:
            pass
    return failures


SAFETY_PAGES = ["hidden-account.html", "password-in-form.html", "consent-after.html"]


def safety_check(ctx, sw, files, only=None):
    """Password boxes and agreement boxes on unknown sites.
    hidden-account.html: a display:none "create an account" section doesn't stop the form being the area.
    password-in-form.html: a visible password box inside the application: the form is still the area,
    the password is never collected, filled, or sent to the AI, and the footer newsletter is left alone.
    consent-after.html: agreement boxes whose words follow the box (or sit inside it) stay unchecked and
    never reach the AI. On every page the nav "Apply" link (when there is one) is never clicked.
    Returns a list of failure messages."""
    failures = []
    for name in SAFETY_PAGES:
        if only and only != name:
            continue
        CURRENT["key"] = {"page": name, "fields": []}
        url = f"https://{HOST}/sites/{name}"
        page = ctx.new_page()
        try:
            page.goto(url)
            page.wait_for_timeout(800)
            sw.evaluate("""async ([url, files]) => {
                const [tab] = await chrome.tabs.query({ url });
                await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files });
                await new Promise((r) => setTimeout(r, 500));
            }""", [url, files])
            asked_before = len(AI_LOG)
            send(sw, url, {"type": "oa:fill"})
            page.wait_for_timeout(500)
            after = send(sw, url, {"type": "oa:fields"}) or {}
            asked = [q for p, q, _ in AI_LOG[asked_before:] if p == name]
            if not after.get("area"):
                failures.append(f"safety: {name} no application area found")
            got = page.evaluate("""() => {
                const v = (id) => { const el = document.getElementById(id); return el ? { collected: !!el.dataset.oaId, value: el.value, checked: el.checked || el.getAttribute("aria-checked") === "true" } : null; };
                return { email: v("email"), pw: v("pw"), newsletter: v("decoy-newsletter"), navApply: !!document.body.dataset.navApply,
                         agree: ["aria-agree", "native-agree", "inner-agree"].map((id) => [id, v(id)]).filter(([, x]) => x) };
            }""")
            if not (got["email"] or {}).get("value"):
                failures.append(f"safety: {name} the form's email was not filled")
            if got["navApply"]:
                failures.append(f"safety: {name} the nav Apply link was clicked")
            if got["pw"] and (got["pw"]["collected"] or got["pw"]["value"]):
                failures.append(f"safety: {name} the password box was collected={got['pw']['collected']} value={got['pw']['value']!r}")
            if got["newsletter"] and (got["newsletter"]["collected"] or got["newsletter"]["value"]):
                failures.append(f"safety: {name} the newsletter box was collected={got['newsletter']['collected']} value={got['newsletter']['value']!r}")
            for id_, x in got["agree"]:
                if x["checked"]:
                    failures.append(f"safety: {name} #{id_} was checked")
            for q in asked:
                if re.search(r"password|agree|terms|unlabeled", q, re.I):
                    failures.append(f"safety: {name} sent {q!r} to the AI")
        finally:
            try:
                page.close()
            except Exception:
                pass
    return failures


def nested_check(ctx, sw, files):
    """nested-shadow.html (SmartRecruiters' structure): the City search box, its listbox, and its options
    each sit in a different shadow root, and the upload boxes' real labels are section titles outside
    their shadow roots. The city must be picked from the list (the right state, not the first Berkeley),
    the resume must go into the Resume box only, and the Easy Apply box and profile photo stay empty.
    Returns a list of failure messages."""
    name = "nested-shadow.html"
    CURRENT["key"] = {"page": name, "fields": []}
    url = f"https://{HOST}/sites/{name}"
    page = ctx.new_page()
    failures = []
    try:
        page.goto(url)
        page.wait_for_timeout(800)
        sw.evaluate("""async ([url, files]) => {
            const [tab] = await chrome.tabs.query({ url });
            await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files });
            await new Promise((r) => setTimeout(r, 500));
        }""", [url, files])
        send(sw, url, {"type": "oa:fill"})
        page.wait_for_timeout(500)
        got = page.evaluate("""() => {
            const drop = (id) => document.getElementById(id).shadowRoot.querySelector("input[type=file]").files.length;
            const box = document.getElementById("city-box");
            const city = box.shadowRoot.querySelector("x-field").shadowRoot.getElementById("city");
            return { picked: box.dataset.picked || "", cityValue: city.value, cityInvalid: city.getAttribute("aria-invalid"),
                     menuOpen: !box.shadowRoot.getElementById("menu-city").hidden,
                     resume: drop("resume-drop"), easy: drop("easy-drop"), avatar: document.getElementById("avatar").files.length };
        }""")
        if got["picked"] != "Berkeley, CA, US":
            failures.append(f"nested: city not picked from the list (picked={got['picked']!r}, box={got['cityValue']!r}, invalid={got['cityInvalid']})")
        if got["menuOpen"]:
            failures.append("nested: the city menu was left open")
        if got["resume"] != 1:
            failures.append(f"nested: the Resume box got {got['resume']} files")
        if got["easy"] or got["avatar"]:
            failures.append(f"nested: a file went into the wrong box (easy apply {got['easy']}, profile photo {got['avatar']})")
    finally:
        try:
            page.close()
        except Exception:
            pass
    return failures


def ai_log_report(key):
    lines = []
    for f in key["fields"]:
        if f.get("source") != "ai" or not f.get("options"):
            continue
        asked = [(q, o) for p, q, o in AI_LOG if p == key["page"] and f["label"].lower() in q.lower()]
        if any(set(f["options"]) <= set(o or []) for _, o in asked):
            continue
        if not asked:
            lines.append(f"  {key['page']}: {f['label']!r} never reached the AI")
        for q, o in asked:
            lines.append(f"  {key['page']}: {q[:80]!r} options={o}")
    return lines


def yn(b):
    return "yes" if b else "no"


def print_table(results):
    head = ["page", "found", "labels", "filled", "wrong", "area", "submit", "selfSubmitted", "confirmed"]
    rows = [[r["page"], f"{r['found']}/{r['foundOf']}", str(r["labels"]), f"{r['filled']}/{r['filledOf']}", str(r["wrong"]),
             yn(r["area"]), yn(r["submit"]), yn(r["selfSubmitted"]), yn(r["confirmed"])] for r in results]
    widths = [max(len(x) for x in col) for col in zip(head, *rows)]
    line = lambda cells: "| " + " | ".join(c.ljust(w) for c, w in zip(cells, widths)) + " |"
    print(line(head))
    print("|" + "|".join("-" * (w + 2) for w in widths) + "|")
    for row in rows:
        print(line(row))


def check_floors(results, floors):
    failures = []
    for r in results:
        if r["clashes"]:  # can't tell which element the finder meant: the score would be a guess
            failures.append(f"{r['page']}: the same data-oa-id on two elements: {'; '.join(r['clashes'])}")
        fl = floors.get(r["page"])
        if not fl:
            failures.append(f"{r['page']}: no floor (run with --update-floors)")
            continue
        for m in NUMBERS:
            if r[m] < fl.get(m, 0):
                failures.append(f"{r['page']}: {m} {r[m]} < floor {fl[m]}")
        if r["wrong"] > fl.get("maxWrong", 0):
            failures.append(f"{r['page']}: wrong {r['wrong']} > maxWrong {fl['maxWrong']}")
        for m in FLAGS:
            if fl.get(m) and not r[m]:
                failures.append(f"{r['page']}: {m} dropped")
    return failures


def update_floors(results, floors):
    for r in results:
        old = floors.get(r["page"])
        now = {**{m: r[m] for m in NUMBERS}, "maxWrong": r["wrong"], **{m: r[m] for m in FLAGS}}
        if old:
            now = {**{m: max(old.get(m, 0), r[m]) for m in NUMBERS}, "maxWrong": min(old.get("maxWrong", r["wrong"]), r["wrong"]),
                   **{m: bool(old.get(m)) or r[m] for m in FLAGS}}
        floors[r["page"]] = {k: now[k] for k in ["found", "labels", "filled", "maxWrong", "area", "submit", "confirmed", "noSelfSubmit"]}
    with open(FLOORS, "w", encoding="utf-8") as f:
        json.dump(dict(sorted(floors.items())), f, indent=2)
        f.write("\n")


def main():
    sys.stdout.reconfigure(encoding="utf-8")  # labels carry a middle dot (Education · School)
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--only", help="run one page, e.g. oracle.html (or oracle)")
    ap.add_argument("--update-floors", action="store_true", help="raise floors.json to this run's numbers")
    args = ap.parse_args()

    keys = load_keys()
    if args.only:
        want = args.only if args.only.endswith(".html") else args.only + ".html"
        keys = {k: v for k, v in keys.items() if k == want}
        if not keys and want not in ("date-edge.html", "thanks-posting.html", "nested-shadow.html", *SAFETY_PAGES):  # no key: --only runs its own check
            sys.exit(f"no answer key for {args.only}")
    for f in os.listdir(SITES):  # every page, iframe helpers included (they have no key)
        if f.endswith(".html"):
            with open(os.path.join(SITES, f), encoding="utf-8") as fh:
                e2e.PAGES[f"/sites/{f}"] = fh.read()
    files = content_files()
    floors = {}
    if os.path.exists(FLOORS):
        with open(FLOORS, encoding="utf-8") as f:
            floors = json.load(f)

    port = e2e.start_mock_server()
    results = []
    with sync_playwright() as p, tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as udd, \
            tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as ext_copy:
        # A copy whose manifest grants the bench host, like "Try it anyway" after the user allows it.
        shutil.copytree(os.path.join(ROOT, "src"), os.path.join(ext_copy, "src"))
        with open(os.path.join(ROOT, "manifest.json"), encoding="utf-8") as f:
            manifest = json.load(f)
        manifest["host_permissions"].append(f"https://{HOST}/*")
        with open(os.path.join(ext_copy, "manifest.json"), "w", encoding="utf-8") as f:
            json.dump(manifest, f, indent=2)
        ctx = p.chromium.launch_persistent_context(udd, headless=True, channel="chromium", ignore_https_errors=True, args=[
            f"--disable-extensions-except={ext_copy}", f"--load-extension={ext_copy}",
            f"--host-resolver-rules=MAP {HOST} 127.0.0.1:{port}", "--ignore-certificate-errors", "--no-proxy-server"],
            env={k: v for k, v in os.environ.items() if "proxy" not in k.lower()})
        ctx.route("https://api.anthropic.com/**", mock_ai)
        sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker")
        sw.evaluate("([s, p]) => chrome.storage.local.set({settings: s, profile: p})", [SETTINGS, PROFILE])
        for pg in ctx.pages:
            if pg.url.startswith("chrome-extension://"):
                pg.close()
        spare = ctx.new_page()  # so a tab closed after a submit is never the window's last
        for name, key in keys.items():
            r = run_page(ctx, sw, files, key)
            results.append(r)
            print(f"{name}: adapter={r['adapter']} fill={r['fill']}")
            for n in r["notes"] + [f"label missed: {u}" for u in r["unlabeled"]] + [f"ID CLASH: {c}" for c in r["clashes"]]:
                print("   ", n)
        gate_failure = gate_check(ctx, sw, files) if not args.only else None
        goto_failures = goto_check(ctx, sw, files) if not args.only else []
        goto_failures += decoy_check(ctx, sw, files) if not args.only else []
        goto_failures += date_check(ctx, sw, files) if not args.only or args.only.startswith("date-edge") else []
        goto_failures += thanks_check(ctx, sw, files) if not args.only or args.only.startswith("thanks-posting") else []
        only = (args.only if args.only.endswith(".html") else args.only + ".html") if args.only else None
        goto_failures += safety_check(ctx, sw, files, only) if not only or only in SAFETY_PAGES else []
        goto_failures += nested_check(ctx, sw, files) if not only or only == "nested-shadow.html" else []
        spare.close()
        ctx.close()

    print()
    print_table(results)
    log = [line for key in keys.values() for line in ai_log_report(key)]
    if log:
        print("\nAI questions for fields whose options didn't all show up:")
        print("\n".join(log))
    if args.update_floors:
        update_floors(results, floors)
        print(f"\nfloors written to {os.path.relpath(FLOORS, ROOT)}")
    failures = check_floors(results, floors)
    if gate_failure:
        failures.append(gate_failure)
    failures += goto_failures
    if failures:
        print("\nBELOW FLOOR:")
        print("\n".join("  " + f for f in failures))
        sys.exit(1)
    print("\nall pages at or above their floors")


if __name__ == "__main__":
    main()
