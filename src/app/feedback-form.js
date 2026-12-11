// The Feedback pop-up, shared by the side panel and Settings: what happened, plus the details it adds
// (shown in full, and optional). "Open email" opens a Gmail draft to the developer that the user
// sends themselves; nothing is sent by OpenApply (it has no server). Styled by letter-form.css.

import { feedbackDetails, feedbackEmail, feedbackLinks, outlineFileName, outlinePreview } from "../lib/feedback.js";

function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
  return e;
}

// pageUrl: the job page the user is on (side panel); lastError: the last problem it showed.
// outline: "Didn't work on this page?" (report mode): the form outline (OA.formOutline), previewed here
// and downloaded as a file the user attaches. It holds no values.
export function openFeedbackDialog({ pageUrl = "", lastError = "", outline = null } = {}) {
  const details = feedbackDetails({ version: chrome.runtime.getManifest().version, userAgent: navigator.userAgent, pageUrl, lastError });
  const fileName = outline ? outlineFileName(outline.host || "page") : "";
  const message = el("textarea", { id: "fb-message", rows: outline ? "4" : "6", placeholder: outline ? "Which fields went wrong? What did you expect?" : "What went wrong, and on which site? What did you expect?" });
  const download = outline && el("button", { class: "btn", id: "fb-download" }, "Download form outline");
  const report = outline && el("div", { class: "fb-report" },
    el("p", { class: "fb-label" }, "Form outline"),
    el("p", { class: "fb-note" }, "Field names, types, and what OpenApply did to each. No answers. Download it, then attach it to the email."),
    el("pre", { id: "fb-outline", class: "fb-details" }, outlinePreview(outline).join("\n") || "(no fields)"),
    download);
  const include = el("input", { type: "checkbox", id: "fb-details", checked: true });
  const list = el("pre", { id: "fb-details-list", class: "fb-details" }, details.join("\n"));
  const note = el("p", { class: "fb-note", hidden: true }, "Your message is long, so the email gets a shortened copy. Use Copy and paste all of it in.");
  const gmail = el("button", { class: "btn primary", id: "fb-gmail", disabled: true }, "Open email");
  const copy = el("button", { class: "btn", id: "fb-copy" }, "Copy");
  const mailto = el("a", { id: "fb-mailto", class: "fb-link", target: "_blank", rel: "noopener" }, "Use another email app");
  const close = el("button", { class: "lf-close", "aria-label": "Close" }, "×");

  const email = () => feedbackEmail({ message: message.value, details: include.checked ? details : [], attachment: fileName });
  const update = () => {
    const e = email();
    const links = feedbackLinks(e);
    gmail.disabled = !message.value.trim();
    mailto.href = links.mailto;
    list.hidden = !include.checked;
    note.hidden = decodeURIComponent(links.gmail.split("&body=")[1] || "").length >= e.body.length;
  };
  message.addEventListener("input", update);
  include.addEventListener("change", update);

  const d = el("dialog", { class: "lf-dialog fb-dialog", "aria-labelledby": "fb-title" },
    el("div", { class: "lf" },
      el("div", { class: "lf-top" },
        el("div", {}, el("h2", { class: "lf-title", id: "fb-title" }, outline ? "Report this page" : "Send feedback"), el("p", { class: "lf-step" }, "This opens an email to the OpenApply developer. You send it yourself.")),
        close),
      el("div", { class: "lf-body-scroll" },
        el("div", { class: "fb-body" },
          el("label", { class: "fb-label", for: "fb-message" }, "What happened?"),
          message,
          report,
          el("label", { class: "fb-check" }, include, " Include these details"),
          list,
          el("p", { class: "fb-note" }, "Never included: your profile, resume, API keys, passwords, or form answers."),
          note)),
      el("div", { class: "lf-foot" },
        el("div", { class: "lf-foot-row" }, mailto, el("div", { class: "lf-actions" }, copy, gmail)))));

  close.onclick = () => d.close();
  if (download) {
    download.onclick = () => {
      const url = URL.createObjectURL(new Blob([JSON.stringify(outline, null, 2)], { type: "application/json" }));
      const a = el("a", { href: url, download: fileName });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      download.textContent = "Downloaded";
    };
  }
  gmail.onclick = () => {
    chrome.tabs.create({ url: feedbackLinks(email()).gmail });
    d.close();
  };
  copy.onclick = async () => {
    try {
      const e = email();
      await navigator.clipboard.writeText(`To: ${e.to}\nSubject: ${e.subject}\n\n${e.body}`);
      copy.textContent = "Copied";
    } catch {
      copy.textContent = "Couldn't copy";
    }
    setTimeout(() => (copy.textContent = "Copy"), 1600);
  };
  d.addEventListener("close", () => d.remove());
  document.body.append(d);
  update();
  d.showModal();
  message.focus();
  return d;
}
