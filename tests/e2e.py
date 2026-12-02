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
llm_models = []

PARSED_RESUME = {
    "firstName": "Aydan", "lastName": "Gonzalez", "email": "aydan@example.com",
    "education": [{"school": "UC Berkeley", "degree": "Bachelor of Arts", "major": "Data Science", "start": "Aug 2026", "end": "May 2030", "gpa": "", "bullets": []}],
    "experience": [{"title": "ML Intern", "company": "IPick.AI", "location": "Remote", "start": "Sep 2026", "end": "Present", "bullets": ["Built an LLM portfolio tool in Python"]}],
    "projects": [{"name": "Ranker", "tech": "PyTorch", "start": "", "end": "", "bullets": ["Trained a ranking model"]}],
    "skills": [{"label": "Languages", "items": ["Python", "Java"]}],
    "other": [],
}

def mock_anthropic(route):
    body = json.loads(route.request.post_data or "{}")
    content = body["messages"][0]["content"]
    has_pdf = isinstance(content, list) and any(c.get("type") == "document" for c in content)
    prompt = content if isinstance(content, str) else next(c["text"] for c in content if c.get("type") == "text")
    llm_calls.append(prompt[:60])
    llm_models.append((prompt[:40], body.get("model")))
    if "Read the attached resume PDF" in prompt:
        text = json.dumps(PARSED_RESUME) if has_pdf else "{}"
    elif "Tailor this candidate" in prompt:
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
    elif "Score how well this candidate fits" in prompt:
        text = json.dumps({"score": 82, "verdict": "apply", "strengths": ["Python and PyTorch match"], "gaps": ["No Docker"]})
    else:
        text = "ok"
    route.fulfill(status=200, content_type="application/json",
                  headers={"access-control-allow-origin": "*"},
                  body=json.dumps({"content": [{"type": "text", "text": text}]}))

def html(route, body):
    route.fulfill(status=200, content_type="text/html", body=body)

