"""End-to-end test: loads the unpacked extension in Chromium and runs it against mock
Greenhouse and Lever pages (served via request interception at the real hostnames so the
manifest's content scripts match). The Anthropic API is mocked too.

Run: python3 tests/e2e.py
"""
import json, os, sys, tempfile, time, ssl, subprocess, threading
from http.server import ThreadingHTTPServer as HTTPServer, BaseHTTPRequestHandler
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

GH_PAGE = """<!doctype html><html><head><title>ML Intern at Acme</title></head><body>
<div class="job__title"><h1>Machine Learning Intern</h1></div>
<div class="job__description">We want Python, PyTorch, and LLM experience. Build ranking models.</div>
<form id="application-form" action="/acme/jobs/1/submit" method="get">
  <label for="first_name">First Name *</label><input id="first_name" name="first_name" required>
  <label for="last_name">Last Name *</label><input id="last_name" name="last_name" required>
  <label for="email">Email *</label><input id="email" type="email" required>
  <label for="phone">Phone</label><input id="phone" type="tel">
  <div><label for="resume">Resume/CV *</label><input id="resume" type="file" required></div>
  <label for="li">LinkedIn Profile</label><input id="li">
  <label for="sponsor">Will you now or in the future require sponsorship for employment visa status? *</label>
  <select id="sponsor" required><option>Select...</option><option>Yes</option><option>No</option></select>
  <fieldset><legend>Are you legally authorized to work in the United States? *</legend>
    <label><input type="radio" name="auth" value="1" required>Yes</label>
    <label><input type="radio" name="auth" value="0">No</label></fieldset>
  <label for="gender">Gender</label>
  <select id="gender"><option>Please select</option><option>Male</option><option>Female</option><option>Decline To Self Identify</option></select>
  <label for="why">Why do you want to work at Acme? *</label><textarea id="why" required></textarea>
  <label for="years">What year will you graduate? *</label>
  <select id="years" required><option>Select...</option><option>2027</option><option>2028</option><option>2029</option><option>2030</option></select>
  <label><input type="checkbox" id="consent" required> I certify that the information provided is true *</label>
  <button type="submit" id="submit_app">Submit Application</button>
</form></body></html>"""

GH_CONFIRM = "<html><body><h1>Thank you for applying!</h1></body></html>"

LEVER_JOB = """<!doctype html><html><head><title>Acme - Data Science Intern</title></head><body>
<div class="posting-headline"><h2>Data Science Intern</h2></div>
<div data-qa="job-description">Analyze data with Python and SQL.</div>
<a href="/acme/abc-123/apply">Apply for this job</a></body></html>"""

LEVER_APPLY = """<!doctype html><html><head><title>Acme - Data Science Intern</title></head><body>
<div class="posting-headline"><h2>Data Science Intern</h2></div>
<form id="application-form" action="/acme/abc-123/thanks" method="get">
  <div><label>Resume/CV <input type="file" name="resume"></label></div>
  <label>Full name<input name="name" required></label>
  <label>Email<input name="email" required></label>
  <label>Phone<input name="phone"></label>
  <label>Current company<input name="org"></label>
  <label>LinkedIn URL<input name="urls[LinkedIn]"></label>
  <label>GitHub URL<input name="urls[GitHub]"></label>
  <button id="btn-submit" type="submit">Submit application</button>
</form></body></html>"""

LEVER_THANKS = "<html><body><h3>Application submitted!</h3><p>Thanks for applying.</p></body></html>"

PROFILE = {
    "firstName": "Aydan", "lastName": "Gonzalez", "email": "aydan@example.com", "phone": "555-555-0100",
    "linkedin": "https://linkedin.com/in/aydan", "github": "https://github.com/AydanEddieGonzalez",
    "school": "UC Berkeley", "gradYear": "2030", "workAuthorized": "Yes", "needsSponsorship": "No",
    "gender": "Decline to self-identify", "currentCompany": "IPick.AI",
    "resumeText": "Aydan Gonzalez\naydan@example.com\n## Experience\n### ML Intern | IPick.AI | 2026\n- Built LLM portfolio tool in Python\n## Skills\nPython, PyTorch",
}
SETTINGS = {"provider": "anthropic", "keys": {"anthropic": "sk-ant-test"}, "autoTailor": True, "autoSubmit": False}

llm_calls = []

