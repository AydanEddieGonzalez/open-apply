"""Makes the Chrome Web Store screenshots (1280x800) and the small promo tile (440x280) in
store/assets/. Loads the extension in Chromium against the e2e mock server, with a made-up person
(Jordan Rivera) and made-up companies, so no real names or data end up in the listing.

Run: python store/make_assets.py   (needs what tests/e2e.py needs: playwright + chromium, openssl)
"""
import base64, json, os, sys, tempfile, time
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "store", "assets")
sys.path.insert(0, os.path.join(ROOT, "tests"))
import e2e  # the mock server and its page tables; e2e.main() only runs as a script

DEMO_URL = "https://job-boards.greenhouse.io/northwind/jobs/1"
DAY = 86400
NOW = int(time.time())

PROFILE = {
    "firstName": "Jordan", "lastName": "Rivera", "email": "jordan.rivera@example.com", "phone": "555-555-0142",
    "linkedin": "https://linkedin.com/in/jordan-rivera-example", "github": "https://github.com/jordan-rivera-example",
    "school": "Lakeside University", "major": "Computer Science", "gradYear": "2028",
    "workAuthorized": "Yes", "needsSponsorship": "No", "gender": "Decline to self-identify",
    "currentTitle": "Software Engineering Intern", "currentCompany": "Contoso",
    "education": [{"school": "Lakeside University", "degree": "Bachelor of Science", "major": "Computer Science", "start": "Aug 2024", "end": "May 2028", "gpa": "", "bullets": []}],
    "experience": [{"title": "Software Engineering Intern", "company": "Contoso", "location": "Remote", "start": "Jun 2026", "end": "Aug 2026",
                    "bullets": ["Built an inventory dashboard in TypeScript and Python", "Cut report load time by 40% with SQL indexes"]}],
    "projects": [{"name": "Shelfie", "tech": "Python, Flask", "start": "", "end": "", "bullets": ["Barcode scanner app for a campus food pantry"]}],
    "skills": [{"label": "Languages", "items": ["Python", "TypeScript", "SQL", "Java"]}],
    "resumeText": "Jordan Rivera\njordan.rivera@example.com | github.com/jordan-rivera-example\n## Education\n### Lakeside University | B.S. Computer Science | 2024 - 2028\n"
                  "## Experience\n### Software Engineering Intern | Contoso | Jun 2026 - Aug 2026\n- Built an inventory dashboard in TypeScript and Python\n"
                  "- Cut report load time by 40% with SQL indexes\n## Skills\nPython, TypeScript, SQL, Java",
    "preferences": {"roles": ["Software Engineer"], "jobTypes": ["Internship"], "locations": ["Seattle, WA", "Remote"]},
}
SETTINGS = {"provider": "anthropic", "keys": {"anthropic": "sk-ant-demo"}, "autoTailor": False, "autoSubmit": False, "showLogos": False}

LISTINGS = [
    {"id": "nw-1", "company_name": "Northwind Labs", "title": "Software Engineer Intern", "url": DEMO_URL, "locations": ["Seattle, WA"], "category": "Software"},
    {"id": "fb-2", "company_name": "Fabrikam", "title": "Backend Engineer Intern", "url": "https://job-boards.greenhouse.io/fabrikam/jobs/2", "locations": ["Remote"], "category": "Software"},
    {"id": "ws-3", "company_name": "Wide World Importers", "title": "Data Engineering Intern", "url": "https://job-boards.greenhouse.io/wideworld/jobs/3", "locations": ["Chicago, IL"], "category": "AI/ML/Data"},
    {"id": "tt-4", "company_name": "Tailspin Toys", "title": "Full Stack Intern", "url": "https://job-boards.greenhouse.io/tailspin/jobs/4", "locations": ["Austin, TX"], "category": "Software"},
]
for i, l in enumerate(LISTINGS):
    l.update({"active": True, "is_visible": True, "date_posted": NOW - (i + 1) * 3600 * 5, "sponsorship": "Other", "terms": ["Summer 2027"], "degrees": ["Bachelor's"]})
NORTHWIND_JOB = {"id": 1, "title": "Software Engineer Intern",
                 "content": "&lt;p&gt;Northwind Labs builds tools that help small shops run their inventory. Interns ship real features with a mentor, from design to launch.&lt;/p&gt;"
                            "&lt;h3&gt;You might be a fit if you have&lt;/h3&gt;&lt;ul&gt;&lt;li&gt;Experience with Python or TypeScript&lt;/li&gt;"
                            "&lt;li&gt;Some exposure to SQL and REST APIs&lt;/li&gt;&lt;li&gt;Curiosity and clear writing&lt;/li&gt;&lt;/ul&gt;",
                 "pay_input_ranges": [{"min_cents": 4200, "max_cents": 5000, "currency_type": "USD"}]}

