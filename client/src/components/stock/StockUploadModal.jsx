import { useRef, useState } from "react";
import Icon from "../Icon";
import { getErrorMessage } from "../../api/client";
import { checkStockUpload, downloadStockTemplate, importStockUpload } from "../../api/stockEntries";
import { readExcelRows } from "../../utils/readExcel";
import { newEntryRef } from "../../utils/entryRef";

// Stock Entry Excel upload: Download template -> Upload (checked at once,
// nothing saved) -> Import the valid rows -> Summary. Rows with problems are
// listed by row number and skipped; the rest are saved.

const money = (n) => `₹${Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const SHOW_MAX = 300;

async function fileHash(file) {
  try {
    const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return "";
  }
}

function Step({ n, title, children }) {
  return (
    <div className="flex gap-3">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary-soft text-sm font-bold text-primary">{n}</span>
      <div className="min-w-0 flex-1">
        <p className="pt-1 text-sm font-semibold text-text">{title}</p>
        <div className="mt-2">{children}</div>
      </div>
    </div>
  );
}

function Tile({ label, value, tone = "text-text" }) {
  return (
    <div className="rounded-xl border border-border px-3 py-2">
      <p className="text-xs text-muted">{label}</p>
      <p className={`font-mono text-lg font-semibold ${tone}`}>{value}</p>
    </div>
  );
}

function Badge({ r }) {
  if (r.status === "error") return <span className="rounded-full bg-danger/15 px-2 py-0.5 text-xs font-semibold text-danger">Error</span>;
  if (r.action === "create") return <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-semibold text-primary">New product</span>;
  return <span className="rounded-full bg-success/15 px-2 py-0.5 text-xs font-semibold text-success">Add to stock</span>;
}

function FailureList({ failures }) {
  if (!failures.length) return null;
  return (
    <div className="rounded-xl border border-danger/30 p-3">
      <p className="text-sm font-semibold text-danger">Failed rows ({failures.length})</p>
      <ul className="mt-1.5 max-h-56 space-y-1 overflow-y-auto text-xs text-text">
        {failures.map((f) => (
          <li key={f.row}>
            <strong>Row {f.row}</strong>{f.product ? ` · ${f.product}` : ""}: {f.errors.join(" ")}
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function StockUploadModal({ onClose, onImported }) {
  const fileRef = useRef(null);
  const [file, setFile] = useState(null); // { name, hash, rows }
  const [busy, setBusy] = useState(""); // reading | importing
  const [error, setError] = useState("");
  const [check, setCheck] = useState(null);
  const [view, setView] = useState("all");
  const [result, setResult] = useState(null);
  const importRef = useRef("");

  const reset = () => {
    setFile(null);
    setCheck(null);
    setResult(null);
    setError("");
    setView("all");
  };

  const pick = async (f) => {
    if (!f || busy) return;
    reset();
    setFile({ name: f.name });
    setBusy("reading");
    try {
      const [rows, hash] = await Promise.all([readExcelRows(f), fileHash(f)]);
      if (!rows.length) throw new Error("The file has no rows below its header.");
      const checked = await checkStockUpload({ rows, fileName: f.name, fileHash: hash });
      setFile({ name: f.name, hash, rows });
      setCheck(checked);
      setView(checked.counts.errors ? "errors" : "all");
      importRef.current = newEntryRef(); // one id for this file's import, kept across retries
    } catch (err) {
      setError(err.response ? getErrorMessage(err, "The file couldn't be read.") : err.message || "The file couldn't be read.");
    } finally {
      setBusy("");
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const runImport = async () => {
    setBusy("importing");
    setError("");
    try {
      const r = await importStockUpload({ rows: file.rows, fileName: file.name, fileHash: file.hash, clientRef: importRef.current });
      setResult(r);
      if (r.imported) onImported?.();
    } catch (err) {
      // Pressing Import again continues the same import - nothing is saved twice.
      setError(`${getErrorMessage(err, "The import didn't finish.")} Press Import again to continue; rows already saved won't be added twice.`);
    } finally {
      setBusy("");
    }
  };

  const c = check?.counts;
  const shown = (check?.rows || []).filter((r) => view === "all" || (view === "errors" ? r.status === "error" : r.status === "ready"));
  const primary = "rounded-xl bg-accent px-6 py-2.5 text-sm font-semibold text-white hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-50";
  const secondary = "rounded-xl border border-border px-5 py-2.5 text-sm font-semibold text-primary hover:bg-bg disabled:opacity-50";
  const tabCls = (v) => `rounded-lg px-3 py-1 text-xs font-semibold ${view === v ? "bg-primary text-white" : "bg-bg text-muted"}`;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 px-4 py-8">
      <div role="dialog" aria-modal="true" aria-labelledby="su-title" className="w-full max-w-4xl space-y-5 rounded-2xl bg-surface p-6 shadow-xl">
        <div className="flex items-center justify-between">
          <h2 id="su-title" className="font-display text-xl font-semibold text-text">Upload Stock from Excel</h2>
          <button onClick={onClose} disabled={busy === "importing"} className="text-muted hover:text-text disabled:opacity-40" aria-label="Close">✕</button>
        </div>

        {result ? (
          <div className="space-y-4" role="status">
            <div className="rounded-xl border border-success/30 bg-success/10 p-4 text-sm text-text">
              <p className="flex items-center gap-2 font-semibold">
                <Icon name="check" size={18} className="text-success" /> Import {result.importNo} finished{result.alreadySaved ? " (it had already been saved)" : ""}
              </p>
              <p className="mt-1 text-xs text-muted">{result.fileName} · {result.totalRows} rows in the file</p>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              <Tile label="Uploaded successfully" value={result.imported} tone="text-success" />
              <Tile label="Failed" value={result.failed} tone={result.failed ? "text-danger" : "text-text"} />
              <Tile label="Products updated" value={result.updated} />
              <Tile label="New products" value={result.created} />
              <Tile label="Quantity added" value={result.totalQty} />
            </div>
            <p className="text-xs text-muted">Stock value added at purchase price: {money(result.purchaseValue)}</p>
            <FailureList failures={result.failures || []} />
            {result.failed > 0 && <p className="text-xs text-muted">Fix the failed rows in your file, delete the rows that were uploaded, and upload it again.</p>}
            <div className="flex flex-wrap gap-2">
              <button onClick={onClose} className={primary}>Done</button>
              <button onClick={reset} className={secondary}>Upload another file</button>
            </div>
          </div>
        ) : (
          <>
            <Step n={1} title="Download the template and fill it in">
              <button onClick={() => downloadStockTemplate()} className="inline-flex items-center gap-2 rounded-lg border border-border px-4 py-2 text-sm font-semibold text-primary hover:bg-bg">
                <Icon name="download" size={16} /> Download Excel template
              </button>
              <p className="mt-1.5 text-xs text-muted">Columns: Product Name, Product Code, Category, Quantity, Unit, Purchase Price, Selling Price, Entry Date. The template also lists every existing product with its code.</p>
            </Step>

            <Step n={2} title="Upload the filled file. It is checked straight away; nothing is saved yet.">
              <label
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  pick(e.dataTransfer.files[0]);
                }}
                className="flex cursor-pointer flex-col items-center gap-1 rounded-xl border-2 border-dashed border-border px-4 py-6 text-center hover:border-primary/50"
              >
                <Icon name="download" size={22} className="rotate-180 text-primary" />
                <span className="text-sm font-semibold text-text">{busy === "reading" ? `Checking ${file?.name}…` : file?.name || "Choose the Excel file"}</span>
                <span className="text-xs text-muted">or drop it here (.xlsx, .xls)</span>
                <input ref={fileRef} type="file" aria-label="Excel file" accept=".xlsx,.xls" disabled={Boolean(busy)} onChange={(e) => pick(e.target.files[0])} className="sr-only" />
              </label>
              {error && <p className="mt-2 text-sm text-danger" role="alert">{error}</p>}
            </Step>

            {check && (
              <Step n={3} title="Check the result and import">
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                    <Tile label="Rows in file" value={c.total} />
                    <Tile label="Ready to import" value={c.ready} tone="text-success" />
                    <Tile label="With errors" value={c.errors} tone={c.errors ? "text-danger" : "text-text"} />
                    <Tile label="New products" value={c.create} />
                    <Tile label="Stock updates" value={c.update} />
                  </div>
                  <p className="text-xs text-muted">Quantity to add: {c.qty} · Value at purchase price: {money(c.purchaseValue)}</p>

                  {check.previousImport && (
                    <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-text" role="alert">
                      This same file was already imported on {check.previousImport.at} by {check.previousImport.user || "someone"} ({check.previousImport.importNo}, {check.previousImport.imported} rows). Importing it again adds the stock again.
                    </p>
                  )}
                  {check.columns.ignored.length > 0 && (
                    <p className="text-xs text-muted">Columns not used: {check.columns.ignored.join(", ")}.</p>
                  )}

                  <div className="flex flex-wrap gap-1.5">
                    <button className={tabCls("all")} onClick={() => setView("all")}>All ({c.total})</button>
                    <button className={tabCls("errors")} onClick={() => setView("errors")}>Errors ({c.errors})</button>
                    <button className={tabCls("ready")} onClick={() => setView("ready")}>Ready ({c.ready})</button>
                  </div>

                  <div className="max-h-[22rem] overflow-auto rounded-xl border border-border">
                    <table className="w-full text-left text-sm text-text">
                      <thead className="sticky top-0 border-b border-border bg-surface text-xs uppercase text-muted">
                        <tr>
                          <th className="px-3 py-2">Row</th>
                          <th className="px-3 py-2">Product</th>
                          <th className="px-3 py-2">Category</th>
                          <th className="px-3 py-2 text-right">Qty</th>
                          <th className="px-3 py-2 text-right">Purchase</th>
                          <th className="px-3 py-2 text-right">Selling</th>
                          <th className="px-3 py-2">Date</th>
                          <th className="px-3 py-2">Result</th>
                        </tr>
                      </thead>
                      <tbody>
                        {shown.length === 0 && (
                          <tr><td colSpan={8} className="px-3 py-6 text-center text-muted">No rows here.</td></tr>
                        )}
                        {shown.slice(0, SHOW_MAX).map((r) => (
                          <tr key={r.row} className={`border-b border-border align-top last:border-0 ${r.status === "error" ? "bg-danger/5" : ""}`}>
                            <td className="px-3 py-2 font-mono text-xs">{r.row}</td>
                            <td className="px-3 py-2">
                              {r.data.name || <span className="text-muted">—</span>} {r.data.code && <span className="font-mono text-xs text-muted">({r.data.code})</span>}
                              {r.errors.map((m) => <p key={m} className="text-xs text-danger">{m}</p>)}
                              {r.warnings.map((m) => <p key={m} className="text-xs text-warning">{m}</p>)}
                            </td>
                            <td className="px-3 py-2 text-xs">{r.data.category}</td>
                            <td className="whitespace-nowrap px-3 py-2 text-right font-mono">{r.data.qty ?? "—"} <span className="text-xs text-muted">{r.data.unit}</span></td>
                            <td className="px-3 py-2 text-right font-mono">{r.data.purchasePrice ?? "—"}</td>
                            <td className="px-3 py-2 text-right font-mono">{r.data.sellingPrice ?? "—"}</td>
                            <td className="whitespace-nowrap px-3 py-2 text-xs">{r.data.date?.split("-").reverse().join("-")}</td>
                            <td className="px-3 py-2">
                              <Badge r={r} />
                              {r.current && r.status === "ready" && <p className="mt-0.5 whitespace-nowrap text-xs text-muted">now {r.current.display}</p>}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {shown.length > SHOW_MAX && <p className="text-xs text-muted">Showing the first {SHOW_MAX} of {shown.length} rows.</p>}

                  {c.errors > 0 && c.ready > 0 && <p className="text-xs text-muted">Rows with errors are skipped. Fix them in the file and upload just those rows again.</p>}
                  {c.ready === 0 && <p className="text-sm text-danger">No row can be imported. Fix the errors above in your file and upload it again.</p>}
                  <div className="flex flex-wrap gap-2">
                    <button onClick={runImport} disabled={!c.ready || Boolean(busy)} className={primary}>
                      {busy === "importing" ? `Importing ${c.ready} rows…` : `Import ${c.ready} row${c.ready === 1 ? "" : "s"}`}
                    </button>
                    <button onClick={reset} disabled={Boolean(busy)} className={secondary}>Choose another file</button>
                  </div>
                  {busy === "importing" && <p className="text-xs text-muted">Large files can take a minute. Please keep this window open.</p>}
                </div>
              </Step>
            )}
          </>
        )}
      </div>
    </div>
  );
}
