// Schedule import (Datasheet library): read a completed electrical schedule, as issued (PDF) and/or as
// written (Word .docx), and turn each datasheet in it into a generator sheet for the library.
// Runs in the browser. The PDF is the source of truth for wording; the Word file "assists": its line
// breaks are used where its text matches the PDF, its original pictures are preferred, and any wording
// that differs is flagged. Both use the DBS schedule layout: pictures, "D1 - TITLE" row, then
// Description / Supplier / Code / Specifications / Dimensions / Finish / Notes.
import { blankSheet, finishText, newId, type Picture, type Sheet, type SpecKey } from "@/lib/datasheet";
import { toPicture } from "@/lib/datasheet-client";
import { matchBrand, type Directory } from "@/lib/dbs-suppliers";

export const LABELS = ["Description", "Supplier", "Code", "Specifications", "Dimensions", "Finish", "Notes"] as const;
export type Label = (typeof LABELS)[number];

// One datasheet as found in a file, before it becomes a sheet.
export type Found = {
  type: string;                        // "D1"
  title: string;                       // "RECESSED ADJUSTABLE DOWNLIGHT"
  rows: Partial<Record<Label, string[]>>;
  product: Picture | null;
  drawing: Picture | null;
  docRef: string;                      // project reference from the footer
  page?: number;                       // PDF page
  flags: string[];                     // things the person should look at
  from: "pdf" | "docx" | "both";
};

const HEADING = /^([A-Z]{1,6}\d{0,3}[A-Z]?\d{0,2})\s*[-–—]\s*(.+)$/;
const norm = (s: string) => s.replace(/[ \s]+/g, " ").replace(/[–—]/g, "-").trim();
const labelOf = (s: string): Label | null => {
  const t = norm(s).toLowerCase().replace(/:$/, "");
  if (t === "specification") return "Specifications";
  return LABELS.find((l) => l.toLowerCase() === t) ?? null;
};

// A line that continues the one before it (a wrap), rather than starting a new line.
function rejoin(lines: string[]): string[] {
  const out: string[] = [];
  for (const raw of lines) {
    const line = norm(raw);
    if (!line) continue;
    const prev = out[out.length - 1];
    if (prev !== undefined && (/^[a-z(]/.test(line) || /[@,&/]$/.test(prev) || / -$/.test(prev))) out[out.length - 1] = `${prev} ${line}`;
    else out.push(line);
  }
  return out;
}

// ---------------- pictures ----------------

function canvasBlob(c: HTMLCanvasElement): Promise<Blob> {
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("Couldn't copy a picture."))), "image/jpeg", 0.92));
}

// A picture with (almost) no variation: blank white, or the flat grey square used as a placeholder.
async function isFlat(p: Picture): Promise<boolean> {
  const img = new Image();
  await new Promise<void>((res, rej) => {
    img.onload = () => res();
    img.onerror = () => rej(new Error("bad picture"));
    img.src = p.dataUrl;
  });
  const c = document.createElement("canvas");
  c.width = 48;
  c.height = 48;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, 48, 48);
  g.drawImage(img, 0, 0, 48, 48);
  const d = g.getImageData(0, 0, 48, 48).data;
  let sum = 0, sum2 = 0;
  for (let i = 0; i < d.length; i += 4) {
    const l = 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2];
    sum += l;
    sum2 += l * l;
  }
  const n = d.length / 4;
  return Math.sqrt(Math.max(0, sum2 / n - (sum / n) ** 2)) < 6;
}

