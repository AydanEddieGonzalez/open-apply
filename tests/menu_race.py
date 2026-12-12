"""Every adapter's dropdowns pick from their own menu, never from the last dropdown's.

Live Workday (Dec 2026): a dropdown's menu stays on the page for a moment after a pick. The next
dropdown took "the newest open menu" and picked its answer there, so the sponsorship "No" became
"No, I'm not authorized to work in the US" in the authorization dropdown.

For each adapter this serves an application page at that site's host with the dropdown kind the
adapter fills (Workday listbox buttons, Greenhouse react-select, comboboxes with and without
aria-controls), two questions in a row (work authorization, then sponsorship), and menus that stay
visible 700ms after a pick. After Autofill, authorization must say Yes and sponsorship No (the e2e
profile's answers). The AI is off, so every answer comes from the profile rules.

Run: python tests/menu_race.py   (on Windows: python, not python3)
"""
import json, os, shutil, sys, tempfile

TESTS = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, TESTS)
import e2e  # noqa: E402  (main() sits behind __name__ == "__main__")
import generic_bench  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

GENERIC_HOST = "apply.oa-race.test"
AUTH_Q = "Are you legally authorized to work in the United States?"
SPONSOR_Q = "Will you now or in the future require sponsorship for employment visa status?"
AUTH_OPTS = ["Yes, I am authorized to work in the US", "No, I am not authorized to work in the US"]
SPONSOR_OPTS = ["Yes, I will require sponsorship", "No, I will not require sponsorship"]
GENDER_Q = "Gender"
RACE_Q = "Race/Ethnicity"
GENDER_OPTS = ["Male", "Female", "Decline To Self Identify"]
RACE_OPTS = ["White", "Hispanic or Latino", "Asian", "Decline To Self Identify"]
# Self-identification after them: their options are read before the answer is picked (a combined
# Race/Ethnicity list must get "Hispanic or Latino" for the e2e profile, never Gender's lingering menu).
WANT = {"auth": AUTH_OPTS[0], "sponsor": SPONSOR_OPTS[1], "gender": GENDER_OPTS[2], "race": RACE_OPTS[1]}
QS = [("auth", AUTH_Q), ("sponsor", SPONSOR_Q), ("gender", GENDER_Q), ("race", RACE_Q)]

