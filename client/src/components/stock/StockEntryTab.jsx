import { Fragment, useEffect, useState } from "react";
import { useLiveRefresh } from "../../context/LiveSync";
import Icon from "../Icon";
import ReportDownloadButtons from "../ReportDownloadButtons";
import StockEntryModal from "./StockEntryModal";
import StockUploadModal from "./StockUploadModal";
import { getStockEntryReport, exportStockEntryReport, downloadStockTemplate, listStockImports, getStockImport } from "../../api/stockEntries";
import { compactParams } from "../../utils/query";

// Stock Management > Stock Entry: add stock by hand or from Excel, and the
// Stock Entry report of everything added that way.

const selectCls = "rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text focus:border-primary focus:outline-none";
const money = (n) => `₹${Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtDay = (d) => new Date(`${d}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
const td = "px-3 py-2 align-top";
const NO_FILTERS = { q: "", from: "", to: "", source: "", category: "", action: "", import: "" };

function Stat({ label, value, hint }) {
  return (
    <div className="rounded-2xl bg-surface p-4 shadow-sm">
      <p className="text-xs font-medium text-muted">{label}</p>
      <p className="mt-1 font-mono text-lg font-semibold text-text">{value}</p>
      {hint && <p className="text-xs text-muted">{hint}</p>}
    </div>
  );
}