MONTH_OPTS = "<option value=''>Select...</option>" + "".join(
    f"<option value='{i}'>{m}</option>" for i, m in enumerate(
        ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"], 1))
GH_SECTIONS_PAGE = f"""<!doctype html><html><head><title>Sections</title></head><body>
<h1 class="app-title">Data Engineer Intern</h1>
<form id="application-form">
  <label for="first_name">First Name *</label><input id="first_name" required>
  <label for="email">Email *</label><input id="email" required>
  <label for="resume">Resume/CV</label><input type="file" id="resume">
  <div class="employment--container">
    <h3>Employment</h3>
    <div class="entries">
      <div class="entry">
        <label for="company-name-0">Company name</label><input id="company-name-0">
        <label for="title-0">Title</label><input id="title-0">
        <label for="start-date-month-0">Start date month</label><select id="start-date-month-0">{MONTH_OPTS}</select>
        <label for="start-date-year-0">Start date year</label><input id="start-date-year-0">
        <label for="end-date-month-0">End date month</label><select id="end-date-month-0">{MONTH_OPTS}</select>
        <label for="end-date-year-0">End date year</label><input id="end-date-year-0">
        <label><input type="checkbox" id="current-role-0_1"> Current role</label>
      </div>
    </div>
    <button type="button" class="add">Add another</button>
  </div>
  <div class="education--container">
    <h3>Education</h3>
    <div class="entries">
      <div class="entry">
        <label for="school--0">School</label><input id="school--0">
        <label for="degree--0">Degree</label><select id="degree--0"><option value=''>Select...</option>
          <option>Associate's Degree</option><option>Bachelor's Degree</option><option>Master's Degree</option></select>
        <label for="discipline--0">Discipline</label><input id="discipline--0">
        <label for="end-year--0">End date year</label><input id="end-year--0">
      </div>
    </div>
    <button type="button" class="add">Add another</button>
  </div>
  <button id="submit_app" type="button">Submit Application</button>
</form>
<script>
document.querySelectorAll(".add").forEach((btn) => btn.addEventListener("click", () => {{
  const list = btn.parentElement.querySelector(".entries");
  const n = list.children.length;
  setTimeout(() => {{
    const clone = list.children[0].cloneNode(true);
    clone.querySelectorAll("[id]").forEach((el) => {{ el.id = el.id.replace(/-0(?=$|_)/, "-" + n); el.removeAttribute("data-oa-id"); el.removeAttribute("data-oa-section-done"); }});
    clone.querySelectorAll("[for]").forEach((el) => el.setAttribute("for", el.getAttribute("for").replace(/-0$/, "-" + n)));
    clone.removeAttribute("data-oa-section");
    clone.querySelectorAll("input:not([type=checkbox]), select").forEach((el) => (el.value = ""));
    clone.querySelectorAll("input[type=checkbox]").forEach((el) => (el.checked = false));
    clone.querySelectorAll(".oa-filled").forEach((el) => el.classList.remove("oa-filled"));
    list.appendChild(clone);
  }}, 150);
}}));
</script></body></html>"""

NOW = int(time.time())
LISTINGS = [
    {"id": "gx-7", "company_name": "Globex", "title": "Machine Learning Intern", "active": True, "is_visible": True,
     "date_posted": NOW - 3600, "url": "https://job-boards.greenhouse.io/globex/jobs/7", "locations": ["San Francisco, CA"],
     "category": "AI/ML/Data", "sponsorship": "Other", "terms": ["Summer 2027"], "degrees": ["Bachelor's"]},
    {"id": "in-9", "company_name": "Initech", "title": "Software Engineer Intern", "active": True, "is_visible": True,
     "date_posted": NOW - 86400, "url": "https://initech.example.com/jobs/9", "locations": ["Austin, TX"],
     "category": "Software", "sponsorship": "Other", "terms": [], "degrees": []},
    {"id": "old-1", "company_name": "Old Co", "title": "Closed Intern", "active": False, "is_visible": True,
     "date_posted": NOW - 3600, "url": "https://old.example.com/1", "locations": [], "category": "Software"},
]
GLOBEX_JOB = {"id": 7, "title": "Machine Learning Intern",
              "content": "&lt;h3&gt;What you will do&lt;/h3&gt;&lt;ul&gt;&lt;li&gt;Train ranking models&lt;/li&gt;&lt;/ul&gt;"
                         "&lt;h3&gt;Requirements&lt;/h3&gt;&lt;ul&gt;&lt;li&gt;Experience with Python and PyTorch&lt;/li&gt;"
                         "&lt;li&gt;Familiarity with SQL and Docker&lt;/li&gt;&lt;li&gt;Pursuing a Bachelor degree&lt;/li&gt;&lt;/ul&gt;"
                         "&lt;script&gt;alert(1)&lt;/script&gt;",
              "pay_input_ranges": [{"min_cents": 4000, "max_cents": 5000, "currency_type": "USD"}]}
JSON_PAGES = {
    "/SimplifyJobs/Summer2027-Internships/dev/.github/scripts/listings.json": LISTINGS,
    "/SimplifyJobs/New-Grad-Positions/dev/.github/scripts/listings.json": [],
    "/v1/boards/globex/jobs/7": GLOBEX_JOB,
}

PAGES = {
    "/acme/jobs/2": GH_SECTIONS_PAGE,
    "/acme/jobs/1": GH_PAGE,
    "/acme/jobs/1/submit": GH_CONFIRM,
    "/acme/abc-123": LEVER_JOB,
    "/acme/abc-123/apply": LEVER_APPLY,
    "/acme/abc-123/thanks": LEVER_THANKS,
}

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split("?")[0]
        if path in JSON_PAGES:
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(JSON_PAGES[path]).encode())
            return
        body = PAGES.get(path)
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
            f"--host-resolver-rules=MAP job-boards.greenhouse.io 127.0.0.1:{port}, MAP jobs.lever.co 127.0.0.1:{port}, "
            f"MAP raw.githubusercontent.com 127.0.0.1:{port}, MAP boards-api.greenhouse.io 127.0.0.1:{port}",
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

        # ---------- Dashboard ----------
        app = ctx.new_page()
        errors = []
        app.on("pageerror", lambda e: errors.append(str(e)))
        app.set_viewport_size({"width": 1440, "height": 1000})
        base = f"chrome-extension://{ext_id}/src/app/app.html"
        def shot(name):
            app.wait_for_timeout(500)
            app.screenshot(path=f"/tmp/oa-app-{name}.png")

        app.goto(base + "#home"); app.wait_for_selector(".home-band")
        check("Welcome, Aydan" in app.inner_text(".home-band h1"), "home welcomes user")
        check(app.locator(".step").count() == 6, "get-started checklist has 6 steps")
        shot("home")

        app.goto(base + "#jobs"); app.wait_for_selector(".job-row", timeout=15000)
        titles = app.locator(".jr-title").all_inner_texts()
        check("Machine Learning Intern" in titles and "Closed Intern" not in titles, "jobs list loads community feed, skips inactive")
        app.locator(".job-row", has_text="Machine Learning Intern").click()
        app.wait_for_selector(".kw-box", timeout=15000)
        summary = app.inner_text(".about-body")
        check("Experience with Python and PyTorch" in summary, "job summary pulls requirements from Greenhouse API")
        check("alert(1)" not in app.inner_html(".detail"), "posting HTML is sanitized")
        check("$40 - $50" in app.inner_text(".chips-row"), "salary chip from pay ranges")
        kw = app.inner_text(".kw-box")
        check("out of" in kw and "keywords found" in kw, "keyword match shown")
        check(app.locator(".chip-sk.have", has_text="Python").count() >= 1, "resume skills highlighted")
        # Fit score runs on its own: instant local estimate, then the AI score replaces it.
        check(app.locator("text=Get AI fit score").count() == 0, "no fit score button")
        app.wait_for_selector(".fit-box .ring", timeout=5000)
        app.wait_for_function("() => document.querySelector('.fit-box')?.innerText.includes('AI fit score')", timeout=15000)
        check(app.inner_text(".fit-box .ring") == "82", "AI fit score shown automatically")
        fit_models = [m for p, m in llm_models if p.startswith("Score how well")]
        check(len(fit_models) == 1 and "haiku" in (fit_models[0] or ""), f"fit score used the quick model once ({fit_models})")
        shot("jobs")

        check(app.locator(".chip-sk", has_text="PyTorch").count() >= 1 and app.locator(".chip-sk", has_text="Docker").count() >= 1, "keywords found across list items")

        app.goto(base + "#matches"); app.wait_for_selector(".jd-title", timeout=15000)
        check(app.inner_text(".jd-title") in ("Machine Learning Intern", "Software Engineer Intern"), "matches shows a job")
        shot("matches")
        app.emulate_media(color_scheme="dark"); shot("matches-dark"); app.emulate_media(color_scheme="light")

        # Upload a resume PDF; the (mocked) AI reads it into the profile.
        app.goto(base + "#documents"); app.wait_for_selector(".doc-card.new")
        pdf_path = os.path.join(udd, "Aydan_Resume.pdf")
        with open(pdf_path, "wb") as f:
            f.write(b"%PDF-1.4\n% test\n%%EOF\n")
        with app.expect_file_chooser() as fc:
            app.click(".doc-card.new")
        fc.value.set_files(pdf_path)
        app.wait_for_function("() => document.querySelector('#toast')?.textContent.includes('Profile filled')", timeout=15000)
        prof = sw.evaluate("async () => (await chrome.storage.local.get('profile')).profile")
        check(prof["experience"][0]["company"] == "IPick.AI" and prof["school"] == "UC Berkeley", "resume PDF parsed into profile sections")
        check("## Experience" in prof["resumeText"] and "Built an LLM portfolio tool" in prof["resumeText"], "resume text generated from sections")
        docs = sw.evaluate("async () => (await chrome.storage.local.get('documents')).documents")
        check(len(docs) == 1 and docs[0]["isDefault"], "uploaded resume is the default document")
        check(bool(prof.get("resumePdf")) and prof["resumePdf"]["name"] == "Aydan_Resume", "default resume mirrored for autofill uploads")
        app.goto(base + "#documents"); app.wait_for_selector(".doc-grid")
        check(app.locator(".doc-card").count() >= 3, "documents shows upload + tailored resume")
        shot("documents")

        app.goto(base + "#profile"); app.wait_for_selector(".profile-name")
        check("Aydan Gonzalez" in app.inner_text(".profile-name"), "profile page shows name")
        check("IPick.AI" in app.inner_text(".entries"), "work experience listed")
        shot("profile")
        app.goto(base + "#profile/personal"); app.wait_for_selector("[name=needsSponsorship]")
        check(app.eval_on_selector("[name=needsSponsorship]", "e => e.value") == "No", "personal info loads eligibility")
        app.goto(base + "#profile/settings"); app.wait_for_selector("#key-anthropic")
        check(app.eval_on_selector("#key-anthropic", "e => e.value") == "sk-ant-test", "settings loads API key")

        app.goto(base + "#tracker"); app.wait_for_selector(".table")
        check(app.locator(".table tbody tr").count() >= 2, "tracker lists applications")
        shot("tracker")
        app.goto(base + "#autopilot"); app.wait_for_selector(".ap-grid")
        shot("autopilot")

        # ---------- Repeatable sections: every experience and school gets its own entry ----------
        sw.evaluate("""async () => {
            const { profile } = await chrome.storage.local.get('profile');
            profile.experience = [
              { title: 'ML Intern', company: 'IPick.AI', start: 'Sep 2026', end: 'Present', bullets: [] },
              { title: 'Tutor', company: 'Berkeley Tutoring', start: 'Jan 2025', end: 'May 2026', bullets: [] },
            ];
            profile.education = [
              { school: 'UC Berkeley', degree: 'Bachelor of Arts', major: 'Data Science', start: 'Aug 2026', end: 'May 2030' },
              { school: 'De Anza College', degree: 'Associate of Science', major: 'Math', start: '2024', end: '2026' },
            ];
            await chrome.storage.local.set({ profile });
        }""")
        sec = ctx.new_page()
        sec.goto("https://job-boards.greenhouse.io/acme/jobs/2")
        sec.wait_for_timeout(1200)
        res = sw.evaluate("""async () => {
            const [tab] = await chrome.tabs.query({url: "https://job-boards.greenhouse.io/acme/jobs/2"});
            return await chrome.tabs.sendMessage(tab.id, {type: "oa:fill"});
        }""")
        check(res and res.get("ok"), "sections form fill returned ok")
        sv = lambda sel: sec.eval_on_selector(sel, "e => e.value")
        stext = lambda sel: sec.eval_on_selector(sel, "e => e.options[e.selectedIndex].text")
        check(sec.locator(".employment--container .entry").count() == 2, "added a second employment entry")
        check(sv("#company-name-0") == "IPick.AI" and sv("#title-0") == "ML Intern", "experience 1 filled")
        check(sv("#company-name-1") == "Berkeley Tutoring" and sv("#title-1") == "Tutor", "experience 2 filled")
        check(stext("#start-date-month-0") == "September" and sv("#start-date-year-0") == "2026", "experience 1 start date")
        check(sec.eval_on_selector("#current-role-0_1", "e => e.checked") and sv("#end-date-year-0") == "", "current role checked, no end date")
        check(stext("#end-date-month-1") == "May" and sv("#end-date-year-1") == "2026", "experience 2 end date")
        check(sec.locator(".education--container .entry").count() == 2, "added a second education entry")
        check(sv("#school--0") == "UC Berkeley" and sv("#school--1") == "De Anza College", "each school in its own entry")
        check(stext("#degree--0") == "Bachelor's Degree" and stext("#degree--1") == "Associate's Degree", "degrees matched to dropdown options")
        check(sv("#discipline--1") == "Math" and sv("#end-year--0") == "2030", "majors and grad years")
        banner = sec.inner_text("#oa-banner")
        check("Work experience: 2 of 2 added" in banner and "Education: 2 of 2 added" in banner, "review banner reports sections")
        sec.screenshot(path="/tmp/oa-sections.png", full_page=True)

        ext.reload(); ext.wait_for_timeout(600)
        ext.click("nav button[data-tab=tracker]"); ext.wait_for_timeout(400)
        check("2 applied" in ext.inner_text("#tracker-count"), "side panel tracker shows 2 applied")
        ext.set_viewport_size({"width": 380, "height": 700})
        ext.screenshot(path="/tmp/oa-sidepanel.png")
        check(not errors, "no page errors on dashboard: " + "; ".join(errors))
        ctx.close()

    print(f"\n{'ALL PASSED' if not failures else str(len(failures)) + ' FAILED'}")
    sys.exit(1 if failures else 0)

if __name__ == "__main__":
    main()