// Cut a region out of a rendered page, blank out thin grey rules (table borders), trim the white
// margin and reject an empty or flat grey box (a placeholder). Returns null when there's no picture.
async function cutPicture(page: HTMLCanvasElement, x: number, y: number, w: number, h: number): Promise<{ pic: Picture | null; placeholder: boolean }> {
  const W = Math.max(1, Math.round(w));
  const H = Math.max(1, Math.round(h));
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, W, H);
  g.drawImage(page, Math.round(x), Math.round(y), W, H, 0, 0, W, H);
  const img = g.getImageData(0, 0, W, H);
  const d = img.data;
  const ink = (i: number) => d[i] < 238 || d[i + 1] < 238 || d[i + 2] < 238;
  // Thin horizontal bands of ink across most of the width are table rules: paint them white.
  for (let row = 0; row < H; row++) {
    let n = 0;
    for (let col = 0; col < W; col++) if (ink((row * W + col) * 4)) n++;
    if (n > W * 0.6) {
      let thin = 1;
      while (row + thin < H && thin <= 4) {
        let m = 0;
        for (let col = 0; col < W; col++) if (ink(((row + thin) * W + col) * 4)) m++;
        if (m > W * 0.6) thin++;
        else break;
      }
      if (thin <= 4) for (let r = row; r < row + thin; r++) for (let col = 0; col < W; col++) d.fill(255, (r * W + col) * 4, (r * W + col) * 4 + 3);
      row += thin - 1;
    }
  }
  g.putImageData(img, 0, 0);
  let top = H, left = W, bottom = -1, right = -1;
  for (let row = 0; row < H; row++)
    for (let col = 0; col < W; col++)
      if (ink((row * W + col) * 4)) {
        if (row < top) top = row;
        if (row > bottom) bottom = row;
        if (col < left) left = col;
        if (col > right) right = col;
      }
  if (bottom < 0 || right - left < 20 || bottom - top < 20) return { pic: null, placeholder: false };
  // A flat box (e.g. the grey square used when there was no drawing) is not a picture.
  let sum = 0, sum2 = 0, n = 0;
  for (let row = top; row <= bottom; row += 2)
    for (let col = left; col <= right; col += 2) {
      const i = (row * W + col) * 4;
      const l = 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2];
      sum += l;
      sum2 += l * l;
      n++;
    }
  const sd = Math.sqrt(Math.max(0, sum2 / n - (sum / n) ** 2));
  if (sd < 6) return { pic: null, placeholder: true };
  const pad = 6;
  const out = document.createElement("canvas");
  out.width = right - left + 1 + pad * 2;
  out.height = bottom - top + 1 + pad * 2;
  const o = out.getContext("2d")!;
  o.fillStyle = "#fff";
  o.fillRect(0, 0, out.width, out.height);
  o.drawImage(c, left, top, right - left + 1, bottom - top + 1, pad, pad, right - left + 1, bottom - top + 1);
  return { pic: await toPicture(await canvasBlob(out), "schedule"), placeholder: false };
}

// ---------------- PDF ----------------

type Line = { x: number; right: number; y: number; size: number; text: string };

