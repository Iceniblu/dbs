// Datasheet library (table dbs_datasheets, bucket dbs-datasheets; migration 0004). Browser-side helpers:
// save on download (once per unique version), list, load a record back into a sheet, delete.
import { supabase } from "@/lib/supabase";
import { SPEC_FIELDS, specLines, type Picture, type Sheet } from "@/lib/datasheet";

export const BUCKET = "dbs-datasheets";

export type LibraryRow = {
  id: number;
  type: string;
  title: string;
  brand: string;
  code: string;
  description: string;
  specs: string;
  doc_ref: string;
  product_path: string | null;
  drawing_path: string | null;
  created_by: string | null;
  created_by_name: string;
  created_at: string;
  last_used_at: string;
  last_used_by_name: string;
  uses: number;
  source: string;
  verified: boolean;          // reviewed: every part of the entry is valid (migration 0006)
  verified_by_name: string;
  verified_at: string | null;
};
const ROW_FIELDS = "id, type, title, brand, code, description, specs, doc_ref, product_path, drawing_path, created_by, created_by_name, created_at, last_used_at, last_used_by_name, uses, source, verified, verified_by_name, verified_at";

// The library doesn't show a Type: it belongs to a project, and is entered every time an entry is reused.
// Only its family is kept as a hint: D1 -> "Dx", LED04 -> "LEDx", LSP -> "LSPx".
export function typeHint(type: string): string {
  const family = type.trim().toUpperCase().replace(/[\s\d.\-_/]+$/, "").replace(/\d+/g, "");
  return family ? `${family}x` : "";
}

async function sha256(data: ArrayBuffer | string): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}
const dataUrlBlob = async (dataUrl: string) => (await fetch(dataUrl)).blob();

const pictureHash = async (p: Picture | null) => (p?.dataUrl ? sha256(await (await dataUrlBlob(p.dataUrl)).arrayBuffer()) : "");

// A picture is stored once, named by its own hash.
async function storePicture(p: Picture | null): Promise<{ path: string; hash: string } | null> {
  if (!p?.dataUrl) return null;
  const blob = await dataUrlBlob(p.dataUrl);
  const hash = await sha256(await blob.arrayBuffer());
  const ext = blob.type === "image/png" ? "png" : "jpg";
  const path = `pictures/${hash}.${ext}`;
  const { error } = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: blob.type || "image/jpeg", upsert: false });
  if (error && !/exist|duplicate|409/i.test(`${error.message} ${(error as { statusCode?: string }).statusCode ?? ""}`)) throw new Error(error.message);
  return { path, hash };
}

// What makes a version unique: everything that prints about the product. Type, project reference and
// copyright line are left out (the same product is used on many projects under different types).
function productContent(sheet: Sheet, pictureHashes: [string, string]) {
  const v = (s: string) => s.trim().replace(/\s+\n/g, "\n");
  return JSON.stringify({
    title: v(sheet.title.value).toUpperCase(),
    description: v(sheet.description.value),
    supplier: v(sheet.supplier.value),
    code: v(sheet.code.value),
    specs: specLines(sheet).map((l) => l.text),
    dimensions: v(sheet.dimensions.value),
    finish: v(sheet.finish.value),
    notes: v(sheet.notes.value),
    pictures: pictureHashes,
  });
}

export type SaveResult = { id: number; created: boolean };

// The fingerprint a sheet would be saved under (to tell what's already in the library).
export async function fingerprintOf(sheet: Sheet): Promise<string> {
  const [p, d] = await Promise.all([pictureHash(sheet.product), pictureHash(sheet.drawing)]);
  return sha256(productContent(sheet, [p, d]));
}

// Which of these fingerprints are already in the library (fingerprint -> entry id).
export async function existingEntries(fingerprints: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (let i = 0; i < fingerprints.length; i += 100) {
    const { data, error } = await supabase.from("dbs_datasheets").select("id, fingerprint").in("fingerprint", fingerprints.slice(i, i + 100));
    if (error) throw new Error(error.message);
    for (const r of (data ?? []) as { id: number; fingerprint: string }[]) out.set(r.fingerprint, r.id);
  }
  return out;
}

