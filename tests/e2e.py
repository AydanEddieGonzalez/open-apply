"""End-to-end test: loads the unpacked extension in Chromium and runs it against mock
Greenhouse and Lever pages (served via request interception at the real hostnames so the
manifest's content scripts match). The Anthropic API is mocked too.

Run: python3 tests/e2e.py
"""
import json, os, re, shutil, sys, tempfile, time, ssl, subprocess, threading, struct, zlib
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
  <label for="race">Race/Ethnicity</label>
  <select id="race"><option>Please select</option><option>White</option><option>Hispanic or Latino</option><option>Asian</option><option>Decline To Self Identify</option></select>
  <label for="why">Why do you want to work at Acme? *</label><textarea id="why" required></textarea>
  <label for="years">What year will you graduate? *</label>
  <select id="years" required><option>Select...</option><option>2027</option><option>2028</option><option>2029</option><option>2030</option></select>
  <label><input type="checkbox" id="consent" required> I certify that the information provided is true *</label>
  <button type="submit" id="submit_app">Submit Application</button>
</form></body></html>"""

GH_CONFIRM = "<html><body><h1>Thank you for applying!</h1></body></html>"

# New Greenhouse boards (job-boards.greenhouse.io), like the real ones (Dec 2026):
# - react-select dropdowns that open only on a full pointer press (pointerdown -> mousedown), not a lone
#   mousedown, with a hidden aria-hidden "required" stand-in input next to each one until a value is picked;
# - a phone field whose country picker keeps ~245 hidden <li role="option"> on the page.
GH_REACT_SELECT = """<!doctype html><html><head><title>Greenhouse new board</title></head><body>
<h1 class="app-title">Platform Intern</h1>
<form id="application-form">
  <label for="first_name">First Name *</label><input id="first_name" required>
  <div class="iti"><input id="phone" type="tel"><ul class="iti__country-list" style="height:0;overflow:hidden">
    """ + "".join(f'<li class="iti__country" role="option">Country {i}+{i}</li>' for i in range(245)) + """
    <li class="iti__country" role="option">No Country+0</li></ul></div>
  <div class="select" data-q="office"><label id="office-label" for="office">Which office would you prefer? *</label>
    <div class="select-shell"><div class="select__control"><div class="select__value-container"><div class="select__placeholder">Select...</div>
      <input class="select__input" id="office" role="combobox" aria-labelledby="office-label" aria-required="true"></div></div></div>
    <input required tabindex="-1" aria-hidden="true" class="requiredInput"></div>
  <div class="select" data-q="team"><label id="team-label" for="team">Which team interests you most? *</label>
    <div class="select-shell"><div class="select__control"><div class="select__value-container"><div class="select__placeholder">Select...</div>
      <input class="select__input" id="team" role="combobox" aria-labelledby="team-label" aria-required="true"></div></div></div>
    <input required tabindex="-1" aria-hidden="true" class="requiredInput"></div>
  <button type="submit" id="submit_app">Submit Application</button>
</form>
<script>
const OPTIONS = { office: ["New York", "San Francisco HQ", "Remote"], team: ["Infra", "Product", "Research"] };
document.querySelectorAll(".select").forEach((sel) => {
  const input = sel.querySelector("input.select__input"), shell = sel.querySelector(".select-shell"), q = sel.dataset.q;
  let armed = false;
  const close = () => shell.querySelector(".select__menu")?.remove();
  const open = () => {
    if (shell.querySelector(".select__menu")) return;
    const menu = document.createElement("div");
    menu.className = "select__menu";
    menu.innerHTML = '<div role="listbox" id="react-select-' + input.id + '-listbox">' +
      OPTIONS[q].map((o) => '<div class="select__option" role="option">' + o + "</div>").join("") + "</div>";
    menu.querySelectorAll("[role=option]").forEach((o) => o.addEventListener("click", () => {
      sel.querySelector(".select__value-container").innerHTML = '<div class="select__single-value">' + o.textContent + "</div>";
      sel.querySelector(".select__value-container").append(input);
      input.value = "";
      sel.querySelector(".requiredInput")?.remove();
      close();
    }));
    shell.append(menu);
  };
  // Like react-select here: a mousedown alone doesn't open it; it has to follow a pointerdown.
  shell.addEventListener("pointerdown", () => (armed = true));
  shell.addEventListener("mousedown", () => { if (armed) open(); armed = false; });
  input.addEventListener("keydown", (e) => e.key === "Escape" && close());
});
</script></body></html>"""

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
    "gender": "Decline to self-identify", "hispanic": "Yes", "race": "Decline to self-identify", "currentCompany": "IPick.AI",
    "resumeText": "Aydan Gonzalez\naydan@example.com\n## Experience\n### ML Intern | IPick.AI | 2026\n- Built LLM portfolio tool in Python\n## Skills\nPython, PyTorch",
}
SETTINGS = {"provider": "anthropic", "keys": {"anthropic": "sk-ant-test"}, "autoTailor": True, "tailorOnFill": True, "autoSubmit": False}

# The profile is stored as a shared history (`profile`, the base) plus the profiles that pick from it
# (`profiles`; src/lib/profiles.js). SET_VIEW_JS sets fields on the active profile the way writing them
# onto the old single profile did: an entry list replaces that part of the history and is what the
# profile picks; skills, preferences (except companies), and extraContext are the profile's; anything
# else is shared.
SET_VIEW_JS = """async (patch) => {
    const { profile, profiles } = await chrome.storage.local.get(['profile', 'profiles']);
    const p = profiles.list.find((x) => x.id === profiles.active) || profiles.list[0];
    for (const [k, v] of Object.entries(patch)) {
        if (['education', 'experience', 'projects', 'other'].includes(k)) {
            const list = v.map((e, i) => ({ ...e, id: e.id || `e2e-${k}-${i}-${Date.now().toString(36)}` }));
            profile[k] = list;
            p.picks = { ...(p.picks || {}), [k]: list.map((e) => e.id) };
            for (const e of list) if (p.bullets) delete p.bullets[e.id];
        } else if (k === 'skills') { p.skills = v; profile.skills = [...(profile.skills || []), ...v]; }
        else if (k === 'preferences') { const { companies, ...own } = v; p.preferences = { ...(p.preferences || {}), ...own };
            if (companies) profile.preferences = { ...(profile.preferences || {}), companies }; }
        else if (k === 'extraContext') p.notes = v;
        else profile[k] = v;
    }
    await chrome.storage.local.set({ profile, profiles });
}"""
# Both keys, to put back after a test changes the profile.
SNAPSHOT_JS = "() => chrome.storage.local.get(['profile', 'profiles'])"
RESTORE_JS = "(snap) => chrome.storage.local.set(snap)"
# The active profile's view (what every reader gets), asked from an OpenApply page.
VIEW_JS = "async () => (await chrome.runtime.sendMessage({ type: 'getProfile' })).data"

llm_calls = []
llm_models = []
llm_prompts = []  # whole prompts, for checks on what was asked
llm_fulls = []  # each request's text parts joined (the cached candidate block included)
saved_hints = []  # (question, savedAnswer, options) the AI was asked to map to an option
outreach_searches = []  # per people search: whether the request carried a web search tool
outreach_broken_drafts = []  # one per draft request for "Broken Draft" (always fails)

PARSED_RESUME = {
    "firstName": "Aydan", "lastName": "Gonzalez", "email": "aydan@example.com",
    "education": [{"school": "UC Berkeley", "degree": "Bachelor of Arts", "major": "Data Science", "start": "Aug 2026", "end": "May 2030", "gpa": "", "bullets": []}],
    "experience": [{"title": "ML Intern", "company": "IPick.AI", "location": "Remote", "start": "Sep 2026", "end": "Present", "bullets": ["Built an LLM portfolio tool in Python"]}],
    "projects": [{"name": "Ranker", "tech": "PyTorch", "start": "", "end": "", "bullets": ["Trained a ranking model"]}],
    "skills": [{"label": "Languages", "items": ["Python", "Java"]}],
    "other": [],
}
# The CV (a PDF holding "% cv"): the resume plus a past job the resume leaves out. Past, so the flat
# Current employer and school later tests read stay the same.
PARSED_CV = {**PARSED_RESUME, "experience": PARSED_RESUME["experience"] + [
    {"title": "Research Assistant", "company": "Berkeley Lab", "location": "Berkeley", "start": "Jan 2025", "end": "Jun 2025", "bullets": ["Cleaned survey data in R"]}]}

def is_cv_pdf(content):
    import base64
    for c in content if isinstance(content, list) else []:
        if c.get("type") == "document":
            try:
                if b"% cv" in base64.b64decode(c["source"]["data"]): return True
            except Exception:
                pass
    return False

def mock_anthropic(route):
    body = json.loads(route.request.post_data or "{}")
    content = body["messages"][0]["content"]
    has_pdf = isinstance(content, list) and any(c.get("type") == "document" for c in content)
    # The task is the last text part; the candidate block (cached) comes before it.
    texts = [content] if isinstance(content, str) else [c["text"] for c in content if c.get("type") == "text"]
    prompt = texts[-1]
    full = "\n\n".join(texts)
    llm_calls.append(prompt[:60])
    llm_prompts.append(prompt)
    llm_fulls.append(full)
    llm_models.append((prompt[:40], body.get("model")))
    if "Read the attached resume PDF" in prompt:
        text = json.dumps(PARSED_CV if is_cv_pdf(content) else PARSED_RESUME) if has_pdf else "{}"
    elif prompt.startswith("Rewrite the bullets"):
        ids = re.findall(r'"id": ?"([^"]+)"', full)
        text = json.dumps({"entries": [], "notes": [f"kept {len(ids)} entries as they are"]})
        llm_calls[-1] = "Tailor (resume structure kept)"
    elif prompt.startswith("Above is the candidate's full CV"):
        ids = re.findall(r'"id": ?"([^"]+)"', full)
        text = json.dumps({"ranked": [{"id": i, "bullets": []} for i in ids], "skills": ["Python"], "notes": []})
        llm_calls[-1] = "Tailor (from the CV)"
    elif prompt.startswith("Write the body of a cover letter"):
        text = json.dumps({"salutationName": "", "paragraphs": ["I'm applying for the role.", "I built a ranking model in PyTorch.", "Thanks for your time."], "bullets": []})
    elif "Tailor the candidate" in prompt:
        text = "Aydan Gonzalez\naydan@example.com | github.com/AydanEddieGonzalez\n## Experience\n### ML Intern | IPick.AI | 2026\n- Built an LLM portfolio tool in Python and PyTorch\n=== NOTES ===\n- matched Python, PyTorch"
    elif "Answer these application questions" in prompt:
        start = prompt.index("<application_questions>") + len("<application_questions>")
        qs = json.loads(prompt[start:prompt.index("</application_questions>")].strip())
        answers = []
        for q in qs:
            if "graduate" in q["question"]:
                answers.append({"id": q["id"], "value": "2030"})
            elif q.get("savedAnswer"):
                # The candidate's own wording; pick the option that means the same thing.
                answers.append({"id": q["id"], "value": next((o for o in q.get("options") or [] if "San Francisco" in o), "")})
                saved_hints.append((q["question"], q["savedAnswer"], q.get("options")))
            elif "internship terms" in q["question"]:
                answers.append({"id": q["id"], "value": ["Summer 2027"] if "Summer 2027" in (q.get("options") or []) else "Yes"})
            elif "Why" in q["question"]:
                answers.append({"id": q["id"], "value": "I build ML ranking systems and want to do it at Acme."})
            else:
                answers.append({"id": q["id"], "value": ""})
        text = json.dumps({"answers": answers})
    elif "Decide what this email says about the candidate's applications" in prompt:
        urls = re.findall(r"^- url: (\S+)", prompt, re.M)
        text = json.dumps({"jobUrl": next((u for u in urls if "acme-co" in u), None), "stage": "Rejected", "confidence": "high",
                           "reason": "We have decided to move forward with other candidates."})
    elif prompt.startswith("Find up to"):
        outreach_searches.append(bool(body.get("tools")))
        text = json.dumps({"people": [
            {"name": "Priya Shah", "title": "University Recruiter", "kind": "recruiter", "source": "https://acme.example/team", "sourceNote": "Leads campus hiring for engineering."},
            {"name": "Maya Chen", "title": "ML Engineer", "kind": "alum", "source": "https://acme.example/blog/ranking", "sourceNote": "Wrote about Acme's ranking models."},
            {"name": "Made Up", "title": "Manager", "kind": "hiring-manager"},
        ], "emailPattern": "first.last"})
    elif prompt.startswith("Look up Broken Draft"):
        text = json.dumps({"people": [{"name": "Broken Draft", "title": "Recruiter", "kind": "recruiter", "source": "https://acme.example/broken"}]})
    elif prompt.startswith("Look up "):
        text = json.dumps({"people": [{"name": "Dan Ortiz", "title": "Engineering Manager", "kind": "hiring-manager", "source": "https://acme.example/dan", "sourceNote": "Runs the ML platform team."}]})
    elif prompt.startswith("Write a cold email to Broken Draft"):
        outreach_broken_drafts.append(1)
        text = "Sorry, I can't help with that."  # not the JSON asked for: the draft fails
    elif prompt.startswith("Write a cold email") or prompt.startswith("Write a short follow-up"):
        text = json.dumps({"subject": "Fellow Bear interested in Acme's ML Intern role", "body": "Hi there,\n\nI build ML ranking systems in Python and PyTorch.\n\nThanks,\nAydan"})
    elif "Score how well the candidate above fits" in prompt:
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

# Edge cases from the bug hunt: a lone transcript upload, consent wording the old regex missed,
# a "without sponsorship" question, a non-US authorization question, and an essay mentioning "excellence".
GH_EDGE_PAGE = """<!doctype html><html><head><title>Edge</title></head><body>
<h1 class="app-title">Analyst Intern</h1>
<form id="application-form">
  <label for="first_name">First Name *</label><input id="first_name" required>
  <label for="transcript">Unofficial transcript</label><input type="file" id="transcript">
  <label for="nosponsor">Are you able to work in the US without visa sponsorship? *</label>
  <select id="nosponsor" required><option>Select...</option><option>Yes</option><option>No</option></select>
  <fieldset><legend>Are you authorized to work in Canada?</legend>
    <label><input type="radio" name="ca" value="1">Yes</label><label><input type="radio" name="ca" value="0">No</label></fieldset>
  <label for="excel">What does engineering excellence mean to you?</label><textarea id="excel"></textarea>
  <label for="travel">Are you comfortable traveling for work? *</label>
  <select id="travel" required><option>Select...</option><option>Yes</option><option>No</option></select>
  <label for="pw">Create a password *</label><input id="pw" type="password">
  <label for="startup">Do you enjoy working at early-stage startups?</label>
  <select id="startup"><option>Select...</option><option>Yes</option><option>No</option></select>
  <label><input type="checkbox" id="gdpr"> I accept the data processing notice</label>
  <div class="questions-container">
    <div><label for="st">Home state *</label><div class="_singleValue_x">California</div><input id="st" role="combobox" required></div>
    <div><label for="office">Preferred office *</label><input id="office" role="combobox" required></div>
  </div>
  <button id="submit_app" type="button">Submit Application</button>
</form></body></html>"""

# Ashby: yes/no questions are button pairs inside hashed-class divs.
ASHBY_APP = """<!doctype html><html><head><title>Acme Ashby</title></head><body>
<h1 class="_title_x1">Platform Intern</h1>
<!-- Ashby's own "Autofill from resume" box sits above the form and also has application-form classes. -->
<div class="_autofillPane_1 ashby-application-form-autofill-pane"><h3>Autofill from resume</h3><input type="file" id="autofill-resume"></div>
<div class="_application-form_a1 ashby-application-form-container"><form>
  <fieldset class="_fieldEntry_k2 ashby-application-form-input-checkbox-group"><label class="_label_z9">Which internship terms are you available for? *</label>
    <div><span><input type="checkbox" id="t0" name="Spring 2027"></span><label for="t0">Spring 2027</label></div>
    <div><span><input type="checkbox" id="t1" name="Summer 2027"></span><label for="t1">Summer 2027</label></div>
    <div><span><input type="checkbox" id="t2" name="Fall 2027"></span><label for="t2">Fall 2027</label></div></fieldset>
  <div class="_fieldEntry_k2"><label class="_label_z9" for="nm">Name *</label><input id="nm" name="_systemfield_name" required></div>
  <div class="_fieldEntry_k2"><label class="_label_z9">Will you now or in the future require visa sponsorship? *</label>
    <div class="_yesno_abc12"><button type="button">Yes</button><button type="button">No</button></div></div>
  <div class="_fieldEntry_k2"><label class="_label_z9">Have you worked at Acme before? *</label>
    <div class="_yesno_abc12"><button type="button">Yes</button><button type="button">No</button></div></div>
  <button type="button" class="ashby-application-form-submit-button">Submit Application</button>
</form></div>
<script>
document.querySelectorAll("[class*=yesno] button").forEach((b) => b.addEventListener("click", () => {
  b.parentElement.querySelectorAll("button").forEach((x) => x.classList.remove("_active_q1"));
  b.classList.add("_active_q1");
}));
</script></body></html>"""

# Workday step whose Next button never advances (like a validation error): the queue must stop, not loop.
WD_STUCK = """<!doctype html><html><head><title>Workday</title></head><body>
<div data-automation-id="applyFlowPage">
  <div data-automation-id="progressBarActiveStep">My Information</div>
  <div data-automation-id="formField-firstName"><label for="fn">First Name *</label><input id="fn" required></div>
  <div data-automation-id="formField-lastName"><label for="ln">Last Name *</label><input id="ln" required></div>
  <div data-automation-id="formField-team"><label>Which team interests you?</label>
    <button aria-haspopup="listbox" id="teambtn" type="button"
      onclick="var l = document.getElementById('lb'); l.style.display = l.style.display === 'none' ? 'block' : 'none'">Select One</button></div>
  <div role="listbox" id="lb" style="display:none"><div role="option">Data</div><div role="option">Infra</div></div>
  <script>document.addEventListener("keydown", (e) => { if (e.key === "Escape") document.getElementById("lb").style.display = "none"; });</script>
  <button data-automation-id="bottom-navigation-next-button" type="button"
    onclick="this.dataset.clicks = +(this.dataset.clicks || 0) + 1">Save and Continue</button>
</div></body></html>"""

# Workday posting where Apply -> Apply Manually changes the route client-side (no page load).
WD_SPA = """<!doctype html><html><head><title>Workday</title></head><body>
<h2 data-automation-id="jobPostingHeader">Data Intern</h2>
<div data-automation-id="jobPostingDescription">Work with Python and SQL on data pipelines.</div>
<a data-automation-id="adventureButton" href="#" onclick="event.preventDefault();
  document.body.insertAdjacentHTML('beforeend', '<button data-automation-id=applyManually>Apply Manually</button>');
  document.querySelector('[data-automation-id=applyManually]').onclick = () => {
    history.pushState({}, '', location.pathname + '/apply/applyManually');
    document.body.innerHTML = '<div data-automation-id=applyFlowPage><div data-automation-id=reviewJobApplicationPage></div>'
      + '<div data-automation-id=formField-firstName><label for=fn>First Name *</label><input id=fn required></div>'
      + '<div data-automation-id=formField-lastName><label for=ln>Last Name *</label><input id=ln required></div></div>';
  };">Apply</a>
</body></html>"""

# Workday's sign-in panel, which switches to Create Account. Submitting records what was typed in
# data attributes, then shows the first application step. TERMS: whether Create Account has a terms box.
def _wd_account(terms, delay=0):
    box = ('<div><input type="checkbox" data-automation-id="createAccountCheckbox" id="agree">'
           '<label for="agree">I agree to the terms and the privacy notice</label></div>') if terms else ""
    return ("""<!doctype html><html><head><title>Workday</title></head><body><div id="root"></div>
<script>
const root = document.getElementById("root");
const btn = (id, text) => '<div style="position:relative"><button data-automation-id="' + id + '" type="button">' + text
  + '</button><div data-automation-id="click_filter" data-for="' + id + '" style="position:absolute;inset:0"></div></div>';
const form = () => { root.innerHTML = '<div data-automation-id="applyFlowPage"><div data-automation-id="progressBarActiveStep">My Information</div>'
  + '<div data-automation-id="formField-firstName"><label for="fn">First Name *</label><input id="fn" required></div></div>'; };
const val = (id) => document.querySelector('[data-automation-id="' + id + '"]').value;
function signIn() {
  root.innerHTML = '<div data-automation-id="signInContent"><h2>Sign In</h2>'
    + '<label>Email Address<input data-automation-id="email" type="email"></label>'
    + '<label>Password<input data-automation-id="password" type="password"></label>'
    + btn("signInSubmitButton", "Sign In") + '<button data-automation-id="createAccountLink" type="button">Create Account</button></div>';
}
function create() {
  root.innerHTML = '<div data-automation-id="createAccountContent"><h2>Create Account</h2>'
    + '<label>Email Address<input data-automation-id="email" type="email"></label>'
    + '<label>Password<input data-automation-id="password" type="password"></label>'
    + '<label>Verify New Password<input data-automation-id="verifyPassword" type="password"></label>"""
        + box.replace("'", "\\'") + """' + btn("createAccountSubmitButton", "Create Account") + '</div>';
}
document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-automation-id]");
  if (!t) return;
  const id = t.dataset.for || t.dataset.automationId;
  if (id === "createAccountLink") return create();
  if (id === "signInSubmitButton") { document.body.dataset.signedIn = val("email") + "|" + val("password"); return form(); }
  if (id === "createAccountSubmitButton") {
    document.body.dataset.created = val("email") + "|" + val("password") + "|" + val("verifyPassword");
    return form();
  }
});
setTimeout(signIn, """ + str(delay) + """);  // real Workday draws the panel after the page loads
</script></body></html>""")

WD_ACCOUNT_TERMS = _wd_account(True)
WD_ACCOUNT_PLAIN = _wd_account(False)
WD_ACCOUNT_LATE = _wd_account(False, delay=3500)

# A company careers page (generic) with its own newsletter form, embedding a Greenhouse form in an iframe.
COMPANY_PAGE = """<!doctype html><html><head><title>Careers at Acme</title></head><body>
<h1>Careers</h1>
<form id="newsletter"><label>Name<input id="nl-name"></label><label>Email<input id="nl-email" type="email"></label>
  <label>Company<input id="nl-co"></label><button type="submit">Subscribe</button></form>
<iframe id="gh" src="https://job-boards.greenhouse.io/acme/jobs/3" style="width:900px;height:900px"></iframe>
</body></html>"""

# Same form, but the site's resume parser already put the user's *second* job in entry 0.
GH_SECTIONS_PREFILLED = GH_SECTIONS_PAGE.replace(
    '<input id="company-name-0">', '<input id="company-name-0" value="Berkeley Tutoring">').replace(
    '<input id="title-0">', '<input id="title-0" value="Tutor">')

# Classic Greenhouse layout: #content wraps both the description and the application form.
GH_CLASSIC = """<!doctype html><html><head><title>Classic</title></head><body>
<div id="content"><h1 class="app-title">Backend Intern</h1>
  <p>You will build APIs in Go and Postgres for our payments team.</p>
  <form id="application_form"><label for="first_name">First Name *</label><input id="first_name" name="job_application[first_name]">
  <label for="resume">Resume</label><input type="file" id="resume"></form></div>
</body></html>"""

# A dropzone uploader that handles both the input's change event and drop (like react-dropzone).
# New Greenhouse boards' upload boxes (Dec 2026): the file input's own label is just "Attach", and
# "Resume/CV *" sits on the group around it. The cover letter box has no group, only a label above it.
GH_UPLOAD_BUTTONS = """<!doctype html><html><head><title>Uploads</title></head><body>
<h1 class="app-title">Accounts Provisioning Intern</h1>
<form id="application-form">
  <label for="first_name">First Name *</label><input id="first_name" required>
  <div class="file-upload" role="group" aria-labelledby="upload-label-resume">
    <div class="label upload-label" id="upload-label-resume">Resume/CV<span>*</span></div>
    <div class="file-upload__wrapper">
      <div class="button-container"><button type="button" class="btn btn--pill">Attach</button>
        <label for="resume" class="visually-hidden">Attach</label><input id="resume" class="visually-hidden" type="file"></div>
      <button type="button" class="btn btn--pill">Dropbox</button><button type="button" class="btn btn--pill">Enter manually</button>
    </div>
  </div>
  <div class="file-upload">
    <div class="label upload-label">Cover Letter</div>
    <div class="file-upload__wrapper">
      <div class="button-container"><button type="button" class="btn btn--pill">Attach</button>
        <label for="cl" class="visually-hidden">Attach</label><input id="cl" class="visually-hidden" type="file"></div>
    </div>
  </div>
</form></body></html>"""

GH_DROPZONE = """<!doctype html><html><head><title>Dropzone</title></head><body>
<h1 class="app-title">Design Intern</h1>
<form id="application-form">
  <label for="first_name">First Name *</label><input id="first_name" required>
  <div class="dropzone" id="dz"><label for="cv">Resume *</label><input type="file" id="cv"><ul id="files"></ul></div>
</form>
<script>
const add = (f) => { const li = document.createElement("li"); li.textContent = f.name; document.getElementById("files").append(li); };
document.getElementById("cv").addEventListener("change", (e) => [...e.target.files].forEach(add));
document.getElementById("dz").addEventListener("drop", (e) => [...e.dataTransfer.files].forEach(add));
</script></body></html>"""

# Workday "My Information" like the real one: text fields save into the form's state only on
# focusout (React onBlur), State and Phone Device Type are listbox buttons, and Save and Continue
# validates that state, not what's shown in the boxes.
def _wd_text(fid, label, required=True):
    star = "*" if required else ""
    return (f'<div data-automation-id="formField-{fid}"><label for="{fid}">{label}{star}</label>'
            f'<input id="{fid}" data-field="{label}"{" aria-required=true" if required else ""}></div>')
def _wd_list(fid, label, options):
    opts = "".join(f'<div role="option">{o}</div>' for o in options)
    return (f'<div data-automation-id="formField-{fid}"><label>{label}*</label>'
            f'<button type="button" aria-haspopup="listbox" aria-controls="{fid}-list" id="{fid}" data-field="{label}" aria-required="true">Select One</button></div>'
            f'<div role="listbox" id="{fid}-list" style="display:none">{opts}</div>')
WD_INFO = ("""<!doctype html><html><head><title>Workday</title></head><body>
<div data-automation-id="applyFlowPage">
<div data-automation-id="progressBarActiveStep" id="step">My Information</div>
<div id="errors"></div>
<!-- Like Workday: an answer picked elsewhere (the phone code) is a pill in a role=listbox, with
     role=option inside. A dropdown must never read it as its own menu. -->
<ul role="listbox" data-automation-id="selectedItemList"><li><div role="option" data-automation-id="selectedItem">United States of America (+1)</div></li></ul>"""
    + _wd_text("firstName", "First Name") + _wd_text("lastName", "Last Name")
    + _wd_text("addressLine1", "Address Line 1") + '<div style="height:1600px"></div>' + _wd_text("addressLine2", "Address Line 2", False)
    + _wd_text("city", "City") + _wd_list("state", "State", ["Arizona", "California", "Colorado"])
    + _wd_text("postalCode", "Postal Code")
    + _wd_list("phoneType", "Phone Device Type", ["Landline", "Mobile"])
    + _wd_text("phoneNumber", "Phone Number") + _wd_text("phoneExtension", "Phone Extension", False)
    + """<button type="button" data-automation-id="pageFooterNextButton" id="next">Save and Continue</button>
</div>
<script>
const model = {};
// Like Workday, only real (trusted) input counts: script-dispatched input events are ignored.
document.querySelectorAll("input").forEach((i) => {
  let typed = false;
  i.addEventListener("input", (e) => { if (e.isTrusted) typed = true; });
  i.addEventListener("focusout", () => { if (typed) model[i.dataset.field] = i.value; });
});
document.querySelectorAll("button[aria-haspopup=listbox]").forEach((b) => {
  const list = document.getElementById(b.id + "-list");
  b.onclick = () => (list.style.display = list.style.display === "none" ? "block" : "none");
  // Like Workday: a script's click on an option does nothing; the option's own (React) handler and a
  // real click pick it.
  list.querySelectorAll("[role=option]").forEach((o) => {
    const choose = () => { b.textContent = o.textContent; model[b.dataset.field] = o.textContent; list.style.display = "none"; };
    o.onclick = (e) => e.isTrusted && choose();
    o.__reactProps$mock = { onClick: choose };
  });
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape") document.querySelectorAll("[role=listbox]:not([data-automation-id=selectedItemList])").forEach((l) => (l.style.display = "none")); });
document.getElementById("next").onclick = () => {
  const req = ["First Name", "Last Name", "Address Line 1", "City", "State", "Postal Code", "Phone Device Type", "Phone Number"];
  const missing = req.filter((k) => !model[k]);
  document.getElementById("errors").textContent = missing.map((k) => "Error - " + k).join("; ");
  if (!missing.length) document.getElementById("step").textContent = "My Experience";
};
</script></body></html>""")

# Workday "My Experience": entries made with Add, and MM / YYYY date parts like Workday's: the
# input's value stays empty, digits show in a "-display" element and aria-valuenow, and every
# keystroke counts (typing the digits twice makes an invalid date, as in the real bug).
def _wd_date(fid, label):
    part = lambda kind, ph: (f'<div data-automation-id="dateSection{kind}"><input data-automation-id="dateSection{kind}-input" role="spinbutton" aria-label="{kind}" aria-required="true">'
                             f'<div data-automation-id="dateSection{kind}-display">{ph}</div></div>')
    return (f'<div data-automation-id="formField-{fid}" class="date"><label>{label}*</label>'
            f'<div data-automation-id="dateInputWrapper">{part("Month", "MM")}/{part("Year", "YYYY")}</div><div class="err"></div></div>')
WD_EXP_ENTRY = ('<div class="wd-entry"><h4>Work Experience</h4>'
    '<div data-automation-id="formField-jobTitle"><label>Job Title*</label><input data-automation-id="jobTitle" aria-required="true"></div>'
    '<div data-automation-id="formField-company"><label>Company*</label><input data-automation-id="company" aria-required="true"></div>'
    '<div data-automation-id="formField-currentlyWorkHere"><label><input type="checkbox" data-automation-id="currentlyWorkHere"> I currently work here</label></div>'
    + _wd_date("startDate", "From") + _wd_date("endDate", "To") + '</div>')