export async function readPdf(file: File, onProgress?: (page: number, pages: number) => void): Promise<Found[]> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  const doc = await task.promise;
  const found: Found[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    onProgress?.(n, doc.numPages);
    const page = await doc.getPage(n);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    // Text pieces with their position (top-down y, from the baseline).
    type Piece = { x: number; right: number; y: number; size: number; str: string };
    const pieces: Piece[] = [];
    for (const it of tc.items) {
      if (!("str" in it) || !it.str.trim()) continue;
      const [a, , , dd, e, f] = it.transform as number[];
      pieces.push({ x: e, right: e + it.width, y: vp.height - f, size: Math.abs(dd || a || it.height || 10), str: it.str });
    }
    pieces.sort((p, q) => p.y - q.y || p.x - q.x);
    // Group into lines: same baseline, and a large horizontal gap splits label from value column.
    const lines: Line[] = [];
    for (const p of pieces) {
      const l = lines.find((L) => Math.abs(L.y - p.y) < 2 && p.x >= L.right - 1 && p.x - L.right < 40);
      if (l) {
        l.text += (p.x - l.right > 1.5 && !/\s$/.test(l.text) && !/^\s/.test(p.str) ? " " : "") + p.str;
        l.right = p.right;
      } else lines.push({ x: p.x, right: p.right, y: p.y, size: p.size, text: p.str });
    }
    lines.forEach((l) => (l.text = norm(l.text)));
    lines.sort((p, q) => p.y - q.y || p.x - q.x);

    const di = lines.findIndex((l) => labelOf(l.text) === "Description");
    if (di < 0) continue;
    const descLabel = lines[di];
    const head = [...lines.slice(0, di)].reverse().find((l) => HEADING.test(l.text.toUpperCase()) && descLabel.y - l.y < 60 && Math.abs(l.x - descLabel.x) < 30);
    if (!head) continue;
    const m = head.text.toUpperCase().match(HEADING)!;
    const split = descLabel.x + 60;
    const footerTop = vp.height - 60;
    const labels = lines.filter((l) => l.y > head.y && l.y < footerTop && l.x < split && labelOf(l.text));
    const values = lines.filter((l) => l.y > head.y && l.y < footerTop && l.x >= split);
    const rows: Found["rows"] = {};
    for (const v of values) {
      const owner = [...labels].reverse().find((L) => L.y <= v.y + 6);
      if (!owner) continue;
      const lab = labelOf(owner.text)!;
      (rows[lab] ??= []).push(v.text);
    }
    for (const k of Object.keys(rows) as Label[]) rows[k] = rejoin(rows[k]!);
    const foot = lines.filter((l) => l.y >= footerTop && l.x < vp.width / 2 && !/^copyright|^page \d/i.test(l.text));
    const docRef = (foot[0]?.text ?? "").replace(/\.docx?$/i, "").trim();

    // Pictures: render the picture row and cut out the two cells.
    const flags: string[] = [];
    const scale = 3;
    const canvas = document.createElement("canvas");
    const rvp = page.getViewport({ scale });
    canvas.width = Math.ceil(rvp.width);
    canvas.height = Math.ceil(rvp.height);
    await page.render({ canvas, viewport: rvp }).promise;
    const left = Math.max(0, head.x - 6);
    const right = vp.width - left;
    const top = Math.max(55, head.y - 250);
    const bottom = head.y - head.size - 8;
    const mid = left + (right - left) / 2;
    const cut = async (x0: number, x1: number) => (bottom - top > 40 ? cutPicture(canvas, x0 * scale, top * scale, (x1 - x0) * scale, (bottom - top) * scale) : { pic: null, placeholder: false });
    const [ph, dr] = [await cut(left, mid), await cut(mid, right)];
    if (ph.placeholder) flags.push("Product photo was a grey placeholder: left empty.");
    if (dr.placeholder) flags.push("Dimension drawing was a grey placeholder: left empty.");
    found.push({ type: m[1], title: norm(m[2]), rows, product: ph.pic, drawing: dr.pic, docRef, page: n, flags, from: "pdf" });
    page.cleanup();
  }
  await task.destroy();
  return found;
}

// ---------------- Word (.docx) ----------------

const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main";
const R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const kids = (el: Element, name: string) => Array.from(el.children).filter((c) => c.namespaceURI === W_NS && c.localName === name);

// A paragraph's text, split at manual line breaks.
function paragraphLines(p: Element): string[] {
  let text = "";
  const walk = (el: Element) => {
    for (const c of Array.from(el.children)) {
      if (c.namespaceURI === W_NS && c.localName === "t") text += c.textContent ?? "";
      else if (c.namespaceURI === W_NS && c.localName === "tab") text += " ";
      else if (c.namespaceURI === W_NS && (c.localName === "br" || c.localName === "cr")) text += "\n";
      else if (!(c.namespaceURI === W_NS && (c.localName === "pPr" || c.localName === "rPr" || c.localName === "del"))) walk(c);
    }
  };
  walk(p);
  return text.split("\n").map(norm);
}
const cellLines = (tc: Element) => kids(tc, "p").flatMap(paragraphLines).filter(Boolean);
const cellText = (tc: Element) => norm(cellLines(tc).join(" "));

