"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import DbsShell from "@/components/dbs/Shell";
import Preview from "@/components/dbs/datasheet/Preview";
import ScheduleImport from "@/components/dbs/library/ScheduleImport";
import { fileName, type Sheet } from "@/lib/datasheet";
import { deleteRecord, listLibrary, loadRecord, pictureLinks, setVerified, type LibraryRow } from "@/lib/datasheet-library";
import { useProfile } from "@/lib/profile";

// The datasheet library: every datasheet downloaded from the generator, once per unique version.
// Browse, preview, start a new datasheet based on one, download it again, or delete it.
// Page: app/library/page.tsx.
const when = (iso: string) => new Date(iso).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
const DAY = 86_400_000;

// Sort orders for the list. Type isn't shown in the library (it's entered each time an entry is reused).
const SORTS = {
  added_new: { label: "Date added: newest first", cmp: (a: LibraryRow, b: LibraryRow) => b.created_at.localeCompare(a.created_at) },
  added_old: { label: "Date added: oldest first", cmp: (a: LibraryRow, b: LibraryRow) => a.created_at.localeCompare(b.created_at) },
  used: { label: "Last used", cmp: (a: LibraryRow, b: LibraryRow) => b.last_used_at.localeCompare(a.last_used_at) },
  user: { label: "Added by (A–Z)", cmp: (a: LibraryRow, b: LibraryRow) => (a.created_by_name || "~").localeCompare(b.created_by_name || "~") || b.created_at.localeCompare(a.created_at) },
  title: { label: "Designation (A–Z)", cmp: (a: LibraryRow, b: LibraryRow) => a.title.localeCompare(b.title) },
  brand: { label: "Brand (A–Z)", cmp: (a: LibraryRow, b: LibraryRow) => (a.brand || "~").localeCompare(b.brand || "~") || a.title.localeCompare(b.title) },
} as const;
type SortKey = keyof typeof SORTS;
const PERIODS = { any: { label: "Added: any time", days: 0 }, d7: { label: "Added: last 7 days", days: 7 }, d30: { label: "Added: last 30 days", days: 30 }, d365: { label: "Added: last 12 months", days: 365 } } as const;
type PeriodKey = keyof typeof PERIODS;