# The menus. Each opens on the trigger's press, picks on an option's click, and after a pick stays on
# the page for LINGER ms (its close animation) while the trigger already says closed.
WIDGETS_JS = """
const LINGER = 700;
const OPTS = { auth: %s, sponsor: %s, gender: %s, race: %s };
function makeMenu(q, onPick, { id = "", host = document.body, cls = "" } = {}) {
  const list = document.createElement("div");
  list.setAttribute("role", "listbox");
  if (id) list.id = id;
  if (cls) list.className = cls;
  for (const text of OPTS[q]) {
    const o = document.createElement("div");
    o.setAttribute("role", "option");
    o.className = cls ? "select__option" : "";
    o.textContent = text;
    o.addEventListener("click", () => { onPick(text); setTimeout(() => list.remove(), LINGER); });
    list.append(o);
  }
  host.append(list);
  return list;
}
// A text box with role=combobox. controls: it names its menu (aria-controls), placed next to it;
// otherwise the menu is added at the end of the page and named nowhere.
document.querySelectorAll("input[data-combo]").forEach((input) => {
  const q = input.dataset.combo, controls = input.hasAttribute("data-controls");
  let menu = null;
  const open = () => {
    if (menu?.isConnected && input.getAttribute("aria-expanded") === "true") return;
    menu = makeMenu(q, (text) => { input.value = text; input.setAttribute("aria-expanded", "false"); input.dispatchEvent(new Event("change", { bubbles: true })); },
      controls ? { id: input.id + "-list", host: input.parentElement } : {});
    input.setAttribute("aria-expanded", "true");
  };
  input.addEventListener("mousedown", open);
  input.addEventListener("keydown", (e) => e.key === "ArrowDown" && open());
});
// SuccessFactors: a box ("N:_input") with an arrow button ("N:_selectButton"); its list opens at the end of
// the page in a scroller "N+1:" around a <ul id="N+1:_listSelect">, "No Selection" first.
document.querySelectorAll("input.rcmpaginatedselectinput").forEach((input) => {
  const q = input.dataset.q, n = input.id.split(":")[0], ln = String(Number(n) + 1);
  const open = () => {
    if (document.getElementById(ln + ":")) return;
    const wrap = document.createElement("div");
    wrap.className = "sf-overlay";
    wrap.innerHTML = '<div id="' + ln + ':" class="sf-combo-listselect"><ul id="' + ln + ':_listSelect" role="listbox"></ul></div>';
    document.body.append(wrap);
    for (const text of ["No Selection", ...OPTS[q]]) {
      const li = document.createElement("li");
      li.setAttribute("role", "option");
      li.innerHTML = '<a title="' + text + '">' + text + "</a>";
      li.addEventListener("click", () => { input.value = text === "No Selection" ? "" : text; setTimeout(() => wrap.remove(), LINGER); });
      wrap.querySelector("ul").append(li);
    }
  };
  document.getElementById(n + ":_selectButton").addEventListener("click", open);
  input.addEventListener("click", open);
});
// Workday: a button that opens a listbox at the end of the page.
document.querySelectorAll("button[data-wd]").forEach((btn) => {
  btn.addEventListener("click", () => makeMenu(btn.dataset.wd, (text) => (btn.textContent = text)));
});
// Greenhouse react-select: opens on a full pointer press; its menu sits in the select's own shell.
document.querySelectorAll(".select[data-q]").forEach((sel) => {
  const input = sel.querySelector("input.select__input"), shell = sel.querySelector(".select-shell");
  let armed = false;
  const open = () => {
    if (shell.querySelector(".select__menu")) return;
    const menu = document.createElement("div");
    menu.className = "select__menu";
    shell.append(menu);
    makeMenu(sel.dataset.q, (text) => {
      const vc = sel.querySelector(".select__value-container");
      vc.innerHTML = '<div class="select__single-value">' + text + "</div>";
      vc.append(input);
      input.value = "";
      setTimeout(() => menu.remove(), LINGER);
    }, { id: "react-select-" + input.id + "-listbox", host: menu, cls: "x" });
  };
  shell.addEventListener("pointerdown", () => (armed = true));
  shell.addEventListener("mousedown", () => { if (armed) open(); armed = false; });
});
""" % (json.dumps(AUTH_OPTS), json.dumps(SPONSOR_OPTS), json.dumps(GENDER_OPTS), json.dumps(RACE_OPTS))


def combo(q, label, controls=False):
    return (f'<div class="field"><label for="{q}">{label} *</label>'
            f'<input id="{q}" role="combobox" aria-required="true" aria-expanded="false" autocomplete="off" data-combo="{q}"'
            f'{f" aria-controls={q}-list data-controls" if controls else ""}></div>')


def all_qs(widget, **kw):
    return "".join(widget(q, label, **kw) for q, label in QS)


def two_combos(controls=False):
    return all_qs(combo, controls=controls)


def page(title, body):
    return f"<!doctype html><html><head><title>{title}</title></head><body>{body}<script>{WIDGETS_JS}</script></body></html>"


def react(q, label):
    return (f'<div class="select" data-q="{q}"><label id="{q}-label" for="{q}">{label} *</label>'
            f'<div class="select-shell"><div class="select__control"><div class="select__value-container"><div class="select__placeholder">Select...</div>'
            f'<input class="select__input" id="{q}" role="combobox" aria-labelledby="{q}-label" aria-required="true"></div></div></div></div>')


def wd(q, label):
    return (f'<div data-automation-id="formField-{q}"><label>{label}*</label>'
            f'<button type="button" aria-haspopup="listbox" id="{q}" data-wd="{q}" aria-required="true">Select One</button></div>')