export async function readDocx(file: File, onProgress?: (msg: string) => void): Promise<Found[]> {
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const xml = await zip.file("word/document.xml")?.async("string");
  if (!xml) throw new Error("That doesn't look like a Word (.docx) file.");
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const relsXml = (await zip.file("word/_rels/document.xml.rels")?.async("string")) ?? "";
  const rels: Record<string, string> = {};
  for (const r of Array.from(new DOMParser().parseFromString(relsXml, "application/xml").getElementsByTagName("Relationship"))) {
    rels[r.getAttribute("Id") ?? ""] = (r.getAttribute("Target") ?? "").replace(/^\/?(word\/)?/, "");
  }
  const docRef = file.name.replace(/\.docx?$/i, "");
  const pictureCache = new Map<string, Picture | null>();
  async function picture(id: string): Promise<Picture | null> {
    const target = rels[id];
    if (!target) return null;
    if (pictureCache.has(target)) return pictureCache.get(target)!;
    const f = zip.file(`word/${target}`);
    let pic: Picture | null = null;
    if (f && /\.(png|jpe?g|gif|bmp|webp)$/i.test(target)) {
      try {
        const ext = target.split(".").pop()!.toLowerCase();
        const blob = new Blob([await f.async("uint8array") as BlobPart], { type: ext === "png" ? "image/png" : ext === "gif" ? "image/gif" : ext === "bmp" ? "image/bmp" : ext === "webp" ? "image/webp" : "image/jpeg" });
        pic = await toPicture(blob, "schedule");
        if (await isFlat(pic)) pic = null; // blank or grey placeholder
      } catch {
        pic = null;
      }
    }
    pictureCache.set(target, pic);
    return pic;
  }
  // Pictures in a cell, left to right (DrawingML and older VML).
  const cellPictureIds = (tc: Element) => [
    ...Array.from(tc.getElementsByTagNameNS(A_NS, "blip")).map((b) => b.getAttributeNS(R_NS, "embed") ?? ""),
    ...Array.from(tc.getElementsByTagName("v:imagedata")).map((v) => v.getAttribute("r:id") ?? ""),
  ].filter(Boolean);

  const body = doc.getElementsByTagNameNS(W_NS, "body")[0];
  const found: Found[] = [];
  let pending: string[][] = []; // picture ids by cell, from the last picture row seen
  let current: Found | null = null;
  const tables = body ? kids(body, "tbl") : [];
  for (const tbl of tables) {
    for (const tr of kids(tbl, "tr")) {
      const cells = kids(tr, "tc");
      const texts = cells.map(cellText);
      const ids = cells.map(cellPictureIds);
      const joined = norm(texts.join(" ")).toUpperCase();
      if (ids.some((x) => x.length) && !texts.some((t) => labelOf(t))) {
        pending = ids.filter((x) => x.length);
        continue;
      }
      const h = joined.match(HEADING);
      if (h && !labelOf(texts[0] ?? "")) {
        current = { type: h[1], title: norm(h[2]), rows: {}, product: null, drawing: null, docRef, flags: [], from: "docx" };
        onProgress?.(`${current.type} - ${current.title}`);
        const [p1, p2] = [pending[0]?.[0], pending[1]?.[0] ?? pending[0]?.[1]];
        current.product = p1 ? await picture(p1) : null;
        current.drawing = p2 ? await picture(p2) : null;
        if (p1 && !current.product) current.flags.push("Product photo was blank or a placeholder: left empty.");
        if (p2 && !current.drawing) current.flags.push("Dimension drawing was blank or a placeholder: left empty.");
        pending = [];
        found.push(current);
        continue;
      }
      const lab = labelOf(texts[0] ?? "");
      if (current && lab) current.rows[lab] = cells.slice(1).flatMap(cellLines);
    }
  }
  return found;
}

// ---------------- merge PDF + Word ----------------

const same = (a: string[] | undefined, b: string[] | undefined) => norm((a ?? []).join(" ")) === norm((b ?? []).join(" "));

export function merge(pdf: Found[], docx: Found[]): Found[] {
  if (!docx.length) return pdf;
  if (!pdf.length) return docx;
  // Pair by Type; a Type used on several pages (e.g. two LSP pages) pairs in order of appearance.
  const byType = new Map<string, Found[]>();
  for (const d of docx) byType.set(d.type, [...(byType.get(d.type) ?? []), d]);
  const out: Found[] = pdf.map((p) => {
    const d = byType.get(p.type)?.shift();
    if (!d) return { ...p, flags: [...p.flags, "Not found in the Word file."] };
    const flags = [
      ...p.flags.filter((f) => !(d.product && f.startsWith("Product photo")) && !(d.drawing && f.startsWith("Dimension drawing"))),
      ...d.flags.filter((f) => !p.flags.some((q) => q.slice(0, 12) === f.slice(0, 12)) && !((f.startsWith("Product photo") && p.product) || (f.startsWith("Dimension drawing") && p.drawing))),
    ];
    const rows: Found["rows"] = {};
    for (const lab of LABELS) {
      if (same(p.rows[lab], d.rows[lab])) rows[lab] = d.rows[lab] ?? p.rows[lab];
      else {
        rows[lab] = p.rows[lab];
        if ((p.rows[lab]?.length ?? 0) + (d.rows[lab]?.length ?? 0) > 0) flags.push(`${lab} differs in the Word file ("${norm((d.rows[lab] ?? []).join(" ")).slice(0, 80) || "empty"}"). The PDF as issued is used.`);
      }
    }
    if (norm(p.title) !== norm(d.title)) flags.push(`Title differs in the Word file ("${d.title}"). The PDF as issued is used.`);
    return { ...p, rows, product: d.product ?? p.product, drawing: d.drawing ?? p.drawing, flags, from: "both" };
  });
  for (const rest of byType.values()) for (const d of rest) out.push({ ...d, flags: [...d.flags, "Only in the Word file (not in the PDF as issued)."] });
  return out;
}