export default function LibraryPage({ email }: { email?: string }) {
  const router = useRouter();
  const [rows, setRows] = useState<LibraryRow[] | null>(null);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [brand, setBrand] = useState("");
  const [project, setProject] = useState("");
  const [addedBy, setAddedBy] = useState("");
  const [period, setPeriod] = useState<PeriodKey>("any");
  const [verifiedOnly, setVerifiedOnly] = useState<"" | "yes" | "no">("");
  const [sort, setSort] = useState<SortKey>("added_new");
  const [open, setOpen] = useState<{ row: LibraryRow; sheet: Sheet } | null>(null);
  const [opening, setOpening] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [importing, setImporting] = useState(false); // "Import a schedule" panel in place of the list
  const [importPreview, setImportPreview] = useState<{ title: string; sheet: Sheet } | null>(null);
  const { display_name } = useProfile();

  const reload = useCallback(async () => {
    try {
      const list = await listLibrary();
      setRows(list);
      setThumbs(await pictureLinks(list.map((r) => r.product_path ?? "")).catch(() => ({})));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load the library.");
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  const brands = useMemo(() => Array.from(new Set((rows ?? []).map((r) => r.brand).filter(Boolean))).sort(), [rows]);
  const projects = useMemo(() => Array.from(new Set((rows ?? []).map((r) => r.doc_ref).filter(Boolean))).sort(), [rows]);
  const people = useMemo(() => Array.from(new Set((rows ?? []).map((r) => r.created_by_name).filter(Boolean))).sort(), [rows]);
  const shown = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const since = PERIODS[period].days ? Date.now() - PERIODS[period].days * DAY : 0;
    return (rows ?? [])
      .filter((r) => {
        if (brand && r.brand !== brand) return false;
        if (project && r.doc_ref !== project) return false;
        if (addedBy && r.created_by_name !== addedBy) return false;
        if (since && new Date(r.created_at).getTime() < since) return false;
        if (verifiedOnly && r.verified !== (verifiedOnly === "yes")) return false;
        const hay = [r.title, r.brand, r.code, r.description, r.specs, r.doc_ref, r.created_by_name].join(" ").toLowerCase();
        return words.every((w) => hay.includes(w));
      })
      .sort(SORTS[sort].cmp);
  }, [rows, q, brand, project, addedBy, period, verifiedOnly, sort]);
  const label = (r: Pick<LibraryRow, "title">) => r.title || "this datasheet";

  async function show(id: number) {
    setNote(null);
    setOpening(id);
    try {
      setOpen(await loadRecord(id));
    } catch (e) {
      setNote(e instanceof Error ? e.message : "Couldn't open that datasheet.");
    } finally {
      setOpening(null);
    }
  }

  function startFrom(row: LibraryRow) {
    if (!confirm(`Start a new datasheet based on ${label(row)}?\n\nIt replaces the datasheet you're working on in the generator. You'll enter its Type; your current project reference is kept.`)) return;
    router.push(`/datasheet?from=${row.id}`);
  }

  async function downloadAgain() {
    if (!open) return;
    setBusy(true);
    setNote(null);
    try {
      const { buildDocx } = await import("@/lib/datasheet-docx");
      const blob = await buildDocx(open.sheet);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = fileName(open.sheet);
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    } catch (e) {
      setNote(e instanceof Error ? e.message : "Couldn't make the Word file.");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!open || !confirm(`Delete ${label(open.row)} from the library? This can't be undone.`)) return;
    setBusy(true);
    setNote(null);
    try {
      await deleteRecord(open.row.id);
      setOpen(null);
      await reload();
    } catch (e) {
      setNote(e instanceof Error ? e.message : "Couldn't delete it.");
    } finally {
      setBusy(false);
    }
  }

  async function toggleVerified() {
    if (!open) return;
    const on = !open.row.verified;
    if (on && !confirm(`Mark ${label(open.row)} as verified?\n\nOnly do this once every part of it has been reviewed and is valid: pictures, description, supplier, code, specifications, dimensions, finish and notes.`)) return;
    if (!on && !confirm(`Remove "verified" from ${label(open.row)}?`)) return;
    setBusy(true);
    setNote(null);
    try {
      const v = await setVerified(open.row.id, on, display_name.trim() || email || "");
      setOpen((o) => (o && o.row.id === open.row.id ? { ...o, row: { ...o.row, ...v } } : o));
      setRows((rs) => rs?.map((r) => (r.id === open.row.id ? { ...r, ...v } : r)) ?? rs);
    } catch (e) {
      setNote(e instanceof Error ? e.message : "Couldn't change it.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <DbsShell title="Datasheet library" subtitle="Every datasheet downloaded from the generator or imported from a schedule, once per version. Reuse one as the start of a new datasheet." email={email} back={{ href: "/", label: "All tools" }}>
      {error && <p className="error">{error}</p>}
      {!rows && !error && <p className="dbs-muted">Loading…</p>}
      {rows && (
        <div className="lib-layout">
          <div className="lib-list">
            {importing ? (
              <ScheduleImport
                savedBy={display_name.trim() || email || ""}
                onPreview={setImportPreview}
                onClose={(changed) => {
                  setImporting(false);
                  setImportPreview(null);
                  if (changed) void reload();
                }}
              />
            ) : (
            <>
            <div className="lib-filters">
              <input type="search" placeholder="Search designation, brand, code, specs, project, person…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
              <select value={brand} onChange={(e) => setBrand(e.target.value)} aria-label="Brand">
                <option value="">All brands</option>
                {brands.map((b) => <option key={b} value={b}>{b}</option>)}
              </select>
              <select value={project} onChange={(e) => setProject(e.target.value)} aria-label="Project">
                <option value="">All projects</option>
                {projects.map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
              <select value={addedBy} onChange={(e) => setAddedBy(e.target.value)} aria-label="Added by">
                <option value="">Added by anyone</option>
                {people.map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
              <select value={period} onChange={(e) => setPeriod(e.target.value as PeriodKey)} aria-label="Date added">
                {Object.entries(PERIODS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
              </select>
              <select value={verifiedOnly} onChange={(e) => setVerifiedOnly(e.target.value as "" | "yes" | "no")} aria-label="Verified">
                <option value="">Verified or not</option>
                <option value="yes">Verified only</option>
                <option value="no">Not verified</option>
              </select>
              <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)} aria-label="Sort">
                {Object.entries(SORTS).map(([k, v]) => <option key={k} value={k}>Sort: {v.label}</option>)}
              </select>
              <span className="dbs-muted">{shown.length} of {rows.length}</span>
              <button type="button" className="ghost ds-small lib-import" onClick={() => { setOpen(null); setImporting(true); }}>Import a schedule…</button>
            </div>
            {rows.length === 0 ? (
              <div className="dbs-empty">
                <p>The library is empty.</p>
                <p className="dbs-muted">Datasheets are added here when you download them from the generator, or import a completed schedule (PDF and/or Word).</p>
              </div>
            ) : (
              <table className="dbs-table lib-table">
                <thead>
                  <tr><th aria-label="Picture" /><th>Designation</th><th>Brand</th><th>Code</th><th>Verified</th><th>Project</th><th>Added</th></tr>
                </thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.id} className={open?.row.id === r.id ? "on" : undefined} onClick={() => show(r.id)} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && show(r.id)}>
                      <td className="lib-thumb">{r.product_path && thumbs[r.product_path] ? <img src={thumbs[r.product_path]} alt="" /> : <span />}</td>
                      <td>
                        <b>{r.title || "Untitled"}</b>
                        {r.description && <div className="dbs-muted lib-desc">{r.description.split("\n")[0]}</div>}
                        {r.specs && <div className="lib-specs">{r.specs}</div>}
                      </td>
                      <td>{r.brand}</td>
                      <td>{r.code}</td>
                      <td>{r.verified ? <span className="lib-verified" title={`Verified${r.verified_by_name ? ` by ${r.verified_by_name}` : ""}${r.verified_at ? `, ${when(r.verified_at)}` : ""}`}>✓ Yes</span> : <span className="dbs-muted">No</span>}</td>
                      <td className="lib-project">{r.doc_ref}</td>
                      <td>
                        {when(r.created_at)}
                        <div className="dbs-muted">{opening === r.id ? "Opening…" : r.created_by_name || "–"}</div>
                        {r.uses > 1 && <div className="dbs-muted">used {r.uses}×, last {when(r.last_used_at)}</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            </>
            )}
          </div>

          <aside className="lib-detail">
            {importing ? (
              importPreview ? (
                <>
                  <span className="ds-label">Preview: {importPreview.title}</span>
                  <div className="ds-preview"><Preview sheet={importPreview.sheet} /></div>
                </>
              ) : (
                <div className="dbs-empty"><p>Click a datasheet in the list to preview it.</p></div>
              )
            ) : open ? (
              <>
                <div className="ds-panel">
                  <h2 className="dbs-h">{open.row.title || "Untitled"}</h2>
                  <p className={`lib-verify ${open.row.verified ? "on" : ""}`}>
                    {open.row.verified
                      ? <>✓ Verified{open.row.verified_by_name ? ` by ${open.row.verified_by_name}` : ""}{open.row.verified_at ? `, ${when(open.row.verified_at)}` : ""}</>
                      : <>Not verified yet</>}
                    <button type="button" className="ghost ds-small" disabled={busy} onClick={toggleVerified}>{open.row.verified ? "Remove verified" : "Mark as verified"}</button>
                  </p>
                  <p className="dbs-muted lib-meta">
                    {[open.row.brand, open.row.code].filter(Boolean).join(" · ")}
                    {(open.row.brand || open.row.code) && <br />}
                    Added {when(open.row.created_at)}{open.row.created_by_name ? ` by ${open.row.created_by_name}` : ""}
                    {open.row.uses > 1 ? ` · used ${open.row.uses} times, last ${when(open.row.last_used_at)}` : ""}
                    {open.row.doc_ref ? <><br />Last project: {open.row.doc_ref}</> : null}
                    {open.row.source ? <><br />{open.row.source}</> : null}
                  </p>
                  <div className="lib-actions">
                    <button type="button" onClick={() => startFrom(open.row)}>Start a new datasheet based on this</button>
                    <button type="button" className="ghost" disabled={busy} onClick={downloadAgain}>Download Word again</button>
                    <button type="button" className="ghost sp-danger" disabled={busy} onClick={remove}>Delete</button>
                  </div>
                  {note && <p className="error">{note}</p>}
                </div>
                <div className="ds-preview">
                  <Preview sheet={open.sheet} />
                </div>
              </>
            ) : (
              <div className="dbs-empty">
                <p>Pick a datasheet to preview it.</p>
                {note && <p className="error">{note}</p>}
              </div>
            )}
          </aside>
        </div>
      )}
    </DbsShell>
  );
}