# Descriptions for the other demo jobs (Matches shows the first one), in the board API's escaped HTML.
def board_job(i, title, about, skills):
    li = "".join(f"&lt;li&gt;{x}&lt;/li&gt;" for x in skills)
    return {"id": i, "title": title, "content": f"&lt;p&gt;{about}&lt;/p&gt;&lt;h3&gt;What you bring&lt;/h3&gt;&lt;ul&gt;{li}&lt;/ul&gt;",
            "pay_input_ranges": [{"min_cents": 4000, "max_cents": 4800, "currency_type": "USD"}]}
BOARD_JOBS = {
    "/v1/boards/fabrikam/jobs/2": board_job(2, "Backend Engineer Intern", "Fabrikam runs the payments platform behind thousands of online stores. Interns build and ship backend services with the API team.",
                                            ["Experience with Python, Go, or Java", "Comfort with SQL and REST APIs", "Pursuing a Bachelor's degree in Computer Science or similar"]),
    "/v1/boards/wideworld/jobs/3": board_job(3, "Data Engineering Intern", "Wide World Importers moves goods across 40 countries. Our data team keeps shipment data clean and fast.",
                                             ["Python and SQL", "Some exposure to Spark or dbt", "Pursuing a Bachelor's degree"]),
    "/v1/boards/tailspin/jobs/4": board_job(4, "Full Stack Intern", "Tailspin Toys makes learning games for kids. Interns build features across our React front end and Node back end.",
                                            ["TypeScript and React", "Node.js", "Pursuing a Bachelor's degree"]),
}

def app(company, title, status, applied_days_ago, path):
    at = (NOW - applied_days_ago * DAY) * 1000
    history = [{"status": "Applied", "at": at}] if status != "Saved" else []
    if status in ("Screen", "Interviewing", "Offer"):
        history.append({"status": "Screen", "at": at + 4 * DAY * 1000})
    if status in ("Interviewing", "Offer"):
        history.append({"status": "Interviewing", "at": at + 9 * DAY * 1000})
    if status == "Offer":
        history.append({"status": "Offer", "at": at + 15 * DAY * 1000})
    if status == "Rejected":
        history.append({"status": "Rejected", "at": at + 6 * DAY * 1000})
    return {"url": f"https://job-boards.greenhouse.io/{path}", "company": company, "title": title, "status": status,
            "appliedAt": at if status != "Saved" else None, "filledAt": at, "createdAt": at, "updatedAt": history[-1]["at"] if history else at, "history": history}

TRACKER = [
    app("Fabrikam", "Backend Engineer Intern", "Interviewing", 20, "fabrikam/jobs/12"),
    app("Contoso", "Software Engineer Intern", "Offer", 30, "contoso/jobs/5"),
    app("Tailspin Toys", "Full Stack Intern", "Screen", 9, "tailspin/jobs/8"),
    app("Wide World Importers", "Data Engineering Intern", "Applied", 3, "wideworld/jobs/31"),
    app("Proseware", "Platform Engineer Intern", "Applied", 2, "proseware/jobs/2"),
    app("Litware", "Mobile Engineer Intern", "Rejected", 25, "litware/jobs/4"),
    app("Adventure Works", "Software Engineer Intern", "Applied", 1, "adventureworks/jobs/9"),
    app("Northwind Labs", "Software Engineer Intern", "Saved", 0, "northwind/jobs/1"),
]
ACTIVITY = {time.strftime("%Y-%m-%d", time.localtime(NOW - d * DAY)): [f"v{d}-{i}" for i in range(5)] for d in range(1, 5)}
# The walkthrough is over; the side panel's one-time tips are dismissed so they don't cover the shots.
# The streak reminder is dismissed too, so the images don't depend on the time of day they're made.
GUIDE = {"tour": "done", "used": {"tailor": True},
         "dismissed": {k: 1 for k in ("panel-fill", "panel-colors", "panel-tailor", "panel-queue", "streak:" + time.strftime("%Y-%m-%d", time.localtime(NOW)))}}
DOCUMENTS = [{"id": "doc-demo", "kind": "resume", "name": "Jordan_Rivera_Resume", "base64": base64.b64encode(b"%PDF-1.4\n%%EOF\n").decode(),
              "createdAt": NOW * 1000, "isDefault": True, "text": PROFILE["resumeText"]}]