def aria_button(q, label):
    return (f'<div class="field"><span id="{q}-label">{label} *</span>'
            f'<button type="button" aria-haspopup="listbox" aria-labelledby="{q}-label" aria-required="true" id="{q}" data-wd="{q}">Select</button></div>')


def sf(q, label):
    n = 100 + 2 * [k for k, _ in QS].index(q)
    return (f'<div class="RCMFormField"><label for="{n}:_input">* {label}</label>'
            f'<input id="{n}:_input" data-q="{q}" class="rcmpaginatedselectinput" role="combobox" aria-label="{label}" aria-required="true"'
            f' aria-controls="{n + 1}:_listSelect" placeholder="No Selection" autocomplete="off"><button type="button" id="{n}:_selectButton">v</button></div>')


NAME = '<div class="field"><label for="first_name">First Name *</label><input id="first_name" name="first_name" required></div>'
EMAIL = '<div class="field"><label for="email">Email *</label><input id="email" type="email" required></div>'
SUBMIT = '<button type="submit">Submit application</button>'

# adapter -> (host, path, page, how to read each answer: "value" | "text" | "react")
CASES = {
    "greenhouse": ("job-boards.greenhouse.io", "/acme/jobs/9041", page("Greenhouse",
        f'<h1 class="app-title">Platform Intern</h1><form id="application-form">{NAME}{all_qs(react)}{SUBMIT}</form>'), "react"),
    "lever": ("jobs.lever.co", "/acme/race-9041/apply", page("Acme - Intern",
        f'<div class="posting-headline"><h2>Intern</h2></div><form id="application-form">{NAME}{two_combos()}{SUBMIT}</form>'), "value"),
    "ashby": ("jobs.ashbyhq.com", "/acme/race-9041/application", page("Intern @ Acme",
        f'<h1>Intern</h1><div class="ashby-application-form-container">{NAME}{two_combos()}{SUBMIT}</div>'), "value"),
    "workday": ("acme.wd5.myworkdayjobs.com", "/en-US/External/job/Race_R9041/apply", page("Workday",
        f'<div data-automation-id="applyFlowPage"><div data-automation-id="progressBarActiveStep">Application Questions</div>'
        f'{all_qs(wd)}'
        '<button type="button" data-automation-id="pageFooterNextButton">Save and Continue</button></div>'), "text"),
    "smartrecruiters": ("jobs.smartrecruiters.com", "/oneclick-ui/company/Acme/publication/race-9041", page("Acme",
        f'<oc-oneclick-form>{NAME}{two_combos(controls=True)}</oc-oneclick-form>'), "value"),
    "oracle": (e2e.ORC_HOST, "/hcmUI/CandidateExperience/en/sites/CX/job/9041/apply/section/1", page("Intern - Bluefin Careers",
        f'<main id="main"><form>{NAME}{two_combos(controls=True)}{SUBMIT}</form></main>'), "value"),
    "successfactors": (e2e.SF_HOST, "/portalcareer", page("Career Opportunities: Apply for Intern (9041)",
        '<form id="careerform"><input type="hidden" id="career_company" value="AcmeLive"><input type="hidden" id="career_job_req_id" value="9041">'
        f'<div id="rcmJobApplicationCtr"><h1>Intern (9041)</h1>{NAME}{all_qs(sf)}<button type="button" id="9:_submitBtn">Apply</button></div></form>'), "dataq"),
    "bigtech (Amazon)": ("www.amazon.jobs", "/applicant/jobs/9041/apply", page("Amazon.jobs",
        f'<h1>Application</h1><form>{NAME}{EMAIL}{two_combos()}{SUBMIT}</form>'), "value"),
    "generic": (GENERIC_HOST, "/race/generic", page("Apply",
        f'<h1>Apply: Intern</h1><form>{NAME}{EMAIL}{two_combos()}{SUBMIT}</form>'), "value"),
    # Unknown sites built from divs and buttons (core.js ariaFields): a button that opens a listbox.
    "generic (ARIA buttons)": (GENERIC_HOST, "/race/generic-aria", page("Apply",
        f'<h1>Apply: Intern</h1><form>{NAME}{EMAIL}{all_qs(aria_button)}{SUBMIT}</form>'), "text"),
}

