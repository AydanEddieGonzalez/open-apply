import { getSettings, saveSettings, getProfile, saveProfile, getTracker, DEFAULT_PROFILE } from "../lib/storage.js";
import { resumeToPdf } from "../lib/pdf.js";

const $ = (id) => document.getElementById(id);

// ---------- Tabs ----------
document.querySelectorAll("nav button").forEach((b) =>
  b.addEventListener("click", () => {
    document.querySelectorAll("nav button").forEach((x) => x.classList.toggle("active", x === b));
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.id === "tab-" + b.dataset.tab));
  })
);

function flash(id, text, kind = "ok") {
  const el = $(id);
  el.textContent = text;
  el.className = "status " + kind;
  if (kind === "ok") setTimeout(() => (el.textContent = ""), 2500);
}

// ---------- Profile form schema ----------
const PROFILE_FIELDS = [
  ["Basics"],
  ["firstName", "First name"],
  ["lastName", "Last name"],
  ["preferredName", "Preferred name"],
  ["pronouns", "Pronouns"],
  ["email", "Email"],
  ["phone", "Phone"],
  ["Location"],
  ["address", "Street address"],
  ["city", "City"],
  ["state", "State"],
  ["zip", "ZIP"],
  ["country", "Country"],
  ["Links"],
  ["linkedin", "LinkedIn URL"],
  ["github", "GitHub URL"],
  ["website", "Website / portfolio"],
  ["Education"],
  ["school", "School"],
  ["degree", "Degree (e.g. Bachelor's)"],
  ["major", "Major"],
  ["gradMonth", "Graduation month"],
  ["gradYear", "Graduation year"],
  ["gpa", "GPA"],
  ["Work"],
  ["currentCompany", "Current company"],
  ["currentTitle", "Current title"],
  ["startDate", "Available start date"],
  ["salaryExpectation", "Salary / hourly expectation"],
  ["howHeard", "How did you hear about us (default)"],
  ["Eligibility"],
  ["workAuthorized", "Authorized to work in the US?", ["Yes", "No"]],
  ["needsSponsorship", "Need visa sponsorship?", ["No", "Yes"]],
  ["willingToRelocate", "Willing to relocate?", ["Yes", "No"]],
  ["Voluntary self-identification (EEO)"],
  ["gender", "Gender", ["Decline to self-identify", "Male", "Female", "Non-binary"]],
  ["hispanic", "Hispanic or Latino?", ["Decline to self-identify", "Yes", "No"]],
  ["race", "Race", ["Decline to self-identify", "American Indian or Alaska Native", "Asian", "Black or African American", "Native Hawaiian or Other Pacific Islander", "White", "Two or More Races"]],
  ["veteran", "Veteran status", ["I am not a protected veteran", "I identify as one or more of the classifications of protected veteran", "I don't wish to answer"]],
  ["disability", "Disability status", ["I do not want to answer", "No, I do not have a disability", "Yes, I have a disability (or previously had a disability)"]],
];

function buildProfileForm(profile) {
  const form = $("profile-form");
  form.innerHTML = "";
  for (const [key, label, options] of PROFILE_FIELDS) {
    if (!label) {
      const h = document.createElement("h3");
      h.textContent = key;
      form.appendChild(h);
      continue;
    }
    const l = document.createElement("label");
    l.textContent = label;
    let input;
    if (options) {
      input = document.createElement("select");
      for (const o of options) input.add(new Option(o, o));
      if (profile[key] && !options.includes(profile[key])) input.add(new Option(profile[key], profile[key]));
    } else {
      input = document.createElement("input");
    }
    input.name = key;
    input.value = profile[key] ?? "";
    l.appendChild(input);
    form.appendChild(l);
  }
}