def mock_ai(route):
    """Made-up AI answers for the demo (no real names)."""
    body = json.loads(route.request.post_data or "{}")
    content = body["messages"][0]["content"]
    prompt = content if isinstance(content, str) else next(c["text"] for c in content if c.get("type") == "text")
    if "Answer these application questions" in prompt:
        start = prompt.index("<application_questions>") + len("<application_questions>")
        qs = json.loads(prompt[start:prompt.index("</application_questions>")].strip())
        answers = []
        for q in qs:
            if "graduate" in q["question"]:
                answers.append({"id": q["id"], "value": "2028"})
            elif "Why" in q["question"]:
                answers.append({"id": q["id"], "value": "I built inventory tools at Contoso and a pantry scanner app, and I'd love to keep building for small shops at Northwind Labs."})
            else:
                answers.append({"id": q["id"], "value": ""})
        text = json.dumps({"answers": answers})
    elif "Score how well this candidate fits" in prompt:
        text = json.dumps({"score": 86, "verdict": "apply", "strengths": ["Python, TypeScript, and SQL all match", "Inventory tools experience"], "gaps": ["No REST API project listed"]})
    else:
        text = "ok"
    route.fulfill(status=200, content_type="application/json", headers={"access-control-allow-origin": "*"},
                  body=json.dumps({"content": [{"type": "text", "text": text}]}))

def b64png(page, **kw):
    return base64.b64encode(page.screenshot(**kw)).decode()

def compose(browser, path, left_b64, right_b64, left_w=880):
    """The job page and the side panel side by side, like Chrome with the panel open."""
    pg = browser.new_page()
    pg.set_viewport_size({"width": 1280, "height": 800})
    pg.set_content(f"""<body style="margin:0;display:flex;background:#dfe1e5">
      <img src="data:image/png;base64,{left_b64}" style="width:{left_w}px;height:800px;display:block">
      <div style="width:1px;background:#c4c7cc"></div>
      <img src="data:image/png;base64,{right_b64}" style="width:{1279 - left_w}px;height:800px;display:block"></body>""")
    pg.screenshot(path=path)
    pg.close()