export async function saveToLibrary(sheet: Sheet, savedBy: string, source = "Downloaded from the generator"): Promise<SaveResult> {
  const [product, drawing] = await Promise.all([storePicture(sheet.product), storePicture(sheet.drawing)]);
  const fingerprint = await sha256(productContent(sheet, [product?.hash ?? "", drawing?.hash ?? ""]));
  // Pictures travel as storage paths, not data.
  const strip = (p: Picture | null) => (p ? { ...p, dataUrl: "" } : null);
  const stored: Sheet = { ...sheet, product: strip(sheet.product), drawing: strip(sheet.drawing) };
  const { data, error } = await supabase.rpc("dbs_save_datasheet", {
    p: {
      fingerprint,
      type: sheet.type.value.trim(),
      title: sheet.title.value.trim().toUpperCase(),
      brand: sheet.brand.trim(),
      code: sheet.code.value.trim(),
      description: sheet.description.value.trim(),
      specs: SPEC_FIELDS.map((f) => sheet.specs[f.key].value.trim()).filter(Boolean).join(" · "),
      doc_ref: sheet.docRef.trim(),
      sheet: stored,
      product_path: product?.path ?? "",
      drawing_path: drawing?.path ?? "",
      name: savedBy,
      source,
    },
  });
  if (error) throw new Error(error.message);
  const row = (Array.isArray(data) ? data[0] : data) as SaveResult | undefined;
  if (!row) throw new Error("The library didn't confirm the save.");
  return row;
}

export async function listLibrary(): Promise<LibraryRow[]> {
  const { data, error } = await supabase.from("dbs_datasheets").select(ROW_FIELDS).order("last_used_at", { ascending: false }).limit(1000);
  if (error) throw new Error(error.message);
  return (data ?? []) as LibraryRow[];
}

// Short-lived links to stored pictures (for thumbnails and the preview).
export async function pictureLinks(paths: string[]): Promise<Record<string, string>> {
  const unique = Array.from(new Set(paths.filter(Boolean)));
  if (!unique.length) return {};
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrls(unique, 3600);
  if (error) throw new Error(error.message);
  const out: Record<string, string> = {};
  for (const d of data ?? []) if (d.path && d.signedUrl) out[d.path] = d.signedUrl;
  return out;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = () => rej(new Error("Couldn't read a stored picture."));
    r.readAsDataURL(blob);
  });
}

// A library record as a sheet. `asNewStart` clears Type and keeps the person's current project
// reference and copyright line (starting a new datasheet based on this one); `inline` loads the
// pictures as data (needed in the generator, where the draft is kept in the browser).
export async function loadRecord(id: number, opts: { asNewStart?: { docRef: string; copyright: string }; inline?: boolean } = {}): Promise<{ row: LibraryRow; sheet: Sheet }> {
  const { data, error } = await supabase.from("dbs_datasheets").select(`${ROW_FIELDS}, sheet`).eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("That datasheet isn't in the library any more.");
  const { sheet: stored, ...row } = data as LibraryRow & { sheet: Sheet };
  const links = await pictureLinks([row.product_path ?? "", row.drawing_path ?? ""]);
  const picture = async (p: Picture | null, path: string | null): Promise<Picture | null> => {
    if (!p || !path || !links[path]) return null;
    if (!opts.inline) return { ...p, dataUrl: links[path] };
    const res = await fetch(links[path]);
    if (!res.ok) return null;
    return { ...p, dataUrl: await blobToDataUrl(await res.blob()) };
  };
  const [product, drawing] = await Promise.all([picture(stored.product, row.product_path), picture(stored.drawing, row.drawing_path)]);
  let sheet: Sheet = { ...stored, product, drawing };
  // Type is never carried over: the library shows the family placeholder (Dx), a new start leaves it blank.
  sheet = opts.asNewStart
    ? { ...sheet, type: { value: "" }, docRef: opts.asNewStart.docRef, copyright: opts.asNewStart.copyright }
    : { ...sheet, type: { value: typeHint(row.type) } };
  return { row, sheet };
}

export async function setVerified(id: number, verified: boolean, by: string): Promise<Pick<LibraryRow, "verified" | "verified_by_name" | "verified_at">> {
  const { data, error } = await supabase.rpc("dbs_set_verified", { p_id: id, p_verified: verified, p_name: by });
  if (error) throw new Error(error.message);
  const row = (Array.isArray(data) ? data[0] : data) as LibraryRow | undefined;
  if (!row) throw new Error("That datasheet isn't in the library any more.");
  return { verified: row.verified, verified_by_name: row.verified_by_name, verified_at: row.verified_at };
}

export async function deleteRecord(id: number): Promise<void> {
  const { data, error } = await supabase.from("dbs_datasheets").delete().eq("id", id).select("id");
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error("Only the person who saved it, or the admin, can delete it.");
}

