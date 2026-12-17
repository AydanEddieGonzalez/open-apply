// Page previews: the first page of a resume or letter drawn as SVG from the same layout the PDF is
// built from (pdf.js resumePages / letterPages), so sizes, positions and line breaks match the PDF.
// Shared by Documents and the side panel. Styles and the CMU Serif faces: paper.css.

import { resumePages, letterPages, fromWinAnsi, textWidth, loadBundledFonts, PAGE_SIZE } from "../lib/pdf.js";
import { detectResumeFont } from "../lib/fonts.js";
import { resumeTemplate, defaultTemplateFor } from "../lib/resume-templates.js";
import { docFromText } from "../lib/resume-doc.js";
import { escapeMarks } from "../lib/marks.js";

const SVG = "http://www.w3.org/2000/svg";
const FAMILY = { helvetica: "Helvetica, Arial, sans-serif", times: '"Times New Roman", Times, serif', cmu: '"OA CMU Serif", "Times New Roman", serif', courier: '"Courier New", Courier, monospace' };

// CMU Serif's widths come from its files (the PDF measures with them too).
const fontsReady = () => loadBundledFonts((p) => fetch(chrome.runtime.getURL(p)).then((r) => r.arrayBuffer()).then((b) => new Uint8Array(b)));

function node(tag, attrs = {}, text) {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) e.setAttribute(k, String(v));
  if (text != null) e.textContent = text;
  return e;
}

// One piece of text at its exact PDF width (textLength, by spacing: letters are never stretched), so a
// browser font with slightly different metrics can't move what follows.
function piece(svg, { x, y, size, text, bold, italic, gray, spacing = 0 }, family) {
  const style = { bold, italic };
  const width = (t) => textWidth(t, size, style, family) + spacing * [...t].length;
  const w = width(text);
  // Only the visible letters are drawn, at their offset: a browser fitting textLength ignores spaces at
  // either end, which pulled "a" into "pipeline".
  const lead = text.match(/^ */)[0];
  const core = text.trim();
  if (!core) return w;
  const cw = width(core);
  svg.append(node("text", {
    x: (x + width(lead)).toFixed(2), y: (PAGE_SIZE.h - y).toFixed(2), "font-size": size.toFixed(2),
    "font-weight": bold ? 700 : null, "font-style": italic ? "italic" : null,
    fill: gray != null ? grayOf(gray) : null,
    textLength: cw > 0 ? cw.toFixed(2) : null, lengthAdjust: "spacing",
  }, fromWinAnsi(core)));
  return w;
}

function drawPage(ops, family) {
  const svg = node("svg", { viewBox: `0 0 ${PAGE_SIZE.w} ${PAGE_SIZE.h}`, "font-family": FAMILY[family] || FAMILY.helvetica, "aria-hidden": "true" });
  svg.append(node("rect", { width: PAGE_SIZE.w, height: PAGE_SIZE.h, fill: "#fff" }));
  const Y = (y) => (PAGE_SIZE.h - y).toFixed(2);
  for (const op of ops) {
    if (op.kind === "text") piece(svg, { x: op.x, y: op.y, size: op.size, text: op.s, bold: op.bold, gray: op.gray, spacing: op.spacing }, family);
    else if (op.kind === "runs") {
      let x = op.x;
      for (const r of op.runs) {
        const size = r.size || op.size;
        const w = piece(svg, { x, y: op.y, size, text: r.text, bold: r.bold, italic: r.italic, gray: op.gray }, family);
        if (r.underline) svg.append(node("line", { x1: x.toFixed(2), x2: (x + w).toFixed(2), y1: Y(op.y - op.size * 0.12), y2: Y(op.y - op.size * 0.12), stroke: "#000", "stroke-width": (op.size * 0.05).toFixed(2) }));
        x += w;
      }
    } else if (op.kind === "line") svg.append(node("line", { x1: op.x1, x2: op.x2, y1: Y(op.y), y2: Y(op.y), stroke: grayOf(op.gray ?? 0.3), "stroke-width": 0.6 }));
    else if (op.kind === "vline") svg.append(node("line", { x1: op.x, x2: op.x, y1: Y(op.y1), y2: Y(op.y2), stroke: grayOf(op.gray ?? 0.3), "stroke-width": 0.6 }));
  }
  return svg;
}
const grayOf = (g) => `rgb(${Math.round(g * 255)},${Math.round(g * 255)},${Math.round(g * 255)})`;

function frame(svg, pages) {
  const p = document.createElement("div");
  p.className = "paper svg-paper";
  p.append(svg);
  if (pages > 1) {
    const more = document.createElement("span");
    more.className = "pp-more";
    more.textContent = `${pages} pages`;
    p.append(more);
  }
  return p;
}

/** A resume doc's first page in its template: { template, size (null = fit), font }. */
export async function resumePreview(doc, { template, size = null, font = null } = {}) {
  await fontsReady().catch(() => {});
  const { pages, family } = resumePages(doc, { template, size, fit: true, font });
  return frame(drawPage(pages[0] || [], family), pages.length);
}

/** A letter's first page in its template: { template, font, skills }. */
export async function letterPreview(text, { template = "modern", font = "helvetica", skills = [] } = {}) {
  await fontsReady().catch(() => {});
  const { pages, family } = letterPages(text, { template, font, skills });
  return frame(drawPage(pages[0] || [], family), pages.length);
}

/** The font a letter template with no font of its own uses: the uploaded resume's (as background.js). */
export async function letterFont(profile) {
  const base64 = profile?.resumePdf?.base64;
  if (!base64) return "helvetica";
  return (await detectResumeFont(base64).catch(() => ({ family: "helvetica" }))).family || "helvetica";
}

/** A resume's font in a template: the profile's pick when the template offers it (as background.js). */
export function resumeFontFor(profile, template) {
  const { look } = resumeTemplate(template);
  return profile?.resumeFont && look.fonts.includes(profile.resumeFont) ? profile.resumeFont : look.font;
}

/** Fills box with a preview once it's drawn; a failure leaves a blank page. */
export function fillPreview(box, promise) {
  promise.then((p) => box.replaceChildren(p)).catch((e) => console.warn("OpenApply: preview failed", e));
  return box;
}

/** The font of an uploaded PDF: helvetica, times or courier (as background.js reads it). */
export async function pdfFont(base64) {
  if (!base64) return "helvetica";
  return (await detectResumeFont(base64).catch(() => ({ family: "helvetica" }))).family || "helvetica";
}

// An upload's text is plain: its stars and underscores print as written.
const literalText = (text) => String(text || "").split("\n").map((l) => {
  const [, pre = "", rest = l] = /^(#{2,3} |- )?(.*)$/.exec(l) || [];
  return pre + escapeMarks(rest);
}).join("\n");

/**
 * An uploaded file's first page from its text, drawn like the built resumes: a resume or CV in the
 * template closest to the file's font (Classic for serif, Modern otherwise), a letter in Modern.
 */
export async function uploadPreview({ text, base64, kind }) {
  const font = await pdfFont(base64);
  if (kind === "cover") return letterPreview(text, { template: "modern", font });
  const template = defaultTemplateFor(font);
  return resumePreview(docFromText(literalText(text)), { template, font: resumeTemplate(template).look.fonts.includes(font) ? font : null });
}
