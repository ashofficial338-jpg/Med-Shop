import { useEffect, useState } from "react";
import { toast } from "react-toastify";
import Layout from "../components/Layout";
import { useLiveRefresh } from "../context/LiveSync";
import { listHeads, headSummary, headHistory, createHeadEntry, updateHeadEntry, deleteHeadEntry } from "../api/headBalances";
import { todayLocal } from "../utils/date";

// Opening Entry / Closing Entry for every Sales, Purchase and Expense head -
// an optional add-on. Heads: Sales and Purchase by payment mode, Expense by
// category. It only reads bills, purchases and expenses; the entries live in
// their own records and never change those.

const MODULES = [
  ["sales", "Sales"],
  ["purchase", "Purchase"],
  ["expense", "Expense"],
];
const KIND_LABEL = { opening: "Opening Entry", closing: "Closing Entry" };
const inputCls = "rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text focus:border-primary focus:outline-none";

const money = (n) => (n === null || n === undefined ? "—" : `₹${Number(n).toFixed(2)}`);
const showDate = (d) => new Date(d).toLocaleDateString();
const firstOfMonth = () => `${todayLocal().slice(0, 8)}01`;
const toInputDate = (d) => {
  if (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  const x = new Date(d);
  const pad = (n) => String(n).padStart(2, "0");
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
};

function DiffCell({ value }) {
  if (value === null || value === undefined) return <span className="text-muted">—</span>;
  const cls = Math.abs(value) < 0.005 ? "text-success" : value > 0 ? "text-primary" : "text-danger";
  return <span className={cls}>{value > 0 ? "+" : ""}{Number(value).toFixed(2)}</span>;
}

function EntryForm({ module, heads, initial, onDone, onCancel }) {
  const [head, setHead] = useState(initial?.head || heads[0] || "");
  const [kind, setKind] = useState(initial?.kind || "opening");
  const [amount, setAmount] = useState(initial?.amount ?? "");
  const [date, setDate] = useState(initial?.date ? toInputDate(initial.date) : todayLocal());
  const [remarks, setRemarks] = useState(initial?.remarks || "");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const editing = Boolean(initial?._id);

  const submit = async (e) => {
    e.preventDefault();
    if (saving) return;
    if (amount === "" || !(Number(amount) >= 0)) return setError("Please enter a valid amount.");
    if (!date) return setError("Please choose a date.");
    setSaving(true);
    setError("");
    const data = { module, head, kind, amount: Number(amount), date, remarks };
    try {
      if (editing) await updateHeadEntry(initial._id, data);
      else await createHeadEntry(data);
      toast.success(editing ? "Entry updated." : `${KIND_LABEL[kind]} added.`);
      onDone();
    } catch (err) {
      setError(err.response?.data?.message || "Something went wrong. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} className="mt-4 rounded-xl bg-surface p-4 shadow-sm">
      <p className="mb-2 text-sm font-semibold text-text">{editing ? "Edit entry" : "New entry"}</p>
      <div className="flex flex-wrap gap-2">
        <select aria-label="Head" value={head} onChange={(e) => setHead(e.target.value)} className={inputCls}>
          {heads.map((h) => (
            <option key={h}>{h}</option>
          ))}
        </select>
        <select aria-label="Entry type" value={kind} onChange={(e) => setKind(e.target.value)} className={inputCls}>
          <option value="opening">Opening Entry</option>
          <option value="closing">Closing Entry</option>
        </select>
        <input type="number" min="0" step="0.01" placeholder="Amount" aria-label="Amount" value={amount} onChange={(e) => setAmount(e.target.value)} className={`${inputCls} w-32`} />
        <input type="date" aria-label="Date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} />
        <input type="text" maxLength={300} placeholder="Remarks (optional)" aria-label="Remarks" value={remarks} onChange={(e) => setRemarks(e.target.value)} className={`${inputCls} flex-1 min-w-[10rem]`} />
        <button type="submit" disabled={saving} className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50 hover:bg-primary-dark">
          {saving ? "Saving…" : "Save"}
        </button>
        <button type="button" onClick={onCancel} className="rounded-lg px-3 py-2 text-sm font-semibold text-primary hover:bg-bg">
          Cancel
        </button>
      </div>
      {error && <p className="mt-2 text-sm text-danger">{error}</p>}
    </form>
  );
}

function HeadHistory({ module, head, from, to, reloadKey, onEdit, onChanged }) {
  const [data, setData] = useState(null);
  const [deletingId, setDeletingId] = useState(null);

  useEffect(() => {
    let live = true;
    headHistory({ module, head, from, to })
      .then((d) => live && setData(d))
      .catch((err) => toast.error(err.response?.data?.message || "Could not load the history."));
    return () => {
      live = false;
    };
  }, [module, head, from, to, reloadKey]);

  const remove = async (e) => {
    if (!window.confirm(`Delete this ${KIND_LABEL[e.kind]} of ₹${e.amount.toFixed(2)} on ${showDate(e.date)}? Bills, purchases and expenses are not affected.`)) return;
    setDeletingId(e._id);
    try {
      await deleteHeadEntry(e._id);
      toast.success("Entry deleted.");
      onChanged();
    } catch (err) {
      toast.error(err.response?.data?.message || "Something went wrong. Please try again.");
    } finally {
      setDeletingId(null);
    }
  };

  if (!data) return <p className="mt-4 text-sm text-muted">Loading…</p>;

  return (
    <div className="mt-6">
      <h2 className="font-display text-lg font-bold text-text">{head} — transaction history</h2>

      <div className="mt-3 overflow-x-auto rounded-xl bg-surface shadow-sm">
        <table className="w-full text-left text-sm text-text">
          <thead className="border-b border-border text-xs uppercase text-muted">
            <tr>
              <th className="whitespace-nowrap px-3 py-2">Date</th>
              <th className="whitespace-nowrap px-3 py-2 text-right">Opening</th>
              <th className="whitespace-nowrap px-3 py-2 text-right">Transactions</th>
              <th className="whitespace-nowrap px-3 py-2 text-right">Calculated Closing</th>
              <th className="whitespace-nowrap px-3 py-2 text-right">Recorded Closing</th>
              <th className="whitespace-nowrap px-3 py-2 text-right">Difference</th>
            </tr>
          </thead>
          <tbody>
            {data.days.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-muted">No records found.</td>
              </tr>
            ) : (
              data.days.map((d) => (
                <tr key={d.date} className="border-b border-border last:border-0">
                  <td className="whitespace-nowrap px-3 py-2">{showDate(`${d.date}T00:00:00`)}</td>
                  <td className="px-3 py-2 text-right font-mono">{money(d.opening)}</td>
                  <td className="px-3 py-2 text-right font-mono">
                    {money(d.transactions)}
                    {d.count > 0 && <span className="ml-1 text-xs text-muted">({d.count})</span>}
                  </td>
                  <td className="px-3 py-2 text-right font-mono">{money(d.calculatedClosing)}</td>
                  <td className="px-3 py-2 text-right font-mono">{money(d.recordedClosing)}</td>
                  <td className="px-3 py-2 text-right font-mono"><DiffCell value={d.difference} /></td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <h3 className="mt-5 text-sm font-semibold text-text">Opening & Closing Entries</h3>
      <div className="mt-2 space-y-2">
        {data.entries.length === 0 && <p className="text-sm text-muted">No entries in this period.</p>}
        {data.entries.map((e) => (
          <div key={e._id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-surface p-4 shadow-sm">
            <div>
              <p className="font-medium text-text">
                {KIND_LABEL[e.kind]}
                <span className="ml-2 rounded-full bg-bg px-2 py-0.5 text-xs font-semibold text-muted">{head}</span>
              </p>
              <p className="text-xs text-muted">
                {showDate(e.date)}
                {e.remarks && ` · ${e.remarks}`}
                {e.createdBy?.name && ` · by ${e.createdBy.name}`}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <p className="font-mono text-sm font-semibold text-text">₹{e.amount.toFixed(2)}</p>
              <button onClick={() => onEdit(e)} className="rounded-lg px-3 py-1.5 text-sm font-semibold text-primary hover:bg-bg">
                Edit
              </button>
              <button onClick={() => remove(e)} disabled={deletingId === e._id} className="rounded-lg px-3 py-1.5 text-sm font-semibold text-danger hover:bg-danger/10 disabled:opacity-50">
                {deletingId === e._id ? "Deleting…" : "Delete"}
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function OpeningClosingEntries() {
  const [module, setModule] = useState("sales");
  const [headsByModule, setHeadsByModule] = useState({});
  const [from, setFrom] = useState(firstOfMonth());
  const [to, setTo] = useState(todayLocal());
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState(null); // null | {} (new) | entry/prefill
  const [selected, setSelected] = useState(null); // head whose history is open
  const [reloadKey, setReloadKey] = useState(0);

  const heads = headsByModule[module] || [];
  const validPeriod = from && to && from <= to;

  useEffect(() => {
    listHeads()
      .then((list) => setHeadsByModule(Object.fromEntries(list.map((m) => [m.key, m.heads]))))
      .catch(() => toast.error("Could not load the heads."));
  }, []);

  const load = (quiet) => {
    if (!validPeriod) return;
    if (!quiet) setLoading(true);
    headSummary({ module, from, to })
      .then((d) => setRows(d.heads))
      .catch((err) => toast.error(err.response?.data?.message || "Could not load balances."))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [module, from, to]);

  const refresh = () => {
    load(true);
    setReloadKey((k) => k + 1);
  };
  useLiveRefresh(["head-balances", "sales", "purchases", "expenses"], refresh);

  const switchModule = (key) => {
    setModule(key);
    setSelected(null);
    setForm(null);
  };

  return (
    <Layout>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-bold tracking-tight text-text sm:text-[28px]">Opening &amp; Closing Entries</h1>
        <button
          onClick={() => setForm((f) => (f ? null : {}))}
          disabled={!heads.length}
          className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white hover:brightness-95 disabled:opacity-50"
        >
          {form ? "Cancel" : "Add Entry"}
        </button>
      </div>
      <p className="mt-1 text-sm text-muted">
        Sales and Purchase heads are payment modes; Expense heads are expense categories. Entries here never change bills, purchases or expenses.
      </p>

      <div className="-mx-4 mt-4 overflow-x-auto px-4" role="tablist" aria-label="Module">
        <div className="flex w-max gap-1 rounded-xl bg-surface p-1 shadow-sm">
          {MODULES.map(([key, label]) => (
            <button
              key={key}
              role="tab"
              aria-selected={module === key}
              onClick={() => switchModule(key)}
              className={`whitespace-nowrap rounded-lg px-3 py-2 text-sm font-semibold ${module === key ? "bg-primary text-white" : "text-muted hover:text-text"}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {form && heads.length > 0 && (
        <EntryForm
          key={`${module}-${form._id || form.head || "new"}-${form.kind || ""}`}
          module={module}
          heads={heads}
          initial={form}
          onCancel={() => setForm(null)}
          onDone={() => {
            setForm(null);
            refresh();
          }}
        />
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <input type="date" aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} className={inputCls} />
        <span className="text-sm text-muted">to</span>
        <input type="date" aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} className={inputCls} />
        {!validPeriod && <span className="text-sm text-danger">Please choose a valid period.</span>}
      </div>

      <div className="mt-3 overflow-x-auto rounded-xl bg-surface shadow-sm">
        <table className="w-full text-left text-sm text-text">
          <thead className="border-b border-border text-xs uppercase text-muted">
            <tr>
              <th className="whitespace-nowrap px-3 py-2">Head</th>
              <th className="whitespace-nowrap px-3 py-2 text-right">Opening Balance</th>
              <th className="whitespace-nowrap px-3 py-2 text-right">Transactions</th>
              <th className="whitespace-nowrap px-3 py-2 text-right">Calculated Closing</th>
              <th className="whitespace-nowrap px-3 py-2 text-right">Recorded Closing</th>
              <th className="whitespace-nowrap px-3 py-2 text-right">Difference</th>
              <th className="whitespace-nowrap px-3 py-2"></th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={7} className="px-3 py-6 text-center text-muted">Loading…</td>
              </tr>
            ) : (
              rows.map((r) => (
                <tr key={r.head} className={`border-b border-border last:border-0 ${selected === r.head ? "bg-bg" : ""}`}>
                  <td className="whitespace-nowrap px-3 py-2 font-medium">
                    <button onClick={() => setSelected((s) => (s === r.head ? null : r.head))} className="text-left hover:text-primary">
                      {r.head}
                    </button>
                    {r.entries > 0 && <span className="ml-2 rounded-full bg-bg px-2 py-0.5 text-xs font-semibold text-muted">{r.entries}</span>}
                  </td>
                  <td className="px-3 py-2 text-right font-mono">
                    {r.openingBalance === null ? <span className="text-muted" title="No Opening Entry on or before the From date">Not set</span> : money(r.openingBalance)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono">{money(r.transactions)}</td>
                  <td className="px-3 py-2 text-right font-mono">{money(r.calculatedClosing)}</td>
                  <td className="px-3 py-2 text-right font-mono">
                    {money(r.recordedClosing)}
                    {r.recordedClosingOn && <span className="block text-xs text-muted">{showDate(r.recordedClosingOn)}</span>}
                  </td>
                  <td className="px-3 py-2 text-right font-mono"><DiffCell value={r.difference} /></td>
                  <td className="whitespace-nowrap px-3 py-2 text-right">
                    <button onClick={() => setForm({ head: r.head, kind: "opening" })} className="rounded-lg px-2 py-1 text-xs font-semibold text-primary hover:bg-bg">
                      + Opening
                    </button>
                    <button onClick={() => setForm({ head: r.head, kind: "closing", amount: r.calculatedClosing, date: to })} className="rounded-lg px-2 py-1 text-xs font-semibold text-primary hover:bg-bg">
                      + Closing
                    </button>
                    <button onClick={() => setSelected((s) => (s === r.head ? null : r.head))} className="rounded-lg px-2 py-1 text-xs font-semibold text-muted hover:text-text">
                      {selected === r.head ? "Hide" : "History"}
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {selected && validPeriod && (
        <HeadHistory
          module={module}
          head={selected}
          from={from}
          to={to}
          reloadKey={reloadKey}
          onEdit={(e) => {
            setForm(e);
            window.scrollTo({ top: 0, behavior: "smooth" });
          }}
          onChanged={refresh}
        />
      )}
    </Layout>
  );
}