WD_EXP = ("""<!doctype html><html><head><title>Workday</title></head><body>
<div data-automation-id="applyFlowPage">
<div data-automation-id="progressBarActiveStep">My Experience</div>
<!-- Another field's picked answer, drawn the way live Workday draws pills: role=option with a promptOption
     inside. It must never be taken for a search result ("Go" would loosely match it before "Go (Programming Language)"). -->
<ul role="listbox" data-automation-id="selectedItemList" data-uxi-multiselect-id="other"><li role="presentation"><div role="option" data-automation-id="selectedItem"><p data-automation-id="promptOption">Go Daddy</p></div></li></ul>
<div data-automation-id="formField-skills"><label>Type to Add Skills</label>
  <div data-automation-id="multiselectInputContainer"><input id="skillin" placeholder="Search"></div>
  <div id="skillsel"><div data-automation-id="selectedItem">Python</div></div></div>
<div id="skillopts"></div>
<div data-automation-id="workExperienceSection"><h3>Work Experience</h3><div class="entries">""" + WD_EXP_ENTRY + """</div>
<button type="button" id="add">Add Another</button></div>
<!-- Like Workday: the uploaded resume is listed by name and the <input> is emptied. -->
<div data-automation-id="formField-resume"><label>Upload a file (5MB max) *</label>
  <div class="drop"><input type="file" id="wdresume" required></div>
  <div data-automation-id="file-upload-item">Aydan_Gonzalez_Resume.pdf 6.83 KB Successfully Uploaded!</div></div>
<!-- Websites starts empty: its Add button makes a "Websites 1" entry with a URL box. -->
<div data-automation-id="websiteSection"><h3>Websites</h3><div class="sites"></div>
<button type="button" id="addsite">Add</button></div>
</div>
<script>
const ENTRY = """ + json.dumps(WD_EXP_ENTRY) + """;
function wireDate(wrap) {
  const m = wrap.querySelector("[data-automation-id=dateSectionMonth-input]");
  const y = wrap.querySelector("[data-automation-id=dateSectionYear-input]");
  const st = { m: "", y: "" };
  const render = () => {
    wrap.querySelector("[data-automation-id=dateSectionMonth-display]").textContent = st.m || "MM";
    wrap.querySelector("[data-automation-id=dateSectionYear-display]").textContent = st.y || "YYYY";
    m.setAttribute("aria-valuenow", st.m ? String(+st.m) : "");
    y.setAttribute("aria-valuenow", st.y ? String(+st.y) : "");
    const bad = (st.m || st.y) && !(st.m.length === 2 && +st.m >= 1 && +st.m <= 12 && st.y.length === 4);
    for (const el of [m, y]) el.setAttribute("aria-invalid", bad ? "true" : "false");
    wrap.querySelector(".err").textContent = bad ? "Error: Invalid Date: " + st.m + "/" + st.y : "";
  };
  const type = (seg, ch) => { st[seg] += ch; render(); if (seg === "m" && st.m.length === 2) y.focus(); };
  // Like the live widget: keys go to the part that has focus (whatever element they were sent to),
  // a click without a real position puts focus in the year, and Backspace clears a digit.
  const focused = () => (document.activeElement === m ? "m" : document.activeElement === y ? "y" : null);
  for (const [el, seg] of [[m, "m"], [y, "y"]]) {
    el.addEventListener("keydown", (e) => {
      const at = focused();
      if (!at) return;
      if (/^[0-9]$/.test(e.key)) { e.preventDefault(); type(at, e.key); }
      else if (e.key === "Backspace") { e.preventDefault(); st[at] = st[at].slice(0, -1); render(); }
    });
    el.addEventListener("input", (e) => { for (const ch of e.data || "") if (/[0-9]/.test(ch)) type(seg, ch); el.value = ""; });
    el.addEventListener("click", (e) => { if (!e.clientX && !e.clientY) y.focus(); });
  }
  // A date the site's resume parser already put in (and got wrong).
  if (wrap.dataset.prefill) { [st.m, st.y] = wrap.dataset.prefill.split("/"); render(); }
}
// The first job's start date comes pre-filled by "the parser" with a wrong date.
document.querySelector(".date").dataset.prefill = "05/2020";
document.querySelectorAll(".date").forEach(wireDate);
// Skills prompt, like live Workday: a script's typing and keys don't reach it (only real ones do), so
// OpenApply must go through its React handlers (src/content/workday-main.js). The box's onKeyDown
// with Enter searches the catalog for the value it's handed; a result's onClick adds it. A search
// with no hits shows Workday's "No Items." row. Real keys: Enter searches, arrows, 2nd Enter adds.
const CATALOG = ["Python", "JavaScript", "Java", "PyTorch", "SQL", "Rust", "Google Cloud Platform", "Go (Programming Language)", "React Native"];
const skillIn = document.getElementById("skillin");
const box = document.getElementById("skillopts");
let active = -1;
const shown = () => [...box.children].filter((o) => o.textContent !== "No Items.");
const paint = () => shown().forEach((o, i) => o.setAttribute("aria-selected", String(i === active)));
const addSkill = (c) => {
  document.getElementById("skillsel").insertAdjacentHTML("beforeend", '<div data-automation-id="selectedItem">' + c + "</div>");
  box.innerHTML = ""; skillIn.value = ""; active = -1;
};
const row = (text) => {
  const o = document.createElement("div");
  o.setAttribute("data-automation-id", "promptOption");
  o.setAttribute("role", "option");
  o.textContent = text;
  return o;
};
const search = (query) => {
  const q = String(query || "").trim().toLowerCase();
  box.innerHTML = "";
  const hits = CATALOG.filter((c) => q && c.toLowerCase().includes(q));
  for (const c of hits) {
    const o = row(c);
    o.__reactProps$mock = { onClick: () => addSkill(c) };
    box.appendChild(o);
  }
  if (!hits.length) box.appendChild(row("No Items."));
  active = shown().length ? 0 : -1;
  paint();
};
// Like live Workday: onChange keeps what's typed, and Enter searches that, not the event's text
// (handing the text to onKeyDown alone searched an empty box: "No Items.").
let typedQuery = "";
// The search is a request to Workday's server: "No Items." shows until it answers.
skillIn.__reactProps$mock = {
  onChange: (e) => { typedQuery = e.target.value; },
  onKeyDown: (e) => {
    if (e.key !== "Enter") return;
    const q = typedQuery;
    box.innerHTML = ""; box.appendChild(row("No Items."));
    setTimeout(() => search(q), 900);
  },
};
skillIn.addEventListener("input", (e) => { if (e.isTrusted) { box.innerHTML = ""; active = -1; } });
skillIn.addEventListener("keydown", (e) => {
  if (!e.isTrusted) return; // a content script's keys never reach Workday's widget
  if (e.key === "ArrowDown" && shown().length) { active = Math.min(active + 1, shown().length - 1); paint(); return; }
  if (e.key === "ArrowUp" && shown().length) { active = Math.max(active - 1, 0); paint(); return; }
  if (e.key !== "Enter") return;
  if (shown().length && active >= 0) return addSkill(shown()[active].textContent);
  search(skillIn.value);
});
document.getElementById("addsite").onclick = () => setTimeout(() => {
  const sites = document.querySelector(".sites");
  const n = sites.children.length + 1;
  sites.insertAdjacentHTML("beforeend", '<div class="site"><h4>Websites ' + n + '</h4><label for="url-' + n + '">URL *</label><input type="text" id="url-' + n + '" required></div>');
  document.getElementById("addsite").textContent = "Add Another";
}, 150);
document.getElementById("add").onclick = () => setTimeout(() => {
  const list = document.querySelector(".entries");
  list.insertAdjacentHTML("beforeend", ENTRY);
  list.lastElementChild.querySelectorAll(".date").forEach(wireDate);
}, 150);
</script></body></html>""")

# Workday "My Experience" as live tenants draw it (structure seen on a live page, Dec 2026; made-up
# data): each section is a role=group named by its h4 (aria-labelledby "Work-Experience-section"),
# entries are role=group panels ("Work Experience 1") with ids like workExperience-12--jobTitle, and
# each section's own button is data-automation-id="add-button" ("Add", then "Add Another"). School is
# a search-and-pick box and Degree a listbox button; like Workday, only their React handlers count.
WD_EXP_LIVE = """<!doctype html><html><head><title>Workday</title></head><body>
<div data-automation-id="applyFlowPage">
<div data-automation-id="progressBarActiveStep">My Experience</div>
<div data-automation-id="applyFlowMyExpPage">
  <div role="group" aria-labelledby="Work-Experience-section"><h4 id="Work-Experience-section">Work Experience</h4>
    <div class="panels"></div>
    <div><div><div><button type="button" data-automation-id="add-button">Add</button></div></div></div></div>
  <div data-automation-id="smartDivider"></div>
  <div role="group" aria-labelledby="Education-section"><h4 id="Education-section">Education</h4>
    <div class="panels"></div>
    <div><div><div><button type="button" data-automation-id="add-button">Add</button></div></div></div></div>
</div>
<div data-automation-id="pageFooter"><button type="button" data-automation-id="pageFooterNextButton">Save and Continue</button></div>
</div>
<script>
let uid = 11;
const SCHOOLS = ["UC Berkeley", "UC Davis", "De Anza College", "Berkeley City College"];
const DEGREES = ["High School Diploma", "Associate's Degree", "Bachelor's Degree", "Master's Degree"];
const WORK = (id, n) => `<div role="group" aria-labelledby="Work-Experience-${n}-panel"><div><h5 id="Work-Experience-${n}-panel">Work Experience ${n}</h5></div>
  <div data-fkit-id="workExperience-${id}--null">
  <div data-automation-id="formField-jobTitle"><label for="workExperience-${id}--jobTitle"><span>Job Title<abbr aria-hidden="true">*</abbr></span></label><div><input type="text" id="workExperience-${id}--jobTitle" name="jobTitle" aria-required="true"></div></div>
  <div data-automation-id="formField-companyName"><label for="workExperience-${id}--companyName"><span>Company<abbr aria-hidden="true">*</abbr></span></label><div><input type="text" id="workExperience-${id}--companyName" name="companyName" aria-required="true"></div></div>
  <div data-automation-id="formField-roleDescription"><label for="workExperience-${id}--roleDescription">Role Description</label><div><textarea id="workExperience-${id}--roleDescription"></textarea></div></div>
  </div></div>`;
const EDU = (id, n) => `<div role="group" aria-labelledby="Education-${n}-panel"><div><h5 id="Education-${n}-panel">Education ${n}</h5></div>
  <div data-fkit-id="education-${id}--null">
  <div data-automation-id="formField-school"><label for="education-${id}--school"><span>School or University<abbr aria-hidden="true">*</abbr></span></label>
    <div data-automation-id="multiSelectContainer"><div data-automation-id="multiselectInputContainer"><input id="education-${id}--school" placeholder="Search" aria-required="true" autocomplete="off"></div></div>
    <div class="opts"></div><div class="sel"></div></div>
  <div data-automation-id="formField-degree"><label for="education-${id}--degree"><span>Degree<abbr aria-hidden="true">*</abbr></span></label>
    <div><button aria-haspopup="listbox" type="button" id="education-${id}--degree" aria-label="Degree Select One Required">Select One</button></div></div>
  </div></div>`;
const row = (text, onPick) => {
  const o = document.createElement("div");
  o.setAttribute("data-automation-id", "promptOption");
  o.setAttribute("role", "option");
  o.textContent = text;
  o.__reactProps$mock = { onClick: onPick };
  return o;
};
function wireSchool(panel) {
  const input = panel.querySelector("[id$='--school']");
  const opts = panel.querySelector(".opts"), sel = panel.querySelector(".sel");
  let typed = "";
  input.__reactProps$mock = {
    onChange: (e) => { typed = e.target.value; },
    onKeyDown: (e) => {
      if (e.key !== "Enter") return;
      const q = typed.trim().toLowerCase();
      opts.innerHTML = "";
      const hits = SCHOOLS.filter((s) => q && s.toLowerCase().includes(q));
      for (const s of hits) opts.appendChild(row(s, () => { sel.innerHTML = '<div data-automation-id="selectedItem">' + s + "</div>"; opts.innerHTML = ""; input.value = ""; }));
      if (!hits.length) opts.appendChild(row("No Items.", () => {}));
    },
  };
}
function wireDegree(panel) {
  const btn = panel.querySelector("[id$='--degree']");
  btn.onclick = () => {
    if (document.querySelector("[role=listbox].menu")) return;
    const menu = document.createElement("div");
    menu.setAttribute("role", "listbox");
    menu.className = "menu";
    for (const d of DEGREES) {
      const o = document.createElement("div");
      o.setAttribute("role", "option");
      o.textContent = d;
      const choose = () => { btn.textContent = d; menu.remove(); };
      o.onclick = (e) => e.isTrusted && choose();
      o.__reactProps$mock = { onClick: choose };
      menu.appendChild(o);
    }
    document.body.appendChild(menu);
  };
}
document.querySelectorAll("[data-automation-id=add-button]").forEach((btn) => {
  const group = btn.closest("[role=group][aria-labelledby$='-section']");
  const edu = group.getAttribute("aria-labelledby") === "Education-section";
  btn.onclick = () => setTimeout(() => {
    const panels = group.querySelector(".panels");
    const n = panels.children.length + 1;
    panels.insertAdjacentHTML("beforeend", (edu ? EDU : WORK)(uid++, n));
    if (edu) { wireSchool(panels.lastElementChild); wireDegree(panels.lastElementChild); }
    btn.textContent = "Add Another";
  }, 150);
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape") document.querySelector("[role=listbox].menu")?.remove(); });
</script></body></html>"""

NOW = int(time.time())
LISTINGS = [
    {"id": "gx-7", "company_name": "Globex", "title": "Machine Learning Intern", "active": True, "is_visible": True,
     "date_posted": NOW - 3600, "url": "https://job-boards.greenhouse.io/globex/jobs/7", "locations": ["San Francisco, CA"],
     "category": "AI/ML/Data", "sponsorship": "Other", "terms": ["Summer 2027"], "degrees": ["Bachelor's"]},
    {"id": "in-9", "company_name": "Initech", "title": "Software Engineer Intern", "active": True, "is_visible": True,
     "date_posted": NOW - 86400, "url": "https://initech.example.com/jobs/9", "locations": ["Austin, TX"],
     "category": "Software", "sponsorship": "Other", "terms": [], "degrees": []},
    {"id": "hx-3", "company_name": "Hooli Research", "title": "Research Scientist Intern", "active": True, "is_visible": True,
     "date_posted": NOW - 7200, "url": "https://hooli.example.com/jobs/3", "locations": ["Palo Alto, CA"],
     "category": "AI/ML/Data", "sponsorship": "Other", "terms": [], "degrees": ["PhD"]},
    {"id": "old-1", "company_name": "Old Co", "title": "Closed Intern", "active": False, "is_visible": True,
     "date_posted": NOW - 3600, "url": "https://old.example.com/1", "locations": [], "category": "Software"},
]
GLOBEX_JOB = {"id": 7, "title": "Machine Learning Intern",
              "content": "&lt;p&gt;Globex builds search and ranking for millions of shoppers. Our ML team ships models that decide what people see first, and interns own real projects from data to launch.&lt;/p&gt;&lt;h3&gt;What you will do&lt;/h3&gt;&lt;ul&gt;&lt;li&gt;Train ranking models&lt;/li&gt;&lt;/ul&gt;"
                         "&lt;h3&gt;Requirements&lt;/h3&gt;&lt;ul&gt;&lt;li&gt;Experience with Python and PyTorch&lt;/li&gt;"
                         "&lt;li&gt;Familiarity with SQL and Docker&lt;/li&gt;&lt;li&gt;Pursuing a Bachelor degree&lt;/li&gt;&lt;/ul&gt;"
                         "&lt;script&gt;alert(1)&lt;/script&gt;",
              "pay_input_ranges": [{"min_cents": 4000, "max_cents": 5000, "currency_type": "USD"}]}
SR_UUID = "0b9c1a52-6f0e-4d2a-9a1b-2c3d4e5f6a7b"
SR_FORM_PATH = f"/oneclick-ui/company/BluefinRobotics/publication/{SR_UUID}"
JSON_PAGES = {
    # SmartRecruiters' public posting API (made-up company): the form page has no company name or description.
    f"/v1/companies/BluefinRobotics/postings/{SR_UUID}": {
        "name": "Robotics Software Intern", "company": {"name": "Bluefin Robotics Inc.", "identifier": "BluefinRobotics"},
        "location": {"fullLocation": "Boulder, CO, United States"},
        "jobAd": {"sections": {"jobDescription": {"text": "<p>Write Python for our robot arms.</p>"}}}},
    "/SimplifyJobs/Summer2027-Internships/dev/.github/scripts/listings.json": LISTINGS,
    "/SimplifyJobs/New-Grad-Positions/dev/.github/scripts/listings.json": [],
    # The other internship lists: one job only they have, and Globex's ML intern again under another link
    # (Simplify's list has it), which must show once.
    "/vanshb03/Summer2027-Internships/dev/.github/scripts/listings.json": [
        {"id": "vx-1", "company_name": "Umbrella", "title": "Marketing Intern", "active": True, "is_visible": True,
         "date_posted": NOW - 30 * 86400, "url": "https://jobs.lever.co/umbrella/vx-1", "locations": ["Remote"], "category": "Other"},
        {"id": "vx-2", "company_name": "Globex", "title": "Machine Learning Intern", "active": True, "is_visible": True,
         "date_posted": NOW - 3600, "url": "https://globex.example.com/careers/ml-intern", "locations": ["San Francisco, CA"]}],
    "/Boardsweep/summer-2027-internships/main/listings.json": [],
    "/v1/boards/globex/jobs/7": GLOBEX_JOB,
}

# Workday's last step ("Review") and the two ways a live Workday confirms a submit that OpenApply
# missed: a "Congratulations" dialog over the review page (its Submit button still showing), and a
# new page that draws its thank-you a moment after it loads.
def _wd_review(on_submit):
    return ("""<!doctype html><html><head><title>Workday</title></head><body>
<div data-automation-id="applyFlowPage">
<div data-automation-id="progressBarActiveStep">Review</div>
<h2>Review</h2><p>Machine Learning Intern. Check your answers, then submit.</p>
<button type="button" data-automation-id="pageFooterNextButton" id="wdsubmit">Submit</button>
</div><script>document.getElementById("wdsubmit").onclick = () => { %s };</script></body></html>""" % on_submit)
WD_REVIEW_DIALOG = _wd_review("""setTimeout(() => document.body.insertAdjacentHTML("beforeend",
  '<div role="dialog" aria-modal="true" data-automation-id="wd-popup"><h2>Congratulations!</h2><p>Your application has been submitted.</p></div>'), 400)""")
WD_REVIEW_REDIRECT = _wd_review('location.href = "/External/job/Remote/Rev_R6/done";')
WD_DONE_LATE = """<!doctype html><html><head><title>Workday</title></head><body><div id="root"></div>
<script>setTimeout(() => (document.getElementById("root").innerHTML = "<h2>Thank you for applying!</h2><p>We'll be in touch.</p>"), 1800);</script></body></html>"""

PAGES = {
    "/External/job/Remote/Rev_R5/apply": WD_REVIEW_DIALOG,
    "/External/job/Remote/Rev_R6/apply": WD_REVIEW_REDIRECT,
    "/External/job/Remote/Rev_R6/done": WD_DONE_LATE,
    "/acme/jobs/3": GH_EDGE_PAGE,
    "/careers": COMPANY_PAGE,
    "/acme/jobs/5": GH_CLASSIC,
    "/acme/jobs/6": GH_DROPZONE,
    "/acme/jobs/9": GH_UPLOAD_BUTTONS,
    "/acme/jobs/8": GH_REACT_SELECT,
    "/External/job/Remote/Intern_R1/apply": WD_STUCK,
    "/External/job/Remote/Spa_R2": WD_SPA,
    "/External/job/Remote/Info_R3/apply": WD_INFO,
    "/External/job/Remote/Exp_R4/apply": WD_EXP,
    "/External/job/Remote/ExpLive_R6/apply": WD_EXP_LIVE,
    "/External/job/Remote/Acct_R7/apply": WD_ACCOUNT_TERMS,
    "/External/job/Remote/Acct_R8/apply": WD_ACCOUNT_PLAIN,
    "/External/job/Remote/Acct_R9/apply": WD_ACCOUNT_PLAIN,
    "/External/job/Remote/Late_R10/apply": WD_ACCOUNT_LATE,
    "/acme/plat-1/application": ASHBY_APP,
    "/acme/jobs/2": GH_SECTIONS_PAGE,
    "/acme/jobs/4": GH_SECTIONS_PREFILLED,
    "/acme/jobs/1": GH_PAGE,
    "/acme/jobs/1/submit": GH_CONFIRM,
    "/acme/abc-123": LEVER_JOB,
    "/acme/abc-123/apply": LEVER_APPLY,
    "/acme/abc-123/thanks": LEVER_THANKS,
    "/acme/apply-1": LEVER_JOB.replace("abc-123", "apply-1"),
    "/acme/apply-1/apply": LEVER_APPLY.replace("abc-123", "apply-1"),
    "/acme/apply-1/thanks": LEVER_THANKS,
    # A posting whose text thanks you for applying: still a posting, not a confirmation.
    "/acme/thx-1": LEVER_JOB.replace("abc-123", "thx-1").replace("</body>", "<p>Thank you for applying to Acme!</p></body>"),
    "/acme/thx-1/apply": LEVER_APPLY.replace("abc-123", "thx-1"),
    # No key: a question only the AI answers (Chrome's built-in model, faked in the service worker).
    "/acme/nokey-1": LEVER_JOB.replace("abc-123", "nokey-1"),
    "/acme/nokey-1/apply": LEVER_APPLY.replace("abc-123", "nokey-1").replace(
        '<button id="btn-submit"', '<label>Why do you want to join Acme?<textarea name="why"></textarea></label>\n  <button id="btn-submit"'),
    # Two profiles: a product job and a data science job at a made-up company.
    **{f"/northwind/{slug}{tail}": page.replace("/acme/abc-123", f"/northwind/{slug}").replace("Acme - Data Science Intern", f"Northwind - {title}")
       .replace("<h2>Data Science Intern</h2>", f"<h2>{title}</h2>").replace("Analyze data with Python and SQL.", desc)
       for slug, title, desc in (("pm-1", "Product Manager Intern", "Own the roadmap and run user interviews."),
                                 ("ds-1", "Data Science Intern", "Analyze data with Python and SQL."))
       for tail, page in (("", LEVER_JOB), ("/apply", LEVER_APPLY))},
    "/acme/pnl-1": LEVER_JOB.replace("abc-123", "pnl-1"),
    "/acme/pnl-1/apply": LEVER_APPLY.replace("abc-123", "pnl-1"),
}

def png(size, rgb=(23, 128, 79)):
    """A solid-color PNG, so the logo tests don't need an image library."""
    row = b"\x00" + bytes(rgb) * size
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(row * size)) + chunk(b"IEND", b"")

# Mock DuckDuckGo icon service: Globex has a sharp icon, Initech only a 16px one (too small to use),
# anything else is a 404 with a grey placeholder image, like the real service.
ICONS = {"/ip3/globex.com.ico": png(64), "/ip3/initech.com.ico": png(16)}

# Mock Gmail (mail.google.com is mapped to the mock server): the Atom feed for account 0 only, and the
# printable thread view for any message id. Every request is logged so tests can prove what was (not) fetched.
def _fixture(name):
    with open(os.path.join(ROOT, "tests", "fixtures", name), encoding="utf-8") as f:
        return f.read()
GMAIL_FEED = _fixture("gmail-feed.xml")
PAGES[SR_FORM_PATH] = _fixture("smartrecruiters-form.html")
# A site no adapter knows, which the e2e's extension copy is allowed on (like "Allow on all sites").
AUTO_HOST = "saltmarsh.oa-auto.test"
PAGES["/oa-auto/careers/apply"] = """<!doctype html><html><head><title>Apply: Data Intern | Saltmarsh</title></head><body>
<h1>Apply: Data Intern</h1><form><label for="fn">First name *</label><input id="fn" required>
<label for="em">Email *</label><input id="em" type="email" required><label for="ph">Phone</label><input id="ph">
<button type="submit">Submit application</button></form></body></html>"""
PAGES["/oa-auto/blog/post"] = "<!doctype html><html><head><title>Our spring update</title></head><body><h1>Spring update</h1><p>News.</p></body></html>"
PAGES["/litware/jobs/5151"] = GH_PAGE  # the editor checks' job (made-up company)
SF_HOST = "career8.successfactors.com"
PAGES["/portalcareer"] = _fixture("successfactors-apply.html")
ORC_HOST = "bluefin.fa.us2.oraclecloud.com"
ORC_JOB = "/hcmUI/CandidateExperience/en/sites/CX/job/1001"
PAGES[ORC_JOB + "/apply/email"] = _fixture("oracle-apply.html")
# Oracle's public job endpoint, on the career site's own host (the page reads it; no cross-site request).
JSON_PAGES["/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails"] = {"items": [{
    "Title": "Robotics Software Intern", "PrimaryLocation": "Boulder, CO, United States",
    "ExternalDescriptionStr": "<p>Program our <b>robot arms</b> in C++.</p>", "ExternalQualificationsStr": "<ul><li>Python</li></ul>"}]}
GMAIL_PRINT = _fixture("gmail-print.html")
# Amazon, Google, and Microsoft career sites. Posting pages copy the live structure; the forms are made up
# (they're behind each company's sign-in), so these check the flow: posting -> Apply -> form -> Next -> Submit.
BIG_TECH_HOSTS = ["www.amazon.jobs", "www.google.com", "apply.careers.microsoft.com"]
PAGES["/en/jobs/1234567/robotics-software-intern"] = _fixture("amazon-job.html")
PAGES["/applicant/jobs/1234567/apply"] = _fixture("amazon-apply.html")
PAGES["/applicant/jobs/7654321/apply"] = _fixture("amazon-signin.html")
PAGES["/about/careers/applications/jobs/results/111222333-data-science-intern"] = _fixture("google-job.html")
PAGES["/about/careers/applications/apply"] = _fixture("google-apply.html")
PAGES["/careers/job/555666777"] = _fixture("microsoft-job.html")
PAGES["/careers/apply"] = _fixture("microsoft-apply.html")

def success_factors(sw, ctx, check):
    """SAP SuccessFactors' classic career portal (look-alike of a live form): closed sections opened, dropdowns
    whose lists open at the end of <body> and load 100 options per page, Race after Ethnicity, Gender radios
    with "No Selection" ticked, the "+" upload dialog, UI5 dates in shadow roots, Work / Education rows,
    "Other" plus the name for an Area of Study the list lacks, consent fields per auto-consent, Save never pressed."""
    before = sw.evaluate(SNAPSHOT_JS)
    sw.evaluate(SET_VIEW_JS, { "state": "CA", "gender": "Male",
        "experience": [{ "company": "Contoso Robotics", "title": "Robotics Intern", "start": "Jun 2026", "end": "Aug 2026", "bullets": [] }],
        "education": [{ "school": "UC Berkeley", "degree": "Bachelor of Science", "major": "Cognitive Science", "start": "", "end": "May 2030", "gpa": "", "bullets": [] }] })
    auto_consent = bool(sw.evaluate("async () => (await chrome.storage.local.get('settings')).settings.autoConsent"))
    page = ctx.new_page()
    page.goto(f"https://{SF_HOST}/portalcareer?company=NorthwindLive&career_ns=job_application&career_job_req_id=4021&_s.crb=abc%253d")
    page.wait_for_timeout(1500)
    sm = lambda m: sw.evaluate("""async (m) => { const [tab] = await chrome.tabs.query({url: "https://*.successfactors.com/*"});
        return chrome.tabs.sendMessage(tab.id, m); }""", m)
    det = sm({"type": "oa:detect"})
    check(det and det.get("adapter") == "successfactors" and det.get("isApplicationPage"), f"successfactors: adapter detected on the form ({det and det.get('adapter')})")
    check(det and "career_job_req_id=4021" in det.get("url", "") and "_s.crb" not in det.get("url", ""), f"successfactors: the job is kept by company and job number, not the session token ({det and det.get('url')})")
    check(det and det.get("job", {}).get("title") == "Robotics Intern" and det["job"].get("company") == "Northwind", f"successfactors: title without the job number, company from 'About Northwind' ({det and det.get('job')})")
    sm({"type": "oa:fill"})
    page.wait_for_timeout(500)
    got = page.evaluate("""() => {
        const byLabel = (l) => document.querySelector(`input[aria-label="${l}"]`);
        const named = (n) => document.querySelector(`input[name="${n}"]`);
        const rows = (sel) => [...document.querySelectorAll(sel)];
        const work = rows("[id$=':rows']")[0].querySelectorAll("[id$=':_sectionComponent']");
        const edu = rows("[id$=':rows']")[1].querySelectorAll("[id$=':_sectionComponent']");
        const w = work[0], e = edu[0];
        const date = (root, t) => root?.querySelector(`ui5-date-picker-xweb-calendar-widget[title="${t}"]`)?.getAttribute("value") || "";
        const inRow = (root, sel) => root?.querySelector(sel)?.value ?? null;
        const gender = [...document.querySelectorAll("[role=radio]")].find((r) => r.getAttribute("aria-checked") === "true");
        return {
            closed: document.querySelectorAll(".sectionContentClosed").length,
            first: named("firstName").value, email: named("contactEmail").value, state: byLabel("State/Province").value, country: byLabel("Country").value,
            auth: byLabel("Are you legally authorized to work in the United States?").value,
            sponsor: byLabel("Will you now or in the future require sponsorship for employment visa status?").value,
            ethnicity: byLabel("Ethnicity").value, race: byLabel("Race").value,
            gender: gender ? document.getElementById(gender.getAttribute("aria-labelledby")).textContent : "",
            ack: byLabel("Acknowledgement").value, sign: named("app_ApplicantStatementSignature").value,
            resume: document.body.dataset.uploadResume || "", dialogs: document.querySelectorAll("[role=dialog]").length,
            workRows: work.length, eduRows: edu.length,
            company: inRow(w, "input[name=VFLD1]"), position: inRow(w, "input[name=VFLD6]"), start: date(w, "Start Date"), end: date(w, "End Date"),
            degree: inRow(e, "input[aria-label=Degree]"), area: inRow(e, "input[aria-label='Area of Study']"), areaOther: inRow(e, "input[name=VFLD9]"),
            school: inRow(e, "input[aria-label='School/Institution Name']"), schoolOther: inRow(e, "input[name=VFLD6]"),
            lists: document.querySelectorAll(".sf-overlay").length, saved: !!document.body.dataset.saved, applied: !!document.body.dataset.applied };
    }""")
    check(got["closed"] == 0, f"successfactors: closed sections are opened first ({got['closed']} still closed)")
    check(got["first"] == "Aydan" and got["email"] == "aydan@example.com", "successfactors: name and email filled")
    check(got["country"] == "United States" and got["state"] == "California", f"successfactors: State/Province picked from its list ({got['state']!r})")
    check(got["auth"] == "Yes" and got["sponsor"] == "No", f"successfactors: authorization Yes, sponsorship No ({got['auth']!r}, {got['sponsor']!r})")
    check(got["ethnicity"] == "Hispanic or Latino" and got["race"] == "I do not wish to self-identify", f"successfactors: Ethnicity, then Race once it turns on ({got['ethnicity']!r}, {got['race']!r})")
    check(got["gender"] == "Male", f"successfactors: Gender radio picked, 'No Selection' isn't an answer ({got['gender']!r})")
    check(got["ack"] == ("I acknowledge" if auto_consent else ""), f"successfactors: Acknowledgement follows auto-consent ({got['ack']!r})")
    check(got["sign"] == ("Aydan Gonzalez" if auto_consent else ""), f"successfactors: the electronic signature follows auto-consent ({got['sign']!r})")
    check(got["resume"].endswith(".pdf") and got["dialogs"] == 0, f"successfactors: the resume goes in through the '+' dialog ({got['resume']!r}, {got['dialogs']} dialogs left)")
    check(got["workRows"] == 1 and got["company"] == "Contoso Robotics" and got["position"] == "Robotics Intern", f"successfactors: a Work Experience row added and filled ({got['workRows']}, {got['company']!r}, {got['position']!r})")
    check(got["start"] == "06/01/2026" and got["end"] == "08/01/2026", f"successfactors: dates typed into the UI5 picker's shadow input ({got['start']!r}, {got['end']!r})")
    check(got["eduRows"] == 1 and got["degree"] == "Bachelor's Degree", f"successfactors: Degree found on the list's second page ({got['degree']!r})")
    check(got["area"] == "Other" and got["areaOther"] == "Cognitive Science", f"successfactors: an Area of Study the list lacks gets Other plus the name ({got['area']!r}, {got['areaOther']!r})")
    check(got["school"] == "" and got["schoolOther"] == "", f"successfactors: School waits on State, nothing guessed ({got['school']!r}, {got['schoolOther']!r})")
    check(got["lists"] == 0, f"successfactors: no dropdown list left open ({got['lists']})")
    check(not got["saved"] and not got["applied"], "successfactors: neither Save nor Apply is pressed by a fill")
    saved = sw.evaluate("""async () => (await chrome.storage.local.get('job:career8.successfactors.com/northwindlive/jobs/4021'))['job:career8.successfactors.com/northwindlive/jobs/4021']?.job || null""")
    check(bool(saved) and saved.get("company") == "Northwind", f"successfactors: the job record is keyed by company and job number ({saved and saved.get('company')})")
    sub = sm({"type": "oa:submit", "confirm": False})
    check(sub and (sub.get("ok") or "Fill these in first" in (sub.get("error") or "")), f"successfactors: Apply is the submit button ({str(sub)[:120]})")
    page.close()
    sw.evaluate(RESTORE_JS, before)