def mock_anthropic(route):
    body = json.loads(route.request.post_data or "{}")
    prompt = body["messages"][0]["content"]
    llm_calls.append(prompt[:60])
    if "Tailor this candidate" in prompt:
        text = "Aydan Gonzalez\naydan@example.com | github.com/AydanEddieGonzalez\n## Experience\n### ML Intern | IPick.AI | 2026\n- Built an LLM portfolio tool in Python and PyTorch\n=== NOTES ===\n- matched Python, PyTorch"
    elif "Answer these application questions" in prompt:
        start = prompt.index("QUESTIONS") + len("QUESTIONS")
        qs = json.loads(prompt[start:prompt.index("JOB\nTitle")].strip())
        answers = []
        for q in qs:
            if "graduate" in q["question"]:
                answers.append({"id": q["id"], "value": "2030"})
            elif "Why" in q["question"]:
                answers.append({"id": q["id"], "value": "I build ML ranking systems and want to do it at Acme."})
            else:
                answers.append({"id": q["id"], "value": ""})
        text = json.dumps({"answers": answers})
    else:
        text = "ok"
    route.fulfill(status=200, content_type="application/json",
                  headers={"access-control-allow-origin": "*"},
                  body=json.dumps({"content": [{"type": "text", "text": text}]}))

def html(route, body):
    route.fulfill(status=200, content_type="text/html", body=body)

PAGES = {
    "/acme/jobs/1": GH_PAGE,
    "/acme/jobs/1/submit": GH_CONFIRM,
    "/acme/abc-123": LEVER_JOB,
    "/acme/abc-123/apply": LEVER_APPLY,
    "/acme/abc-123/thanks": LEVER_THANKS,
}

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        body = PAGES.get(self.path.split("?")[0])
        self.send_response(200 if body else 404)
        self.send_header("content-type", "text/html")
        self.end_headers()
        self.wfile.write((body or "not found").encode())
    def log_message(self, *a): pass

def start_mock_server():
    d = tempfile.mkdtemp()
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", f"{d}/k.pem", "-out", f"{d}/c.pem",
                    "-days", "1", "-subj", "/CN=localhost"], check=True, capture_output=True)
    srv = HTTPServer(("127.0.0.1", 0), Handler)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(f"{d}/c.pem", f"{d}/k.pem")
    srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv.server_address[1]