READ_JS = """(how) => Object.fromEntries(["auth", "sponsor", "gender", "race"].map((q) => {
  const el = document.getElementById(q) || document.querySelector(`[data-q="${q}"]`);
  const t = (s) => (s || "").replace(/\\s+/g, " ").trim();
  if (how === "value") return [q, el.value];
  if (how === "dataq") return [q, document.querySelector(`[data-q="${q}"]`).value];
  if (how === "text") return [q, t(el.textContent)];
  return [q, t(el.closest(".select").querySelector(".select__single-value")?.textContent)];
}))"""


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    failures = []
    for host, path, html, _ in CASES.values():
        e2e.PAGES[path] = html
    files = generic_bench.content_files()
    hosts = sorted({c[0] for c in CASES.values()})
    port = e2e.start_mock_server()
    with sync_playwright() as p, tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as udd, \
            tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as ext_copy:
        # A copy that may run on the unknown site, like "Try it anyway" once the user allows it.
        shutil.copytree(os.path.join(e2e.ROOT, "src"), os.path.join(ext_copy, "src"))
        with open(os.path.join(e2e.ROOT, "manifest.json"), encoding="utf-8") as f:
            manifest = json.load(f)
        manifest["host_permissions"].append(f"https://{GENERIC_HOST}/*")
        with open(os.path.join(ext_copy, "manifest.json"), "w", encoding="utf-8") as f:
            json.dump(manifest, f, indent=2)
        ctx = p.chromium.launch_persistent_context(udd, headless=True, channel="chromium", ignore_https_errors=True, args=[
            f"--disable-extensions-except={ext_copy}", f"--load-extension={ext_copy}",
            "--host-resolver-rules=" + ", ".join(f"MAP {h} 127.0.0.1:{port}" for h in hosts),
            "--ignore-certificate-errors", "--no-proxy-server"], env={k: v for k, v in os.environ.items() if "proxy" not in k.lower()})
        ctx.route("https://api.anthropic.com/**", e2e.mock_anthropic)
        sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker")
        settings = {**e2e.SETTINGS, "autoTailor": False, "autoCoverLetter": False, "answerCustomQuestions": False}
        sw.evaluate("([s, p]) => chrome.storage.local.set({settings: s, profile: p})", [settings, e2e.PROFILE])
        for pg in ctx.pages:
            if pg.url.startswith("chrome-extension://"):
                pg.close()
        ctx.new_page()  # a spare tab, so closing one never closes the window

        for name, (host, path, _, how) in CASES.items():
            url = f"https://{host}{path}"
            pg = ctx.new_page()
            pg.goto(url)
            pg.wait_for_timeout(1500)
            if host == GENERIC_HOST:
                sw.evaluate("""async ([url, files]) => {
                    const [tab] = await chrome.tabs.query({ url });
                    await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files });
                    await new Promise((r) => setTimeout(r, 500));
                }""", [url, files])
            res = generic_bench.send(sw, url, {"type": "oa:fill"}) or {}
            pg.wait_for_timeout(1500)  # the last menu's close
            got = pg.evaluate(READ_JS, how)
            ok = got == WANT
            print(("PASS " if ok else "FAIL ") + f"{name}: authorization {got['auth']!r}, sponsorship {got['sponsor']!r}, gender {got['gender']!r}, race {got['race']!r}"
                  + ("" if ok else f"  (fill: {json.dumps(res)[:200]})"))
            if not ok:
                failures.append(name)
            pg.close()
        ctx.close()
    print(f"\n{'ALL PASSED' if not failures else str(len(failures)) + ' FAILED: ' + ', '.join(failures)}")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