// ---------- Load ----------
async function load() {
  const [settings, profile] = await Promise.all([getSettings(), getProfile()]);
  $("provider").value = settings.provider;
  for (const p of ["anthropic", "openai", "gemini"]) {
    $("key-" + p).value = settings.keys[p] || "";
    $("model-" + p).value = settings.models[p] || "";
  }
  for (const k of ["autoTailor", "autoCoverLetter", "answerCustomQuestions", "autoConsent", "autoSubmit"]) $(k).checked = !!settings[k];
  buildProfileForm(profile);
  $("resumeText").value = profile.resumeText || "";
  $("extraContext").value = profile.extraContext || "";
  $("pdf-current").textContent = profile.resumePdf ? `Current PDF: ${profile.resumePdf.name}` : "";
  refreshPerm();
}

// ---------- Save handlers ----------
$("save-ai").onclick = async () => {
  const s = await getSettings();
  s.provider = $("provider").value;
  for (const p of ["anthropic", "openai", "gemini"]) {
    s.keys[p] = $("key-" + p).value.trim();
    s.models[p] = $("model-" + p).value.trim();
  }
  await saveSettings(s);
  flash("ai-status", "Saved");
};

$("test-key").onclick = async () => {
  await $("save-ai").onclick();
  flash("ai-status", "Testing…", "");
  const res = await chrome.runtime.sendMessage({ type: "testKey" });
  if (res?.ok) flash("ai-status", `Works ✓ (${res.data.reply})`);
  else flash("ai-status", res?.error || "Failed", "err");
};

$("save-profile").onclick = async () => {
  const p = await getProfile();
  for (const el of $("profile-form").elements) if (el.name) p[el.name] = el.value.trim();
  await saveProfile(p);
  flash("profile-status", "Saved");
};

$("save-resume").onclick = async () => {
  const p = await getProfile();
  p.resumeText = $("resumeText").value;
  const file = $("resumePdf").files[0];
  if (file) {
    const buf = new Uint8Array(await file.arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    p.resumePdf = { name: file.name, base64: btoa(bin) };
    $("pdf-current").textContent = `Current PDF: ${file.name}`;
  }
  await saveProfile(p);
  flash("resume-status", "Saved");
};

$("preview-pdf").onclick = () => {
  const text = $("resumeText").value;
  if (!text.trim()) return flash("resume-status", "Paste your resume first", "err");
  const blob = new Blob([resumeToPdf(text)], { type: "application/pdf" });
  window.open(URL.createObjectURL(blob));
};

$("save-extra").onclick = async () => {
  const p = await getProfile();
  p.extraContext = $("extraContext").value;
  await saveProfile(p);
  flash("extra-status", "Saved");
};

$("save-behavior").onclick = async () => {
  const s = await getSettings();
  for (const k of ["autoTailor", "autoCoverLetter", "answerCustomQuestions", "autoConsent", "autoSubmit"]) s[k] = $(k).checked;
  await saveSettings(s);
  flash("behavior-status", "Saved");
};

// ---------- Data ----------
$("export").onclick = async () => {
  const [profile, tracker] = await Promise.all([getProfile(), getTracker()]);
  const blob = new Blob([JSON.stringify({ version: 1, profile, tracker }, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "openapply-export.json";
  a.click();
};

$("import").onchange = async (e) => {
  try {
    const data = JSON.parse(await e.target.files[0].text());
    if (data.profile) await saveProfile({ ...DEFAULT_PROFILE, ...data.profile });
    if (Array.isArray(data.tracker)) await chrome.storage.local.set({ tracker: data.tracker });
    await load();
    flash("data-status", "Imported");
  } catch (err) {
    flash("data-status", "Import failed: " + err.message, "err");
  }
};

async function refreshPerm() {
  const has = await chrome.permissions.contains({ origins: ["<all_urls>"] });
  $("perm-status").textContent = has ? "Enabled on all sites ✓" : "";
  $("grant-all").disabled = has;
}
$("grant-all").onclick = async () => {
  const ok = await chrome.permissions.request({ origins: ["<all_urls>"] });
  flash("perm-status", ok ? "Enabled on all sites ✓" : "Not granted", ok ? "ok" : "err");
  refreshPerm();
};

load();
