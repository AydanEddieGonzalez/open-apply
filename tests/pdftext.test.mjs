// Reading a PDF's text without AI (no-key resume import).
import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { pdfText, resumeParts, mergeParsedParts, readable } from "../src/lib/pdftext.js";
import { resumeToPdf } from "../src/lib/pdf.js";

const b64 = (bytes) => Buffer.from(bytes).toString("base64");

// A minimal PDF: objects joined in order (no xref needed by the reader).
function buildPdf(objects) {
  const parts = ["%PDF-1.7\n"];
  objects.forEach((o, i) => parts.push(`${i + 1} 0 obj\n`, o, "\nendobj\n"));
  parts.push("trailer\n<< /Root 1 0 R >>\n%%EOF\n");
  return Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p, "latin1") : p)));
}
const stream = (dict, body) => Buffer.concat([Buffer.from(`<< ${dict} /Length ${body.length} >>\nstream\n`, "latin1"), body, Buffer.from("\nendstream", "latin1")]);

test("our own resume PDF reads back in order", async () => {
  const pdf = resumeToPdf("# Jordan Rivera\njordan@example.com\n\n## Experience\n### Engineer, Northwind Labs\n- Built the billing service\n- Cut deploy time in half");
  const text = await pdfText(b64(pdf));
  assert.match(text, /Jordan Rivera/);
  assert.ok(text.indexOf("Jordan Rivera") < text.indexOf("Built the billing service"));
  assert.ok(text.indexOf("Built the billing service") < text.indexOf("Cut deploy time in half"));
  assert.match(text, /• ?Built the billing service\n/, "a bullet stays on its line");
});

test("a compressed content stream with a ToUnicode map decodes", async () => {
  const cmap = Buffer.from(
    "/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n1 begincodespacerange <0000> <FFFF> endcodespacerange\n" +
      "8 beginbfchar <0001> <0048> <0002> <0065> <0003> <006C> <0004> <006F> <0005> <0020> <0006> <0057> <0007> <0072> <0008> <0064> endbfchar\n" +
      "1 beginbfrange <0009> <000B> <0061> endbfrange\nendcmap end end",
    "latin1"
  );
  const content = deflateSync(Buffer.from("BT /F1 12 Tf 72 700 Td <0001000200030003000400050006000400070003 0008> Tj 0 -14 Td [<0009> 120 <000A000B>] TJ ET", "latin1"));
  const pdf = buildPdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type0 /BaseFont /ABCDEF+Calibri /ToUnicode 6 0 R >>",
    stream("/Filter /FlateDecode", content),
    stream("", cmap),
  ]);
  const text = await pdfText(b64(pdf));
  assert.equal(text.trim(), "Hello World\nabc");
});

test("words placed one by one on a line get spaces", async () => {
  const pdf = buildPdf([
    "<< /Type /Catalog >>",
    stream("", Buffer.from("BT /F1 10 Tf 72 700 Td (Senior) Tj 40 0 Td (Engineer) Tj ET", "latin1")),
  ]);
  assert.equal((await pdfText(b64(pdf))).trim(), "Senior Engineer");
});

test("an image-only PDF has no text", async () => {
  const pdf = buildPdf(["<< /Type /Catalog >>", stream("", Buffer.from("q 612 0 0 792 0 0 cm /Im1 Do Q", "latin1"))]);
  assert.equal((await pdfText(b64(pdf))).trim(), "");
});

test("a long resume splits at its headings, and the parts merge back", () => {
  const parts = resumeParts("Jordan Rivera\nEDUCATION\nState University\nEXPERIENCE\nEngineer, Northwind\nPROJECTS\nBilling tool\nSKILLS\nGo");
  assert.deepEqual(parts, ["Jordan Rivera\nEDUCATION\nState University", "EXPERIENCE\nEngineer, Northwind", "PROJECTS\nBilling tool\nSKILLS\nGo"]);
  assert.deepEqual(mergeParsedParts([{ firstName: "Jordan", experience: [] }, { firstName: "", experience: [{ title: "Engineer" }] }]), { firstName: "Jordan", experience: [{ title: "Engineer" }] });
  assert.equal(readable("a b c"), false);
});

test("glyph ids with no map to letters aren't read as text (no garbage for the model)", async () => {
  const content = deflateSync(Buffer.from("BT /F1 12 Tf 72 700 Td <0036004800510052005500560052004900570003> Tj ET", "latin1"));
  const pdf = buildPdf([
    "<< /Type /Catalog >>",
    "<< /Type /Page /Resources << /Font << /F1 3 0 R >> >> /Contents 4 0 R >>",
    "<< /Type /Font /Subtype /Type0 /BaseFont /ABCDEF+Calibri /Encoding /Identity-H /DescendantFonts [5 0 R] >>",
    stream("/Filter /FlateDecode", content),
    "<< /Type /Font /Subtype /CIDFontType2 >>",
  ]);
  assert.equal((await pdfText(b64(pdf))).trim(), "");
});

test("text that isn't words doesn't count as readable", () => {
  const cipher = "6HQLRUVRIWZDUHHQJLQHHUZKREXLOWELOOLQJVHUYLFHVDWVFDOH".repeat(6);
  assert.equal(readable(cipher), false);
  const real = "Senior software engineer who built billing services at scale for forty teams. ".repeat(4);
  assert.equal(readable(real), true);
});

test("not a PDF gives no text rather than an error", async () => {
  assert.equal(await pdfText(b64(Buffer.from("hello"))), "");
});