def big_tech(ctx, sw, check):
    def msg(host, m):
        return sw.evaluate("""async ([host, m]) => { const [tab] = await chrome.tabs.query({url: `https://${host}/*`});
            return tab ? chrome.tabs.sendMessage(tab.id, m) : null; }""", [host, m])
    def saved_job(pred_js):
        return sw.evaluate("async () => Object.values(await chrome.storage.local.get(null)).map((v) => v && v.job).find((j) => j && (" + pred_js + ")) || null")
    values = lambda pg, ids: pg.evaluate("(ids) => Object.fromEntries(ids.map((i) => { const e = document.getElementById(i); return [i, e.type === 'radio' ? e.checked : e.type === 'file' ? e.files.length : e.value]; }))", ids)

    # Amazon: the posting saves the job; Apply goes to the form; Continue to the eligibility step.
    pg = ctx.new_page()
    pg.goto("https://www.amazon.jobs/en/jobs/1234567/robotics-software-intern"); pg.wait_for_timeout(1500)
    det = msg("www.amazon.jobs", {"type": "oa:detect"})
    check(det and det.get("adapter") == "amazon" and not det.get("isApplicationPage"), f"amazon: the posting is picked up, and isn't the form ({det and det.get('adapter')})")
    check(det and det["job"]["title"] == "Robotics Software Intern" and "robot arms" in det["job"]["description"] and "Preferred Qualifications" in det["job"]["description"], "amazon: title and every description section read from the posting")
    pg.click("#apply-button"); pg.wait_for_url("**/applicant/jobs/1234567/apply"); pg.wait_for_timeout(1500)
    det = msg("www.amazon.jobs", {"type": "oa:detect"})
    check(det and det.get("isApplicationPage") and det.get("multiStep") and not det.get("reviewStep"), f"amazon: the form is found, with a step after this one ({str(det)[:160]})")
    msg("www.amazon.jobs", {"type": "oa:fill"})
    got = values(pg, ["fn", "ln", "em", "ph"])
    check(got == {"fn": "Aydan", "ln": "Gonzalez", "em": "aydan@example.com", "ph": "555-555-0100"}, f"amazon: contact step filled ({got})")
    cont = msg("www.amazon.jobs", {"type": "oa:continue"})
    pg.wait_for_timeout(500)
    got = values(pg, ["auth-y", "sp", "cv"])
    check(cont and cont.get("ok") and got["auth-y"] and got["sp"] == "No" and got["cv"] == 1, f"amazon: Continue, then authorized Yes, sponsorship No, resume attached ({got}, {str(cont)[:120]})")
    sub = msg("www.amazon.jobs", {"type": "oa:submit", "confirm": False})
    check(sub and sub.get("ok"), f"amazon: Submit is found on the last step ({str(sub)[:120]})")
    check(bool(saved_job("j.company === 'Amazon' && /robot arms/.test(j.description || '')")), "amazon: the form's record has the posting's description (one record per job)")
    pg.goto("https://www.amazon.jobs/applicant/jobs/7654321/apply"); pg.wait_for_timeout(1500)
    res = msg("www.amazon.jobs", {"type": "oa:fill"})
    check(pg.eval_on_selector("#n", "e => e.value") == "" and pg.eval_on_selector("#e", "e => e.value") == "", f"amazon: a sign-in page is never filled ({str(res)[:120]})")
    pg.close()

    # Google: the posting is kept for the form (its jobId isn't the posting's id), then one-page form.
    pg = ctx.new_page()
    pg.goto("https://www.google.com/about/careers/applications/jobs/results/111222333-data-science-intern"); pg.wait_for_timeout(1500)
    det = msg("www.google.com", {"type": "oa:detect"})
    check(det and det.get("adapter") == "google" and det["job"]["company"] == "YouTube" and det["job"]["location"] == "San Bruno, CA, USA", f"google: company and location from the posting's icons ({det and det.get('job')})")
    check(det and "video recommendations" in det["job"]["description"] and "Minimum qualifications" in det["job"]["description"], "google: description from the posting's sections")
    pg.click("#apply-action-button"); pg.wait_for_url("**/applications/apply?**"); pg.wait_for_timeout(1500)
    det = msg("www.google.com", {"type": "oa:detect"})
    check(det and det.get("isApplicationPage") and det["job"]["title"] == "Data Science Intern" and "video recommendations" in det["job"]["description"], f"google: the form knows the posting it came from ({str(det and det.get('job'))[:160]})")
    msg("www.google.com", {"type": "oa:fill"})
    got = values(pg, ["r", "fn", "ln", "em", "sc", "sp"])
    check(got["r"] == 1 and got["fn"] == "Aydan" and got["em"] == "aydan@example.com" and got["sc"] == "UC Berkeley" and got["sp"] == "No", f"google: form filled, resume attached, sponsorship No ({got})")
    sub = msg("www.google.com", {"type": "oa:submit", "confirm": False})
    check(sub and sub.get("ok"), f"google: Submit is found ({str(sub)[:120]})")
    gkeys = sw.evaluate("async () => Object.keys(await chrome.storage.local.get(null)).filter((k) => k.startsWith('job:www.google.com/'))")
    check(gkeys == ["job:www.google.com/about/careers/applications/jobs/results/111222333"], f"google: the posting and its form are one job record, under the posting's number ({gkeys})")
    pg.close()

    # Microsoft: Apply is a button; Next to the questions step.
    pg = ctx.new_page()
    pg.goto("https://apply.careers.microsoft.com/careers/job/555666777"); pg.wait_for_timeout(1500)
    det = msg("apply.careers.microsoft.com", {"type": "oa:detect"})
    check(det and det.get("adapter") == "microsoft" and det["job"]["title"] == "Software Engineer Intern" and "cloud storage" in det["job"]["description"], f"microsoft: posting read ({str(det and det.get('job'))[:160]})")
    pg.click("button:has-text('Apply')"); pg.wait_for_url("**/careers/apply?**"); pg.wait_for_timeout(1500)
    msg("apply.careers.microsoft.com", {"type": "oa:fill"})
    cont = msg("apply.careers.microsoft.com", {"type": "oa:continue"})
    pg.wait_for_timeout(500)
    got = values(pg, ["fn", "em", "au", "sp"])
    check(got == {"fn": "Aydan", "em": "aydan@example.com", "au": "Yes", "sp": "No"}, f"microsoft: both steps filled ({got}, {str(cont)[:120]})")
    check(bool(saved_job("j.company === 'Microsoft' && /cloud storage/.test(j.description || '')")), "microsoft: the form's record has the posting's description")
    det = msg("apply.careers.microsoft.com", {"type": "oa:detect"})
    check(det and det.get("reviewStep"), "microsoft: the last step is the review step (no Next)")
    pg.close()

# ---------- Two profiles over one shared history ----------
# "Product" picks jobs 1-2, "DS" picks jobs 2-3, each with its own resume document. Made-up employers.
TP_EXPERIENCE = [
    {"id": "x-tp1", "title": "Product Analyst Intern", "company": "Northwind Traders", "location": "Remote", "start": "Jun 2026", "end": "Present", "bullets": ["Ran 20 user interviews for a checkout redesign"]},
    {"id": "x-tp2", "title": "Research Assistant", "company": "Fabrikam Lab", "location": "Berkeley", "start": "Jan 2026", "end": "May 2026", "bullets": ["Cleaned survey data in Python"]},
    {"id": "x-tp3", "title": "Data Engineer Intern", "company": "Contoso Data", "location": "Remote", "start": "Sep 2025", "end": "Dec 2025", "bullets": ["Built SQL pipelines for weekly reports"]},
]
TP_PDF = lambda tag: __import__("base64").b64encode(f"%PDF-1.4 {tag} resume ".encode() + b"x" * 60).decode()

def two_profiles(ctx, sw, ext_id, check, app, base):
    picks = lambda exp: {"education": ["e-tp1"], "experience": exp, "projects": [], "other": []}
    shared = {k: v for k, v in PROFILE.items() if k not in ("resumeText", "school", "gradYear", "currentCompany")}
    seed = {
        "profile": {**shared, "education": [{"id": "e-tp1", "school": "UC Berkeley", "degree": "Bachelor's", "major": "Data Science", "start": "Aug 2024", "end": "May 2028", "gpa": "", "bullets": []}],
                    "experience": TP_EXPERIENCE, "projects": [], "other": [], "answers": [],
                    "skills": [{"label": "", "items": ["Figma", "Python", "SQL"]}], "preferences": {"companies": []}},
        "profiles": {"active": "p-prod", "list": [
            {"id": "p-prod", "name": "Product", "picks": picks(["x-tp1", "x-tp2"]), "bullets": {}, "skills": [{"label": "", "items": ["Figma", "Python"]}],
             "preferences": {"roles": ["Product Manager"]}, "resumeDocId": "d-tp-prod", "letter": None, "template": None, "notes": "", "createdAt": 1},
            {"id": "p-ds", "name": "DS", "picks": picks(["x-tp2", "x-tp3"]), "bullets": {}, "skills": [{"label": "", "items": ["Python", "SQL"]}],
             "preferences": {"roles": ["Data Science"]}, "resumeDocId": "d-tp-ds", "letter": None, "template": None, "notes": "", "createdAt": 2},
        ]},
        "documents": [
            {"id": "d-tp-prod", "kind": "resume", "name": "Product_Resume", "base64": TP_PDF("product"), "profileId": "p-prod", "isDefault": True, "createdAt": 1},
            {"id": "d-tp-ds", "kind": "resume", "name": "DS_Resume", "base64": TP_PDF("ds"), "profileId": "p-ds", "isDefault": True, "createdAt": 2},
        ],
        # No tailoring by itself (so an attached file is the profile's own resume), never from the whole history.
        "settings": {**SETTINGS, "autoTailor": False, "tailorOnFill": False, "tailorFromCv": False},
        "queue": {"items": [], "running": False, "currentIndex": -1, "tabId": None},
    }
    saved = sw.evaluate("() => chrome.storage.local.get(['profile', 'profiles', 'documents', 'settings', 'queue', 'tracker'])")
    sw.evaluate("(s) => chrome.storage.local.set(s)", seed)
    send = lambda pg, m: pg.evaluate("async (m) => (await chrome.runtime.sendMessage(m)).data", m)
    tab_of = lambda u: sw.evaluate("async (u) => (await chrome.tabs.query({ url: u }))[0]?.id", u)

    # The side panel on a Data Science job: preset to DS, and its Autofill attaches DS's resume.
    ds_url = "https://jobs.lever.co/northwind/ds-1"
    job = ctx.new_page()
    job.goto(ds_url); job.wait_for_timeout(1200)  # the posting: its title and description are saved
    job.goto(ds_url + "/apply"); job.wait_for_timeout(1200)
    tid = tab_of(ds_url + "/apply")
    pnl = ctx.new_page()
    pnl.goto(f"chrome-extension://{ext_id}/src/sidepanel/sidepanel.html?tabId={tid}")
    resume_name = lambda: job.eval_on_selector("input[name=resume]", "e => e.files[0]?.name || ''")
    # The attached PDF's own text: a profile's resume is built from its entries, so its jobs say whose it is.
    resume_text = lambda: job.eval_on_selector("input[name=resume]", "async e => e.files[0] ? await e.files[0].text() : ''")
    is_ds = lambda t: "Data Engineer Intern" in t and "Product Analyst Intern" not in t
    status = lambda: pnl.inner_text("#apply-status")
    try:
        pnl.wait_for_selector("#profile-pick:not([hidden])", timeout=10000)
        check(pnl.eval_on_selector("#profile-select", "e => e.value") == "p-ds", "two profiles: the side panel on a Data Science job shows DS")
        pnl.click("#btn-fill")
        pnl.wait_for_selector("#checklist:not([hidden])", timeout=30000)
        check(is_ds(resume_text()), f"two profiles: Autofill attaches DS's resume ({resume_name()!r})")
        check(job.eval_on_selector("input[name=org]", "e => e.value") == "Northwind Traders", "two profiles: Current employer comes from the whole history, though DS leaves that job off")
        # Switch to Product, then Tailor: the prompt holds Product's jobs, not DS's own.
        pnl.select_option("#profile-select", "p-prod")
        pnl.wait_for_function("() => /Using Product/.test(document.getElementById('apply-status').textContent)", timeout=8000)
        n = len(llm_fulls)
        pnl.click("#btn-tailor")
        for _ in range(60):
            if any(f for f in llm_fulls[n:] if "Rewrite the bullets" in f): break
            pnl.wait_for_timeout(250)
        tailor = next((f for f in llm_fulls[n:] if "Rewrite the bullets" in f), "")
        check("Product Analyst Intern" in tailor and "Data Engineer Intern" not in tailor,
              f"two profiles: after switching to Product, Tailor sends Product's jobs only ({bool(tailor)})")
        pnl.wait_for_function("() => /Tailored resume|added to the form/.test(document.getElementById('apply-status').textContent)", timeout=15000)
        # A cover letter written for Product too (the panel's own message, with its tab).
        pnl.evaluate("([u, t]) => chrome.runtime.sendMessage({ type: 'coverLetter', url: u, tabId: t, job: { title: 'Data Science Intern', company: 'Northwind' } })", [ds_url + "/apply", tid])
        # Back to DS: the Product-tailored resume is out of date, so Re-add attaches DS's own resume.
        pnl.select_option("#profile-select", "p-ds")
        pnl.wait_for_function("() => /Using DS/.test(document.getElementById('apply-status').textContent)", timeout=8000)
        check("Tailor and write the cover letter again" in status(), f"two profiles: switching back says the tailored resume and the letter are out of date ({status()!r})")
        pnl.wait_for_selector("#readd-resume:not([hidden])", timeout=5000)
        pnl.click("#readd-resume")
        pnl.wait_for_function("() => /another profile/.test(document.getElementById('apply-status').textContent)", timeout=10000)
        check(is_ds(resume_text()), f"two profiles: Re-add resume attaches DS's resume, not Product's tailored one ({resume_name()!r}, {status()!r})")
        cl = pnl.evaluate("(u) => chrome.runtime.sendMessage({ type: 'getCoverLetterFile', url: u })", ds_url + "/apply") or {}
        check(cl.get("ok") and cl.get("data") is None, f"two profiles: Product's cover letter isn't handed out for DS ({str(cl)[:80]})")
        pnl.wait_for_selector("#readd-cover:not([hidden])", timeout=5000)
        pnl.click("#readd-cover")
        pnl.wait_for_function("() => /written for another profile/.test(document.getElementById('apply-status').textContent)", timeout=5000)
        check("Write a new one for DS" in status(), f"two profiles: Re-add cover letter says the letter is another profile's ({status()!r})")
    except Exception as e:
        check(False, f"two profiles: side panel flow ({e})")
    pnl.close(); job.close()

    # Extra roles only so the mock job list's titles land in each profile's Matches.
    sw.evaluate("""async () => { const { profiles } = await chrome.storage.local.get('profiles');
        profiles.list.find((p) => p.id === 'p-prod').preferences.roles.push('Software Engineer');
        profiles.list.find((p) => p.id === 'p-ds').preferences.roles.push('Machine Learning');
        await chrome.storage.local.set({ profiles }); }""")
    # Dashboard: reload so the page reads the two profiles.
    app.goto(base + "#home"); app.reload(); app.wait_for_timeout(800)
    # Matches: narrowed to one profile, and a job page's Profile picker saves the choice on the job.
    try:
        app.goto(base + "#matches"); app.wait_for_selector(".profile-filter", timeout=15000)
        app.click(".profile-filter")
        items = app.locator(".menu button").all_inner_texts()
        check(items == ["All profiles", "Product", "DS"], f"two profiles: Matches can show one profile's matches ({items})")
        app.click(".menu button:has-text('DS')")
        app.wait_for_function("() => document.querySelector('.jd-title')?.textContent === 'Machine Learning Intern'", timeout=8000)
        label = app.get_attribute(".profile-filter", "aria-label")
        check(label == "Show matches for: DS", f"two profiles: Matches for DS shows the machine learning job, and the filter's label names DS ({label!r})")
        app.click(".profile-filter"); app.click(".menu button:has-text('Product')")
        app.wait_for_function("() => document.querySelector('.jd-title')?.textContent === 'Software Engineer Intern'", timeout=8000)
        check(True, "two profiles: Matches for Product shows the software job")
        pick = app.locator("button[aria-label^='Profile for this job']")
        pick.wait_for(timeout=10000)
        check("Product" in pick.inner_text() and pick.get_attribute("aria-label") == "Profile for this job: Product", f"two profiles: the job page shows the job's best fit, and its label names it ({pick.inner_text()!r})")
        url = "https://initech.example.com/jobs/9"  # Software Engineer Intern in the job list
        pick.click(); app.click(".menu button:has-text('DS')")
        app.wait_for_function("() => /DS/.test(document.querySelector('button[aria-label^=\"Profile for this job\"]')?.textContent || '')", timeout=8000)
        art = send(app, {"type": "getArtifacts", "url": url}) or {}
        check(art.get("profileId") == "p-ds", f"two profiles: the job page's picker saves the profile on the job ({art.get('profileId')})")
    except Exception as e:
        check(False, f"two profiles: Matches filter and job page picker ({e})")

    # Career hub: the switcher, and switching shows that profile's entries.
    try:
        app.goto(base + "#profile"); app.wait_for_selector(".profile-switch", timeout=8000)
        check("Product" in app.inner_text(".profile-switch"), "two profiles: the Career hub shows a profile switcher")
        app.click(".profile-switch"); app.click(".menu button:has-text('DS')")
        app.wait_for_function("() => /DS/.test(document.querySelector('.profile-switch')?.textContent || '')", timeout=8000)
        active = sw.evaluate("async () => (await chrome.storage.local.get('profiles')).profiles.active")
        check(active == "p-ds" and "Data Engineer Intern" in app.inner_text("#view"), f"two profiles: switching shows DS's entries ({active})")
    except Exception as e:
        check(False, f"two profiles: Career hub switcher ({e})")

    # Documents: resumes grouped by profile, and an upload asks whose it is.
    try:
        app.goto(base + "#documents"); app.wait_for_selector(".doc-group", timeout=8000)
        heads = app.locator(".doc-group-head").all_inner_texts()
        check(any(h.startswith("DS") for h in heads) and any(h.startswith("Product") for h in heads), f"two profiles: Documents groups resumes by profile ({heads})")
        app.click(".doc-card.new")
        app.wait_for_selector("[data-choice=use]", timeout=5000)
        check("Use for DS" in app.inner_text("[data-choice=use]") and app.locator("[data-choice=new]").count() == 1,
              "two profiles: a new resume asks: use for the profile shown, or a new profile")
        app.click("dialog button:has-text('Cancel')")
    except Exception as e:
        check(False, f"two profiles: Documents grouping and upload choice ({e})")

    # Autopilot Start: the choice's click opens the run's tab; best fit tags each job with its profile.
    pm_url = "https://jobs.lever.co/northwind/pm-1"
    sw.evaluate("""async ([a, b]) => chrome.storage.local.set({ queue: { items: [
        { url: a, title: 'Product Manager Intern', company: 'Northwind', status: 'pending' },
        { url: b, title: 'Data Science Intern', company: 'Northwind', status: 'pending' }], running: false, currentIndex: -1, tabId: null } })""", [pm_url, ds_url])
    run_tab = None
    try:
        app.goto(base + "#autopilot"); app.reload()
        app.get_by_role("button", name=re.compile("Start Autopilot")).first.click()
        app.wait_for_selector(".menu button:has-text('Best fit for each job')", timeout=5000)
        check(app.locator(".menu button").all_inner_texts() == ["Best fit for each job", "Product", "DS"], "two profiles: Start asks which profile to use")
        app.click(".menu button:has-text('Best fit for each job')")
        for _ in range(80):
            qs = sw.evaluate("async () => (await chrome.storage.local.get('queue')).queue")
            if qs.get("running") and qs.get("tabId"): run_tab = qs["tabId"]; break
            app.wait_for_timeout(250)
        made = sw.evaluate("async (id) => id != null && !!(await chrome.tabs.get(id).catch(() => null))", run_tab)
        check(made, "two profiles: the click on Best fit runs the job in the tab it opened")
        qs = sw.evaluate("async () => (await chrome.storage.local.get('queue')).queue")
        check([i.get("profileId") for i in qs["items"]] == ["p-prod", "p-ds"], f"two profiles: best fit tags the PM job Product and the DS job DS ({[i.get('profileId') for i in qs['items']]})")
        if made:
            rp = ctx.new_page()
            rp.goto(f"chrome-extension://{ext_id}/src/sidepanel/sidepanel.html?tabId={run_tab}")
            try:
                rp.wait_for_selector("#tab-queue.active", timeout=8000)
                check(True, "two profiles: the run's side panel opens on the Autopilot tab")
            except Exception:
                check(False, "two profiles: the run's side panel opens on the Autopilot tab")
            rp.close()
    except Exception as e:
        check(False, f"two profiles: Autopilot Start choice ({e})")
    for _ in range(60):
        qs = sw.evaluate("async () => (await chrome.storage.local.get('queue')).queue")
        if qs["items"] and qs["items"][0]["status"] in ("review", "error"): break
        app.wait_for_timeout(250)
    send(app, {"type": "queueStop"})
    sw.evaluate("async (id) => { await chrome.storage.local.set({ queue: { items: [], running: false, currentIndex: -1, tabId: null } }); if (id != null) await chrome.tabs.remove(id).catch(() => {}); }", run_tab)

    # Workday My Experience for the DS job: exactly DS's two jobs, in DS's order.
    wd_url = "https://acme.wd5.myworkdayjobs.com/External/job/Remote/ExpLive_R6/apply"
    send(app, {"type": "setJobProfile", "url": wd_url, "profileId": "p-ds"})
    wd = ctx.new_page()
    wd.goto(wd_url); wd.wait_for_timeout(1200)
    sw.evaluate("async (u) => { const [tab] = await chrome.tabs.query({ url: u }); return chrome.tabs.sendMessage(tab.id, { type: 'oa:fill' }); }", wd_url)
    wd.wait_for_timeout(500)
    titles = wd.eval_on_selector_all("[id$='--jobTitle']", "els => els.map(e => e.value)")
    check(titles == ["Research Assistant", "Data Engineer Intern"], f"two profiles: Workday fills My Experience with exactly DS's jobs ({titles})")
    wd.close()

    sw.evaluate("(s) => chrome.storage.local.set(s)", saved)

# ---------- The resume editor (made-up profile, one profile) ----------
ED_EXPERIENCE = [
    {"id": "x-ed1", "title": "Support Engineer", "company": "Litware Inc", "location": "Remote", "start": "Jan 2026", "end": "Present", "bullets": ["Answered 40 tickets a week"]},
    {"id": "x-ed2", "title": "IT Intern", "company": "Tailspin Toys", "location": "Austin", "start": "Jun 2025", "end": "Aug 2025", "bullets": ["Imaged 200 laptops"]},
]
ED_JOB = "https://boards.greenhouse.io/litware/jobs/5151"

def editor_checks(ctx, sw, ext_id, check, app, base):
    shared = {k: v for k, v in PROFILE.items() if k not in ("resumeText", "school", "gradYear", "currentCompany")}
    seed = {
        "profile": {**shared, "firstName": "Riley", "lastName": "Park",
                    "education": [{"id": "e-ed1", "school": "Lakeside College", "degree": "Bachelor's", "major": "Computer Science", "start": "Aug 2022", "end": "May 2026", "gpa": "", "bullets": []}],
                    "experience": ED_EXPERIENCE, "projects": [], "other": [], "answers": [], "preferences": {"companies": []}},
        "profiles": {"active": "p-ed", "marksVersion": 1, "list": [
            {"id": "p-ed", "name": "My profile", "picks": {"education": ["e-ed1"], "experience": ["x-ed1", "x-ed2"], "projects": [], "other": []}, "bullets": {},
             "skills": [{"label": "", "items": ["SQL"]}], "preferences": {}, "resumeDocId": None, "letter": None, "template": "modern", "notes": "", "createdAt": 1, "builtNoteSeen": False}]},
        "documents": [],
        "settings": {**SETTINGS, "autoTailor": False, "tailorOnFill": False, "tailorFromCv": False},
    }
    saved = sw.evaluate("() => chrome.storage.local.get(['profile', 'profiles', 'documents', 'settings'])")
    sw.evaluate("(s) => chrome.storage.local.set(s)", seed)
    send = lambda pg, m: pg.evaluate("async (m) => (await chrome.runtime.sendMessage(m)).data", m)
    view = lambda: send(app, {"type": "getProfile", "profileId": "p-ed"})
    pdf_text = lambda b64: __import__("base64").b64decode(b64).decode("latin1") if b64 else ""
    shown_src = "() => document.querySelector('.ed-dialog .ed-pdf:not(.ed-loading)')?.src || ''"
    new_src = "(s) => { const f = document.querySelector('.ed-dialog .ed-pdf:not(.ed-loading)'); return !!f && f.src !== s; }"
    gh_url = "https://boards.greenhouse.io/litware/jobs/4242"

    # Career hub: the one-time note opens the editor; a bullet typed there lands in the profile and the preview.
    try:
        app.goto(base + "#profile"); app.reload()
        app.wait_for_selector(".built-note", timeout=8000)
        check(app.locator(".built-note").count() == 1, "editor: the Career hub shows the one-time note")
        before = send(app, {"type": "getResumeFile", "url": gh_url})
        app.click(".built-note button:has-text('Open editor')")
        app.wait_for_selector(".ed-dialog[open] .ed-pdf:not(.ed-loading)", timeout=15000)
        check("Resume · My profile" in app.inner_text(".ed-dialog .ed-top h2"), "editor: the dialog names the profile")
        src0 = app.evaluate(shown_src)
        app.click(".ed-dialog .ed-rich[data-entry='x-ed1'][data-index='0']")
        app.keyboard.press("End"); app.keyboard.type(" quickly")
        ok = False
        for _ in range(8):
            app.wait_for_timeout(250)
            if view()["experience"][0]["bullets"][0].endswith("quickly"): ok = True; break
        check(ok, f"editor: typing into a bullet saves it to the profile within 2s ({view()['experience'][0]['bullets'][0]!r})")
        app.wait_for_function(new_src, arg=src0, timeout=8000)
        check(True, "editor: the preview is drawn again after an edit")
        src1 = app.evaluate(shown_src)
        app.select_option(".ed-dialog select[aria-label=Template]", "jakes")
        app.wait_for_function(new_src, arg=src1, timeout=10000)
        check(view().get("template") == "jakes", "editor: picking Jake's saves the profile's template and redraws the preview")
        app.click(".ed-dialog .ed-top button:has-text('Done')")
        app.wait_for_function("() => !document.querySelector('.ed-dialog')", timeout=5000)
        after = send(app, {"type": "getResumeFile", "url": gh_url})
        text = pdf_text(after.get("base64"))
        check(after.get("base64") != before.get("base64") and "quickly" in text and "CMUSerif" in text,
              f"editor: autofill's resume is the edited one, in Jake's font ({'quickly' in text}, {'CMUSerif' in text})")
        app.reload(); app.wait_for_selector("button:has-text('Edit resume')", timeout=8000)
        check(app.locator(".built-note").count() == 0, "editor: the one-time note doesn't come back")
    except Exception as e:
        check(False, f"editor: Career hub editor ({e})")

    # A job's tailored resume, from Documents: facts can't be edited, wording can, and a link is a PDF link.
    app.evaluate("""async (u) => {
        const S = await import('/src/lib/storage.js'); const D = await import('/src/lib/resume-doc.js');
        const v = await S.getProfile({ profileId: 'p-ed' });
        const doc = D.resumeDoc(v);
        await S.saveJobArtifacts(u, { tailoredDoc: doc, tailoredText: D.docToText(doc), tailoredTemplate: 'modern', tailoredPdf: 'JVBERi0xLjQK',
            tailoredProfileId: 'p-ed', tailoredEdited: false, job: { title: 'Support Engineer', company: 'Litware' } }); }""", ED_JOB)
    art = lambda: app.evaluate("async (u) => (await import('/src/lib/storage.js')).getJobArtifacts(u)", ED_JOB)
    try:
        app.goto(base + "#documents"); app.reload()
        app.click("button[aria-label='Edit the resume for Litware']", timeout=8000)
        app.wait_for_selector(".ed-dialog[open] .ed-rich[data-entry='x-ed1']", timeout=10000)
        check("Litware" in app.inner_text(".ed-dialog .ed-top h2") and app.locator(".ed-dialog .ed-fields input").count() == 0,
              "editor: a tailored resume names the job and has no editable title or dates")
        line = ".ed-dialog .ed-rich[data-entry='x-ed1'][data-index='0']"
        app.click(line); app.keyboard.press("End"); app.keyboard.type(" now")
        app.evaluate("() => { window.prompt = () => 'https://riley.dev'; }")
        app.click(line); app.keyboard.press("Home"); app.keyboard.press("Shift+End")
        app.keyboard.press("Control+k")
        app.wait_for_timeout(1500)
        app.click(".ed-dialog .ed-top button:has-text('Done')")
        app.wait_for_function("() => !document.querySelector('.ed-dialog')", timeout=8000)
        a = art()
        bullet = a["tailoredDoc"]["sections"][1]["entries"][0]["bullets"][0] if a.get("tailoredDoc") else ""
        check(a.get("tailoredEdited") is True and "now" in bullet, f"editor: a tailored bullet edit saves the job's copy, hand-edited ({bullet!r})")
        check("](https://riley.dev)" in bullet and "/URI" in pdf_text(a.get("tailoredPdf")), "editor: Ctrl+K adds a link that's a link in the tailored PDF")
        check(not view()["experience"][0]["bullets"][0].endswith("now"), "editor: a tailored edit leaves the profile's bullet alone")
    except Exception as e:
        check(False, f"editor: tailored resume ({e})")

    # The side panel's Edit opens the editor in its own window.
    job = ctx.new_page()
    job.goto(ED_JOB); job.wait_for_timeout(1500); job.bring_to_front()
    tid = sw.evaluate("async () => (await chrome.tabs.query({ url: '*://*.greenhouse.io/litware/*' }))[0]?.id")
    pnl = ctx.new_page()
    pnl.goto(f"chrome-extension://{ext_id}/src/sidepanel/sidepanel.html?tabId={tid}")
    try:
        pnl.wait_for_selector("#tailored:not([hidden])", timeout=10000)
        pnl.click("#tailored summary")
        with ctx.expect_page(timeout=8000) as win:
            pnl.click("#edit-tailored")
        popup = win.value
        popup.wait_for_load_state()
        check("#edit/tailored/" in popup.url, f"editor: the side panel's Edit opens a window on the tailored resume ({popup.url})")
        popup.wait_for_selector(".ed-dialog[open]", timeout=10000)
        check(True, "editor: the window shows the editor")
        popup.close()
    except Exception as e:
        diag = pnl.evaluate("""async (u) => ({ site: document.getElementById('site')?.textContent, actions: !document.getElementById('actions').hidden,
            unsupported: !document.getElementById('unsupported')?.hidden, art: Object.keys((await chrome.runtime.sendMessage({ type: 'getArtifacts', url: u })).data || {}) })""", ED_JOB)
        check(False, f"editor: side panel Edit ({e}) {diag} tab={tid} url={job.url}")
    pnl.close(); job.close()

    sw.evaluate("(s) => chrome.storage.local.set(s)", saved)

