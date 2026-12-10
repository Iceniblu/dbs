"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import DbsShell from "@/components/dbs/Shell";
import Preview from "@/components/dbs/datasheet/Preview";
import ScheduleImport from "@/components/dbs/library/ScheduleImport";
import { fileName, type Sheet } from "@/lib/datasheet";
import { deleteRecord, listLibrary, loadRecord, pictureLinks, type LibraryRow } from "@/lib/datasheet-library";
import { useProfile } from "@/lib/profile";

// The datasheet library: every datasheet downloaded from the generator, once per unique version.
// Browse, preview, start a new datasheet based on one, download it again, or delete it.
// Page: app/library/page.tsx.
const when = (iso: string) => new Date(iso).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });

export default function LibraryPage({ email }: { email?: string }) {
  const router = useRouter();
  const [rows, setRows] = useState<LibraryRow[] | null>(null);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [brand, setBrand] = useState("");
  const [project, setProject] = useState("");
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
  const shown = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (rows ?? []).filter((r) => {
      if (brand && r.brand !== brand) return false;
      if (project && r.doc_ref !== project) return false;
      const hay = [r.type, r.title, r.brand, r.code, r.description, r.specs, r.doc_ref, r.created_by_name].join(" ").toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }, [rows, q, brand, project]);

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
    if (!confirm(`Start a new datasheet based on ${[row.type, row.title].filter(Boolean).join(" - ") || "this one"}?\n\nIt replaces the datasheet you're working on in the generator. Type is cleared and your current project reference is kept.`)) return;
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
    if (!open || !confirm(`Delete ${[open.row.type, open.row.title].filter(Boolean).join(" - ") || "this datasheet"} from the library? This can't be undone.`)) return;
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
              <input type="search" placeholder="Search type, designation, brand, code, specs, project…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
              <select value={brand} onChange={(e) => setBrand(e.target.value)} aria-label="Brand">
                <option value="">All brands</option>
                {brands.map((b) => <option key={b} value={b}>{b}</option>)}
              </select>
              <select value={project} onChange={(e) => setProject(e.target.value)} aria-label="Project">
                <option value="">All projects</option>
                {projects.map((p) => <option key={p} value={p}>{p}</option>)}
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
                  <tr><th aria-label="Picture" /><th>Type</th><th>Designation</th><th>Brand</th><th>Code</th><th>Project</th><th>Last used</th></tr>
                </thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.id} className={open?.row.id === r.id ? "on" : undefined} onClick={() => show(r.id)} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && show(r.id)}>
                      <td className="lib-thumb">{r.product_path && thumbs[r.product_path] ? <img src={thumbs[r.product_path]} alt="" /> : <span />}</td>
                      <td>{r.type || <span className="dbs-muted">–</span>}</td>
                      <td>
                        <b>{r.title || "Untitled"}</b>
                        {r.description && <div className="dbs-muted lib-desc">{r.description.split("\n")[0]}</div>}
                        {r.specs && <div className="lib-specs">{r.specs}</div>}
                      </td>
                      <td>{r.brand}</td>
                      <td>{r.code}</td>
                      <td className="lib-project">{r.doc_ref}</td>
                      <td>
                        {when(r.last_used_at)}
                        <div className="dbs-muted">{opening === r.id ? "Opening…" : `${r.uses > 1 ? `used ${r.uses}×, ` : ""}${r.last_used_by_name || r.created_by_name}`}</div>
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
                  <h2 className="dbs-h">{[open.row.type, open.row.title].filter(Boolean).join(" - ") || "Untitled"}</h2>
                  <p className="dbs-muted lib-meta">
                    {[open.row.brand, open.row.code].filter(Boolean).join(" · ")}
                    {(open.row.brand || open.row.code) && <br />}
                    Saved {when(open.row.created_at)}{open.row.created_by_name ? ` by ${open.row.created_by_name}` : ""}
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
