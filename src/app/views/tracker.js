// Tracker: every job you saved or applied to, grouped by status.

import { h, icon, companyLogo, fmtDate, send, toast, modal, field } from "../ui.js";
import { store } from "../app.js";
import { slug } from "./home.js";

export const STATUSES = ["Saved", "In progress", "Applied", "OA / Assessment", "Interviewing", "Offer", "Rejected", "Withdrawn"];

const state = { tab: "All", q: "" };

export async function render(ctx) {
  const list = store.tracker;
  const counts = Object.fromEntries(STATUSES.map((s) => [s, list.filter((a) => a.status === s).length]));
  const q = state.q.toLowerCase();
  const rows = list.filter((a) => (state.tab === "All" || a.status === state.tab) && (!q || `${a.title} ${a.company}`.toLowerCase().includes(q)));

  const search = h("input", { type: "search", placeholder: "Search your applications", value: state.q, "aria-label": "Search applications" });
  search.oninput = () => {
    state.q = search.value;
    const pos = search.selectionStart;
    ctx.refresh().then(() => {
      const s = document.querySelector(".tracker-search input");
      s?.focus();
      s?.setSelectionRange(pos, pos);
    });
  };

  const statCards = ["Applied", "OA / Assessment", "Interviewing", "Offer"].map((s) =>
    h("div", { class: "stat" }, h("div", { class: "stat-n" }, counts[s]), h("div", { class: "muted small" }, s === "OA / Assessment" ? "Assessments" : s))
  );

  return h("div", { class: "page" },
    h("div", { class: "page-title" },
      h("div", {}, h("h1", {}, "Tracker"), h("p", { class: "muted" }, "Applications you submit with OpenApply are added automatically.")),
      h("div", { class: "grow" }),
      h("button", { class: "btn", onclick: exportCsv }, "Export CSV"),
      h("button", { class: "btn primary", onclick: () => addJob() }, icon("plus", "sm"), "Add job")
    ),
    h("div", { class: "stats" }, statCards),
    h("div", { class: "card flush" },
      h("div", { class: "tabs-row" },
        h("div", { class: "tabs-line", role: "tablist" },
          ["All", ...STATUSES].map((s) =>
            h("button", { role: "tab", class: state.tab === s ? "on" : "", "aria-selected": String(state.tab === s), onclick: () => ((state.tab = s), ctx.refresh()) },
              s, h("span", { class: "tab-count" }, s === "All" ? list.length : counts[s])
            )
          )
        ),
        h("label", { class: "search sm tracker-search" }, icon("jobs", "sm"), search)
      ),
      rows.length
        ? h("table", { class: "table" },
            h("thead", {}, h("tr", {}, h("th", {}, "Job"), h("th", {}, "Status"), h("th", {}, "Date"), h("th", { class: "num" }, h("span", { class: "sr" }, "Actions")))),
            h("tbody", {}, rows.map((a) => {
              const sel = h("select", { class: "status-select s-" + slug(a.status), "aria-label": "Status", value: a.status, onchange: async (e) => {
                e.target.className = "status-select s-" + slug(e.target.value);
                const patch = { url: a.url, status: e.target.value };
                if (e.target.value === "Applied" && !a.appliedAt) patch.appliedAt = Date.now();
                await send("track", { app: patch });
              } }, [...new Set([...STATUSES, a.status])].map((s) => h("option", { value: s }, s)));
              return h("tr", {},
                h("td", {}, h("div", { class: "job-cell" }, companyLogo(a.company || a.title, "sm"), h("div", {}, h("a", { href: a.url, target: "_blank", rel: "noopener", class: "strong" }, a.title || a.url), h("div", { class: "muted small" }, [a.company, a.location].filter(Boolean).join(" · "))))),
                h("td", {}, sel),
                h("td", { class: "muted nowrap" }, fmtDate(a.appliedAt || a.updatedAt || a.createdAt)),
                h("td", { class: "num" }, h("button", { class: "icon-btn", title: "Remove", "aria-label": `Remove ${a.title || "job"}`, onclick: async () => {
                  await send("untrack", { url: a.url });
                  toast("Removed from tracker.");
                } }, icon("trash")))
              );
            }))
          )
        : h("div", { class: "empty-inline" }, icon("tracker", "xl"), h("p", {}, list.length ? "No applications match this view." : "No applications yet. Save jobs or autofill one and it'll show up here."))
    )
  );
}

function addJob() {
  const url = h("input", { type: "url", placeholder: "https://…", required: true });
  const title = h("input", { placeholder: "Software Engineer Intern" });
  const company = h("input", { placeholder: "Company" });
  const status = h("select", {}, STATUSES.map((s) => h("option", { value: s }, s)));
  modal("Add a job", h("div", { class: "form-grid" }, field("Job link", url, "full"), field("Title", title), field("Company", company), field("Status", status)), [
    { label: "Cancel" },
    {
      label: "Add job",
      primary: true,
      onClick: async () => {
        if (!/^https?:\/\//.test(url.value.trim())) return toast("Add the job's link.", "err"), false;
        const app = { url: url.value.trim(), title: title.value.trim(), company: company.value.trim(), status: status.value };
        if (app.status === "Applied") app.appliedAt = Date.now();
        await send("track", { app });
        toast("Added to tracker.");
      },
    },
  ]);
}

function exportCsv() {
  const cols = ["company", "title", "status", "location", "url", "createdAt", "appliedAt"];
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const rows = store.tracker.map((a) => cols.map((c) => esc(/At$/.test(c) && a[c] ? new Date(a[c]).toISOString().slice(0, 10) : a[c])).join(","));
  const blob = new Blob([[cols.join(","), ...rows].join("\n")], { type: "text/csv" });
  h("a", { href: URL.createObjectURL(blob), download: "openapply-tracker.csv" }).click();
}