MAIL_REQUESTS = []  # full request paths (with query) under /mail/

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split("?")[0]
        if path.startswith("/mail/"):
            MAIL_REQUESTS.append(self.path)
            body, ctype = None, "text/plain"
            if path == "/mail/u/0/feed/atom":
                body, ctype = GMAIL_FEED, "application/atom+xml"
            elif path == "/mail/u/0/" and "view=pt" in self.path:
                body, ctype = GMAIL_PRINT, "text/html"
            self.send_response(200 if body else 404)
            self.send_header("content-type", ctype)
            self.end_headers()
            self.wfile.write((body or "not found").encode())
            return
        if path.startswith("/ip3/"):
            body = ICONS.get(path) or png(48, (200, 200, 200))  # the real 404 carries a full-size placeholder
            self.send_response(200 if path in ICONS else 404)
            self.send_header("content-type", "image/png")
            self.end_headers()
            self.wfile.write(body)
            return
        if path in JSON_PAGES:
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.send_header("access-control-allow-origin", "*")  # like SmartRecruiters' public API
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
    with sync_playwright() as p, tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as udd, tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as ext_copy:
        # Gmail access is an optional host permission, which needs a click on a browser dialog to grant, so
        # headless can't. Load a temporary copy whose manifest lists it under host_permissions. The repo's
        # manifest.json is never touched.
        shutil.copytree(os.path.join(ROOT, "src"), os.path.join(ext_copy, "src"))
        with open(os.path.join(ROOT, "manifest.json"), encoding="utf-8") as f:
            manifest = json.load(f)
        manifest["host_permissions"] += ["https://mail.google.com/*", f"https://{AUTO_HOST}/*"]
        with open(os.path.join(ext_copy, "manifest.json"), "w", encoding="utf-8") as f:
            json.dump(manifest, f, indent=2)
        ctx = p.chromium.launch_persistent_context(udd, headless=True, channel="chromium", ignore_https_errors=True, args=[
            f"--disable-extensions-except={ext_copy}", f"--load-extension={ext_copy}",
            f"--host-resolver-rules=MAP job-boards.greenhouse.io 127.0.0.1:{port}, MAP jobs.lever.co 127.0.0.1:{port}, "
            f"MAP raw.githubusercontent.com 127.0.0.1:{port}, MAP boards-api.greenhouse.io 127.0.0.1:{port}, "
            f"MAP icons.duckduckgo.com 127.0.0.1:{port}, MAP jobs.ashbyhq.com 127.0.0.1:{port}, "
            f"MAP acme.wd5.myworkdayjobs.com 127.0.0.1:{port}, MAP mail.google.com 127.0.0.1:{port}, "
            f"MAP jobs.smartrecruiters.com 127.0.0.1:{port}, MAP api.smartrecruiters.com 127.0.0.1:{port}, MAP {ORC_HOST} 127.0.0.1:{port}, MAP {SF_HOST} 127.0.0.1:{port}, MAP {AUTO_HOST} 127.0.0.1:{port}, " + ", ".join(f"MAP {h} 127.0.0.1:{port}" for h in BIG_TECH_HOSTS),
            "--ignore-certificate-errors", "--no-proxy-server"], env={k: v for k, v in os.environ.items() if "proxy" not in k.lower()})
        ctx.route("https://api.anthropic.com/**", mock_anthropic)

        sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker")
        ext_id = sw.url.split("/")[2]
        for pg in ctx.pages:
            if pg.url.startswith("chrome-extension://"): pg.close()
        # The seed is an old single profile: its first read migrates it, as after an update. Twice, so a
        # migration of the empty install profile that was under way can't write over the seed.
        seed = "async ([s, p]) => { await chrome.storage.local.set({settings: s, profile: p}); await chrome.storage.local.remove('profiles'); }"
        sw.evaluate(seed, [SETTINGS, PROFILE])
        sw.evaluate("() => new Promise((r) => setTimeout(r, 300))")
        sw.evaluate(seed, [SETTINGS, PROFILE])

        # ---------- Greenhouse: manual fill via the side panel message ----------
        page = ctx.new_page()
        page.goto("https://job-boards.greenhouse.io/acme/jobs/1")
        page.wait_for_timeout(1200)
        # Only "Tailor in Autopilot" on: a manual Autofill fills but never tailors.
        sw.evaluate("([s]) => chrome.storage.local.set({settings: {...s, tailorOnFill: false}})", [SETTINGS])
        sw.evaluate("""async () => {
            const [tab] = await chrome.tabs.query({url: "https://job-boards.greenhouse.io/*"});
            return await chrome.tabs.sendMessage(tab.id, {type: "oa:fill"});
        }""")
        check(not any("Tailor" in c for c in llm_calls), "manual fill with only the Autopilot switch on doesn't tailor")
        sw.evaluate("([s]) => chrome.storage.local.set({settings: s})", [SETTINGS])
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
        # A combined Race/Ethnicity list: Hispanic = Yes picks Hispanic or Latino, not the race's Decline.
        check(page.eval_on_selector("#race", "e => e.options[e.selectedIndex].text") == "Hispanic or Latino", "EEO combined race/ethnicity picks Hispanic or Latino")
        check(page.eval_on_selector("#resume", "e => e.files.length === 1 && e.files[0].name.endsWith('.pdf')"), "resume PDF attached")
        check("Acme" in v("#why"), "AI answered essay question")
        check(page.eval_on_selector("#years", "e => e.options[e.selectedIndex].text") == "2030", "AI picked graduation year option")
        check(not page.eval_on_selector("#consent", "e => e.checked"), "consent checkbox left for user")
        check(page.eval_on_selector("#consent", "e => !!e.closest('.oa-missing')"), "consent highlighted as missing")
        check(page.url.endswith("/jobs/1"), "did NOT auto-submit")
        check(any("Tailor" in c for c in llm_calls), "resume was tailored")
        # Tailoring again from the side panel swaps the new PDF into the upload box that's already filled.
        size_before = page.eval_on_selector("#resume", "e => e.files[0]?.size || 0")
        att = sw.evaluate("""async () => {
            const [tab] = await chrome.tabs.query({url: "https://job-boards.greenhouse.io/*"});
            const key = "job:greenhouse.io/jobs/1"; // one key per Greenhouse job id, whatever the host
            const art = (await chrome.storage.local.get(key))[key] || {};
            await chrome.storage.local.set({[key]: {...art, tailoredPdf: btoa("%PDF-1.4 retailored " + "x".repeat(50))}});
            const cover = await chrome.tabs.sendMessage(tab.id, {type: "oa:attach", what: "cover"});
            return { resume: await chrome.tabs.sendMessage(tab.id, {type: "oa:attach", what: "resume"}), cover };
        }""")
        size_after = page.eval_on_selector("#resume", "e => e.files[0]?.size || 0")
        check(att["resume"].get("attached") and page.eval_on_selector("#resume", "e => e.files.length") == 1 and size_after != size_before,
              f"re-tailored resume replaces the attached one ({att['resume']}, {size_before} -> {size_after})")
        check(att["cover"].get("ok") and not att["cover"].get("attached"), f"no cover letter here: nothing attached ({att['cover']})")
        page.screenshot(path="/tmp/oa-greenhouse.png", full_page=True)

        # "Didn't work on this page?": the outline marks a field the user changed after the fill, and
        # holds no value at all (profile, typed text, or the AI's essay).
        why_text = v("#why")
        page.fill("#first_name", "Changed")
        gh_tab = sw.evaluate("""async () => (await chrome.tabs.query({url: "https://job-boards.greenhouse.io/*"}))[0].id""")
        outline = sw.evaluate("async (id) => chrome.tabs.sendMessage(id, {type: 'oa:outline'})", gh_tab) or {}
        by_label = {f["label"]: f for f in outline.get("fields", [])}
        st = lambda prefix: next((f["status"] for l, f in by_label.items() if l.startswith(prefix)), None)
        check(st("First Name") == "changed", f"report: a field changed after the fill reads changed ({st('First Name')})")
        check(st("Email") == "filled", f"report: a field still as filled reads filled ({st('Email')})")
        check(st("I certify") == "missing", f"report: the consent box left for the user reads missing ({st('I certify')})")
        check(st("Why do you want") == "ai", f"report: the AI's answer reads ai ({st('Why do you want')})")
        dumped = json.dumps(outline)
        leaked = [s for s in ["Aydan", "Gonzalez", "aydan@example.com", "linkedin.com/in/aydan", "Changed", why_text[:40]] if s and s in dumped]
        check(outline.get("v") == 1 and not leaked, f"report: the outline holds no values (leaked: {leaked})")
        rp = ctx.new_page()
        rp.goto(f"chrome-extension://{ext_id}/src/sidepanel/sidepanel.html?tabId={gh_tab}")
        try:
            rp.wait_for_selector("#checklist:not([hidden])", timeout=5000)
            rp.click("#report-page")
            rp.wait_for_selector("#fb-outline", timeout=3000)
            preview = rp.inner_text("#fb-outline")
            check("First Name · text · changed" in preview and rp.is_enabled("#fb-download"), f"report: the side panel shows the outline with a download ({preview[:80]!r})")
        except Exception as e:
            check(False, f"report: the side panel's report link works ({e})")
        # Re-add resume puts the job's resume back into the form's upload box; no cover letter here, so
        # no Re-add cover letter. With one profile there's no switcher.
        try:
            rp.reload()
            rp.wait_for_selector("#readd-resume:not([hidden])", timeout=5000)
            check(rp.eval_on_selector("#readd-cover", "e => e.hidden") and rp.eval_on_selector("#profile-pick", "e => e.hidden"),
                  "side panel: Re-add cover letter hidden without a letter, and no profile switcher with one profile")
            page.evaluate("() => { const i = document.getElementById('resume'); i.value = ''; }")
            rp.click("#readd-resume")
            rp.wait_for_function("() => /added to the form/.test(document.getElementById('apply-status').textContent)", timeout=8000)
            check(page.eval_on_selector("#resume", "e => e.files.length") == 1, f"side panel: Re-add resume attaches the file ({rp.inner_text('#apply-status')!r})")
        except Exception as e:
            check(False, f"side panel: Re-add resume works ({e})")
        rp.close()
        page.fill("#first_name", "Aydan")

        # A search box elsewhere on the page isn't the application: submitting it arms nothing.
        page.evaluate("""() => {
            const f = document.createElement('form');
            f.id = 'site-search';
            f.innerHTML = '<input name=q>';
            f.onsubmit = (e) => e.preventDefault();
            document.body.append(f);
            f.requestSubmit();
        }""")
        page.wait_for_timeout(300)
        check(page.evaluate("() => sessionStorage.getItem('oaPendingSubmit')") is None, "a search form's submit isn't an application submit")
        page.evaluate("() => document.getElementById('site-search').remove()")

        # The user reviews, then submits with the side panel's Submit application (the message it sends).
        submit = lambda confirm: sw.evaluate("""async (confirm) => {
            const [tab] = await chrome.tabs.query({url: "https://job-boards.greenhouse.io/*"});
            return chrome.tabs.sendMessage(tab.id, {type: "oa:submit", confirm});
        }""", confirm)
        r = submit(True)
        check(not r.get("ok") and any("certify" in m for m in r.get("missing", [])) and page.url.endswith("/jobs/1"),
              f"Submit application refuses while a required field (consent) is empty ({r.get('error')!r})")
        page.check("#consent")
        r = submit(False)
        page.wait_for_timeout(300)
        check(r.get("ok") and r.get("ready") and page.url.endswith("/jobs/1") and page.evaluate("() => sessionStorage.getItem('oaPendingSubmit')") is None,
              f"first press only checks the form and asks to confirm, nothing sent ({r})")
        r = submit(True)
        check(r.get("ok") and r.get("submitted"), f"second press submits ({r})")
        page.wait_for_timeout(2500)
        tracker = sw.evaluate("async () => (await chrome.storage.local.get('tracker')).tracker")
        gh = [t for t in tracker if "greenhouse" in t["url"]]
        check(gh and gh[0]["status"] == "Applied", "tracker marked Greenhouse job Applied")
        check(gh and gh[0].get("title") == "Machine Learning Intern", "tracker kept job title")
        # "Application sent" pop-up in the middle of the page, then the tab closes on its own.
        popup = page.locator("#oa-submitted .card")
        check(popup.count() == 1 and "Application sent" in popup.inner_text(), "submit shows the Application sent pop-up")
        text = popup.inner_text() if popup.count() else ""
        check("Machine Learning Intern" in text and "applied today" in text and "Open tracker" in text, f"pop-up shows the job, today's count, and actions ({text!r})")
        box = popup.bounding_box() if popup.count() else None
        vw = page.viewport_size["width"] if page.viewport_size else 0
        check(box and abs((box["x"] + box["width"] / 2) - vw / 2) < 4, "pop-up is centered")
        try:
            page.wait_for_event("close", timeout=9000)
            check(True, "tab closes after the countdown")
        except Exception:
            check(False, "tab closes after the countdown")
            page.close()

        # ---------- Lever: queue / auto-apply run ----------
        # Only "Tailor in Autopilot" on: the run still tailors.
        sw.evaluate("([s]) => chrome.storage.local.set({settings: {...s, tailorOnFill: false}})", [SETTINGS])
        tailors_before_run = sum("Tailor" in c for c in llm_calls)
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
            check(sum("Tailor" in c for c in llm_calls) > tailors_before_run, "Autopilot tailors with only the Autopilot switch on")
            sw.evaluate("([s]) => chrome.storage.local.set({settings: s})", [SETTINGS])
            qstate = sw.evaluate("async () => (await chrome.storage.local.get('queue')).queue")
            check(qstate["items"][0]["status"] == "review", "queue item waiting for review (no auto-submit)")
            check("/apply" in lever.url, "lever not auto-submitted")
            # Pause, fix something by hand, Resume: the same page carries on, with the fix kept.
            url_before = lever.url
            ext.evaluate("() => chrome.runtime.sendMessage({type: 'queueStop'})")
            lever.fill("input[name=phone]", "555-0199")
            lever.fill("input[name=org]", "")  # emptied: Resume's fill puts it back
            res = ext.evaluate("() => chrome.runtime.sendMessage({type: 'queueResume'})")
            lever.wait_for_timeout(2500)
            qstate = sw.evaluate("async () => (await chrome.storage.local.get('queue')).queue")
            check(res and res.get("ok") and not lever.is_closed() and lever.url == url_before and lv("input[name=phone]") == "555-0199"
                  and lv("input[name=org]") == "IPick.AI"
                  and qstate["items"][0]["status"] in ("running", "review") and not qstate.get("paused"),
                  f"autopilot: Resume keeps the page and what you typed ({res}, {lv('input[name=phone]')!r}, {qstate['items'][0]['status']})")
            # The side panel's Autopilot tab on the run's own tab: the Now card, then the queue rows.
            lever_tab = sw.evaluate("async () => (await chrome.tabs.query({url: 'https://jobs.lever.co/*'}))[0].id")
            sw.evaluate("""async () => { const k = 'job:jobs.lever.co/acme/abc-123'; const r = (await chrome.storage.local.get(k))[k] || {};
                await chrome.storage.local.set({ [k]: { ...r, match: { score: 77, verdict: 'apply', strengths: [], gaps: [], source: 'ai' } } });
                const { queue } = await chrome.storage.local.get('queue');
                queue.items[0].summary = { ...(queue.items[0].summary || {}), fields: [{ id: 'f3', label: 'Email', required: true, status: 'missing' }] };
                await chrome.storage.local.set({ queue }); }""")
            panel = ctx.new_page()
            panel.goto(f"chrome-extension://{ext_id}/src/sidepanel/sidepanel.html?tabId={lever_tab}")
            panel.wait_for_timeout(1200)
            panel.click("nav button[data-tab=queue]")
            panel.wait_for_timeout(800)
            now_text = panel.inner_text("#now") if panel.locator("#now").is_visible() else ""
            check("Data Science Intern" in now_text and "77" in now_text and "Email" in now_text, f"panel: the Now card shows the job, its fit score, and what it needs ({now_text[:120]!r})")
            row = panel.inner_text("#queue-list li") if panel.locator("#queue-list li").count() else ""
            check("Waiting for you" in row and "77" in row, f"panel: queue rows use the dashboard's words and show scores ({row[:120]!r})")
            if now_text:
                panel.click("#now .need-item")
                lever.wait_for_timeout(300)
                check(lever.eval_on_selector("[data-oa-id=f3]", "e => e.classList.contains('oa-flash') || !!e.closest('.oa-flash')"), "panel: a needs-you item brings its field into view")
                panel.click("#now-pause")
                panel.wait_for_timeout(600)
                check(panel.inner_text("#now-main").strip() == "Resume", f"panel: Pause turns the main button into Resume ({panel.inner_text('#now-main')!r})")
                panel.click("#now-main")
                lever.wait_for_timeout(2000)
                # Nothing left to fill on the last step: the card's Submit asks for a second press, where it shows.
                try:
                    panel.wait_for_function("() => document.getElementById('now-main')?.textContent === 'Submit application'", timeout=6000)
                    panel.click("#now-main")
                    panel.wait_for_timeout(800)
                    msg_text = panel.inner_text("#queue-msg") if panel.locator("#queue-msg").is_visible() else ""
                    check(panel.inner_text("#now-main").strip() == "Click again to submit" and "Click again" in msg_text,
                          f"panel: the Now card's first Submit press asks for a second one, in view ({panel.inner_text('#now-main')!r}, {msg_text!r})")
                except Exception as e:
                    item = sw.evaluate("async () => (await chrome.storage.local.get('queue')).queue.items[0]")
                    check(False, f"panel: the Now card offers Submit at the last step ({panel.inner_text('#now-main')!r}: status={item.get('status')} missing={(item.get('summary') or {}).get('missing')} needs={[f['label'] for f in (item.get('summary') or {}).get('fields', []) if f.get('status') == 'missing']})")
                # A job that hit an error offers Try again, with the error, instead of a stuck "Filling…".
                sw.evaluate("""async () => { const { queue } = await chrome.storage.local.get('queue');
                    Object.assign(queue.items[0], { status: 'error', error: 'The site didn\\'t move to the next step.' }); await chrome.storage.local.set({ queue }); }""")
                panel.reload(); panel.wait_for_timeout(1200)
                panel.click("nav button[data-tab=queue]"); panel.wait_for_timeout(800)
                check(panel.inner_text("#now-main").strip() == "Try again" and "move to the next step" in panel.inner_text("#now"),
                      f"panel: a job with an error offers Try again ({panel.inner_text('#now-main')!r})")
                sw.evaluate("""async () => { const { queue } = await chrome.storage.local.get('queue');
                    queue.items[0].status = 'review'; delete queue.items[0].error; await chrome.storage.local.set({ queue }); }""")
            panel.close()
            lever.screenshot(path="/tmp/oa-lever.png", full_page=True)
            lever.click("#btn-submit")
            lever.wait_for_selector("#oa-submitted .card", timeout=8000)
            check("Autopilot is opening the next job" in lever.inner_text("#oa-submitted .card"), "queue run: pop-up says Autopilot continues (no close countdown)")
            lever.wait_for_timeout(3000)
            qstate = sw.evaluate("async () => (await chrome.storage.local.get('queue')).queue")
            check(qstate["items"][0]["status"] == "applied", "queue item marked applied after user submit")
            check(qstate["running"] is False, "queue finished")

        # ---------- Queue: a posting that says "Thank you for applying" still goes on to the form ----------
        sw.evaluate("""async () => chrome.storage.local.set({queue: {items: [{url: "https://jobs.lever.co/acme/thx-1", status: "pending"}], running: false, currentIndex: -1, tabId: null}})""")
        ext.evaluate("() => chrome.runtime.sendMessage({type: 'queueStart'})")
        thx = None
        for _ in range(120):
            thx = next((pg for pg in ctx.pages if "/acme/thx-1/apply" in pg.url), None)
            if thx: break
            ext.wait_for_timeout(250)
        check(thx is not None, "queue: a posting that thanks you for applying isn't taken for a confirmation")
        if thx:
            thx.wait_for_function("() => document.querySelector('input[name=email]').value !== ''", timeout=15000)
            check(True, "queue: that posting's form gets filled")
            for _ in range(80):
                qs = sw.evaluate("async () => (await chrome.storage.local.get('queue')).queue")
                if qs["items"] and qs["items"][0]["status"] == "review": break
                ext.wait_for_timeout(250)
            ext.evaluate("() => chrome.runtime.sendMessage({type: 'queueStop'})")
            sw.evaluate("""async () => { const { tracker } = await chrome.storage.local.get('tracker');
                await chrome.storage.local.set({ tracker: (tracker || []).filter((t) => !/thx-1/.test(t.url)), queue: {items: [], running: false, currentIndex: -1, tabId: null} }); }""")
            thx.close()

        # ---------- Start Autopilot: the job's tab has its side panel, on the Autopilot tab ----------
        sw.evaluate("""async () => chrome.storage.local.set({queue: {items: [{url: "https://jobs.lever.co/acme/pnl-1", status: "pending"}], running: false, currentIndex: -1, tabId: null}})""")
        dash = ctx.new_page()
        dash.goto(f"chrome-extension://{ext_id}/src/app/app.html#autopilot")
        dash.get_by_role("button", name=re.compile("Start Autopilot")).first.click()
        run_tab = None
        for _ in range(80):
            qs = sw.evaluate("async () => (await chrome.storage.local.get('queue')).queue")
            if qs.get("running") and qs.get("tabId"): run_tab = qs["tabId"]; break
            dash.wait_for_timeout(250)
        made = sw.evaluate("async (id) => id != null && !!(await chrome.tabs.get(id).catch(() => null))", run_tab)
        check(made, "Start Autopilot runs the job in the tab its click opened")
        if made:
            pnl = ctx.new_page()
            pnl.goto(f"chrome-extension://{ext_id}/src/sidepanel/sidepanel.html?tabId={run_tab}")
            try:
                pnl.wait_for_selector("#tab-queue.active", timeout=8000)
                check(True, "the run's side panel opens on the Autopilot tab")
            except Exception:
                check(False, "the run's side panel opens on the Autopilot tab")
            check(pnl.inner_text("nav button[data-tab=queue]").strip().startswith("Autopilot"), "the panel's queue tab is called Autopilot")
            pnl.close()
        for _ in range(80):
            qs = sw.evaluate("async () => (await chrome.storage.local.get('queue')).queue")
            if qs["items"] and qs["items"][0]["status"] == "review": break
            dash.wait_for_timeout(250)
        dash.evaluate("() => chrome.runtime.sendMessage({type: 'queueStop'})")
        sw.evaluate("""async (id) => { const { tracker } = await chrome.storage.local.get('tracker');
            await chrome.storage.local.set({ tracker: (tracker || []).filter((t) => !/pnl-1/.test(t.url)), queue: {items: [], running: false, currentIndex: -1, tabId: null} });
            if (id != null) await chrome.tabs.remove(id).catch(() => {}); }""", run_tab)
        dash.close()

        # ---------- Feedback: a filled-in email the user sends themselves ----------
        def feedback_check(pg, where):
            try:
                pg.fill("#fb-message", "Autofill missed my phone number")
                details = pg.inner_text("#fb-details-list")
                check("OpenApply " in details and "?" not in details, f"{where}: feedback shows exactly the details it adds ({details!r})")
                with ctx.expect_page(timeout=8000) as mail_info:
                    pg.click("#fb-gmail")
                mail = mail_info.value
                murl = mail.url
                check(murl.startswith("https://mail.google.com/mail/u/0/?view=cm") and "to=ayedgondrop%40gmail.com" in murl, f"{where}: Open email opens a Gmail draft to the owner ({murl[:90]})")
                mail.close()
            except Exception as e:
                check(False, f"{where}: feedback works ({e})")
        fbp = ctx.new_page()
        fbp.goto(f"chrome-extension://{ext_id}/src/sidepanel/sidepanel.html")
        try:
            fbp.click("#open-feedback", timeout=5000)
            check(fbp.is_disabled("#fb-gmail"), "feedback: Open email waits for a message")
        except Exception as e:
            check(False, f"side panel has a Feedback button ({e})")
        feedback_check(fbp, "side panel")
        fbp.close()
        fbd = ctx.new_page()
        fbd.goto(f"chrome-extension://{ext_id}/src/app/app.html#profile/settings")
        try:
            fbd.get_by_role("button", name="Send feedback").click(timeout=8000)
        except Exception as e:
            check(False, f"Settings has Send feedback ({e})")
        feedback_check(fbd, "settings")
        fbd.close()

        # ---------- No key: Chrome's built-in AI answers, and Autopilot holds the submit ----------
        # Playwright's Chromium has no model, so LanguageModel is faked in the service worker. Auto-submit
        # and auto-tailor are on: the run must neither submit the built-in answers nor tailor without a key.
        sw.evaluate("""async () => { const { settings } = await chrome.storage.local.get('settings');
            await chrome.storage.local.set({ settings: { ...settings, keys: {}, autoSubmit: true, autoTailor: true },
              queue: {items: [{url: "https://jobs.lever.co/acme/nokey-1", status: "pending"}], running: false, currentIndex: -1, tabId: null} });
            globalThis.__nativeLM = globalThis.LanguageModel;
            globalThis.LanguageModel = { availability: async () => 'available', create: async () => ({ contextWindow: 100000, contextUsage: 0,
              measureContextUsage: async () => 10, destroy() {},
              prompt: async (text) => JSON.stringify({ answers: [...text.matchAll(/"id":\\s*"([^"]+)"/g)].map((m) => ({ id: m[1], value: 'I like building data tools.' })) }) }) }; }""")
        ext.evaluate("() => chrome.runtime.sendMessage({type: 'queueStart'})")
        nk = None
        for _ in range(120):
            nk = next((pg for pg in ctx.pages if "/acme/nokey-1/apply" in pg.url), None)
            if nk: break
            ext.wait_for_timeout(250)
        check(nk is not None, "no key: Autopilot opened the form")
        if nk:
            try:
                nk.wait_for_function("() => document.querySelector('textarea[name=why]').value !== ''", timeout=20000)
                answered = nk.eval_on_selector("textarea[name=why]", "e => e.value")
            except Exception:
                answered = ""
            check(answered == "I like building data tools.", f"no key: Chrome's built-in AI answered the question ({answered!r})")
            nk.wait_for_timeout(3000)
            item = sw.evaluate("async () => (await chrome.storage.local.get('queue')).queue.items[0]")
            missing = (item.get("summary") or {}).get("missing") or []
            check("/nokey-1/apply" in nk.url and item.get("status") == "review" and "Check the AI answers: made without an API key" in missing,
                  f"no key: auto-submit on, but Autopilot stops for review on built-in answers ({nk.url}, {item.get('status')}, {missing})")
            art = sw.evaluate("async () => (await chrome.storage.local.get('job:jobs.lever.co/acme/nokey-1'))['job:jobs.lever.co/acme/nokey-1'] || {}")
            check(not art.get("tailoredText"), "no key: auto-tailor doesn't run on the built-in model")
            nk_tab = sw.evaluate("async () => (await chrome.tabs.query({url: 'https://jobs.lever.co/acme/nokey-1/*'}))[0].id")
            nkp = ctx.new_page()
            nkp.goto(f"chrome-extension://{ext_id}/src/sidepanel/sidepanel.html?tabId={nk_tab}")
            try:
                # The run's panel opens on its Autopilot tab, so the Apply tab's checklist is there but hidden.
                nkp.wait_for_selector("#checklist .local-note", state="attached", timeout=8000)
                note = nkp.text_content("#checklist .local-note") or ""
            except Exception:
                note = ""
            check("less accurate than an API key" in note and "Add a key" in note, f"no key: the side panel says the answers are less accurate ({note!r})")
            nkp.close()
            nk.close()
        # Same title as the Lever job the tracker checks below look up by title; take it back out.
        sw.evaluate("""async ([s]) => { globalThis.LanguageModel = globalThis.__nativeLM;
            const { tracker = [] } = await chrome.storage.local.get('tracker');
            await chrome.storage.local.set({ settings: s, queue: {items: [], running: false, currentIndex: -1, tabId: null},
              tracker: tracker.filter((t) => !t.url.includes('/nokey-1')) }); }""", [SETTINGS])

        # ---------- Dashboard Apply: opens the posting, goes to the form, fills it, never submits ----------
        # autoSubmit is on here on purpose: only Autopilot may submit, never Apply.
        sw.evaluate("([s]) => chrome.storage.local.set({settings: {...s, autoSubmit: true}})", [SETTINGS])
        ext.evaluate("""() => new Promise((r) => chrome.tabs.create({url: 'about:blank'}, (tab) =>
            chrome.runtime.sendMessage({type: 'applyTab', tabId: tab.id, url: 'https://jobs.lever.co/acme/apply-1'}, r)))""")
        ap = None
        for _ in range(120):
            ap = next((pg for pg in ctx.pages if "/acme/apply-1/apply" in pg.url), None)
            if ap: break
            ext.wait_for_timeout(250)
        check(ap is not None, "Apply went from the posting to the application form")
        if ap:
            try:
                ap.wait_for_function("() => document.querySelector('input[name=email]').value !== ''", timeout=20000)
                filled = True
            except Exception:
                filled = False
            check(filled and ap.eval_on_selector("input[name=resume]", "e => e.files.length") == 1, "Apply filled the form and attached the resume")
            ap.wait_for_timeout(3000)
            check(ap.url.endswith("/apply-1/apply"), f"Apply never submits, even with auto-submit on ({ap.url})")
            ap.close()
        sw.evaluate("([s]) => chrome.storage.local.set({settings: s})", [SETTINGS])
        # Same title as the Lever job the tracker checks below look up by title; take it back out.
        sw.evaluate("""async () => { const { tracker = [] } = await chrome.storage.local.get('tracker');
            await chrome.storage.local.set({ tracker: tracker.filter((t) => !t.url.includes('/apply-1')) }); }""")

        # ---------- Dashboard ----------
        app = ctx.new_page()
        # The corner reminder card would sit over buttons these tests click. It's hidden here and
        # checked on its own in the walkthrough section.
        app.add_init_script("""document.addEventListener('DOMContentLoaded', () => {
            const s = document.createElement('style'); s.id = 'e2e-no-nudge';
            s.textContent = '.nudge.floating { display: none !important; }'; document.head.append(s); });""")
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

        fit_calls_before = sum(1 for p, _ in llm_models if p.startswith("Score how well"))  # Autopilot's Now card scores its jobs too
        # A Bachelor's on the profile, so a PhD-only job is above its level (restored after the Jobs checks).
        degree_before = sw.evaluate("""async () => { const { profile } = await chrome.storage.local.get('profile');
            const before = profile.degree || ''; await chrome.storage.local.set({ profile: { ...profile, degree: 'Bachelor of Arts' } }); return before; }""")
        app.goto(base + "#jobs"); app.wait_for_selector(".job-row", timeout=15000)
        check(app.locator(".job-row", has_text="Umbrella").count() == 1 and app.locator(".job-row", has_text="Globex").count() == 1,
              f"jobs: a second list adds its jobs, and one already in Simplify's isn't shown twice (Globex rows: {app.locator('.job-row', has_text='Globex').count()})")
        titles = app.locator(".jr-title").all_inner_texts()
        check("Machine Learning Intern" in titles and "Closed Intern" not in titles, "jobs list loads community feed, skips inactive")
        # A PhD-only job is above the profile's Bachelor's: hidden behind a link that shows it.
        link = app.locator(".degree-link")
        check("Research Scientist Intern" not in titles and link.count() == 1 and "1 hidden: require a higher degree" in link.inner_text(),
              f"jobs: a job that requires a higher degree is hidden behind a link ({link.all_inner_texts()}, {titles})")
        link.click(); app.wait_for_timeout(200)
        check("Research Scientist Intern" in app.locator(".jr-title").all_inner_texts(), "jobs: the link shows jobs that require a higher degree")
        app.locator(".degree-link").click(); app.wait_for_timeout(200)
        check("Research Scientist Intern" not in app.locator(".jr-title").all_inner_texts(), "jobs: and hides them again")
        sw.evaluate("""async (d) => { const { profile } = await chrome.storage.local.get('profile'); await chrome.storage.local.set({ profile: { ...profile, degree: d } }); }""", degree_before)
        app.evaluate("""() => { window.__fitSeen = []; new MutationObserver(() => {
            const t = document.querySelector('.fit-box')?.innerText || '';
            if (t && window.__fitSeen[window.__fitSeen.length - 1] !== t) window.__fitSeen.push(t);
        }).observe(document.body, { childList: true, subtree: true, characterData: true }); }""")
        app.locator(".job-row", has_text="Machine Learning Intern").click()
        app.wait_for_selector(".kw-box", timeout=15000)
        summary = app.inner_text(".about-body")
        check("Experience with Python and PyTorch" in summary, "job summary pulls requirements from Greenhouse API")
        check("alert(1)" not in app.inner_html(".detail"), "posting HTML is sanitized")
        check("$40 - $50" in app.inner_text(".chips-row"), "salary chip from pay ranges")
        kw = app.inner_text(".kw-box")
        check("out of" in kw and "keywords found" in kw, "keyword match shown")
        check(app.locator(".chip-sk.have", has_text="Python").count() >= 1, "resume skills highlighted")
        # Company logos: a sharp icon replaces the initials; a tiny or missing one keeps them.
        app.wait_for_selector(".job-row .co-logo.has-img", timeout=10000)
        check(app.locator(".job-row", has_text="Globex").locator(".co-logo.has-img").count() == 1, "Globex shows its logo")
        app.wait_for_timeout(500)
        check(app.locator(".job-row", has_text="Initech").locator(".co-logo.has-img").count() == 0, "tiny icon falls back to initials")
        # Fit score runs on its own: instant local estimate, then the AI score replaces it.
        check(app.locator("text=Get AI fit score").count() == 0, "no fit score button")
        app.wait_for_selector(".fit-box .ring", timeout=5000)
        app.wait_for_function("() => document.querySelector('.fit-box')?.innerText.includes('AI fit score')", timeout=15000)
        check(app.inner_text(".fit-box .ring") == "82", "AI fit score shown automatically")
        seen = app.evaluate("window.__fitSeen")
        check(not any("Quick estimate" in t for t in seen) and any("Loading your fit score" in t for t in seen),
              f"fit shows Loading until the AI score, never a quick score first ({seen})")
        fit_models = [m for p, m in llm_models if p.startswith("Score how well")][fit_calls_before:]
        check(len(fit_models) == 1 and "haiku" in (fit_models[0] or ""), f"fit score used the quick model once ({fit_models})")
        shot("jobs")

        check(app.locator(".chip-sk", has_text="PyTorch").count() >= 1 and app.locator(".chip-sk", has_text="Docker").count() >= 1, "keywords found across list items")

        app.goto(base + "#matches"); app.wait_for_selector(".jd-title", timeout=15000)
        check(app.inner_text(".jd-title") in ("Machine Learning Intern", "Software Engineer Intern"), "matches shows a job")
        shot("matches")
        app.emulate_media(color_scheme="dark"); shot("matches-dark"); app.emulate_media(color_scheme="light")
        # Saved matches with nothing saved: an empty state, and no stray "null" text around it.
        app.click(".mode-btn"); app.click(".menu button:has-text('Saved jobs')")
        app.wait_for_selector(".empty-state")
        check("null" not in app.inner_text("#view"), f"no stray 'null' on the empty Saved matches view ({app.inner_text('#view')[:80]!r})")
        app.click(".mode-btn"); app.click(".menu button:has-text('For you')")
        app.wait_for_selector(".jd-title", timeout=15000)

        # Job alerts: a job the last alert named comes first in Matches, tagged New, once.
        na = ctx.new_page()
        na.goto(base + "#home"); na.wait_for_timeout(500)
        alerted = na.evaluate("""async () => {
            const { readJobsCache } = await import('/src/lib/jobs.js');
            const job = ((await readJobsCache())?.jobs || []).find((j) => j.title === 'Software Engineer Intern');
            if (job) await chrome.storage.local.set({ jobAlerts: { seen: ['x'], fresh: [job.id], lastCheck: null } });
            return job ? job.title : null; }""")
        try:
            na.goto(base + "#matches"); na.wait_for_selector(".jd-title", timeout=15000)
            check(alerted and na.inner_text(".jd-title") == alerted and na.locator(".new-tag").is_visible(), f"alerts: the alerted job leads Matches, tagged New ({alerted})")
            na.wait_for_timeout(300)
            left = na.evaluate("async () => (await chrome.storage.local.get('jobAlerts')).jobAlerts.fresh")
            check(left == [], f"alerts: opening Matches clears the New list ({left})")
            na.goto(base + "#profile/settings"); na.wait_for_selector("text=Job alerts", timeout=8000)
            row = na.locator(".setting-row", has_text="Job alerts")
            check(row.locator("[role=switch][aria-checked=true], input[type=checkbox]:checked").count() == 1, "alerts: Settings shows Job alerts, on")
        except Exception as e:
            check(False, f"alerts: Matches and Settings ({e})")
        na.close()

        # Cover letter: the button opens a pop-up with three steps; a template is picked, Next, Next, Write.
        app.click("button:has-text('Write a cover letter')")
        app.wait_for_selector(".lf-dialog[open] .lf-card")
        check(app.locator(".lf-card").count() >= 8, f"cover letter pop-up shows at least 8 templates ({app.locator('.lf-card').count()})")
        app.click(".lf-card[data-id=tformat]")
        check(app.get_attribute(".lf-card[data-id=tformat]", "aria-pressed") == "true" and app.locator(".lf-card[aria-pressed=true]").count() == 1, "picking a template selects only it")
        check("Step 1 of 3" in app.inner_text(".lf-step") and app.locator(".lf-back").is_hidden(), "the pop-up starts on step 1 with no Back")
        shot("cover-step1")
        app.click(".lf-next")
        check("Step 2 of 3" in app.inner_text(".lf-step") and app.locator(".lf-toggle").count() == 6, "Next goes to the header, length and tone step")
        shot("cover-step2")
        app.click(".lf-back"); check("Step 1 of 3" in app.inner_text(".lf-step"), "Back returns to the template step")
        app.click(".lf-next"); app.click(".lf-next")
        check("Write cover letter" in app.inner_text(".lf-next") and "T-format" in app.inner_text(".lf-summary"), "the last step sums up the choices and offers Write")
        check((app.locator(".lf-chip").count() > 0) == (app.locator(".lf-section h3:has-text('Focus on')").count() == 1), "Focus on shows only with resume entries to pick from")
        shot("cover-step3")
        app.click(".lf-next")
        app.wait_for_selector(".tailored-ready:has-text('T-format')", timeout=15000)
        try:
            app.wait_for_function("() => !document.querySelector('.lf-dialog')", timeout=3000); closed = True
        except Exception:
            closed = False
        check(closed, "the pop-up closes once the letter is written")
        app.click("button:has-text('Write a cover letter')"); app.wait_for_selector(".lf-dialog[open]")
        check("T-format" in app.inner_text(".lf-card[aria-pressed=true]"), "the pop-up reopens with the job's profile's last template")
        app.keyboard.press("Escape"); app.wait_for_timeout(200)
        check(app.locator(".lf-dialog").count() == 0, "Escape closes the pop-up")
        cover_prompt = next((p for p in reversed(llm_prompts) if p.startswith("Write the body of a cover letter")), "")
        check('Template "T-format"' in cover_prompt, "the letter is written in the picked template")

        # The real Apply button: a new tab goes to the job (through about:blank, after marking it for autofill).
        before = set(id(pg) for pg in ctx.pages)
        app.click(".jd-actions .btn.primary")
        opened = None
        for _ in range(40):
            opened = next((pg for pg in ctx.pages if id(pg) not in before and pg.url.startswith("https://")), None)
            if opened: break
            app.wait_for_timeout(250)
        check(opened is not None and any(h in opened.url for h in ("greenhouse.io", "example.com")), f"Apply opens the job in a new tab ({opened.url if opened else None})")
        panel_pages = [pg.url for pg in ctx.pages if "sidepanel.html?tabId=" in pg.url]
        print("INFO side panel pages after Apply:", panel_pages)
        for pg in ctx.pages:
            if id(pg) not in before and pg is not app: pg.close()

        # Next shows one "Loading match…" card, then the next job, not a card filling in piece by piece.
        app.evaluate("""() => { window.__sawLoading = false; new MutationObserver(() => {
            if (document.querySelector('.loading-card')?.textContent.includes('Loading match')) window.__sawLoading = true;
        }).observe(document.body, { childList: true, subtree: true }); }""")
        app.click(".pager .btn:has-text('Next')")
        app.wait_for_selector(".job-card .jd-title", timeout=15000)
        check(app.evaluate("window.__sawLoading"), "next match shows a Loading match card first")
        app.wait_for_selector(".job-card .jd-title", timeout=15000)
        check(app.locator(".loading-card").count() == 0, "then the whole match at once")

        # Every page opens the same way: title at the same spot, content lined up with the nav.
        spots = {}
        for route in ["home", "matches", "jobs", "autopilot", "tracker", "documents", "profile"]:
            app.goto(base + "#" + route); app.wait_for_selector(".page-title h1", timeout=15000); app.wait_for_timeout(300)
            spots[route] = app.evaluate("""() => { const t = document.querySelector('.page-title').getBoundingClientRect();
                const n = document.querySelector('.topnav-inner').getBoundingClientRect(); return [Math.round(t.top), Math.round(t.left - n.left)]; }""")
        check(len(set(map(tuple, spots.values()))) == 1, f"every page's title row sits at the same spot ({spots})")

        # Upload a resume PDF; the (mocked) AI reads it into the profile.
        app.goto(base + "#documents"); app.wait_for_selector(".doc-card.new")
        pdf_path = os.path.join(udd, "Aydan_Resume.pdf")
        with open(pdf_path, "wb") as f:
            f.write(b"%PDF-1.4\n% test\n%%EOF\n")
        with app.expect_file_chooser() as fc:
            app.click(".doc-card.new")
        fc.value.set_files(pdf_path)
        app.wait_for_function("() => document.querySelector('#toast')?.textContent.includes('Profile filled')", timeout=15000)
        prof = app.evaluate(VIEW_JS)
        check(prof["experience"][0]["company"] == "IPick.AI" and prof["school"] == "UC Berkeley", "resume PDF parsed into profile sections")
        check("## Experience" in prof["resumeText"] and "Built an LLM portfolio tool" in prof["resumeText"], "resume text generated from sections")
        docs = sw.evaluate("async () => (await chrome.storage.local.get('documents')).documents")
        check(len(docs) == 1 and docs[0]["isDefault"], "uploaded resume is the default document")
        check(bool(prof.get("resumePdf")) and prof["resumePdf"]["name"] == "Aydan_Resume", "the default resume is the profile's resume for autofill uploads")
        # A CV: its own kind of document, read into the shared history unpicked (the profile's entries
        # stay as they are). Put back after the CV checks, so its extra job doesn't reach later tests.
        before_cv = app.evaluate(SNAPSHOT_JS)
        app.goto(base + "#documents/cv"); app.wait_for_selector(".doc-card.new")
        check("CVs" in app.inner_text(".docs-top"), "Documents has a CVs tab")
        cv_path = os.path.join(udd, "Aydan_CV.pdf")
        with open(cv_path, "wb") as f:
            f.write(b"%PDF-1.4\n% cv\n%%EOF\n")
        with app.expect_file_chooser() as fc:
            app.click(".doc-card.new")
        fc.value.set_files(cv_path)
        app.wait_for_function("() => document.querySelector('#toast')?.textContent.includes('CV read')", timeout=15000)
        prof = app.evaluate(VIEW_JS)
        hist = sw.evaluate("async () => (await chrome.storage.local.get('profile')).profile.experience")
        cv_cos = [e["company"] for e in prof["cv"]["experience"]]
        check([e["company"] for e in hist] == ["IPick.AI", "Berkeley Lab"] and cv_cos == ["IPick.AI", "Berkeley Lab"],
              f"the CV's new job joins the history, the job it shares with the resume isn't added twice ({[e['company'] for e in hist]})")
        check([e["company"] for e in prof["experience"]] == ["IPick.AI"] and prof["currentCompany"] == "IPick.AI",
              f"the CV changes no profile's picks ({[e['company'] for e in prof['experience']]})")
        # Reading the same CV again adds nothing.
        app.wait_for_selector(".doc-card .default-star"); app.wait_for_timeout(300)
        app.evaluate("() => { const t = document.querySelector('#toast'); if (t) t.textContent = ''; }")
        app.locator(".doc-card", has=app.locator(".default-star")).locator(".icon-btn").click()
        app.click(".menu button:has-text('Read this CV again')")
        app.wait_for_function("() => document.querySelector('#toast')?.textContent.includes('CV read')", timeout=15000)
        hist = sw.evaluate("async () => (await chrome.storage.local.get('profile')).profile.experience")
        check(len(hist) == 2 and "already in your history" in app.inner_text("#toast"), f"reading the CV again adds no duplicates ({len(hist)} jobs)")
        # The setting, and a tailored resume built from the CV.
        app.goto(base + "#profile/settings"); app.wait_for_selector(".setting-row:has-text('Tailor from my whole history')")
        app.click(".setting-row:has-text('Tailor from my whole history') label.switch")
        app.wait_for_timeout(400)
        check(sw.evaluate("async () => (await chrome.storage.local.get('settings')).settings.tailorFromCv") is True, "the CV setting turns on from Settings")
        r = app.evaluate("(m) => chrome.runtime.sendMessage(m)", {"type": "tailor", "url": "https://jobs.lever.co/acme/cv-1", "job": {"title": "ML Intern", "company": "Acme", "description": "PyTorch ranking"}})
        art = (r or {}).get("data") or {}
        check(art.get("tailoredMode") == "cv" and "### ML Intern" in (art.get("tailoredText") or ""), f"with it on, the tailored resume is built from the CV ({(r or {}).get('error')})")
        sw.evaluate("""async () => { const { settings } = await chrome.storage.local.get('settings');
            await chrome.storage.local.set({ settings: { ...settings, tailorFromCv: false } }); }""")
        # Deleting the CV: its entries stay in the history (they're the user's), and the next CV isn't read.
        keys = sw.evaluate("""async () => { const { settings, documents } = await chrome.storage.local.get(['settings', 'documents']);
            await chrome.storage.local.set({ settings: { ...settings, keys: {} },
              documents: [...documents, { id: 'doc-cv2', kind: 'cv', name: 'Old_CV', base64: btoa('%PDF-1.4'), createdAt: 1, isDefault: false }] });
            return settings.keys; }""")
        app.goto(base + "#documents/cv"); app.wait_for_selector(".doc-card .default-star")
        app.locator(".doc-card", has=app.locator(".default-star")).locator(".icon-btn").click()
        cv_msgs = []
        parses_before = sum("Read the attached resume" in c for c in llm_calls)
        app.once("dialog", lambda d: (cv_msgs.append(d.message), d.accept()))
        app.click(".menu button:has-text('Delete')")
        app.wait_for_timeout(800)
        cv_now = app.evaluate(VIEW_JS)["cv"]
        docs_now = sw.evaluate("async () => (await chrome.storage.local.get('documents')).documents")
        check(cv_msgs and "stay in your history" in cv_msgs[0], f"deleting a CV says its entries stay ({cv_msgs})")
        check([e["company"] for e in cv_now.get("experience") or []] == ["IPick.AI", "Berkeley Lab"] and sum("Read the attached resume" in c for c in llm_calls) == parses_before,
              f"deleting the CV keeps its entries in the history and reads nothing ({len(cv_now.get('experience') or [])} entries)")
        check(not any(d["kind"] == "cv" and d["id"] != "doc-cv2" for d in docs_now) and any(d["id"] == "doc-cv2" and d["isDefault"] for d in docs_now), "the star moves to the next CV")
        sw.evaluate("""async (keys) => { const { settings, documents } = await chrome.storage.local.get(['settings', 'documents']);
            await chrome.storage.local.set({ settings: { ...settings, keys }, documents: documents.filter((d) => d.kind !== 'cv') }); }""", keys)
        app.evaluate(RESTORE_JS, before_cv)
        app.goto(base + "#documents")
        app.goto(base + "#documents"); app.wait_for_selector(".doc-grid")
        app.wait_for_timeout(500)
        yours_n, built_n = app.locator("section[aria-labelledby=docs-yours] .doc-card").count(), app.locator(".doc-card.built").count()
        check(yours_n == 2 and built_n == 1, f"your resumes: the built resume, then the New card and the upload ({yours_n} uploaded, {built_n} built)")
        tailored = app.locator(".tailor-list .tailor-row")
        check(tailored.count() >= 2, f"tailored for jobs: one row per job ({tailored.count()})")
        first = tailored.first
        check(first.locator(".tailor-file.resume").count() == 1 and first.locator(".tailor-title").inner_text().strip() != "",
              "a tailored row shows the job title and its resume")
        app.fill(".docs-top input[type=search]", "zzz-nothing")
        check(app.locator(".tailor-row").count() == 0 and "No tailored documents match" in app.inner_text(".page"), "search filters the tailored section")
        app.fill(".docs-top input[type=search]", "")
        # A second resume is only stored: it doesn't replace the profile or the default.
        parses_before = sum("Read the attached resume" in c for c in llm_calls)
        alt_path = os.path.join(udd, "Hardware_Resume.pdf")
        with open(alt_path, "wb") as f:
            f.write(b"%PDF-1.4\n% alt\n%%EOF\n")
        with app.expect_file_chooser() as fc:
            app.click(".doc-card.new")
        fc.value.set_files(alt_path)
        app.wait_for_function("() => document.querySelector('#toast')?.textContent.includes('Set it as default')", timeout=10000)
        app.wait_for_timeout(500)
        docs = sw.evaluate("async () => (await chrome.storage.local.get('documents')).documents")
        alt = next(d for d in docs if d["name"] == "Hardware_Resume")
        check(not alt["isDefault"] and sum("Read the attached resume" in c for c in llm_calls) == parses_before,
              "#24 a second resume is stored without overwriting the profile")
        resumes = [d for d in docs if d["kind"] == "resume"]
        check(not any(d.get("profileId") for d in resumes) and sum(1 for d in resumes if d["isDefault"]) == 1,
              f"with one profile, resumes stay untagged with one default ({[(d['name'], d.get('profileId'), d['isDefault']) for d in resumes]})")
        shot("documents")

        app.goto(base + "#profile"); app.wait_for_selector(".profile-name")
        check("Aydan Gonzalez" in app.inner_text(".profile-name"), "profile page shows name")
        check(app.locator(".profile-switch").count() == 0 and app.locator(".new-profile-link").count() == 1,
              "one profile: the Career hub shows no profile switcher, only a small New profile link")
        check("IPick.AI" in app.inner_text(".entries"), "work experience listed")
        # Edit skills: type a skill, press Enter, save.
        app.click("button[aria-label='Edit Skills']")
        app.wait_for_selector("dialog .chips-input input")
        inp = app.locator("dialog .chips-input input").first
        inp.click(); inp.type("Rust"); inp.press("Enter")
        inp.type("Go")  # typed but not Entered: should still be kept on Save
        app.click("dialog .modal-actions button:has-text('Save')")
        app.wait_for_timeout(600)
        skills = app.evaluate(VIEW_JS)["skills"]
        flat = [x for g in skills for x in g["items"]]
        check("Rust" in flat and "Go" in flat, f"skills editor saves new skills ({flat})")
        shot("profile")
        # Editing an entry changes it in the history (no copy left behind); with one profile, Delete removes
        # it from the history too, so it never fills a form again.
        hist_len = lambda: len(sw.evaluate("async () => (await chrome.storage.local.get('profile')).profile.experience || []"))
        n_hist = hist_len()
        first_id = app.evaluate(VIEW_JS)["experience"][0]["id"]
        app.locator(".entries li").first.locator("button[aria-label^='Edit']").click()
        app.wait_for_selector("dialog .form-grid input")
        loc = app.locator("dialog .form-grid input").nth(2)  # Location
        loc.fill("Berkeley, CA")
        app.click("dialog .modal-actions button:has-text('Save')")
        app.wait_for_timeout(600)
        v = app.evaluate(VIEW_JS)
        check(hist_len() == n_hist and v["experience"][0]["id"] == first_id and v["experience"][0]["location"] == "Berkeley, CA",
              f"editing an entry changes it in place ({hist_len()} vs {n_hist} in the history)")
        app.click("button.add-entry:has-text('experience')")
        app.wait_for_selector("dialog .form-grid input")
        app.locator("dialog .form-grid input").nth(0).fill("Temp Role")
        app.locator("dialog .form-grid input").nth(1).fill("Temp Co")
        app.click("dialog .modal-actions button:has-text('Save')")
        app.wait_for_timeout(600)
        check(hist_len() == n_hist + 1, "an added entry joins the history")
        app.once("dialog", lambda d: d.accept())
        app.click("button[aria-label='Delete Temp Role']")
        app.wait_for_timeout(600)
        check(hist_len() == n_hist and "Temp Co" not in app.inner_text(".entries"), f"with one profile, Delete removes the entry from the history ({hist_len()} vs {n_hist})")
        # One profile, no unpicked history: no "Not on this profile". An entry left in the history unpicked
        # (a deleted profile's) shows there, so it can be added back or deleted.
        n_off_before = app.locator(".card:has(h2:text-is('Work experience')) .not-here").count()
        sw.evaluate("""async () => { const { profile } = await chrome.storage.local.get('profile');
            await chrome.storage.local.set({ profile: { ...profile, experience: [...profile.experience, { id: 'x-left', title: 'Left Role', company: 'Left Co', bullets: [] }] } }); }""")
        app.goto(base + "#profile/personal"); app.goto(base + "#profile"); app.wait_for_selector(".profile-name")
        off = app.locator(".card:has(h2:text-is('Work experience')) .not-here")
        check(n_off_before == 0 and off.count() == 1 and "Not on this profile (1)" in off.inner_text() and app.locator(".profile-switch").count() == 0,
              "one profile: an unpicked history entry shows under Not on this profile, without a switcher")
        app.once("dialog", lambda d: d.accept())
        off.locator("summary").click()
        off.locator("button[aria-label='Delete Left Role everywhere']").click()
        app.wait_for_timeout(600)
        check(hist_len() == n_hist and app.locator(".not-here").count() == 0, "Delete everywhere removes it from the history")
        # Common questions: answer one in the Career hub.
        app.goto(base + "#profile/answers"); app.wait_for_selector(".qa-list .qa-row")
        check(app.locator(".qa-row", has_text="at least 18 years old").count() == 1, "common questions tab lists built-in questions")
        check(app.get_attribute("#qa-tab-yours", "aria-selected") == "true" and app.locator("#qa-tab-learned").count() == 1, "common questions has Your answers and Learned tabs")
        app.click("#qa-tab-learned")
        check(app.locator(".qa-row", has_text="at least 18 years old").count() == 0 and (app.locator(".qa-learned").count() > 0 or app.locator(".qa-empty").count() == 1), "the Learned tab shows only learned answers")
        app.click("#qa-tab-yours")
        app.locator(".qa-row", has_text="willing to travel for work").locator("select").select_option("Yes")
        app.click("button:has-text('Save answers')")
        app.wait_for_timeout(500)
        answers = sw.evaluate("async () => (await chrome.storage.local.get('profile')).profile.answers")
        check(any(a["q"] == "Are you willing to travel for work?" and a["a"] == "Yes" for a in answers), f"common question answer saved ({answers})")
        app.goto(base + "#profile/personal"); app.wait_for_selector("[name=needsSponsorship]")
        check(app.eval_on_selector("[name=needsSponsorship]", "e => e.value") == "No", "personal info loads eligibility")
        app.goto(base + "#profile/settings"); app.wait_for_selector("#key-anthropic")
        check(app.eval_on_selector("#key-anthropic", "e => e.value") == "sk-ant-test", "settings loads API key")
        check(app.locator(".provider-tile").count() == 3 and app.is_visible("#key-anthropic") and not app.is_visible("#key-openai"), "settings: three providers, only the picked one's key shows")
        app.click("label[for=provider-openai]")
        check(app.is_visible("#key-openai") and not app.is_visible("#key-anthropic") and "No key yet" in app.inner_text(".key-status"), "settings: picking a provider shows its key field and status")
        app.click("label[for=provider-anthropic]")
        # The key saves when you leave its box and is checked once (the Anthropic mock answers).
        app.fill("#key-anthropic", "sk-ant-test2"); app.press("#key-anthropic", "Tab")
        app.wait_for_function("() => /Key works|didn't|invalid|error/i.test(document.querySelector('#set-ai .key-status')?.textContent || '')", timeout=15000)
        st = sw.evaluate("async () => (await chrome.storage.local.get('settings')).settings")
        check(st["keys"]["anthropic"] == "sk-ant-test2" and "Key works" in app.inner_text("#set-ai .key-status"), f"settings: a pasted key saves on leaving the box and is checked ({app.inner_text('#set-ai .key-status')!r})")
        app.fill("#key-anthropic", "sk-ant-test"); app.press("#key-anthropic", "Tab"); app.wait_for_timeout(1500)
        # A key typed, then another provider's tile clicked: the key is checked as Anthropic's (it used
        # to be tested as OpenAI's, which has none), and each pane shows only its own result.
        app.fill("#key-anthropic", "sk-ant-test3")
        check("Saves when you leave" in app.inner_text("#set-ai .key-status"), f"settings: a typed key isn't called saved before it is ({app.inner_text('#set-ai .key-status')!r})")
        app.click("label[for=provider-openai]")
        app.wait_for_timeout(2000)
        check("No key yet" in app.inner_text("#set-ai .key-status"), f"settings: OpenAI's pane shows OpenAI's status, not Anthropic's check ({app.inner_text('#set-ai .key-status')!r})")
        app.click("label[for=provider-anthropic]")
        app.wait_for_function("() => /Key works|didn't|invalid|error/i.test(document.querySelector('#set-ai .key-status')?.textContent || '')", timeout=15000)
        check("Key works" in app.inner_text("#set-ai .key-status"), f"settings: back on Anthropic, its key was checked as Anthropic's ({app.inner_text('#set-ai .key-status')!r})")
        app.fill("#key-anthropic", "sk-ant-test"); app.press("#key-anthropic", "Tab"); app.wait_for_timeout(1500)
        app.click(".key-reveal >> visible=true")
        check(app.get_attribute("#key-anthropic", "type") == "text", "settings: Show reveals the key")
        app.click(".key-reveal >> visible=true")
        app.click(".key-pane:not([hidden]) .key-advanced summary")
        check(app.eval_on_selector("#model-anthropic", "e => e.value") == "claude-sonnet-5-5" and app.locator("#model-anthropic option").count() >= 4, "settings: the main model is a dropdown of current models")
        app.select_option("#model-anthropic", "custom")
        check(app.is_visible("#model-anthropic-custom"), "settings: Custom model ID opens a text box")
        app.select_option("#model-anthropic", "claude-sonnet-5-5")
        check(app.eval_on_selector("#fast-model-anthropic", "e => e.value") == "claude-haiku-4-5", "settings: the quick model defaults to Claude Haiku 4.5")
        shot("settings-models")
        app.select_option("#letter-template", "story"); app.wait_for_timeout(300)
        st = sw.evaluate("async () => (await chrome.storage.local.get('settings')).settings")
        prof = sw.evaluate("async () => { const { profiles } = await chrome.storage.local.get('profiles'); return profiles.list.find((p) => p.id === profiles.active); }")
        check((prof.get("letter") or {}).get("template") == "story" and st["keys"]["anthropic"] == "sk-ant-test", "settings: the default letter template saves on the profile")
        shot("settings")
        app.evaluate("() => document.getElementById('set-applying').scrollIntoView()"); shot("settings-2")
        # Toggle a behavior, then change a model on the AI card (it saves at once): the toggle must survive.
        app.locator(".setting-row", has_text="Check \"I agree\"").locator("label.switch").click()
        app.wait_for_timeout(300)
        app.select_option("#model-anthropic", "claude-sonnet-5-5")
        app.dispatch_event("#model-anthropic", "change")
        app.wait_for_timeout(500)
        st = sw.evaluate("async () => (await chrome.storage.local.get('settings')).settings")
        check(st.get("autoConsent") is True and st["keys"]["anthropic"] == "sk-ant-test", "#20 saving the AI card keeps a behavior toggled after render")
        check(app.locator(".set-index").count() == 0 and app.locator("#set-ai button.btn").count() == 0, "settings: no jump pills and no Save buttons on the AI card")
        sw.evaluate("async () => { const { settings } = await chrome.storage.local.get('settings'); settings.autoConsent = false; await chrome.storage.local.set({ settings }); }")

        app.goto(base + "#tracker"); app.wait_for_selector(".board")
        applied_col = app.locator(".board-col[data-stage='Applied']")
        check(applied_col.locator(".board-card").count() >= 2, "tracker board lists applied jobs in the Applied column")
        app.wait_for_timeout(800)
        check(app.locator(".board .co-logo.has-img").count() == 0, "404 icon (Acme) keeps initials, not the placeholder")
        check("Response rate" in app.inner_text(".tracker-stats") and "Applied" in app.inner_text(".tracker-stats"), "pipeline summary shown")
        shot("tracker")
        # Drag a card to Interviewing: the status changes and lands in the job's history.
        card = applied_col.locator(".board-card").first
        moved_title = card.locator(".board-card-title").inner_text()
        card.drag_to(app.locator(".board-col[data-stage='Interviewing']"))
        app.wait_for_function("() => document.querySelector(\".board-col[data-stage='Interviewing'] .board-card\")", timeout=5000)
        tr = sw.evaluate("async () => (await chrome.storage.local.get('tracker')).tracker")
        moved = next(t for t in tr if t.get("title") == moved_title)
        check(moved["status"] == "Interviewing" and moved["history"][-1]["status"] == "Interviewing", f"drag to Interviewing moves the job and records it ({moved['status']})")
        # The drawer: notes save as you type, the timeline shows the move, Escape closes it.
        app.locator(".board-col[data-stage='Interviewing'] .board-card").first.click()
        app.wait_for_selector(".drawer:not(.entering)")
        check(app.evaluate("() => !!document.activeElement?.closest('.drawer')"), "opening the drawer moves focus into it")
        check("Moved to Interviewing" in app.inner_text(".drawer .timeline"), "drawer timeline shows the status change")
        app.fill(".drawer textarea", "Recruiter: Sam. Onsite Friday.")
        app.wait_for_function("() => document.querySelector('.drawer [aria-live]')?.textContent === 'Saved'", timeout=5000)
        tr = sw.evaluate("async () => (await chrome.storage.local.get('tracker')).tracker")
        check(next(t for t in tr if t.get("title") == moved_title).get("notes") == "Recruiter: Sam. Onsite Friday.", "drawer notes saved")
        app.screenshot(path="/tmp/oa-app-tracker-drawer.png")
        # Escape works wherever focus is (it often stays outside the drawer), and focus goes back to the card.
        app.evaluate("() => document.activeElement?.blur()")
        app.keyboard.press("Escape")
        app.wait_for_timeout(400)
        check(app.locator(".drawer").count() == 0, "Escape closes the drawer")
        check(app.evaluate("() => document.activeElement?.classList.contains('board-card')"), "focus returns to the job's card")
        # Notes typed just before a status change are kept.
        app.locator(".board-col[data-stage='Interviewing'] .board-card").first.click()
        app.wait_for_selector(".drawer:not(.entering)")
        app.fill(".drawer textarea", "Recruiter: Sam. Onsite Friday. Bring ID.")
        app.select_option(".drawer select.status-select", "Offer")
        app.wait_for_function("() => document.querySelector(\".board-col[data-stage='Offer'] .board-card\")", timeout=5000)
        app.wait_for_timeout(300)
        tr = sw.evaluate("async () => (await chrome.storage.local.get('tracker')).tracker")
        t = next(t for t in tr if t.get("title") == moved_title)
        check(t["status"] == "Offer" and t.get("notes") == "Recruiter: Sam. Onsite Friday. Bring ID.", f"status change keeps notes typed just before ({t.get('notes')!r})")
        check(app.input_value(".drawer textarea") == "Recruiter: Sam. Onsite Friday. Bring ID.", "redrawn drawer shows the latest notes")
        app.keyboard.press("Escape")
        app.wait_for_timeout(400)

        # ---------- Outreach: find people, write, compose in Gmail, track ----------
        ou_url = "https://jobs.lever.co/acme/outreach-1"
        sw.evaluate("""async (u) => { const { tracker } = await chrome.storage.local.get('tracker'); const now = Date.now();
            await chrome.storage.local.set({ tracker: [{ url: u, title: 'ML Intern', company: 'Acme', status: 'Applied', appliedAt: now, createdAt: now, updatedAt: now,
              history: [{ status: 'Applied', at: now }], aiChecks: [] }, ...(tracker || [])] }); }""", ou_url)
        app.goto(base + "#outreach"); app.wait_for_selector(".outreach-page")
        check("Outreach" in app.inner_text(".mainnav"), "Outreach is in the top bar")
        app.click(".page-title-actions button:has-text('Find people')")
        app.wait_for_selector("dialog.modal .jp-row")
        # The job picker: the dashboard's own rows (logo, title, company, stage), with search.
        n_jobs = app.locator("dialog.modal .jp-row").count()
        app.wait_for_timeout(300); app.screenshot(path="/tmp/oa-app-outreach-picker.png")
        app.fill("dialog.modal .jp-search", "ML Intern")
        app.wait_for_timeout(200)
        rows = app.locator("dialog.modal .jp-row").all_inner_texts()
        check(n_jobs > 1 and rows and all("ML Intern" in r for r in rows) and app.locator("dialog.modal select").count() == 0,
              f"the job picker is a searchable list in the dashboard's style, not a plain dropdown ({n_jobs} jobs, {rows[:2]})")
        app.click(f"dialog.modal .jp-row[data-url='{ou_url}']")
        check(app.get_attribute(f"dialog.modal .jp-row[data-url='{ou_url}']", "aria-selected") == "true", "clicking a job selects it")
        app.click("dialog.modal .modal-actions button:has-text('Find people')")
        app.wait_for_selector(".out-row:has-text('Maya Chen')", timeout=15000)
        rows = app.locator(".out-group[data-group='notEmailed'] .out-row").all_inner_texts()
        check(len(rows) == 2 and any("Priya Shah" in r for r in rows) and not any("Made Up" in r for r in rows),
              f"Find people lists the people with a source, never one without ({rows})")
        check(outreach_searches and outreach_searches[-1], "the people search used the provider's web search")
        check("alum" in app.inner_text(".out-row:has-text('Maya Chen')").lower(), "an alum is labeled as one")
        # The job type filter on the left: All plus each type someone is filed under.
        pills = app.locator(".out-filter .filter-pill").all_inner_texts()
        check(len(pills) >= 2 and pills[0].startswith("All"), f"outreach has a job type filter ({pills})")
        before_rows = app.locator(".out-row").count()
        app.locator(".out-filter .filter-pill").nth(1).click(); app.wait_for_timeout(200)
        check(app.get_attribute(".out-filter .filter-pill >> nth=1", "aria-pressed") == "true" and 0 < app.locator(".out-row").count() <= before_rows, "picking a job type shows only its people")
        app.locator(".out-filter .filter-pill").first.click(); app.wait_for_timeout(200)
        check(app.locator(".out-row").count() == before_rows, "All shows everyone again")
        # The job filter: with people on a second job, a dropdown picks one job.
        check(app.locator("#out-job").count() == 0, "no job dropdown with only one job")
        sw.evaluate("""async () => { const { tracker = [] } = await chrome.storage.local.get('tracker');
            tracker.push({ url: 'https://jobs.lever.co/globex/e2e-filter', title: 'Data Analyst Intern', company: 'Globex', status: 'Saved', history: [],
              contacts: [{ id: 'e2e-lee', name: 'Lee Park', kind: 'recruiter', status: 'Found', source: 'https://globex.example/team', history: [] }] });
            await chrome.storage.local.set({ tracker }); }""")
        app.wait_for_selector("#out-job", timeout=5000)
        opts = app.locator("#out-job option").all_inner_texts()
        check(len(opts) == 3 and opts[0].startswith("All jobs") and any("Globex" in o for o in opts), f"the job dropdown lists each job with people ({opts})")
        app.select_option("#out-job", label=next(o for o in opts if "Globex" in o)); app.wait_for_timeout(300)
        check(app.locator(".out-row").count() == 1 and "Lee Park" in app.inner_text(".out-list"), "picking a job shows only its people")
        app.select_option("#out-job", "all"); app.wait_for_timeout(300)
        check(app.locator(".out-row").count() == before_rows + 1, "All jobs shows everyone again")
        app.screenshot(path="/tmp/oa-app-outreach-jobs.png")
        sw.evaluate("""async () => { const { tracker = [] } = await chrome.storage.local.get('tracker');
            await chrome.storage.local.set({ tracker: tracker.filter((a) => !a.url.includes('e2e-filter')) }); }""")
        app.wait_for_function("() => !document.querySelector('#out-job')", timeout=5000)
        check(app.evaluate("() => getComputedStyle(document.querySelector('.out-list')).overflowY") == "auto", "the people list scrolls on its own")
        n_calls = len(llm_calls)
        app.click(".out-row:has-text('Priya Shah')")
        app.wait_for_timeout(1500)
        check(len(llm_calls) == n_calls and app.input_value("#out-body") == "", f"opening a person writes nothing by itself ({llm_calls[n_calls:]})")
        app.click(".out-pane button:has-text('Write email')")
        app.wait_for_function("() => document.querySelector('#out-subject')?.value", timeout=15000)
        pane = app.inner_text(".out-pane")
        check("unverified guess" in pane and app.input_value("#out-email").startswith("priya.shah@"), f"the address is a labeled guess ({app.input_value('#out-email')!r})")
        check("Fellow Bear" in app.input_value("#out-subject") and "PyTorch" in app.input_value("#out-body"), "Write email writes the email")
        with ctx.expect_page() as gm_info:
            app.click(".out-pane button:has-text('Compose in Gmail')")
        gm = gm_info.value
        gm.wait_for_load_state()
        check(gm.url.startswith("https://mail.google.com/mail/u/0/?view=cm&fs=1&to=priya.shah"), f"Compose in Gmail opens a filled-in draft ({gm.url[:90]})")
        gm.close()
        app.wait_for_selector(".out-pane:has-text('Did you send it?')", timeout=5000)
        check(True, "after composing, the pane asks whether it was sent")
        app.click(".out-pane button:has-text('Mark as emailed')")
        app.wait_for_selector(".out-group[data-group='emailed'] .out-row:has-text('Priya Shah')", timeout=5000)
        t = next(t for t in sw.evaluate("async () => (await chrome.storage.local.get('tracker')).tracker") if t["url"] == ou_url)
        priya_c = next(c for c in t["contacts"] if c["name"] == "Priya Shah")
        check([h["status"] for h in priya_c["history"]] == ["Found", "Emailed"] and t["status"] == "Applied" and t.get("aiChecks") == [],
              f"Mark as emailed is tracked on the job's entry, and the job itself is untouched ({[h['status'] for h in priya_c['history']]}, {t['status']})")
        # Add someone you know.
        app.click(".page-title-actions button:has-text('Add someone')")
        app.wait_for_selector("dialog.modal input[name=name]")
        app.click(f"dialog.modal .jp-row[data-url='{ou_url}']")
        app.fill("dialog.modal input[name=name]", "Dan Ortiz")
        app.click("dialog.modal .modal-actions button:has-text('Add')")
        app.wait_for_selector(".out-row:has-text('Dan Ortiz')", timeout=15000)
        check("Engineering Manager" in app.inner_text(".out-row:has-text('Dan Ortiz')"), "Add someone you know looks the person up")
        app.screenshot(path="/tmp/oa-app-outreach.png")
        # Final review #1/#14: the tab never writes an email nobody asked for, and a failed draft
        # isn't retried on its own (it looped, with paid AI calls).
        app.goto(base + "#home"); app.goto(base + "#outreach"); app.wait_for_selector(".out-pane")
        n_calls = len(llm_calls)
        app.wait_for_timeout(1500)
        check(len(llm_calls) == n_calls, f"opening the tab starts no AI call ({llm_calls[n_calls:]})")
        app.click(".page-title-actions button:has-text('Add someone')")
        app.wait_for_selector("dialog.modal input[name=name]")
        app.click(f"dialog.modal .jp-row[data-url='{ou_url}']")
        app.fill("dialog.modal input[name=name]", "Broken Draft")
        app.click("dialog.modal .modal-actions button:has-text('Add')")
        app.wait_for_selector(".out-row:has-text('Broken Draft')", timeout=15000)
        app.click(".out-row:has-text('Broken Draft')")
        app.click(".out-pane button:has-text('Write email')")
        app.wait_for_timeout(4000)
        check(len(outreach_broken_drafts) == 2, f"a draft that fails is retried once automatically, never in a loop ({len(outreach_broken_drafts)} tries)")
        check(app.locator(".out-pane button:has-text('Write email')").count() == 1, "and the pane offers Write email to try again")
        # Final review #6: a reply that came some other way can be recorded by hand.
        app.click(".out-row:has-text('Priya Shah')")
        app.wait_for_selector(".out-pane button:has-text('Mark replied')")
        app.click(".out-pane button:has-text('Mark replied')")
        app.wait_for_selector(".out-group[data-group='replied'] .out-row:has-text('Priya Shah')", timeout=5000)
        check(True, "Mark replied moves a person to Replied")
        # The tracker drawer lists the same people.
        app.goto(base + "#tracker"); app.wait_for_selector(".board")
        app.locator(".board-card", has_text="ML Intern").filter(has_text="Acme").first.click()
        app.wait_for_selector(".drawer:not(.entering)")
        people = app.inner_text(".drawer .people-section")
        check("People" in people and "Priya Shah" in people and "Replied" in people and "Dan Ortiz" in people, f"the tracker drawer lists the job's people ({people[:90]!r})")
        app.keyboard.press("Escape"); app.wait_for_timeout(400)
        # The job page shows them under People to reach, linked into Outreach. (Jobs page: Matches
        # leaves out tracked jobs, and a job with people is tracked.)
        made = sw.evaluate("""async () => {
            // The jobs cache lives in IndexedDB (jobs.js readJobsCache), not chrome.storage.local.
            const jobsCache = await new Promise((res, rej) => { const o = indexedDB.open('openapply-jobs', 1); o.onupgradeneeded = () => o.result.createObjectStore('cache'); o.onsuccess = () => { const r = o.result.transaction('cache').objectStore('cache').get('jobsCache'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }; o.onerror = () => rej(o.error); });
            const { tracker } = await chrome.storage.local.get('tracker');
            const job = (jobsCache?.jobs || [])[0];
            const c = { id: 'jp1', name: 'Rita Gomez', title: 'Recruiter', kind: 'recruiter', source: 'https://x.example/r', email: '', status: 'Found', history: [{ status: 'Found', at: Date.now() }] };
            const key = (u) => u.replace(/^https?:\\/\\/(job-)?/, '').replace(/[?#].*$/, '').replace(/\\/$/, '');
            const i = (tracker || []).findIndex((a) => key(a.url) === key(job.url));
            const next = [...(tracker || [])];
            if (i >= 0) next[i] = { ...next[i], contacts: [c] };
            else next.unshift({ url: job.url, title: job.title, company: job.company, status: 'Saved', createdAt: Date.now(), history: [], contacts: [c] });
            await chrome.storage.local.set({ tracker: next });
            return { url: job.url, created: i < 0, title: job.title, company: job.company };
        }""")
        app.goto(base + "#jobs"); app.wait_for_selector(".jobs-page .job-row", timeout=15000)
        app.fill(".jobs-page input[type=search]", made["title"])
        app.wait_for_timeout(400)
        app.locator(".jobs-page .job-row", has_text=made["company"]).first.click()
        app.wait_for_selector(".out-mini", timeout=10000)
        mini = app.inner_text(".out-mini")
        href = app.get_attribute(".out-mini a.btn", "href") or ""
        check("People to reach" in mini and "Rita Gomez" in mini and href.startswith("#outreach/") and href.endswith("/jp1"),
              f"the job page lists People to reach with a link into Outreach ({mini[:80]!r}, {href})")
        sw.evaluate("""async ({ url, created }) => { const { tracker } = await chrome.storage.local.get('tracker');
            await chrome.storage.local.set({ tracker: created ? tracker.filter((t) => t.url !== url) : tracker.map((t) => (t.url === url ? (({ contacts, ...rest }) => rest)(t) : t)) }); }""", made)
        sw.evaluate("""async (u) => { const { tracker } = await chrome.storage.local.get('tracker');
            await chrome.storage.local.set({ tracker: tracker.filter((t) => t.url !== u) }); }""", ou_url)
        app.goto(base + "#tracker"); app.wait_for_selector(".board")

        # List and Flow views.
        app.click(".tracker-page .segmented button:has-text('List')")
        app.wait_for_selector(".tracker-page .table")
        check(app.locator(".tracker-page .table tbody tr").count() >= 2, "list view lists applications")
        app.click(".tracker-page .segmented button:has-text('Flow')")
        app.wait_for_selector(".flow-svg")
        labels = app.locator(".flow-label-name").all_text_contents()
        check("Applied" in labels and "Interviewing" in labels, f"flow chart shows stages ({labels})")
        app.locator(".flow-link").first.hover()
        check("job" in app.inner_text(".flow-tip"), "hovering a flow band explains it")
        check("Ghosted" in app.inner_text(".flow-legend") or "Waiting" in app.inner_text(".flow-legend"), "flow legend names outcomes")
        app.wait_for_timeout(300); app.screenshot(path="/tmp/oa-app-tracker-flow.png")
        app.click("button:has-text('Show as table')")
        check(app.locator(".flow-table tbody tr").count() >= 1, "flow has a table view")
        # A fuller pipeline, for the screenshot: labels must not collide.
        saved_tracker = sw.evaluate("async () => (await chrome.storage.local.get('tracker')).tracker")
        sw.evaluate("""() => { const now = Date.now(), d = 86400000; const mk = (i, status, ago, history) =>
            ({ url: 'https://x.co/' + i, title: 'Job ' + i, company: 'Co ' + i, status, appliedAt: now - ago * d, createdAt: now - ago * d, history });
          const H = (...s) => s.map((status) => ({ status, at: now }));
          return chrome.storage.local.set({ tracker: [
            mk(1, 'Applied', 3), mk(2, 'Applied', 5), mk(3, 'Applied', 45), mk(4, 'Applied', 60), mk(5, 'Applied', 40),
            mk(6, 'Rejected', 10), mk(7, 'Rejected', 12), mk(8, 'Screen', 8, H('Applied', 'Screen')),
            mk(9, 'Rejected', 20, H('Applied', 'Screen', 'Interviewing', 'Rejected')), mk(10, 'Interviewing', 9, H('Applied', 'Screen', 'Interviewing')),
            mk(11, 'Offer', 25, H('Applied', 'Interviewing', 'Offer')), mk(12, 'Accepted', 30, H('Applied', 'Screen', 'Interviewing', 'Offer', 'Accepted')) ] }); }""")
        app.click("button:has-text('Show chart')")
        app.wait_for_timeout(600)
        app.screenshot(path="/tmp/oa-app-tracker-flow-full.png")
        sw.evaluate("(t) => chrome.storage.local.set({ tracker: t })", saved_tracker)
        app.wait_for_timeout(400)
        app.click(".tracker-page .segmented button:has-text('Board')")
        app.goto(base + "#autopilot"); app.wait_for_selector(".ap-grid")
        shot("autopilot")
        # Add best matches: scores the top matches and adds the picked ones.
        check(app.locator(".setting-row", has_text="Move on when a job needs me").count() == 1, "autopilot: the move-on toggle is there")
        app.click(".ap-best")
        app.wait_for_selector("dialog.modal .ap-pick")
        app.select_option("#ap-pick-min", "0")
        app.select_option("#ap-pick-n", "5")
        app.click("dialog.modal .ap-pick button:has-text('Find matches')")
        try:
            app.wait_for_function("() => { const s = document.querySelector('.ap-pick-status')?.innerText || ''; return /best fits|scored|No new matches|Upload|could be scored/.test(s) && !/done$/.test(s); }", timeout=30000)
            settled = True
        except Exception:
            settled = False
        status_text = app.inner_text(".ap-pick-status") if settled else ""
        check(settled, f"autopilot: best matches finishes scoring ({status_text!r})")
        picked = app.locator(".ap-picks li").count()
        shot("autopilot-best")
        if picked:
            before_q = sw.evaluate("async () => ((await chrome.storage.local.get('queue')).queue?.items || []).length")
            app.click("dialog.modal .ap-pick button:has-text('to Autopilot')")
            app.wait_for_function("() => !document.querySelector('dialog.modal .ap-pick')", timeout=5000)
            added = sw.evaluate("async () => ((await chrome.storage.local.get('queue')).queue?.items || []).length")
            check(added - before_q == picked, f"autopilot: the picked jobs are added to the queue ({added - before_q} of {picked})")
            sw.evaluate("() => chrome.storage.local.set({queue: {items: [], running: false, currentIndex: -1, tabId: null}})")
        else:
            app.click("dialog.modal .modal-head button[aria-label=Close]")
        # Removing a queued job updates the list right away (no refresh needed).
        sw.evaluate("""() => chrome.storage.local.set({queue: {items: [
            {url: 'https://jobs.lever.co/acme/q1', title: 'Queued One', status: 'pending'},
            {url: 'https://jobs.lever.co/acme/q2', title: 'Queued Two', status: 'pending'}], running: false, currentIndex: -1, tabId: null}})""")
        app.wait_for_function("() => document.querySelectorAll('.ap-grid .queue li').length === 2", timeout=5000)
        app.locator(".ap-grid .queue li", has_text="Queued One").locator("button[aria-label='Remove from queue']").click()
        try:
            app.wait_for_function("() => document.querySelectorAll('.ap-grid .queue li').length === 1", timeout=3000); ok = True
        except Exception:
            ok = False
        check(ok and "Queued Two" in app.inner_text(".ap-grid .queue"), "removing a job from Autopilot updates the list without a refresh")
        sw.evaluate("() => chrome.storage.local.set({queue: {items: [], running: false, currentIndex: -1, tabId: null}})")
        # A bad link stored before validation existed still renders.
        sw.evaluate("() => chrome.storage.local.set({queue: {items: [{url: 'https://', status: 'pending'}], running: false, currentIndex: -1, tabId: null}})")
        app.goto(base + "#home"); app.goto(base + "#autopilot")
        try:
            app.wait_for_selector(".ap-grid .queue li", timeout=5000); ok = True
        except Exception:
            ok = False
        check(ok, "#39 Autopilot renders with a malformed queued link")
        sw.evaluate("() => chrome.storage.local.set({queue: {items: [], running: false, currentIndex: -1, tabId: null}})")
        app.goto(base + "#jobs/%E0%A4%A")
        try:
            app.wait_for_selector(".jobs-page .job-row", timeout=10000); ok = True
        except Exception:
            ok = False
        check(ok, "#38 a malformed hash still renders the page")
        app.click(".avatar-btn")
        check(app.locator(".menu").count() == 1, "#41 account menu opens")
        app.click(".avatar-btn .ic")  # the icon inside the trigger, which used to close and instantly reopen it
        app.wait_for_timeout(200)
        check(app.locator(".menu").count() == 0, "#41 clicking the trigger again closes the menu")
        txt = app.evaluate("""async () => {
            const { modal } = await import(chrome.runtime.getURL('src/app/ui.js'));
            const d = modal('Note', 'Just text');
            const t = d.innerText; d.close(); return t;
        }""")
        check("0" not in txt, f"#41 modal without actions has no stray 0 ({txt!r})")
        revoked = app.evaluate("""async () => {
            const ui = await import(chrome.runtime.getURL('src/app/ui.js'));
            const real = window.setTimeout;
            window.setTimeout = (fn, ms, ...a) => real(fn, ms === ui.REVOKE_AFTER_MS ? 0 : ms, ...a);
            const url = ui.base64ToBlobUrl(btoa('%PDF-1.4'));
            window.setTimeout = real;
            await new Promise((r) => real(r, 50));
            return fetch(url).then(() => false, () => true);
        }""")
        check(revoked, "#42 preview blob URL is released after use")
        app.evaluate("() => document.querySelector('.topnav-inner').dataset.probe = '1'")
        sw.evaluate("() => chrome.storage.local.set({'job:x.co/1': {updatedAt: 1}, logoMisses: {}})")
        app.wait_for_timeout(400)
        check(app.evaluate("() => document.querySelector('.topnav-inner')?.dataset.probe") == "1", "#40 nav not rebuilt for unrelated storage writes")
        sw.evaluate("async () => { const { activity = {} } = await chrome.storage.local.get('activity'); await chrome.storage.local.set({ activity: { ...activity, '2000-01-01': ['probe'] } }); }")
        app.wait_for_timeout(400)
        check(app.evaluate("() => document.querySelector('.topnav-inner')?.dataset.probe") is None, "#40 nav still refreshes when the streak data changes")

        # ---------- Repeatable sections: every experience and school gets its own entry ----------
        sw.evaluate(SET_VIEW_JS, {
            "experience": [
              { "title": "ML Intern", "company": "IPick.AI", "start": "Sep 2026", "end": "Present", "bullets": [] },
              { "title": "Tutor", "company": "Berkeley Tutoring", "start": "Jan 2025", "end": "May 2026", "bullets": [] },
            ],
            "education": [
              { "school": "UC Berkeley", "degree": "Bachelor of Arts", "major": "Data Science", "start": "Aug 2026", "end": "May 2030" },
              { "school": "De Anza College", "degree": "Associate of Science", "major": "Math", "start": "2024", "end": "2026" },
            ],
        })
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
        sw.evaluate("""async () => {
            const [tab] = await chrome.tabs.query({url: "https://job-boards.greenhouse.io/acme/jobs/2"});
            return chrome.tabs.sendMessage(tab.id, {type: "oa:reveal", section: "experience"});
        }""")
        check(sec.evaluate("() => !!document.querySelector('[data-oa-section=experience].oa-flash')"), "a section's checklist line reveals its first entry")
        items = [f["label"] for f in res["summary"]["fields"]]
        check("Work experience (2 of 2)" in items and "Education (2 of 2)" in items, f"fill summary reports sections for the side panel ({items})")
        check(sec.locator("#oa-banner").count() == 0, "no pop-up on the page: everything is in the side panel")
        sec.screenshot(path="/tmp/oa-sections.png", full_page=True)

        # ---------- Edge cases from the bug hunt ----------
        def fill(url):
            pg = ctx.new_page()
            pg.goto(url)
            pg.wait_for_timeout(1200)
            r = sw.evaluate("""async (u) => {
                const [tab] = await chrome.tabs.query({url: u});
                return await chrome.tabs.sendMessage(tab.id, {type: "oa:fill"});
            }""", url)
            return pg, r

        classic = ctx.new_page()
        classic.goto("https://job-boards.greenhouse.io/acme/jobs/5")
        classic.wait_for_timeout(1200)
        det = sw.evaluate("""async () => {
            const [tab] = await chrome.tabs.query({url: "https://job-boards.greenhouse.io/acme/jobs/5"});
            return await chrome.tabs.sendMessage(tab.id, {type: "oa:detect"});
        }""")
        d = det["job"]["description"]
        check("payments team" in d and "First Name" not in d and "Resume" not in d, f"#23 description excludes the form's labels ({d!r})")
        classic.close()

        dz, res = fill("https://job-boards.greenhouse.io/acme/jobs/6")
        n = dz.eval_on_selector("#files", "e => e.children.length")
        check(n == 1, f"#28 dropzone got the resume once, not twice ({n})")
        dz.close()

        up, res = fill("https://job-boards.greenhouse.io/acme/jobs/9")
        files = up.evaluate("() => [document.getElementById('resume').files.length, document.getElementById('cl').files.length]")
        check(files == [1, 0], f"resume found behind an 'Attach' button by its group label, cover letter box left alone ({files})")
        labels = [(f["label"], f["required"]) for f in (res or {}).get("summary", {}).get("fields", []) if "Attach" in f["label"] or "Resume" in f["label"] or "Cover" in f["label"]]
        check(("Resume/CV", True) in labels and ("Cover Letter", False) in labels and not any(l == "Attach" for l, _ in labels), f"upload boxes listed by their real names ({labels})")
        up.close()

        pre, res = fill("https://job-boards.greenhouse.io/acme/jobs/4")
        pv = lambda sel: pre.eval_on_selector(sel, "e => e.value")
        check(pv("#company-name-0") == "Berkeley Tutoring" and pv("#end-date-year-0") == "2026",
              f"#18 site-prefilled entry completed from the matching job ({pv('#company-name-0')}, end {pv('#end-date-year-0')})")
        check(pv("#company-name-1") == "IPick.AI" and pre.eval_on_selector("#current-role-1_1", "e => e.checked"),
              f"#18 the other job went into the new entry ({pv('#company-name-1')})")
        pre.close()

        edge, res = fill("https://job-boards.greenhouse.io/acme/jobs/3")
        check(res and res.get("ok"), "edge form fill returned ok")
        check(edge.eval_on_selector("#transcript", "e => e.files.length") == 0, "#8 resume not put in a lone transcript field")
        check(edge.eval_on_selector("#nosponsor", "e => e.options[e.selectedIndex].text") == "Yes", "#2 'without sponsorship' answered Yes")
        check(not edge.eval_on_selector("input[name=ca][value='1']", "e => e.checked"), "#2 Canada authorization not claimed")
        check(edge.eval_on_selector("#excel", "e => e.value") == "", "#3 'excellence' essay not filled with a phone number")
        check(not edge.eval_on_selector("#gdpr", "e => e.checked"), "#7 'I accept the data processing notice' left unchecked")
        check(edge.eval_on_selector("#travel", "e => e.options[e.selectedIndex].text") == "Yes", "saved common answer fills a differently worded question")
        # The AI left this one blank; the user answers it: saved right away, before any Submit.
        check(edge.eval_on_selector("#pw", "e => e.value") == "", "autofill never fills a password")
        edge.fill("#pw", "hunter2!secret"); edge.locator("#pw").blur()
        edge.select_option("#startup", "Yes")
        edge.wait_for_timeout(900)
        answers = sw.evaluate("async () => (await chrome.storage.local.get('profile')).profile.answers")
        learned = [a for a in answers if a.get("learned")]
        check(any(a["q"] == "Do you enjoy working at early-stage startups?" and a["a"] == "Yes" for a in learned), f"answer to a question the AI didn't know is learned as soon as it's given ({learned})")
        check(not any("graduate" in a["q"] for a in answers), "questions the AI answered aren't added to Common questions")
        check(not any("password" in a["q"].lower() or a["a"] == "hunter2!secret" for a in answers), "a typed password is never saved to Common questions")
        edge.click("#submit_app")
        edge.wait_for_timeout(800)
        answers = sw.evaluate("async () => (await chrome.storage.local.get('profile')).profile.answers")
        check(not any(a["q"] in ("First Name", "Are you comfortable traveling for work?") and a.get("learned") for a in answers) and
              not any("First Name" in a["q"] for a in answers), "profile-covered and already-saved questions aren't duplicated")
        check(not any(a["q"] in ("Preferred office", "Home state") for a in answers),
              f"empty dropdowns and profile fields aren't learned ({[a['q'] for a in learned]})")
        check(edge.eval_on_selector("#office", "e => e.classList.contains('oa-missing')"), "#25 empty dropdown isn't mistaken as filled by its neighbor's value")
        check(not edge.eval_on_selector("#st", "e => e.classList.contains('oa-missing')"), "#25 dropdown with a chosen value counts as filled")
        edge.close()

        ash, res = fill("https://jobs.ashbyhq.com/acme/plat-1/application")
        check(res and res.get("ok"), "ashby fill returned ok")
        groups = ash.eval_on_selector_all("[class*=yesno]", "gs => gs.map(g => [...g.querySelectorAll('button')].find(b => /active/.test(b.className))?.textContent || '')")
        check(groups[0] == "No", f"#9 ashby sponsorship yes/no answered from its label ({groups})")
        missing = [f["label"] for f in res["summary"]["fields"] if f["status"] == "missing"]
        check(any("Have you worked at Acme before" in m for m in missing), f"#9 unanswered required ashby question listed as missing ({missing})")
        check(ash.eval_on_selector("#nm", "e => e.value") != "", "ashby form found past its own Autofill-from-resume box")
        check(ash.eval_on_selector("#autofill-resume", "e => e.files.length") == 0, "resume isn't uploaded into Ashby's autofill box")
        terms = ash.eval_on_selector_all("fieldset input[type=checkbox]", "els => els.map(e => e.checked)")
        check(terms == [False, True, False], f"ashby checkbox group (one name per box) asked as one question and filled ({terms})")
        ash.close()

        # New Greenhouse boards: react-select dropdowns, the phone field's hidden country options, and a
        # saved answer worded differently from every option (the AI picks the option it means).
        sw.evaluate("""async () => { const { profile } = await chrome.storage.local.get('profile');
            profile.answers = [...(profile.answers || []), { q: 'Which office would you prefer?', a: "I'd like to be in SF", kind: 'text', learned: true }];
            await chrome.storage.local.set({ profile }); }""")
        rs, res = fill("https://job-boards.greenhouse.io/acme/jobs/8")
        check(res and res.get("ok"), "react-select page fill returned ok")
        office = rs.eval_on_selector("[data-q=office]", "s => s.querySelector('.select__single-value')?.textContent || ''")
        check(office == "San Francisco HQ", f"react-select dropdown opened and its own option picked, not a hidden country ({office!r})")
        check(any(h[0].startswith("Which office") and h[1] == "I'd like to be in SF" and "San Francisco HQ" in (h[2] or []) for h in saved_hints),
              f"saved answer sent to the AI with the options to pick from ({saved_hints})")
        fields = (res or {}).get("summary", {}).get("fields", [])
        team = [f for f in fields if f.get("raw", "").startswith("Which team interests you most")]
        check(len(team) == 1 and team[0]["status"] == "missing", f"unanswered dropdown listed once, as needing you ({team})")
        check(rs.eval_on_selector("#team", "e => e.value") == "", "a dropdown that wasn't picked keeps no typed text")
        rev = sw.evaluate("""async (id) => { const [tab] = await chrome.tabs.query({url: "https://job-boards.greenhouse.io/acme/jobs/8"});
            return chrome.tabs.sendMessage(tab.id, {type: "oa:reveal", id}); }""", team[0]["id"] if team else "")
        check(rev and rev.get("ok"), "clicking the needs-you item finds the dropdown on the page")
        sw.evaluate("""async () => { const { profile } = await chrome.storage.local.get('profile');
            profile.answers = (profile.answers || []).filter((a) => a.q !== 'Which office would you prefer?');
            await chrome.storage.local.set({ profile }); }""")
        rs.close()

        # Company page + Greenhouse iframe, after "Enable here" injected the scripts into every frame.
        # raw.githubusercontent.com stands in for a company site: host permission, but no manifest content scripts.
        co = ctx.new_page()
        co.goto("https://raw.githubusercontent.com/careers")
        co.wait_for_timeout(1500)
        tailors_before = sum("Tailor" in c for c in llm_calls)
        res = sw.evaluate("""async () => {
            const [tab] = await chrome.tabs.query({url: "https://raw.githubusercontent.com/careers"});
            await chrome.scripting.insertCSS({ target: { tabId: tab.id, allFrames: true }, files: ["src/content/content.css"] });
            await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: [
              "src/content/core.js", "src/content/sections.js", "src/content/adapters/greenhouse.js", "src/content/adapters/lever.js",
              "src/content/adapters/ashby.js", "src/content/adapters/workday.js", "src/content/adapters/generic.js", "src/content/content.js"] });
            await new Promise((r) => setTimeout(r, 500));
            const detect = await chrome.tabs.sendMessage(tab.id, {type: "oa:detect"});
            const fill = await chrome.tabs.sendMessage(tab.id, {type: "oa:fill"});
            return { detect, fill };
        }""")
        co.wait_for_timeout(1500)
        check(res["detect"]["adapter"] == "greenhouse", f"#17 the ATS iframe answers detect ({res['detect']['adapter']})")
        check(co.eval_on_selector("#nl-email", "e => e.value") == "", "#17 company page's own form left alone")
        gh_frame = next(f for f in co.frames if "job-boards.greenhouse.io" in f.url)
        check(gh_frame.eval_on_selector("#first_name", "e => e.value") == "Aydan", "#17 iframe form filled")
        check(sum("Tailor" in c for c in llm_calls) - tailors_before <= 1, "#17 one fill, not two")
        # The side panel's Submit asks each frame on its own (pageFrames) and confirms in one: here the
        # Greenhouse iframe has the form; the company page (its newsletter form) never gets the press.
        frames_pg = ctx.new_page(); frames_pg.goto(base + "#home"); frames_pg.wait_for_timeout(800)
        sub = frames_pg.evaluate("""async () => {
            const [tab] = await chrome.tabs.query({url: "https://raw.githubusercontent.com/careers"});
            const frames = (await chrome.runtime.sendMessage({ type: "pageFrames", tabId: tab.id })).data;
            const answers = await Promise.all(frames.map((frameId) => chrome.tabs.sendMessage(tab.id, { type: "oa:submit", confirm: false }, { frameId }).then((r) => r && { ...r, frameId }, () => null)));
            const { pickSubmitFrame } = await import("/src/lib/submit-frame.js");
            return { frames, answers, pick: pickSubmitFrame(answers) };
        }""")
        about_form = [a for a in sub["answers"] if a and (a.get("ready") or a.get("missing"))]
        check(len(sub["frames"]) >= 2 and len(about_form) == 1 and about_form[0]["frameId"] != 0,
              f"panel Submit: each frame is asked on its own, and only the iframe has a form to submit ({sub})")
        check((sub["pick"].get("frame") or {}).get("frameId", about_form[0]["frameId"] if about_form else -1) == (about_form[0]["frameId"] if about_form else -2),
              f"panel Submit: the press goes to the iframe's form ({sub['pick']})")
        frames_pg.close()
        check(co.eval_on_selector("#nl-email", "e => e.value") == "", "panel Submit: the company page's own form is never touched")
        co.close()

        # SmartRecruiters: every field in shadow roots. The resume goes into Easy Apply first (the site reads
        # it and fills the form), the Resume box gets it back after the site redraws it, the City search box
        # gets the user's Berkeley (not the first one listed), and the company comes from the public API.
        sw.evaluate("""async () => { const { profile } = await chrome.storage.local.get('profile');
            Object.assign(profile, { city: 'Berkeley', state: 'CA' }); await chrome.storage.local.set({ profile }); }""")
        sr_url = "https://jobs.smartrecruiters.com" + SR_FORM_PATH
        sr = ctx.new_page()
        sr.goto(sr_url)
        sr.wait_for_timeout(1500)
        det = sw.evaluate("""async () => { const [tab] = await chrome.tabs.query({url: "https://jobs.smartrecruiters.com/*"});
            return chrome.tabs.sendMessage(tab.id, {type: "oa:detect"}); }""")
        check(det and det.get("adapter") == "smartrecruiters" and det.get("isApplicationPage"), f"smartrecruiters: adapter detected ({det and det.get('adapter')})")
        sw.evaluate("""async () => { const [tab] = await chrome.tabs.query({url: "https://jobs.smartrecruiters.com/*"});
            return chrome.tabs.sendMessage(tab.id, {type: "oa:fill"}); }""")
        sr.wait_for_timeout(1000)
        got = sr.evaluate("""() => {
            const drop = (id) => document.getElementById(id).shadowRoot.querySelector("input[type=file]").files.length;
            const box = document.getElementById("city-box");
            return { easy: drop("easy-drop"), resume: drop("resume-drop"), avatar: document.getElementById("avatar").files.length,
                     parsed: !!document.body.dataset.parsed, first: document.getElementById("first").value,
                     email: document.getElementById("email").value, city: box.dataset.picked || "" };
        }""")
        check(got["easy"] == 1 and got["parsed"], "smartrecruiters: the resume went into Easy Apply first, for the site to read")
        check(got["resume"] == 1, "smartrecruiters: the Resume box has the resume after the site redrew it")
        check(got["avatar"] == 0, "smartrecruiters: the profile photo box is left alone")
        check(got["first"] == "Parsed" and got["email"] == "aydan@example.com", "smartrecruiters: what the site read is kept, the rest filled from the profile")
        check(got["city"] == "Berkeley, CA, US", f"smartrecruiters: City picked the user's Berkeley ({got['city']!r})")
        saved = sw.evaluate("""async () => Object.values(await chrome.storage.local.get(null)).map((v) => v && v.job).find((j) => j && j.title === "Robotics Software Intern") || null""")
        check(saved and saved.get("company") == "Bluefin Robotics" and "robot arms" in (saved.get("description") or ""), f"smartrecruiters: company and description from the public API ({saved and saved.get('company')})")

        # "Show me" in the side panel finds a field inside a shadow root (the City box).
        msg = lambda m: sw.evaluate("""async (m) => { const [tab] = await chrome.tabs.query({url: "https://jobs.smartrecruiters.com/*"});
            return chrome.tabs.sendMessage(tab.id, m); }""", m)
        city_f = next((f for f in (msg({"type": "oa:fields"}) or {}).get("fields", []) if f["label"].startswith("City")), None)
        rev = msg({"type": "oa:reveal", "id": city_f["id"]}) if city_f else None
        check(rev and rev.get("ok"), "smartrecruiters: Show me finds the City box inside its shadow root")
        sub = msg({"type": "oa:submit", "confirm": False})
        check(sub and not sub.get("ok") and "last step" in (sub.get("error") or ""), f"smartrecruiters: Submit waits for the last step ({sub})")

        # Continue presses Next (an spl-button: its <button> is in a shadow root). Step 2 comes up with no page
        # load (.../screening), and gets filled: each question's <label> only shows "*" (the question is text
        # put in the component), and the Yes/No answers are custom radios slotted into the group.
        cont = msg({"type": "oa:continue"})
        check(cont and cont.get("ok") and cont.get("reviewStep") and sr.url.endswith("/screening"), f"smartrecruiters: Continue went to step 2 and filled it ({str(cont)[:120]})")
        sr.wait_for_timeout(500)
        step2 = (msg({"type": "oa:fields"}) or {}).get("fields", [])
        labels = [f["label"] for f in step2]
        for want in ["legally authorized to work", "require sponsorship", "referred by a Bluefin employee", "privacy notice of Bluefin"]:
            check(any(want in l for l in labels), f"smartrecruiters screening: the question {want!r} is read from the component ({[l[:40] for l in labels]})")
        check(not any(l.strip() in ("*", "") for l in labels), "smartrecruiters screening: no question is left named '*'")
        picked = sr.evaluate("""() => Object.fromEntries(["q-auth", "q-sponsor"].map((id) => [id,
            [...document.getElementById(id).querySelectorAll("x-radio")].filter((r) => r.getAttribute("aria-checked") === "true").map((r) => r.dataset.text).join()]))""")
        check(picked["q-auth"] == "Yes", f"smartrecruiters screening: authorized to work = Yes ({picked['q-auth']!r})")
        check(picked["q-sponsor"] == "No", f"smartrecruiters screening: needs sponsorship = No ({picked['q-sponsor']!r})")
        auth_f = next((f for f in step2 if "legally authorized" in f["label"]), None)
        rev = msg({"type": "oa:reveal", "id": auth_f["id"]}) if auth_f else None
        check(rev and rev.get("ok"), "smartrecruiters screening: Show me finds a Yes/No question inside the form's shadow roots")
        sub = msg({"type": "oa:submit", "confirm": False})
        check(sub and (sub.get("ok") or "Fill these in first" in (sub.get("error") or "")), f"smartrecruiters screening: Submit is found on the last step ({sub})")
        sr.close()

        # Oracle Recruiting Cloud: the email page (with a hidden honeypot), then NEXT to one page with every
        # section. The resume goes into "Import your profile" first; Address Line 1 keeps what's typed; the ZIP
        # pick fills City, State, County; Title isn't guessed; the marketing opt-in is never ticked; the
        # E-Signature follows auto-consent; job details come from the site's own endpoint.
        sw.evaluate("""async () => { const { profile } = await chrome.storage.local.get('profile');
            Object.assign(profile, { address: '2495 Bancroft Way', city: 'Berkeley', state: 'CA', zip: '94704' }); await chrome.storage.local.set({ profile }); }""")
        auto_consent = bool(sw.evaluate("async () => (await chrome.storage.local.get('settings')).settings.autoConsent"))
        orc = ctx.new_page()
        orc.goto(f"https://{ORC_HOST}{ORC_JOB}/apply/email")
        orc.wait_for_timeout(1500)
        om = lambda m: sw.evaluate("""async (m) => { const [tab] = await chrome.tabs.query({url: "https://*.oraclecloud.com/*"});
            return chrome.tabs.sendMessage(tab.id, m); }""", m)
        det = om({"type": "oa:detect"})
        check(det and det.get("adapter") == "oracle" and det.get("isApplicationPage") and det.get("multiStep"), f"oracle: adapter detected on the email page ({det and det.get('adapter')})")
        om({"type": "oa:fill"})
        got = orc.evaluate("""() => ({ email: document.getElementById("primary-email-0").value, honey: document.getElementById("honey-pot-1").value,
            terms: document.getElementById("legal-disclaimer-checkbox").checked })""")
        check(got["email"] == "aydan@example.com", "oracle: the email page gets the profile's email")
        check(got["honey"] == "", "oracle: the hidden honeypot is never filled")
        check(got["terms"] == auto_consent, f"oracle: the terms box follows auto-consent ({got['terms']} vs {auto_consent})")
        cont = om({"type": "oa:continue"})
        check(cont and cont.get("ok") and cont.get("reviewStep") and orc.url.endswith("/apply/section/1"), f"oracle: Continue presses NEXT and fills the form ({str(cont)[:120]})")
        orc.wait_for_timeout(500)
        got = orc.evaluate("""() => { const v = (id) => document.getElementById(id).value; const files = (sel) => document.querySelector(sel).files.length;
            return { first: v("firstName-21"), known: v("knownAs-22"), last: v("lastName-24"), title: v("title-25"), addr: v("addressLine1-28"),
                     zip: v("postalCode-31"), city: v("city-32"), county: v("region1-35"), auth: document.getElementById("q-auth-y").checked,
                     imported: !!document.body.dataset.imported, importFile: files(".apply-flow-profile-import-awli__file-upload"), resume: files("#attachment-upload-2"),
                     optIn: document.getElementById("opt-in").checked, esign: v("fullName-4") }; }""")
        check(got["first"] == "Aydan" and got["known"] == "Aydan" and got["last"] == "Gonzalez", "oracle: name, preferred name, last name filled")
        check(got["title"] == "", "oracle: Title (Mr., Ms.) is left alone")
        check(got["addr"] == "2495 Bancroft Way", f"oracle: Address Line 1 keeps the street ({got['addr']!r})")
        check(got["zip"] == "94704" and got["city"] == "BERKELEY" and got["county"] == "ALAMEDA", f"oracle: ZIP picked from its list, and the site filled City and County ({got['zip']}, {got['city']}, {got['county']})")
        check(got["auth"], "oracle: authorized to work = Yes")
        check(got["importFile"] == 1 and got["imported"] and got["resume"] == 1, "oracle: the resume went into Import your profile (for the site to read) and Upload Resume")
        check(not got["optIn"], "oracle: the marketing opt-in is never ticked")
        check(got["esign"] == ("Aydan Gonzalez" if auto_consent else ""), f"oracle: the E-Signature follows auto-consent ({got['esign']!r})")
        saved = sw.evaluate("""async () => Object.values(await chrome.storage.local.get(null)).map((v) => v && v.job).find((j) => j && /robot arms/.test(j.description || "") && j.company === "Bluefin Robotics") || null""")
        check(bool(saved), "oracle: company from the page title, description from the site's own job endpoint")
        sub = om({"type": "oa:submit", "confirm": False})
        check(sub and (sub.get("ok") or "Fill these in first" in (sub.get("error") or "")), f"oracle: Submit is found on the form ({str(sub)[:120]})")
        orc.close()

        success_factors(sw, ctx, check)
        big_tech(ctx, sw, check)

        # Workday My Information: filled values must reach Workday's form state, so Save and Continue works.
        sw.evaluate("""async () => {
            const { profile } = await chrome.storage.local.get('profile');
            Object.assign(profile, { address: '2495 Bancroft Way', city: 'Berkeley', state: 'CA', zip: '94704', phone: '555-555-0100' });
            await chrome.storage.local.set({ profile });
        }""")
        # Driven through the real side panel, like a user: the panel has focus, the Workday page
        # doesn't. (Playwright fakes page focus by default, which hid the original bug.)
        info_url = "https://acme.wd5.myworkdayjobs.com/External/job/Remote/Info_R3/apply"
        sw.evaluate("""(u) => chrome.storage.local.set({['job:acme.wd5.myworkdayjobs.com/External/job/Remote/Info_R3']: { job: {
            title: '2027 Summer Internship Program - Software Engineer', company: 'Acme Health',
            posted: Date.parse('2026-11-30T12:00:00'), salary: '$41,200 - $66,000 USD / year', location: 'Remote' } }})""", info_url)
        info = ctx.new_page()
        info.goto(info_url)
        info.wait_for_timeout(1200)
        ctx.new_cdp_session(info).send("Emulation.setFocusEmulationEnabled", {"enabled": False})
        panel = ctx.new_page()
        panel.add_init_script("""(() => {
            if (!location.href.includes('sidepanel')) return;
            const realQuery = chrome.tabs.query.bind(chrome.tabs);
            chrome.tabs.query = (q) => q.active ? realQuery({ url: '%s' }) : realQuery(q);
        })()""" % info_url)
        panel.goto(f"chrome-extension://{ext_id}/src/sidepanel/sidepanel.html")
        panel.wait_for_selector("#action-bar:not([hidden])", timeout=10000)
        check(info.evaluate("document.hasFocus()") is False, "workday page is unfocused during fill (side panel click)")
        card = panel.inner_text("#job-card")
        check("2027 Summer Internship Program" in card and "$41,200" in card and "Posted" in card and "My Information" in card,
              f"side panel job card shows title, pay, posted date, and step ({card!r})")
        check(panel.inner_text("#btn-fill") == "Autofill this page", "main button starts as Autofill this page")
        panel.click("#btn-fill")
        panel.wait_for_selector("#checklist:not([hidden])", timeout=30000)
        check(info.evaluate("document.hasFocus()") is False, "workday page stayed unfocused while filling")
        body = panel.inner_text("#check-body")
        check("Required (8 of 8 filled)" in body and body.index("First Name") < body.index("State") < body.index("Phone Device Type") < body.index("Phone Number"), f"checklist lists required fields in page order ({body!r})")
        check("Optional" in body and panel.locator("#check-body li.empty", has_text="Address Line 2").count() == 1, "address line 2 listed as optional and left empty")
        # Clicking a checklist item brings that field into view on the page.
        info.evaluate("() => window.scrollTo(0, 0)")
        panel.locator("#check-body .check-item", has_text="Address Line 2").click()
        info.wait_for_timeout(900)
        y = info.evaluate("() => { const r = document.getElementById('addressLine2').getBoundingClientRect(); return [r.top, innerHeight]; }")
        check(0 <= y[0] <= y[1], f"clicking a checklist item scrolls the page to it ({y})")
        check(info.evaluate("() => !!document.querySelector('#addressLine2.oa-flash, #addressLine2 ~ .oa-flash') || document.getElementById('addressLine2').classList.contains('oa-flash')"),
              "the revealed field is highlighted")
        check("Continue application" in panel.inner_text("#btn-fill"), f"main button becomes Continue application ({panel.inner_text('#btn-fill')!r})")
        # Reopening the panel (or switching back to this tab) picks up where the fill left off.
        panel.reload()
        panel.wait_for_selector("#action-bar:not([hidden])", timeout=10000)
        panel.wait_for_selector("#checklist:not([hidden])", timeout=5000)
        check("Continue application" in panel.inner_text("#btn-fill") and "Required (8 of 8 filled)" in panel.inner_text("#check-body"),
              f"reopened panel keeps the checklist and Continue application ({panel.inner_text('#btn-fill')!r})")
        panel.set_viewport_size({"width": 400, "height": 1000})
        panel.screenshot(path=os.path.join(tempfile.gettempdir(), "oa-sidepanel-apply.png"))
        # The cover letter pop-up fits the narrow panel.
        panel.dblclick("#btn-cover"); panel.wait_for_selector(".lf-dialog[open] .lf-card"); panel.wait_for_timeout(200)
        check(panel.locator(".lf-dialog").count() == 1, f"a double click opens one pop-up ({panel.locator('.lf-dialog').count()})")
        box = panel.eval_on_selector(".lf-dialog", "e => { const r = e.getBoundingClientRect(); return [r.left, r.right, e.scrollWidth <= e.clientWidth + 1]; }")
        check(box[0] >= 0 and box[1] <= 400 and box[2], f"cover letter pop-up fits the side panel ({box})")
        panel.wait_for_timeout(300); panel.screenshot(path=os.path.join(tempfile.gettempdir(), "oa-sidepanel-cover1.png"))
        panel.click(".lf-next"); panel.screenshot(path=os.path.join(tempfile.gettempdir(), "oa-sidepanel-cover2.png"))
        panel.click(".lf-close"); panel.wait_for_timeout(150)
        check(panel.locator(".lf-dialog").count() == 0, "the pop-up's X closes it")
        iv = lambda sel: info.eval_on_selector(sel, "e => e.tagName === 'BUTTON' ? e.textContent : e.value")
        check(iv("#addressLine2") == "", f"address line 2 left blank ({iv('#addressLine2')!r})")
        check(iv("#phoneExtension") == "", f"phone extension left blank ({iv('#phoneExtension')!r})")
        check(iv("#state") == "California", f"state 'CA' picked California ({iv('#state')!r})")
        check(iv("#phoneType") == "Mobile", f"phone device type set ({iv('#phoneType')!r})")
        # Continue application: saves this step (Workday validates it) and fills the next one.
        panel.click("#btn-fill")
        panel.wait_for_function("() => document.getElementById('site').textContent.includes('My Experience')", timeout=30000)
        errs = info.inner_text("#errors")
        check(errs == "" and info.inner_text("#step") == "My Experience", f"Save and Continue accepts the filled step (errors: {errs!r})")
        # Walkthrough in the side panel: a new user's first fill result explains the colors.
        sw.evaluate("async () => chrome.storage.local.set({ guide: { tour: 'done', dismissed: {}, used: {} } })")
        panel.reload(); panel.wait_for_selector("#checklist:not([hidden])", timeout=10000)
        panel.wait_for_selector("#guide-tip:not([hidden])", timeout=5000)
        tip = panel.inner_text("#guide-tip")
        check("Here's what OpenApply filled" in tip and "Answered by AI" in tip and "Submit application" in tip, f"panel tour: first fill explains the colors ({tip[:90]!r})")
        panel.click("#guide-ok")
        panel.wait_for_timeout(400)
        g = sw.evaluate("async () => (await chrome.storage.local.get('guide')).guide")
        check(g["dismissed"].get("panel-colors") and g["dismissed"].get("panel-fill"), "panel tour: Got it dismisses the colors card (and the fill tip after a fill)")
        check(panel.inner_text("#guide-tip") == "" or "tailor" in panel.inner_text("#guide-tip").lower(), "panel tour: the next tip is a one-time tailoring tip")
        sw.evaluate("async () => chrome.storage.local.remove('guide')")
        panel.close(); info.close()

        # Workday My Experience: MM / YYYY dates entered once, not scrambled.
        # "React" on the profile: the catalog only has "React Native", a different skill, so nothing is added for it.
        sw.evaluate("""async () => { const { profile, profiles } = await chrome.storage.local.get(["profile", "profiles"]);
            const p = profiles.list.find((x) => x.id === profiles.active) || profiles.list[0];
            const react = { label: "Frameworks", items: ["React"] };
            p.skills = [...(p.skills || []), react];
            await chrome.storage.local.set({ profile: { ...profile, skills: [...(profile.skills || []), react] }, profiles }); }""")
        exp, res = fill("https://acme.wd5.myworkdayjobs.com/External/job/Remote/Exp_R4/apply")
        check(res and res.get("ok"), "workday my-experience fill returned ok")
        dates = exp.evaluate("""() => [...document.querySelectorAll('.wd-entry')].map((e) => ['startDate', 'endDate'].map((f) => {
            const w = e.querySelector('[data-automation-id=formField-' + f + ']');
            return w.querySelector('[data-automation-id=dateSectionMonth-display]').textContent + '/' + w.querySelector('[data-automation-id=dateSectionYear-display]').textContent;
        }))""")
        check(dates == [["09/2026", "MM/YYYY"], ["01/2025", "05/2026"]], f"workday dates entered once and correctly ({dates})")
        check(exp.evaluate("() => !document.querySelector('[aria-invalid=true]')"), "no date marked invalid")
        check(exp.eval_on_selector_all("[data-automation-id=jobTitle]", "els => els.map(e => e.value)") == ["ML Intern", "Tutor"], "both jobs added to their own entries")
        picked = exp.eval_on_selector_all("#skillsel [data-automation-id=selectedItem]", "els => els.map(e => e.textContent)")
        check(picked == ["Python", "Java", "Rust", "Go (Programming Language)"], f"workday skills added from the profile, matches only (React never as React Native), even with a chip already there ({picked})")
        sites = exp.eval_on_selector_all(".sites input", "els => els.map(e => e.value)")
        check(sites == ["https://github.com/AydanEddieGonzalez"], f"workday Websites: Add clicked and the profile's site filled ({sites})")
        check(exp.eval_on_selector("#wdresume", "e => e.files.length === 0 && !e.closest('.oa-missing')"), "an uploaded resume Workday lists by name isn't re-uploaded or marked missing")
        check(not any("Upload a file" in m for m in (res.get("summary") or {}).get("missing", [])), f"resume not listed as needing you ({(res.get('summary') or {}).get('missing')})")
        notes = (res.get("summary") or {}).get("notes", [])
        check(any(n.startswith("Skills: added") for n in notes), f"skills report for the side panel ({notes})")
        exp.close()

        # The same step as live tenants draw it: sections named by role=group + h4, one "add-button" per section.
        live, res = fill("https://acme.wd5.myworkdayjobs.com/External/job/Remote/ExpLive_R6/apply")
        live.wait_for_timeout(500)
        jobs_live = live.eval_on_selector_all("[id$='--jobTitle']", "els => els.map(e => e.value)")
        check(jobs_live == ["ML Intern", "Tutor"], f"workday live layout: a Work Experience entry added and filled per job ({jobs_live})")
        schools = live.eval_on_selector_all("[data-automation-id=formField-school] [data-automation-id=selectedItem]", "els => els.map(e => e.textContent)")
        degrees = live.eval_on_selector_all("[id$='--degree']", "els => els.map(e => e.textContent)")
        check(schools == ["UC Berkeley", "De Anza College"] and degrees == ["Bachelor's Degree", "Associate's Degree"],
              f"workday live layout: an Education entry per school, the school searched and picked ({schools}, {degrees})")
        live.close()

        # Submit application on Workday's Review step: the submit is logged (tracker, "Application sent"
        # pop-up) whether Workday confirms in a dialog over the page or on a page that draws late.
        def wd_submit(url):
            pg = ctx.new_page()
            pg.goto(url)
            pg.wait_for_timeout(1500)
            r = None
            for confirm in (False, True):
                r = sw.evaluate("""async ([u, confirm]) => {
                    const [tab] = await chrome.tabs.query({ url: u });
                    return chrome.tabs.sendMessage(tab.id, { type: "oa:submit", confirm });
                }""", [url, confirm])
            return pg, r
        def logged(key):
            tr = sw.evaluate("async () => (await chrome.storage.local.get('tracker')).tracker || []")
            return [t for t in tr if key in t["url"] and t["status"] == "Applied"]
        dlg, r = wd_submit("https://acme.wd5.myworkdayjobs.com/External/job/Remote/Rev_R5/apply")
        check(r and r.get("submitted"), f"workday review step: Submit application submits ({r})")
        dlg.wait_for_selector("#oa-submitted .card", timeout=8000)
        check(bool(logged("Rev_R5")), "a Workday confirmation dialog over the review page (Submit still showing) is logged as Applied")
        check("Application sent" in dlg.inner_text("#oa-submitted .card"), "and shows the Application sent pop-up")
        if not dlg.is_closed():
            dlg.close()
        late, r = wd_submit("https://acme.wd5.myworkdayjobs.com/External/job/Remote/Rev_R6/apply")
        check(r and r.get("submitted"), f"workday submit that goes to a new page ({r})")
        late.wait_for_url("**/Rev_R6/done", timeout=8000)
        late.wait_for_selector("#oa-submitted .card", timeout=10000)
        check(bool(logged("Rev_R6")), "a thank-you page that draws itself after it loads is still caught (Applied)")
        if not late.is_closed():
            late.close()
        # Leave the tracker as the later tests expect it.
        sw.evaluate("""async () => { const { tracker } = await chrome.storage.local.get('tracker');
            await chrome.storage.local.set({ tracker: (tracker || []).filter((t) => !/Rev_R[56]/.test(t.url)) }); }""")

        # Workday queue run on a step whose Next never advances.
        wd_url = "https://acme.wd5.myworkdayjobs.com/External/job/Remote/Intern_R1/apply"
        sw.evaluate("""async (u) => {
            await chrome.storage.local.set({queue: {items: [{url: u, status: "pending"}], running: false, currentIndex: -1, tabId: null}});
        }""", wd_url)
        ext.evaluate("() => chrome.runtime.sendMessage({type: 'queueStart'})")
        wd = None
        for _ in range(80):
            wd = next((pg for pg in ctx.pages if "myworkdayjobs" in pg.url), None)
            if wd: break
            ext.wait_for_timeout(250)
        check(wd is not None, "queue opened the Workday step")
        if wd:
            wd.wait_for_function("() => document.querySelector('#fn').value !== ''", timeout=20000)
            # The run waits up to 15s for Workday to save and show the next step before giving up.
            for _ in range(120):
                q = sw.evaluate("async () => (await chrome.storage.local.get('queue')).queue")
                if q["items"][0]["status"] == "error": break
                ext.wait_for_timeout(250)
            clicks = wd.eval_on_selector("[data-automation-id=bottom-navigation-next-button]", "b => +(b.dataset.clicks || 0)")
            check(clicks == 1, f"#10 stuck Next clicked once, not in a loop ({clicks} clicks)")
            check(wd.eval_on_selector("#lb", "e => e.style.display") == "none", "#19 dropdown closed after reading its options")
            qstate = sw.evaluate("async () => (await chrome.storage.local.get('queue')).queue")
            item = qstate["items"][0]
            check(item["status"] == "error" and "next step" in item.get("error", ""), f"#10 queue item explains it stopped ({item.get('status')}: {item.get('error')})")
            sw.evaluate("() => chrome.storage.local.set({queue: {items: [], running: false, currentIndex: -1, tabId: null}})")
            wd.close()

        # Workday SPA: Apply Manually changes the route without a page load; the queue must keep going.
        spa_url = "https://acme.wd5.myworkdayjobs.com/External/job/Remote/Spa_R2"
        sw.evaluate("""async (u) => {
            await chrome.storage.local.set({queue: {items: [{url: u, status: "pending"}], running: false, currentIndex: -1, tabId: null}});
        }""", spa_url)
        ext.evaluate("() => chrome.runtime.sendMessage({type: 'queueStart'})")
        spa = None
        for _ in range(80):
            spa = next((pg for pg in ctx.pages if "Spa_R2" in pg.url), None)
            if spa: break
            ext.wait_for_timeout(250)
        if spa:
            try:
                spa.wait_for_function("() => document.querySelector('#fn')?.value === 'Aydan'", timeout=25000)
                filled = True
            except Exception:
                filled = False
            check(filled and "/apply/applyManually" in spa.url, "#14 queue kept going after a client-side route change")
            for _ in range(60):
                qstate = sw.evaluate("async () => (await chrome.storage.local.get('queue')).queue")
                if qstate["items"][0]["status"] != "running": break
                ext.wait_for_timeout(250)
            check(qstate["items"][0]["status"] == "review", f"#14 Workday SPA job waiting for review ({qstate['items'][0]['status']})")
            sw.evaluate("() => chrome.storage.local.set({queue: {items: [], running: false, currentIndex: -1, tabId: null}})")
            spa.close()
        else:
            check(False, "#14 queue opened the Workday SPA posting")

        # Job-site accounts. Autofill on a sign-in page (Apply mode): Create Account is opened and filled
        # with a new password saved in OpenApply first, the terms box left alone, Create not pressed.
        sw.evaluate("() => chrome.storage.local.remove('vault')")
        acct, res = fill("https://acme.wd5.myworkdayjobs.com/External/job/Remote/Acct_R7/apply")
        acct.wait_for_timeout(800)
        a_pw = acct.eval_on_selector("[data-automation-id=password]", "e => e.value")
        a_ver = acct.eval_on_selector("[data-automation-id=verifyPassword]", "e => e.value")
        check(len(a_pw) == 20 and a_pw == a_ver, "account: a new 20-character password fills both password boxes")
        check(acct.eval_on_selector("[data-automation-id=email]", "e => e.value") == "aydan@example.com", "account: the profile's email is used")
        check(not acct.eval_on_selector("#agree", "e => e.checked"), "account: the terms box is left for the user (autoConsent off)")
        check(acct.evaluate("() => !document.body.dataset.created"), "account: Apply mode never presses Create Account")
        check("Create Account" in (res or {}).get("error", ""), f"account: the panel says to press Create Account ({(res or {}).get('error')})")
        vault = sw.evaluate("async () => (await chrome.storage.local.get('vault')).vault || []")
        check(len(vault) == 1 and vault[0]["site"] == "acme.wd5.myworkdayjobs.com" and a_pw not in json.dumps(vault), "account: the password is saved, encrypted, before anything is submitted")
        check(acct.evaluate("() => document.documentElement.dataset.oaCredentialOffered === '1'"), "account: the password is offered to Chrome's password manager")
        acct.close()

        # Autopilot on a sign-in page with no terms box: the account is created, and the run fills the form.
        sw.evaluate("() => chrome.storage.local.remove('vault')")  # a new employer: nothing saved yet
        acct_url = "https://acme.wd5.myworkdayjobs.com/External/job/Remote/Late_R10/apply"  # drawn late, like live Workday
        sw.evaluate("""async (u) => { await chrome.storage.local.set({queue: {items: [{url: u, status: "pending"}], running: false, currentIndex: -1, tabId: null}}); }""", acct_url)
        ext.evaluate("() => chrome.runtime.sendMessage({type: 'queueStart'})")
        made = None
        for _ in range(80):
            made = next((pg for pg in ctx.pages if "Late_R10" in pg.url), None)
            if made: break
            ext.wait_for_timeout(250)
        created = ""
        if made:
            try:
                made.wait_for_function("() => document.body.dataset.created", timeout=20000)
                created = made.evaluate("() => document.body.dataset.created")
            except Exception:
                created = ""
        parts = created.split("|")
        check(len(parts) == 3 and parts[0] == "aydan@example.com" and parts[1] == parts[2] and len(parts[1]) == 20, f"account: Autopilot creates the account ({created!r})")
        if made:
            try:
                made.wait_for_function("() => document.querySelector('#fn')?.value === 'Aydan'", timeout=25000)
                went_on = True
            except Exception:
                went_on = False
            check(went_on, "account: the run goes on to fill the application after creating it")
        sw.evaluate("() => chrome.storage.local.set({queue: {items: [], running: false, currentIndex: -1, tabId: null}})")
        if made: made.close()

        # Next time on the same employer's site: signed in with the saved password, once.
        again, res = fill("https://acme.wd5.myworkdayjobs.com/External/job/Remote/Acct_R9/apply")
        try:
            again.wait_for_function("() => document.body.dataset.signedIn", timeout=8000)
            signed = again.evaluate("() => document.body.dataset.signedIn")
        except Exception:
            signed = ""
        check(len(parts) == 3 and signed == f"aydan@example.com|{parts[1]}", f"account: the saved password signs in on the same employer's site ({signed!r})")
        again.close()
        # The Passwords tab in the Career hub: the saved account, searchable, revealed on request.
        app.goto(base + "#profile/passwords"); app.wait_for_selector(".pw-row", timeout=8000)
        row_text = app.inner_text(".pw-row")
        check("acme.wd5.myworkdayjobs.com" in row_text and "aydan@example.com" in row_text and len(parts) == 3 and parts[1] not in row_text, f"passwords tab: the account is listed, its password hidden ({row_text!r})")
        app.fill(".pw-search", "nothing-like-this"); app.wait_for_timeout(200)
        check(app.locator(".pw-row").count() == 0 and "Nothing matches" in app.inner_text(".pw-body"), "passwords tab: search filters the list")
        app.fill(".pw-search", "acme"); app.wait_for_timeout(200)
        app.click(".pw-row .pw-actions button >> nth=0"); app.wait_for_timeout(400)
        check(len(parts) == 3 and app.inner_text(".pw-value") == parts[1], "passwords tab: Show reveals the password")
        check("null" not in app.inner_text(".pw-body"), "passwords tab: no stray text under the list")
        shot("passwords")
        app.fill(".pw-search", "")
        sw.evaluate("() => chrome.storage.local.remove('vault')")
        # The dashboard's Apply (and the shortcut) never make or sign into an account: only Autopilot
        # and the side panel's Autofill button do.
        apply_url = "https://acme.wd5.myworkdayjobs.com/External/job/Remote/Acct_R7/apply"
        tab_id = sw.evaluate("async () => (await chrome.tabs.create({ url: 'about:blank' })).id")
        ext.evaluate("([id, u]) => chrome.runtime.sendMessage({ type: 'applyTab', tabId: id, url: u })", [tab_id, apply_url])
        applied = None
        for _ in range(40):
            applied = next((pg for pg in ctx.pages if "Acct_R7" in pg.url), None)
            if applied: break
            ext.wait_for_timeout(250)
        if applied:
            applied.wait_for_selector("[data-automation-id=password]", timeout=10000)
            applied.wait_for_timeout(6000)  # long enough for an Apply fill to have run
            empty = applied.eval_on_selector("[data-automation-id=password]", "e => e.value === ''")
            vault_now = sw.evaluate("async () => (await chrome.storage.local.get('vault')).vault || []")
            check(empty and not vault_now, "account: the dashboard's Apply leaves the account form to the user")
            applied.close()
        else:
            check(False, "account: Apply opened the sign-in page")

        # Side panel on a supported page whose content script is gone (extension reloaded): it re-injects.
        sw.evaluate("() => chrome.storage.local.set({'job:boards.greenhouse.io/acme/jobs/5': {tailoredText: 'Aydan Gonzalez\\n## Skills\\nGo'}})")
        orphan = ctx.new_page()
        orphan.goto("https://job-boards.greenhouse.io/acme/jobs/5")
        orphan.wait_for_timeout(1000)
        sp = ctx.new_page()
        sp.add_init_script("""(() => {
            if (!location.href.includes('sidepanel')) return;
            const realQuery = chrome.tabs.query.bind(chrome.tabs);
            chrome.tabs.query = (q) => q.active ? realQuery({ url: 'https://job-boards.greenhouse.io/acme/jobs/5' }) : realQuery(q);
            const realRuntimeSend = chrome.runtime.sendMessage.bind(chrome.runtime);
            chrome.runtime.sendMessage = (m, ...a) => m?.type === 'getArtifacts' && window.__oaFail ? Promise.resolve({ ok: false, error: 'Storage is full' }) : realRuntimeSend(m, ...a);
            const realSend = chrome.tabs.sendMessage.bind(chrome.tabs);
            let failed = false;
            chrome.tabs.sendMessage = (id, m) => {
                if (m.type === 'oa:detect' && !failed) { failed = true; return Promise.reject(new Error('Receiving end does not exist.')); }
                return realSend(id, m);
            };
        })()""")
        sp.goto(f"chrome-extension://{ext_id}/src/sidepanel/sidepanel.html")
        sp.wait_for_timeout(2500)
        site = sp.inner_text("#site")
        check("Greenhouse" in site and sp.eval_on_selector("#unsupported", "e => e.hidden"), f"#44 side panel recovers a supported page with no content script ({site!r})")
        sp.evaluate("() => { window.__oaFail = true; document.getElementById('dl-tailored').click(); }")
        sp.wait_for_timeout(400)
        st = sp.inner_text("#apply-status")
        check("Storage is full" in st, f"#45 a failed action shows in the side panel ({st!r})")
        sp.close(); orphan.close()

        # ---------- Inbox check: Gmail feed -> local match -> AI -> tracker move, with undo ----------
        real_tracker = sw.evaluate("async () => (await chrome.storage.local.get('tracker')).tracker")
        acme_url = "https://job-boards.greenhouse.io/acme-co/jobs/77"
        sw.evaluate("""async (u) => { await chrome.storage.local.remove('inbox'); await chrome.storage.local.set({ tracker: [
            { url: u, title: 'Software Engineer Intern', company: 'Acme & Co', status: 'Applied', appliedAt: Date.now() - 5 * 86400000, createdAt: Date.now() - 5 * 86400000 },
            { url: 'https://job-boards.greenhouse.io/globex/jobs/7', title: 'Machine Learning Intern', company: 'Globex', status: 'Applied', appliedAt: Date.now() - 3 * 86400000, createdAt: Date.now() - 3 * 86400000 }] }); }""", acme_url)
        send = lambda m: (ext.evaluate("(m) => chrome.runtime.sendMessage(m)", m) or {}).get("data")
        accounts = send({"type": "inboxAccounts"})
        check(accounts == [{"index": 0, "address": "you@example.com"}], f"inbox: the signed-in Gmail account is found ({accounts})")
        ai_before = len(llm_calls)
        send({"type": "inboxSetEnabled", "enabled": True, "account": accounts[0] if accounts else None})
        lc = send({"type": "inboxState"}).get("lastCheck") or {}
        check(lc.get("ok") and lc.get("found") == 1 and lc.get("moved") == 1, f"inbox: check ran, one email matched and one job moved ({lc})")
        get_acme = lambda: next(t for t in sw.evaluate("async () => (await chrome.storage.local.get('tracker')).tracker") if t["url"] == acme_url)
        a = get_acme()
        check(a["status"] == "Rejected" and a["history"][-1]["status"] == "Rejected" and a["history"][-1].get("ai") is True,
              f"inbox: the tracked job moved to Rejected, history marked as AI ({a['status']})")
        check(len(a.get("aiChecks", [])) == 1 and a["aiChecks"][0]["prevStatus"] == "Applied", "inbox: the move is logged with the status it replaced")
        check(sum("Decide what this email says" in c for c in llm_calls[ai_before:]) == 1, "inbox: exactly one email was sent to the AI")
        prints = [r for r in MAIL_REQUESTS if "view=pt" in r]
        check(len(prints) == 1 and "th=18c2f0a1b2c3d4e5" in prints[0], f"inbox privacy: only the matched email was opened ({prints})")
        check(not any("18c2f0a1b2c3d4e6" in r for r in MAIL_REQUESTS), "inbox privacy: the unmatched entry's print view was never requested")

        app.goto(base + "#tracker"); app.wait_for_selector(".board")
        card = app.locator(".board-col[data-stage='Rejected'] .board-card", has_text="Software Engineer Intern")
        check(card.count() == 1 and card.locator(".ai-flag").inner_text() == "Checked by AI", "inbox: tracker card shows the Checked by AI flag")
        check(app.locator(".board-card", has_text="Machine Learning Intern").locator(".ai-flag").count() == 0, "inbox: untouched jobs have no flag")

        # Pressing the flag and moving must not drag the card.
        def flag_center():
            b = card.locator(".ai-flag").bounding_box()
            return b["x"] + b["width"] / 2, b["y"] + b["height"] / 2
        cls = lambda: card.evaluate("e => [e.classList.contains('dragging'), e.getAttribute('draggable')]")
        def press_flag_and_move(path):
            fx, fy = flag_center()
            app.mouse.move(fx, fy); app.mouse.down()
            for dx, dy in path:
                app.mouse.move(fx + dx, fy + dy)
            during = cls()
            app.mouse.up(); app.wait_for_timeout(200)
            if app.locator(".drawer").count():  # a release over the card counts as a click on it
                app.keyboard.press("Escape"); app.wait_for_timeout(400)
            return during, cls()
        during, after = press_flag_and_move([(4, -3), (10, -8), (20, -14), (30, -20)])
        check(during == [False, "false"], f"inbox drag: pressing the flag and moving never starts a drag ({during})")
        check(after == [False, "true"] and get_acme()["status"] == "Rejected", f"inbox drag: draggable again after release, status unchanged ({after})")
        during, after = press_flag_and_move([(5, 5), (60, 40), (200, 120)])
        check(during[0] is False and after == [False, "true"] and get_acme()["status"] == "Rejected",
              f"inbox drag: released outside the card, draggable restored, status unchanged ({during}, {after})")

        # The popover.
        card.locator(".ai-flag").click()
        app.wait_for_selector(".ai-pop")
        pop = app.inner_text(".ai-pop")
        check("Update on your application to Acme & Co" in pop and "move forward with other candidates" in pop and "Open in Gmail" in pop,
              f"inbox: the flag's popover shows the subject, reason, and Open in Gmail ({pop[:80]!r})")
        href = app.get_attribute(".ai-pop a", "href")
        check(href == "https://mail.google.com/mail/u/0/#all/18c2f0a1b2c3d4e5", f"inbox: Open in Gmail links to the thread ({href})")

        # Undo restores it.
        app.click(".ai-pop button:has-text('Undo')")
        app.wait_for_function("() => document.querySelector(\".board-col[data-stage='Applied'] .board-card[data-url$='acme-co/jobs/77']\")", timeout=5000)
        a = get_acme()
        check(a["status"] == "Applied" and not a.get("aiChecks") and app.locator(".ai-flag").count() == 0,
              f"inbox: Undo moves the job back to Applied and drops the flag ({a['status']})")

        # Dragging a flagged card by its title still works.
        def recheck():
            sw.evaluate("() => chrome.storage.local.remove('inbox')")
            return send({"type": "inboxCheckNow"})
        r = recheck()
        check(r.get("ok") and r.get("moved") == 1, f"inbox: a second check moves it again ({r})")
        app.goto(base + "#tracker"); app.wait_for_selector(".board")
        card = app.locator(".board-col[data-stage='Rejected'] .board-card", has_text="Software Engineer Intern")
        card.locator(".board-card-title").drag_to(app.locator(".board-col[data-stage='Interviewing']"))
        app.wait_for_function("() => document.querySelector(\".board-col[data-stage='Interviewing'] .board-card[data-url$='acme-co/jobs/77']\")", timeout=5000)
        check(get_acme()["status"] == "Interviewing", "inbox drag: dragging a flagged card by its title still moves it")
        sw.evaluate("""async (u) => { const { tracker } = await chrome.storage.local.get('tracker');
            await chrome.storage.local.set({ tracker: tracker.map((t) => t.url === u ? { ...t, status: 'Applied', aiChecks: [] } : t) }); }""", acme_url)

        # Home: While you were away. This check runs from Home's own "Check email" button.
        sw.evaluate("() => chrome.storage.local.remove('inbox')")
        app.goto(base + "#home"); app.wait_for_selector(".home-band")
        app.click(".page-title-actions button:has-text('Check email')")
        app.wait_for_function("() => /found|No new replies|Couldn't|Allow/.test(document.getElementById('toast')?.textContent || '')", timeout=15000)
        msg = app.inner_text("#toast")
        check("1 reply found" in msg and "1 job moved" in msg, f"inbox: Home's Check email runs the check and says what it did ({msg!r})")
        app.reload(); app.wait_for_selector(".away-card")
        away = app.inner_text(".away-card")
        check("While you were away" in away and "Acme & Co" in away and "Rejected" in away, f"inbox: Home shows While you were away ({away[:80]!r})")
        app.locator(".away-card li button:has-text('Undo')").click()
        app.wait_for_function("() => !document.querySelector('.away-card')", timeout=5000)
        check(get_acme()["status"] == "Applied", "inbox: Undo on a Home row restores the job and the row goes away")
        r = recheck()
        check(r.get("ok") and r.get("moved") == 1, f"inbox: a fourth check moves it for Got it ({r})")
        app.reload(); app.wait_for_selector(".away-card")  # Home builds the card on load, so reopen it
        app.click(".away-card button:has-text('Got it')")
        app.wait_for_timeout(400)
        check(app.locator(".away-card").count() == 0, "inbox: Got it hides the card")
        app.reload(); app.wait_for_selector(".home-band"); app.wait_for_timeout(500)
        check(app.locator(".away-card").count() == 0, "inbox: the card stays hidden after reload")
        check(not any("18c2f0a1b2c3d4e6" in r for r in MAIL_REQUESTS), "inbox privacy: after every check, the unmatched print view was never requested")

        # Off means no Gmail requests; then put the tracker and settings back.
        send({"type": "inboxSetEnabled", "enabled": False})
        n = len(MAIL_REQUESTS)
        r = send({"type": "inboxCheckNow"})
        check(len(MAIL_REQUESTS) == n and not r.get("ok"), f"inbox: off means no Gmail requests ({r})")
        # With it off, the Tracker's Check email takes you to Settings to turn it on (nothing fetched).
        app.goto(base + "#tracker"); app.wait_for_selector(".board")
        app.click(".page-title-actions button:has-text('Check email')")
        app.wait_for_function("() => location.hash === '#profile/settings/inbox'", timeout=5000)
        app.wait_for_selector("#inbox-check")
        check(len(MAIL_REQUESTS) == n and "Turn on Inbox check" in app.inner_text("#toast"), "inbox: Check email with Inbox check off goes to its Settings card, nothing fetched")
        sw.evaluate("""async ([t, s]) => { await chrome.storage.local.remove('inbox'); await chrome.storage.local.set({ tracker: t, settings: s }); }""", [real_tracker, SETTINGS])

        # ---------- Walkthrough and reminders ----------
        guide = lambda: sw.evaluate("async () => (await chrome.storage.local.get('guide')).guide")
        sw.evaluate("async () => chrome.storage.local.set({ guide: { tour: 'new' } })")
        app.goto(base + "#home"); app.wait_for_selector("dialog.welcome-modal", timeout=5000)
        check("Welcome to OpenApply" in app.inner_text("dialog.welcome-modal"), "tour: a new user gets the welcome")
        app.click("dialog.welcome-modal button:has-text('Skip for now')")
        app.wait_for_function("() => !document.querySelector('dialog.welcome-modal')", timeout=3000)
        check(guide()["tour"] == "done", "tour: Skip for now ends it")
        app.goto(base + "#profile/settings"); app.wait_for_selector("#key-anthropic")
        app.click("button:has-text('Replay the tour')")
        app.wait_for_selector(".tour-pop.anchored", timeout=5000)
        check("1 of 5" in app.inner_text(".tour-pop").lower() and app.locator("[data-tour=key].tour-target").count() == 1, "tour: replay starts at the AI key and points at it")
        app.set_viewport_size({"width": 1100, "height": 800}); app.wait_for_timeout(400)
        box = app.evaluate("""() => { const p = document.querySelector('.tour-pop').getBoundingClientRect(); const k = document.getElementById('key-anthropic').getBoundingClientRect();
            return !(p.right < k.left || p.left > k.right || p.bottom < k.top || p.top > k.bottom); }""")
        check(not box, "tour: the key step's pop-over doesn't cover the key field on a smaller window")
        app.wait_for_timeout(800)  # a resize repaints late in headless runs
        shot("tour-key")
        app.set_viewport_size({"width": 1440, "height": 1000})
        app.click(".tour-pop button:has-text('Next')")
        app.wait_for_function("() => location.hash === '#documents'", timeout=3000)
        app.wait_for_function("() => document.querySelector('.tour-pop.anchored')?.innerText.toLowerCase().includes('2 of 5')", timeout=5000)
        check("2 of 5" in app.inner_text(".tour-pop").lower() and app.locator("[data-tour=new-resume].tour-target").count() == 1, "tour: Next goes to the resume step on Documents")
        shot("tour")
        app.click(".tour-pop button[aria-label='End the tour']")
        app.wait_for_function("() => !document.querySelector('.tour-pop')", timeout=3000)
        g = guide()
        check(g["tour"] == "done" and not g.get("replay"), "tour: the X ends it")
        app.goto(base + "#home"); app.wait_for_selector(".home-band")
        check(app.locator(".home-stats .stat").count() == 4 and "Your search" in app.inner_text(".home-body"), "home shows your search in numbers")
        nudges = app.locator(".home-body .nudge")
        n = nudges.count()
        check(n >= 1 and "Up next" in app.inner_text(".home-body"), f"home lists what to do next ({n})")
        if n:
            first = nudges.first.get_attribute("data-id")
            nudges.first.locator("button[aria-label=Dismiss]").click()
            app.wait_for_timeout(500)
            check(guide()["dismissed"].get(first) and app.locator(f".nudge[data-id='{first}']").count() == 0, "home: dismissing a reminder removes it for good")
        shot("home-guide")
        # Elsewhere, one reminder floats in the corner.
        app.goto(base + "#autopilot"); app.reload(); app.wait_for_selector(".ap-grid")  # once per visit: start a new one
        app.evaluate("() => document.getElementById('e2e-no-nudge')?.remove()")
        app.wait_for_selector(".nudge.floating", timeout=5000)
        app.wait_for_timeout(300)
        check(app.locator(".nudge.floating").count() == 1, "elsewhere, one reminder floats in the corner")
        floating = app.locator(".nudge.floating").get_attribute("data-id")
        app.locator(".nudge.floating button[aria-label=Dismiss]").click()
        app.wait_for_timeout(300)
        check(app.locator(".nudge.floating").count() == 0 and guide()["dismissed"].get(floating), "dismissing the corner reminder hides it for good")
        # It's one card per visit: a page re-rendering itself (a save) leaves it alone.
        app.goto(base + "#profile/settings"); app.reload(); app.wait_for_selector("#key-anthropic")
        app.evaluate("() => document.getElementById('e2e-no-nudge')?.remove()")
        app.wait_for_selector(".nudge.floating", timeout=5000)
        shown = app.locator(".nudge.floating").get_attribute("data-id")
        app.select_option("#letter-template", "story"); app.wait_for_timeout(300)
        app.wait_for_timeout(2500)
        check(app.locator(".nudge.floating").count() == 1 and app.locator(".nudge.floating").get_attribute("data-id") == shown, "a save doesn't make the corner reminder slide in again")

        # A step moves on by itself once it's done: saving preferences goes on to Matches.
        real_profile = sw.evaluate(SNAPSHOT_JS)
        sw.evaluate(SET_VIEW_JS, { "preferences": { "roles": [], "jobTypes": [] } })
        sw.evaluate("""async () => { const { guide } = await chrome.storage.local.get('guide');
            await chrome.storage.local.set({ guide: { ...guide, tour: 'active', step: 'prefs', replay: false } }); }""")
        app.goto(base + "#profile/preferences"); app.reload()
        app.wait_for_selector("[data-tour=prefs].tour-target", timeout=8000)
        check("4 of 5" in app.inner_text(".tour-pop").lower(), "tour: the preferences step points at the preferences")
        app.fill("[data-tour=prefs] .chips-input input >> nth=0", "Data Science"); app.keyboard.press("Enter")
        app.click("button:has-text('Save preferences')")
        try:
            app.wait_for_function("() => location.hash === '#matches' && document.querySelector('.tour-pop')?.innerText.toLowerCase().includes('5 of 5')", timeout=8000)
            moved = True
        except Exception:
            moved = False
        check(moved, f"tour: saving preferences moves on to Matches by itself ({app.evaluate('location.hash')})")
        if moved:
            app.click(".tour-pop button:has-text('Finish tour')")
            app.wait_for_function("() => !document.querySelector('.tour-pop')", timeout=3000)
            check(guide()["tour"] == "done", "tour: Finish tour ends it")
        sw.evaluate(RESTORE_JS, real_profile)

        ext.reload(); ext.wait_for_timeout(600)
        ext.click("nav button[data-tab=tracker]"); ext.wait_for_timeout(400)
        check("2 applied" in ext.inner_text("#tracker-count"), "side panel tracker shows 2 applied")
        ext.set_viewport_size({"width": 380, "height": 700})
        ext.screenshot(path="/tmp/oa-sidepanel.png")

        # Auto-consent on: the required "I certify" box is ticked by the fill (it used to go to the AI,
        # which never agrees for the user, so it stayed "needs you").
        sw.evaluate("async () => { const { settings } = await chrome.storage.local.get('settings'); await chrome.storage.local.set({ settings: { ...settings, autoConsent: true } }); }")
        ac = ctx.new_page()
        ac.goto("https://job-boards.greenhouse.io/acme/jobs/1"); ac.wait_for_timeout(1500)
        sw.evaluate("""async () => { const [tab] = await chrome.tabs.query({url: "https://job-boards.greenhouse.io/acme/jobs/1"});
            return chrome.tabs.sendMessage(tab.id, {type: "oa:fill"}); }""")
        check(ac.eval_on_selector("#consent", "e => e.checked && !e.closest('.oa-missing')"), "auto-consent on: the 'I certify' box is ticked, not left as missing")
        sw.evaluate("async () => { const { settings } = await chrome.storage.local.get('settings'); await chrome.storage.local.set({ settings: { ...settings, autoConsent: false } }); }")
        ac.close()
        # Autopilot: a skipped job is gone back to by clicking it in the panel's queue list.
        run_pg = ctx.new_page()
        run_pg.goto("https://jobs.lever.co/acme/goto-2/apply"); run_pg.wait_for_timeout(800)
        run_tab = sw.evaluate("async () => (await chrome.tabs.query({ url: 'https://jobs.lever.co/acme/goto-2/*' }))[0].id")
        sw.evaluate("""async (tabId) => chrome.storage.local.set({ queue: { items: [
            { url: 'https://jobs.lever.co/acme/goto-1', title: 'Skipped Job', company: 'Acme', status: 'skipped' },
            { url: 'https://jobs.lever.co/acme/goto-2', title: 'Current Job', company: 'Acme', status: 'review' }],
            running: false, paused: true, currentIndex: 1, tabId } })""", run_tab)
        pnl = ctx.new_page()
        pnl.on("dialog", lambda d: d.accept())  # "Leave Current Job for this one?"
        pnl.goto(f"chrome-extension://{ext_id}/src/sidepanel/sidepanel.html?tabId={run_tab}")
        pnl.wait_for_timeout(1200)
        pnl.click("nav button[data-tab=queue]"); pnl.wait_for_timeout(600)
        pnl.click("#queue-list li.go:has-text('Skipped Job')")
        run_pg.wait_for_timeout(2500)
        q_after = sw.evaluate("async () => (await chrome.storage.local.get('queue')).queue")
        check(len(q_after["items"]) == 2 and q_after["currentIndex"] == 0 and q_after["items"][0]["status"] in ("running", "review") and q_after["items"][1]["status"] == "pending"
              and "/acme/goto-1" in run_pg.url,
              f"panel: clicking a skipped job goes back to it in the run's tab ({[i['status'] for i in q_after['items']]}, {run_pg.url})")
        sw.evaluate("async () => chrome.storage.local.set({ queue: { items: [], running: false, currentIndex: -1, tabId: null } })")
        pnl.close(); run_pg.close()

        # A site no adapter knows: once OpenApply may run there, a job-looking page is tried by itself.
        for path, want in (("/oa-auto/careers/apply", True), ("/oa-auto/blog/post", False)):
            site_pg = ctx.new_page()
            site_pg.goto(f"https://{AUTO_HOST}{path}"); site_pg.wait_for_timeout(800)
            tid = sw.evaluate("async (u) => (await chrome.tabs.query({ url: u }))[0].id", f"https://{AUTO_HOST}{path}")
            pnl = ctx.new_page()
            pnl.goto(f"chrome-extension://{ext_id}/src/sidepanel/sidepanel.html?tabId={tid}")
            pnl.wait_for_timeout(2500)
            site = pnl.inner_text("#site")
            tried = "Generic site" in site and not pnl.locator("#unsupported").is_visible()
            check(tried == want, f"panel: {'a job-looking unknown page is tried by itself' if want else 'a plain page is not tried'} ({site!r})")
            pnl.close(); site_pg.close()
        two_profiles(ctx, sw, ext_id, check, app, base)
        editor_checks(ctx, sw, ext_id, check, app, base)
        check(not errors, "no page errors on dashboard: " + "; ".join(errors))
        ctx.close()

    print(f"\n{'ALL PASSED' if not failures else str(len(failures)) + ' FAILED'}")
    sys.exit(1 if failures else 0)

if __name__ == "__main__":
    main()