function Table({ head, right = [], cols, empty, children }) {
  return (
    <div className="mt-3 overflow-x-auto rounded-xl bg-surface shadow-sm">
      <table className="w-full text-left text-sm text-text">
        <thead className="border-b border-border text-xs uppercase text-muted">
          <tr>{head.map((h) => <th key={h} className={`whitespace-nowrap px-3 py-2 ${right.includes(h) ? "text-right" : ""}`}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {empty ? <tr><td colSpan={cols} className="px-3 py-6 text-center text-muted">No stock entries yet. Add one by hand or upload an Excel file.</td></tr> : children}
        </tbody>
      </table>
    </div>
  );
}

function UploadHistory({ imports, onShow, activeImport }) {
  const [open, setOpen] = useState(null); // { id, failures }
  if (!imports.length) return null;
  const toggleFailures = async (imp) => {
    if (open?.id === imp.id) return setOpen(null);
    const full = await getStockImport(imp.id).catch(() => null);
    setOpen({ id: imp.id, failures: full?.failures || [] });
  };
  return (
    <div className="mt-8">
      <h3 className="text-sm font-semibold text-text">Excel upload history</h3>
      <div className="mt-2 overflow-x-auto rounded-xl bg-surface shadow-sm">
        <table className="w-full text-left text-sm text-text">
          <thead className="border-b border-border text-xs uppercase text-muted">
            <tr>
              {["Upload", "File", "When / By", "Rows", "Uploaded", "Failed", "Updated", "New", ""].map((h) => <th key={h} className="whitespace-nowrap px-3 py-2">{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {imports.map((imp) => (
              <Fragment key={imp.id}>
                <tr className={`border-b border-border last:border-0 ${activeImport === imp.id ? "bg-primary/5" : ""}`}>
                  <td className={`${td} font-mono text-xs`}>{imp.importNo}</td>
                  <td className={`${td} max-w-[14rem] truncate`} title={imp.fileName}>{imp.fileName || "—"}</td>
                  <td className={`${td} whitespace-nowrap text-xs`}>{imp.at}<p className="text-muted">{imp.user}</p></td>
                  <td className={`${td} font-mono`}>{imp.totalRows}</td>
                  <td className={`${td} font-mono text-success`}>{imp.imported}</td>
                  <td className={`${td} font-mono ${imp.failed ? "text-danger" : ""}`}>{imp.failed}</td>
                  <td className={`${td} font-mono`}>{imp.updated}</td>
                  <td className={`${td} font-mono`}>{imp.created}</td>
                  <td className={`${td} whitespace-nowrap text-xs`}>
                    {imp.imported > 0 && <button onClick={() => onShow(imp.id)} className="font-semibold text-primary hover:underline">Show entries</button>}
                    {imp.failed > 0 && <button onClick={() => toggleFailures(imp)} className="ml-3 font-semibold text-danger hover:underline">{open?.id === imp.id ? "Hide" : "Failed rows"}</button>}
                    {imp.status === "running" && <span className="text-warning">Not finished</span>}
                  </td>
                </tr>
                {open?.id === imp.id && (
                  <tr className="border-b border-border">
                    <td colSpan={9} className="bg-danger/5 px-3 py-2">
                      <ul className="max-h-48 space-y-1 overflow-y-auto text-xs">
                        {open.failures.map((f) => <li key={f.row}><strong>Row {f.row}</strong>{f.product ? ` · ${f.product}` : ""}: {f.errors.join(" ")}</li>)}
                      </ul>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function StockEntryTab() {
  const [filters, setFilters] = useState(NO_FILTERS);
  const [search, setSearch] = useState("");
  const [view, setView] = useState("entries");
  const [data, setData] = useState(null);
  const [imports, setImports] = useState([]);
  const [modal, setModal] = useState(""); // entry | upload
  const params = compactParams(filters);
  const key = JSON.stringify(params);

  const setFilter = (patch) => setFilters((f) => ({ ...f, ...patch }));
  const load = () => {
    getStockEntryReport(params).then(setData).catch(() => setData((d) => d || { rows: [], byProduct: [], byCategory: [], categories: [], totals: {} }));
    listStockImports().then(setImports).catch(() => {});
  };

  // Search waits for a pause in typing.
  useEffect(() => {
    const t = setTimeout(() => setFilter({ q: search.trim() }), 300);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useLiveRefresh(["stock"], load);

  const t = data?.totals || {};
  const filtered = Object.values(filters).some(Boolean);
  const activeImport = imports.find((i) => i.id === filters.import);
  const tabCls = (v) => `rounded-lg px-3 py-1.5 text-sm font-semibold ${view === v ? "bg-primary text-white" : "bg-surface text-muted shadow-sm"}`;

  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          <button onClick={() => setModal("entry")} className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white hover:brightness-95">+ New Stock Entry</button>
          <button onClick={() => setModal("upload")} className="inline-flex items-center gap-1.5 rounded-lg border border-primary px-4 py-2 text-sm font-semibold text-primary hover:bg-primary/10">
            <Icon name="download" size={16} className="rotate-180" /> Upload Excel
          </button>
          <button onClick={() => downloadStockTemplate()} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold text-muted hover:bg-bg hover:text-text">
            <Icon name="download" size={16} /> Excel template
          </button>
        </div>
        <ReportDownloadButtons onExport={(format) => exportStockEntryReport(format, params)} />
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <input type="search" aria-label="Search stock entries" placeholder="Search product, code or entry no" value={search} onChange={(e) => setSearch(e.target.value)} className={`${selectCls} w-full sm:w-64`} />
        <label className="flex items-center gap-1.5 text-xs text-muted">
          From
          <input type="date" aria-label="From date" value={filters.from} max={filters.to || undefined} onChange={(e) => setFilter({ from: e.target.value })} className={selectCls} />
        </label>
        <label className="flex items-center gap-1.5 text-xs text-muted">
          To
          <input type="date" aria-label="To date" value={filters.to} min={filters.from || undefined} onChange={(e) => setFilter({ to: e.target.value })} className={selectCls} />
        </label>
        <select aria-label="Source" value={filters.source} onChange={(e) => setFilter({ source: e.target.value })} className={selectCls}>
          <option value="">Manual and Excel</option>
          <option value="manual">Manual entries</option>
          <option value="excel">Excel uploads</option>
        </select>
        <select aria-label="Category" value={filters.category} onChange={(e) => setFilter({ category: e.target.value })} className={selectCls}>
          <option value="">All categories</option>
          {(data?.categories || []).map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <select aria-label="Result" value={filters.action} onChange={(e) => setFilter({ action: e.target.value })} className={selectCls}>
          <option value="">New and existing products</option>
          <option value="created">New products</option>
          <option value="updated">Stock added to existing</option>
        </select>
        {filtered && (
          <button
            onClick={() => {
              setFilters(NO_FILTERS);
              setSearch("");
            }}
            className="text-xs font-semibold text-primary hover:underline"
          >
            Clear filters
          </button>
        )}
      </div>
      {filters.import && (
        <p className="mt-2 inline-flex items-center gap-2 rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">
          Showing upload {activeImport?.importNo || ""}
          <button onClick={() => setFilter({ import: "" })} aria-label="Show all entries">✕</button>
        </p>
      )}

      {!data && <p className="mt-4 text-sm text-muted">Loading…</p>}
      {data && (
        <>
          <div className="mt-4 grid grid-cols-2 gap-3 sm:flex sm:flex-wrap">
            <Stat label="Entries" value={t.entries ?? 0} hint={`${t.manual ?? 0} manual · ${t.excel ?? 0} from Excel`} />
            <Stat label="Products" value={t.products ?? 0} hint={`${t.created ?? 0} new · ${t.updated ?? 0} topped up`} />
            <Stat label="Quantity Added" value={t.qty ?? 0} />
            <Stat label="Value (Purchase)" value={money(t.purchaseValue)} />
            <Stat label="Value (Selling)" value={money(t.sellingValue)} />
          </div>

          <div className="mt-4 flex flex-wrap gap-2">
            <button className={tabCls("entries")} onClick={() => setView("entries")}>Entries ({data.rows.length})</button>
            <button className={tabCls("product")} onClick={() => setView("product")}>By Product ({data.byProduct.length})</button>
            <button className={tabCls("category")} onClick={() => setView("category")}>By Category ({data.byCategory.length})</button>
          </div>

          {view === "entries" && (
            <Table head={["Date", "Product", "Category", "Qty", "Purchase", "Selling", "Value", "Result", "Source / By"]} right={["Qty", "Purchase", "Selling", "Value"]} cols={9} empty={!data.rows.length}>
              {data.rows.map((r) => (
                <tr key={r.id} className="border-b border-border last:border-0">
                  <td className={`${td} whitespace-nowrap`}>{fmtDay(r.date)}<p className="font-mono text-xs text-muted">{r.entryNo}</p></td>
                  <td className={td}>{r.productName} <span className="font-mono text-xs text-muted">({r.productCode})</span></td>
                  <td className={`${td} text-xs`}>{r.category}</td>
                  <td className={`${td} whitespace-nowrap text-right font-mono font-semibold text-success`}>+{r.qty} <span className="text-xs font-normal text-muted">{r.unit}</span></td>
                  <td className={`${td} text-right font-mono`}>{money(r.purchasePrice)}</td>
                  <td className={`${td} text-right font-mono`}>{money(r.sellingPrice)}</td>
                  <td className={`${td} text-right font-mono`}>{money(r.purchaseValue)}</td>
                  <td className={td}>
                    <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${r.action === "created" ? "bg-primary/10 text-primary" : "bg-success/15 text-success"}`}>{r.actionLabel}</span>
                  </td>
                  <td className={`${td} whitespace-nowrap text-xs`}>{r.sourceLabel}<p className="text-muted">{r.user}</p></td>
                </tr>
              ))}
            </Table>
          )}

          {view === "product" && (
            <Table head={["Product", "Category", "Entries", "Qty Added", "Purchase Value", "Selling Price", "Stock Now", "Last Entry"]} right={["Entries", "Qty Added", "Purchase Value", "Selling Price"]} cols={8} empty={!data.byProduct.length}>
              {data.byProduct.map((p) => (
                <tr key={p.productId} className="border-b border-border last:border-0">
                  <td className={td}>{p.productName} <span className="font-mono text-xs text-muted">({p.productCode})</span></td>
                  <td className={`${td} text-xs`}>{p.category}</td>
                  <td className={`${td} text-right font-mono`}>{p.entries}</td>
                  <td className={`${td} whitespace-nowrap text-right font-mono`}>{p.qty} <span className="text-xs text-muted">{p.unit}</span></td>
                  <td className={`${td} text-right font-mono`}>{money(p.purchaseValue)}</td>
                  <td className={`${td} text-right font-mono`}>{money(p.sellingPrice)}</td>
                  <td className={`${td} whitespace-nowrap`}>{p.currentStock}</td>
                  <td className={`${td} whitespace-nowrap text-xs`}>{fmtDay(p.lastEntry)}</td>
                </tr>
              ))}
            </Table>
          )}

          {view === "category" && (
            <Table head={["Category", "Products", "Entries", "Qty Added", "Purchase Value", "Selling Value"]} right={["Products", "Entries", "Qty Added", "Purchase Value", "Selling Value"]} cols={6} empty={!data.byCategory.length}>
              {data.byCategory.map((g) => (
                <tr key={g.category} className="border-b border-border last:border-0">
                  <td className={td}>{g.category}</td>
                  <td className={`${td} text-right font-mono`}>{g.products}</td>
                  <td className={`${td} text-right font-mono`}>{g.entries}</td>
                  <td className={`${td} text-right font-mono`}>{g.qty}</td>
                  <td className={`${td} text-right font-mono`}>{money(g.purchaseValue)}</td>
                  <td className={`${td} text-right font-mono`}>{money(g.sellingValue)}</td>
                </tr>
              ))}
              {data.byCategory.length > 1 && (
                <tr className="border-t border-border font-semibold">
                  <td className={td}>Total</td>
                  <td className={`${td} text-right font-mono`}>{t.products}</td>
                  <td className={`${td} text-right font-mono`}>{t.entries}</td>
                  <td className={`${td} text-right font-mono`}>{t.qty}</td>
                  <td className={`${td} text-right font-mono`}>{money(t.purchaseValue)}</td>
                  <td className={`${td} text-right font-mono`}>{money(t.sellingValue)}</td>
                </tr>
              )}
            </Table>
          )}

          <UploadHistory
            imports={imports}
            activeImport={filters.import}
            onShow={(id) => {
              setFilters({ ...NO_FILTERS, import: id });
              setSearch("");
              setView("entries");
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
          />
        </>
      )}

      {modal === "entry" && <StockEntryModal onClose={() => setModal("")} onSaved={load} />}
      {modal === "upload" && <StockUploadModal onClose={() => setModal("")} onImported={load} />}
    </div>
  );
}