def main():
    failures = []
    def check(cond, msg):
        print(("PASS " if cond else "FAIL ") + msg)
        if not cond: failures.append(msg)

    port = start_mock_server()
    with sync_playwright() as p, tempfile.TemporaryDirectory() as udd:
        ctx = p.chromium.launch_persistent_context(udd, headless=True, channel="chromium", ignore_https_errors=True, args=[
            f"--disable-extensions-except={ROOT}", f"--load-extension={ROOT}",
            f"--host-resolver-rules=MAP job-boards.greenhouse.io 127.0.0.1:{port}, MAP jobs.lever.co 127.0.0.1:{port}",
            "--ignore-certificate-errors", "--no-proxy-server"], env={k: v for k, v in os.environ.items() if "proxy" not in k.lower()})
        ctx.route("https://api.anthropic.com/**", mock_anthropic)

        sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker")
        ext_id = sw.url.split("/")[2]
        sw.evaluate("([s, p]) => chrome.storage.local.set({settings: s, profile: p})", [SETTINGS, PROFILE])
        for pg in ctx.pages:
            if pg.url.startswith("chrome-extension://"): pg.close()

        # ---------- Greenhouse: manual fill via the side panel message ----------
        page = ctx.new_page()
        page.goto("https://job-boards.greenhouse.io/acme/jobs/1")
        page.wait_for_timeout(1200)
        res = sw.evaluate("""async () => {
            const [tab] = await chrome.tabs.query({url: "https://job-boards.greenhouse.io/*"});
            return await chrome.tabs.sendMessage(tab.id, {type: "oa:fill"});
        }""")
        print("fill result:", json.dumps(res)[:400])
        check(res and res.get("ok"), "greenhouse fill returned ok")
        v = lambda sel: page.eval_on_selector(sel, "e => e.value")
        check(v("#first_name") == "Aydan", "first name")
        check(v("#last_name") == "Gonzalez", "last name")
        check(v("#email") == "aydan@example.com", "email")
        check(v("#li") == "https://linkedin.com/in/aydan", "linkedin")
        check(page.eval_on_selector("#sponsor", "e => e.options[e.selectedIndex].text") == "No", "sponsorship select = No")
        check(page.eval_on_selector("input[name=auth][value='1']", "e => e.checked"), "authorized radio = Yes")
        check(page.eval_on_selector("#gender", "e => e.options[e.selectedIndex].text") == "Decline To Self Identify", "EEO decline matched")
        check(page.eval_on_selector("#resume", "e => e.files.length === 1 && e.files[0].name.endsWith('.pdf')"), "resume PDF attached")
        check("Acme" in v("#why"), "AI answered essay question")
        check(page.eval_on_selector("#years", "e => e.options[e.selectedIndex].text") == "2030", "AI picked graduation year option")
        check(not page.eval_on_selector("#consent", "e => e.checked"), "consent checkbox left for user")
        check(page.eval_on_selector("#consent", "e => !!e.closest('.oa-missing')"), "consent highlighted as missing")
        check(page.url.endswith("/jobs/1"), "did NOT auto-submit")
        check(any("Tailor" in c for c in llm_calls), "resume was tailored")
        page.screenshot(path="/tmp/oa-greenhouse.png", full_page=True)

        # user reviews + submits
        page.check("#consent")
        page.click("#submit_app")
        page.wait_for_timeout(2500)
        tracker = sw.evaluate("async () => (await chrome.storage.local.get('tracker')).tracker")
        gh = [t for t in tracker if "greenhouse" in t["url"]]
        check(gh and gh[0]["status"] == "Applied", "tracker marked Greenhouse job Applied")
        check(gh and gh[0].get("title") == "Machine Learning Intern", "tracker kept job title")
        page.close()

        # ---------- Lever: queue / auto-apply run ----------
        q = sw.evaluate("""async () => {
            const q = {items: [{url: "https://jobs.lever.co/acme/abc-123", status: "pending"}], running: false, currentIndex: -1, tabId: null};
            await chrome.storage.local.set({queue: q});
            return true;
        }""")
        # Start the queue through the real message handler, from an extension page.
        ext = ctx.new_page()
        ext.goto(f"chrome-extension://{ext_id}/src/sidepanel/sidepanel.html")
        ext.evaluate("() => chrome.runtime.sendMessage({type: 'queueStart'})")
        lever = None
        for _ in range(120):
            for pg in ctx.pages:
                if "jobs.lever.co" in pg.url and "/apply" in pg.url: lever = pg
            if lever: break
            ext.wait_for_timeout(250)
        check(lever is not None, "queue opened Lever and navigated to /apply")
        if lever:
            lever.wait_for_function("() => document.querySelector('input[name=email]').value !== ''", timeout=15000)
            lever.wait_for_timeout(500)
            lv = lambda sel: lever.eval_on_selector(sel, "e => e.value")
            check(lv("input[name=name]") == "Aydan Gonzalez", "lever full name")
            check(lv("input[name=org]") == "IPick.AI", "lever current company")
            check(lv("input[name='urls[GitHub]']") == "https://github.com/AydanEddieGonzalez", "lever github")
            check(lever.eval_on_selector("input[name=resume]", "e => e.files.length") == 1, "lever resume attached")
            qstate = sw.evaluate("async () => (await chrome.storage.local.get('queue')).queue")
            check(qstate["items"][0]["status"] == "review", "queue item waiting for review (no auto-submit)")
            check("/apply" in lever.url, "lever not auto-submitted")
            lever.screenshot(path="/tmp/oa-lever.png", full_page=True)
            lever.click("#btn-submit")
            lever.wait_for_timeout(3000)
            qstate = sw.evaluate("async () => (await chrome.storage.local.get('queue')).queue")
            check(qstate["items"][0]["status"] == "applied", "queue item marked applied after user submit")
            check(qstate["running"] is False, "queue finished")

        # ---------- Pages render ----------
        opt = ctx.new_page()
        errors = []
        opt.on("pageerror", lambda e: errors.append(str(e)))
        opt.goto(f"chrome-extension://{ext_id}/src/options/options.html")
        opt.wait_for_timeout(600)
        check(opt.eval_on_selector("[name=firstName]", "e => e.value") == "Aydan", "options page loads profile")
        opt.click("nav button[data-tab=resume]")
        opt.screenshot(path="/tmp/oa-options.png", full_page=True)
        ext.reload(); ext.wait_for_timeout(600)
        ext.click("nav button[data-tab=tracker]"); ext.wait_for_timeout(400)
        check("2 applied" in ext.inner_text("#tracker-count"), "side panel tracker shows 2 applied")
        ext.set_viewport_size({"width": 380, "height": 700})
        ext.screenshot(path="/tmp/oa-sidepanel.png")
        check(not errors, "no page errors on options page: " + "; ".join(errors))
        ctx.close()

    print(f"\n{'ALL PASSED' if not failures else str(len(failures)) + ' FAILED'}")
    sys.exit(1 if failures else 0)

if __name__ == "__main__":
    main()
