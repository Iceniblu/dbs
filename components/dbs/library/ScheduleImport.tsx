"use client";

import { useState } from "react";
import type { Sheet } from "@/lib/datasheet";
import { existingEntries, fingerprintOf, saveToLibrary } from "@/lib/datasheet-library";
import { loadDirectory } from "@/lib/dbs-suppliers";
import { merge, readDocx, readPdf, toSheet, type Found } from "@/lib/schedule-import";

// Import a completed schedule into the datasheet library: PDF (as issued, the source of truth) and/or
// Word (.docx, assists with line breaks and original pictures). Everything is read in the browser;
// the person reviews what was found and saves the ticked datasheets (once per unique version).
type Item = {
  key: string;
  found: Found;
  sheet: Sheet;
  flags: string[];
  existing: number | null; // library entry with the same content
  sameAs: string | null;    // earlier datasheet in this schedule that prints the same (e.g. LED06 = LED05)
  pick: boolean;
  status?: "saved" | "already" | "error";
  error?: string;
};

const specsLine = (s: Sheet) => Object.values(s.specs).map((f) => f.value.trim()).filter(Boolean).join(" · ");

export default function ScheduleImport({ savedBy, onPreview, onClose }: {
  savedBy: string;
  onPreview: (item: { title: string; sheet: Sheet } | null) => void;
  onClose: (changed: boolean) => void;
}) {
  const [pdf, setPdf] = useState<File | null>(null);
  const [docx, setDocx] = useState<File | null>(null);
  const [phase, setPhase] = useState<"pick" | "reading" | "review" | "saving" | "done">("pick");
  const [progress, setProgress] = useState("");
  const [items, setItems] = useState<Item[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [summary, setSummary] = useState("");

  async function read() {
    setError(null);
    if (!pdf && !docx) return setError("Choose the schedule PDF, the Word file, or both.");
    setPhase("reading");
    try {
      const dir = await loadDirectory().catch(() => null);
      const fromPdf = pdf ? await readPdf(pdf, (n, of) => setProgress(`Reading PDF page ${n} of ${of}…`)) : [];
      const fromDocx = docx ? await readDocx(docx, (m) => setProgress(`Reading Word file: ${m}…`)) : [];
      const found = merge(fromPdf, fromDocx);
      if (!found.length) throw new Error("No datasheets found. The schedule should have pages like \"D1 - RECESSED DOWNLIGHT\" followed by Description, Supplier, Code…");
      setProgress("Checking the library…");
      const built = found.map((f, i) => ({ f, i, ...toSheet(f, dir) }));
      const prints = await Promise.all(built.map((b) => fingerprintOf(b.sheet)));
      const there = await existingEntries(prints);
      const first = new Map<string, string>();
      setItems(
        built.map((b, i) => {
          const existing = there.get(prints[i]) ?? null;
          const sameAs = first.get(prints[i]) ?? null;
          if (!sameAs) first.set(prints[i], b.f.type);
          return {
            key: `${b.f.type}-${b.f.page ?? i}-${i}`, found: b.f, sheet: b.sheet, flags: b.flags, existing, sameAs,
            pick: !existing && !sameAs && !!b.sheet.code.value.trim(),
          };
        })
      );
      setPhase("review");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't read that schedule.");
      setPhase("pick");
    }
  }

  async function save() {
    const chosen = items.filter((x) => x.pick);
    if (!chosen.length) return setError("Tick at least one datasheet.");
    setError(null);
    setPhase("saving");
    let added = 0, already = 0, failed = 0;
    for (let i = 0; i < chosen.length; i++) {
      const it = chosen[i];
      setProgress(`Saving ${i + 1} of ${chosen.length}: ${it.found.type} - ${it.found.title}`);
      try {
        const source = `Imported from ${it.found.docRef || pdf?.name || docx?.name || "a schedule"}`;
        const r = await saveToLibrary(it.sheet, savedBy, source);
        r.created ? added++ : already++;
        setItems((xs) => xs.map((x) => (x.key === it.key ? { ...x, status: r.created ? "saved" : "already" } : x)));
      } catch (e) {
        failed++;
        setItems((xs) => xs.map((x) => (x.key === it.key ? { ...x, status: "error", error: e instanceof Error ? e.message : "failed" } : x)));
      }
    }
    setSummary(`${added} added to the library${already ? `, ${already} already there` : ""}${failed ? `, ${failed} failed (see below)` : ""}.`);
    setPhase("done");
  }

  const pickAll = (on: boolean) => setItems((xs) => xs.map((x) => ({ ...x, pick: on && !x.status })));
  const count = items.filter((x) => x.pick).length;

  return (
    <section className="ds-panel sched">
      <div className="sched-head">
        <h2 className="dbs-h">Import a schedule</h2>
        <button type="button" className="ghost ds-small" onClick={() => { onPreview(null); onClose(phase === "done"); }}>{phase === "done" ? "Back to the library" : "Cancel"}</button>
      </div>

      {(phase === "pick" || phase === "reading") && (
        <>
          <p className="dbs-muted ds-note">
            Add a completed electrical schedule. The <b>PDF as issued</b> is the source of truth for the wording; add the <b>Word file</b> too if you have it, for its original
            pictures and line breaks (anything worded differently is flagged). Nothing is saved until you&rsquo;ve reviewed it.
          </p>
          <div className="sched-files">
            <label className="ds-field">
              <span>Schedule PDF (as issued)</span>
              <input type="file" accept="application/pdf,.pdf" onChange={(e) => setPdf(e.target.files?.[0] ?? null)} disabled={phase === "reading"} />
            </label>
            <label className="ds-field">
              <span>Word file (.docx, optional)</span>
              <input type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" onChange={(e) => setDocx(e.target.files?.[0] ?? null)} disabled={phase === "reading"} />
            </label>
          </div>
          <div className="row" style={{ alignItems: "center" }}>
            <button type="button" onClick={read} disabled={phase === "reading"}>{phase === "reading" ? "Reading…" : "Read the schedule"}</button>
            {phase === "reading" && <span className="dbs-muted">{progress}</span>}
          </div>
        </>
      )}

      {(phase === "review" || phase === "saving" || phase === "done") && (
        <>
          <p className="sched-sum">
            {phase === "done" ? <b>{summary}</b> : <>Found <b>{items.length}</b> datasheets{pdf && docx ? " (PDF and Word file read together)" : ""}. Ticked: new ones with a code (a type that prints the same as an earlier one is kept once). Click a row to preview it.</>}
          </p>
          {phase === "review" && (
            <div className="row" style={{ alignItems: "center", flexWrap: "wrap" }}>
              <button type="button" onClick={save} disabled={!count}>Save {count} to the library</button>
              <button type="button" className="ghost ds-small" onClick={() => pickAll(true)}>Tick all</button>
              <button type="button" className="ghost ds-small" onClick={() => pickAll(false)}>Untick all</button>
            </div>
          )}
          {phase === "saving" && <p className="dbs-muted">{progress}</p>}
          <table className="dbs-table sched-table">
            <thead>
              <tr><th aria-label="Import" /><th aria-label="Pictures" /><th>Type</th><th>Designation</th><th>Code</th><th>Status</th></tr>
            </thead>
            <tbody>
              {items.map((it) => (
                <tr key={it.key} className={selected === it.key ? "on" : undefined} onClick={() => { setSelected(it.key); onPreview({ title: `${it.found.type} - ${it.found.title}`, sheet: it.sheet }); }}>
                  <td onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" aria-label={`Import ${it.found.type}`} checked={it.pick} disabled={phase !== "review"} onChange={(e) => setItems((xs) => xs.map((x) => (x.key === it.key ? { ...x, pick: e.target.checked } : x)))} />
                  </td>
                  <td className="sched-pics">
                    {it.sheet.product ? <img src={it.sheet.product.dataUrl} alt="" /> : <span className="sched-none">no photo</span>}
                    {it.sheet.drawing ? <img src={it.sheet.drawing.dataUrl} alt="" /> : <span className="sched-none">no drawing</span>}
                  </td>
                  <td><b>{it.found.type}</b>{it.found.page ? <div className="dbs-muted">p{it.found.page}</div> : null}</td>
                  <td>
                    {it.found.title}
                    {specsLine(it.sheet) && <div className="lib-specs">{specsLine(it.sheet)}</div>}
                    {it.flags.length > 0 && (
                      <ul className="sched-flags">
                        {it.flags.map((f, i) => <li key={i}>{f}</li>)}
                      </ul>
                    )}
                  </td>
                  <td>{it.sheet.code.value || <span className="dbs-muted">–</span>}</td>
                  <td className="sched-status">
                    {it.status === "saved" ? <span className="ok">Added</span>
                      : it.status === "already" ? <span>Already there</span>
                      : it.status === "error" ? <span className="bad" title={it.error}>Failed: {it.error}</span>
                      : it.existing ? <span>Already in library</span>
                      : it.sameAs ? <span>Same as {it.sameAs}</span>
                      : <span className="ok">New</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {error && <p className="error">{error}</p>}
    </section>
  );
}