// ---------------- to a generator sheet ----------------

const SPEC_PATTERNS: { key: SpecKey; re: RegExp }[] = [
  { key: "ip", re: /^ip\s*rating\s*[:\-]?\s*(.+)$/i },
  { key: "beam", re: /^beam\s*angle\s*[:\-]?\s*(.+)$/i },
  { key: "tilt", re: /^tilt\s*[:\-]?\s*(.+)$/i },
  { key: "cri", re: /^cri\s*[:\-]?\s*(.+)$/i },
  { key: "cct", re: /^colou?r\s*temperature\s*[:\-]?\s*(.+)$/i },
  { key: "lumens", re: /^delivered\s*lumens\s*[:\-]?\s*(.+)$/i },
  { key: "load", re: /^connected\s*load\s*[:\-]?\s*(.+)$/i },
];
const LINEAR = /linear|strip|profile|extrusion/i;

export function toSheet(f: Found, dir: Directory | null): { sheet: Sheet; flags: string[] } {
  const flags = [...f.flags];
  const s = blankSheet();
  const val = (lab: Label) => (f.rows[lab] ?? []).join("\n");
  const specs = { ...s.specs };
  const extras: Sheet["extras"] = [];
  for (const line of f.rows.Specifications ?? []) {
    const plain = norm(line.replace(/\*\*/g, ""));
    const old = plain.match(/^(\d+(?:\.\d+)?)\s*(?:degree|deg|°)\s*beam$/i);
    if (old && !specs.beam.value) {
      specs.beam = { value: `${old[1]} degree` };
      continue;
    }
    const hit = SPEC_PATTERNS.map((p) => ({ key: p.key, m: plain.match(p.re) })).find((x) => x.m && !specs[x.key].value);
    if (hit?.m) specs[hit.key] = { value: norm(hit.m[1]) };
    else extras.push({ id: newId(), label: "", value: plain });
  }
  // Lumens always carry a unit: lm, or lm/m for linear luminaires by length.
  const lum = specs.lumens.value;
  const bare = lum.match(/^(\d[\d,.]*)\s*(lm)?$/i);
  if (lum && bare) {
    const linear = LINEAR.test(`${f.title} ${val("Description")}`);
    const fixed = `${bare[1]} lm`;
    if (fixed !== lum) flags.push(`Delivered lumens "${lum}" saved as "${fixed}"${linear ? " (linear fitting: check whether it should be lm/m)" : ""}.`);
    specs.lumens = { value: fixed };
  }
  const supplier = f.rows.Supplier ?? [];
  const brandName = supplier[0] ?? "";
  const brand = dir && brandName ? matchBrand(brandName, dir.brands) : null;
  if (!f.rows.Code?.length) flags.push("No code.");
  const sheet: Sheet = {
    ...s,
    type: { value: f.type },
    title: { value: f.title },
    brand: brand?.name ?? brandName,
    description: { value: val("Description") },
    supplier: { value: supplier.join("\n") },
    code: { value: val("Code") },
    specs,
    extras,
    dimensions: { value: val("Dimensions") },
    finish: { value: val("Finish") ? val("Finish") : finishText("") },
    notes: { value: val("Notes") },
    product: f.product,
    drawing: f.drawing,
    docRef: f.docRef,
  };
  if (!val("Finish")) flags.push('Finish was empty: saved as "To be confirmed by architect".');
  return { sheet, flags };
}