def main():
    os.makedirs(OUT, exist_ok=True)
    e2e.PAGES["/northwind/jobs/1"] = open(os.path.join(ROOT, "store", "demo-greenhouse.html"), encoding="utf-8").read()
    e2e.JSON_PAGES["/SimplifyJobs/Summer2027-Internships/dev/.github/scripts/listings.json"] = LISTINGS
    e2e.JSON_PAGES["/SimplifyJobs/New-Grad-Positions/dev/.github/scripts/listings.json"] = []
    e2e.JSON_PAGES["/v1/boards/northwind/jobs/1"] = NORTHWIND_JOB
    e2e.JSON_PAGES.update(BOARD_JOBS)
    port = e2e.start_mock_server()
    with sync_playwright() as p, tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as udd:
        ctx = p.chromium.launch_persistent_context(udd, headless=True, channel="chromium", ignore_https_errors=True, args=[
            f"--disable-extensions-except={ROOT}", f"--load-extension={ROOT}",
            f"--host-resolver-rules=MAP job-boards.greenhouse.io 127.0.0.1:{port}, MAP raw.githubusercontent.com 127.0.0.1:{port}, "
            f"MAP boards-api.greenhouse.io 127.0.0.1:{port}, MAP icons.duckduckgo.com 127.0.0.1:{port}",
            "--ignore-certificate-errors", "--no-proxy-server"], env={k: v for k, v in os.environ.items() if "proxy" not in k.lower()})
        ctx.route("https://api.anthropic.com/**", mock_ai)
        sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker")
        ext_id = sw.url.split("/")[2]
        sw.evaluate("(d) => chrome.storage.local.clear().then(() => chrome.storage.local.set(d))",
                    {"settings": SETTINGS, "profile": PROFILE, "tracker": TRACKER, "activity": ACTIVITY, "guide": GUIDE, "documents": DOCUMENTS})
        stored = sw.evaluate("async () => (await chrome.storage.local.get('profile')).profile")
        assert stored["firstName"] == "Jordan" and "Aydan" not in json.dumps(stored), "the demo must use the made-up profile"
        sw.evaluate("""(u) => chrome.storage.local.set({ ['job:' + u.replace(/^https:\\/\\//, '')]: { job: {
            title: 'Software Engineer Intern', company: 'Northwind Labs', location: 'Seattle, WA (Hybrid)',
            salary: '$42 - $50 / hour', posted: Date.now() - 5 * 3600 * 1000 } } })""", DEMO_URL)
        for pg in ctx.pages:
            if pg.url.startswith("chrome-extension://"): pg.close()
        browser = ctx  # pages for compositing come from the same context

        # 1 + 2: the job form with the side panel, before and after Autofill.
        job = ctx.new_page(); job.set_viewport_size({"width": 880, "height": 800})
        job.goto(DEMO_URL); job.wait_for_timeout(1200)
        panel = ctx.new_page(); panel.set_viewport_size({"width": 400, "height": 800})
        panel.add_init_script("""(() => { if (!location.href.includes('sidepanel')) return;
            const q = chrome.tabs.query.bind(chrome.tabs);
            chrome.tabs.query = (o) => o.active ? q({ url: '%s' }) : q(o); })()""" % DEMO_URL)
        panel.goto(f"chrome-extension://{ext_id}/src/sidepanel/sidepanel.html")
        panel.wait_for_selector("#action-bar:not([hidden])", timeout=15000)
        panel.wait_for_selector("#match .ring:not(.pending)", timeout=15000); panel.wait_for_timeout(800)
        fit_panel = b64png(panel)
        fit_job = b64png(job)
        panel.click("#btn-fill")
        panel.wait_for_selector("#checklist:not([hidden])", timeout=30000); panel.wait_for_timeout(800)
        job.evaluate("() => document.querySelector('#years').scrollIntoView({ block: 'center' })"); job.wait_for_timeout(400)
        compose(browser, os.path.join(OUT, "screenshot-1.png"), b64png(job), b64png(panel))
        compose(browser, os.path.join(OUT, "screenshot-2.png"), fit_job, fit_panel)

        # 3-5: the dashboard. The corner reminder card is hidden; Home lists the reminders itself.
        dash = ctx.new_page(); dash.set_viewport_size({"width": 1280, "height": 800})
        dash.add_init_script("""document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style');
            s.textContent = '.nudge.floating { display: none !important; }'; document.head.append(s); });""")
        base = f"chrome-extension://{ext_id}/src/app/app.html"
        dash.goto(base + "#matches"); dash.wait_for_selector(".jd-title", timeout=20000); dash.wait_for_timeout(2500)
        dash.screenshot(path=os.path.join(OUT, "screenshot-3.png"))
        dash.goto(base + "#tracker"); dash.wait_for_selector(".board", timeout=10000); dash.wait_for_timeout(800)
        dash.screenshot(path=os.path.join(OUT, "screenshot-4.png"))
        dash.goto(base + "#home"); dash.wait_for_selector(".home-stats", timeout=10000); dash.wait_for_timeout(800)
        # Start at "Up next" (just under the floating nav) so it and "Your search" both show.
        dash.evaluate("() => { const h = [...document.querySelectorAll('.home-body h2')].find((x) => x.textContent === 'Up next'); scrollTo(0, h.closest('.card').getBoundingClientRect().top + scrollY - 96); }")
        dash.wait_for_timeout(300)
        dash.screenshot(path=os.path.join(OUT, "screenshot-5.png"))

        # The small promo tile.
        logo = open(os.path.join(ROOT, "src", "icons", "logo.svg"), encoding="utf-8").read().replace("<svg ", '<svg width="112" height="112" ', 1)
        tile = ctx.new_page(); tile.set_viewport_size({"width": 440, "height": 280})
        tile.set_content(f"""<body style="margin:0;width:440px;height:280px;display:flex;align-items:center;gap:22px;padding:0 34px;box-sizing:border-box;
            background:linear-gradient(135deg,#17804F,#0f6a40);font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:#fff">
            <div style="flex:none;border-radius:26px;box-shadow:0 8px 24px rgba(0,0,0,.25);line-height:0;outline:3px solid rgba(255,255,255,.85);outline-offset:-1px">{logo}</div>
            <div><div style="font-size:34px;font-weight:750;letter-spacing:-0.02em">OpenApply</div>
            <div style="font-size:17px;opacity:.92;margin-top:6px;line-height:1.35">Apply faster with<br>your own AI key</div></div></body>""")
        tile.screenshot(path=os.path.join(OUT, "promo-small.png"))
        ctx.close()
    print("wrote store/assets/screenshot-1..5.png and promo-small.png")

if __name__ == "__main__":
    main()
