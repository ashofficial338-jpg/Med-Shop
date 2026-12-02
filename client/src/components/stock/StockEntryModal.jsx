import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "react-toastify";
import { listProducts, listCategories } from "../../api/products";
import { addStockEntry } from "../../api/stockEntries";
import { getErrorMessage } from "../../api/client";
import { todayLocal } from "../../utils/date";
import { newEntryRef } from "../../utils/entryRef";
import { stockDisplay } from "../../utils/stock";

// New Stock Entry: Product Name, Product Code, Category, Quantity, Unit,
// Purchase Price, Selling Price and Entry Date. A product that already exists
// (picked from the suggestions, or typed with the same name or code) gets the
// quantity added to its stock; a new one is added to the Product List. The
// server applies the same rules as the Excel upload (utils/stockEntry.js).

const PACK_UNITS =["Strip", "Bottle", "Box", "Tube", "Vial", "Jar", "Piece"];
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const EMPTY = { productName: "", productCode: "", category: "", qty: "", unit: "Strip", purchasePrice: "", sellingPrice: "", entryDate: "" };

export default function StockEntryModal({ onClose, onSaved }) {
  const [products, setProducts] = useState([]);
  const [categories, setCategories] = useState([]);
  const [form, setForm] = useState({ ...EMPTY, entryDate: todayLocal() });
  const [showSuggest, setShowSuggest] = useState(false);
  const [touched, setTouched] = useState(false);
  const [errors, setErrors] = useState([]);
  const [saving, setSaving] = useState(false);
  const ref = useRef(newEntryRef());
  const nameRef = useRef(null);

  useEffect(() => {
    listProducts().then(setProducts).catch(() => {});
    listCategories().then(setCategories).catch(() => {});
  }, []);

  const set = (patch) => {
    setForm((f) => ({ ...f, ...patch }));
    setErrors([]);
  };

  // The existing product this entry is for: by code first, then by name.
  const match = useMemo(() => {
    const code = form.productCode.trim().toUpperCase();
    if (code) return products.find((p) => String(p.productCode).toUpperCase() === code) || null;
    const key = norm(form.productName);
    return key ? products.find((p) => norm(p.name) === key) || null : null;
  }, [products, form.productCode, form.productName]);

  const suggestions = useMemo(() => {
    const q = form.productName.trim().toLowerCase();
    if (q.length < 2 || match) return [];
    return products.filter((p) => `${p.name} ${p.productCode}`.toLowerCase().includes(q)).slice(0, 8);
  }, [products, form.productName, match]);

  const pick = (p) => {
    set({
      productName: p.name,
      productCode: p.productCode,
      category: p.category?.name || "",
      unit: p.packUnit || "Strip",
      sellingPrice: p.packRate != null ? String(p.packRate) : "",
    });
    setShowSuggest(false);
  };

  // A code typed for a different product than the name says.
  const codeClash = match && form.productCode.trim() && form.productName.trim() && norm(match.name) !== norm(form.productName);

  const qtyNum = Number(form.qty);
  const problems = [];
  if (!form.productName.trim() && !match) problems.push("Enter the Product Name.");
  if (form.qty === "") problems.push("Enter the Quantity.");
  else if (!(qtyNum > 0) || !Number.isInteger(qtyNum)) problems.push("Quantity must be a whole number above 0.");
  if (!match && form.purchasePrice === "") problems.push("Enter the Purchase Price (needed for a new product).");
  if (!match && form.sellingPrice === "") problems.push("Enter the Selling Price (needed for a new product).");
  for (const [k, label] of [["purchasePrice", "Purchase Price"], ["sellingPrice", "Selling Price"]]) {
    if (form[k] !== "" && !(Number(form[k]) >= 0)) problems.push(`${label} must be 0 or more.`);
  }
  if (form.entryDate && form.entryDate > todayLocal()) problems.push("Entry Date can't be in the future.");
  if (codeClash) problems.push(`Product Code ${match.productCode} belongs to "${match.name}". Correct the name or the code.`);
  const sameName = !match && form.productCode.trim() && products.find((p) => norm(p.name) === norm(form.productName));
  if (sameName) problems.push(`"${sameName.name}" already exists with code ${sameName.productCode}. Use that code, or leave Product Code blank.`);

  const submit = async (again) => {
    setTouched(true);
    if (problems.length || saving) return;
    setSaving(true);
    try {
      const r = await addStockEntry({ ...form, unit: match ? match.packUnit : form.unit, clientRef: ref.current });
      const e = r.entry;
      toast.success(
        r.action === "create"
          ? `${e.productName} (${e.productCode}) added with ${e.qty} ${e.unit}${e.qty === 1 ? "" : "s"} · ${e.entryNo}`
          : `${e.qty} ${e.unit}${e.qty === 1 ? "" : "s"} added to ${e.productName} · ${e.entryNo}`
      );
      for (const w of r.warnings || []) toast.info(w);
      ref.current = newEntryRef();
      onSaved?.();
      if (again) {
        setForm((f) => ({ ...EMPTY, entryDate: f.entryDate }));
        setTouched(false);
        listProducts().then(setProducts).catch(() => {});
        nameRef.current?.focus();
      } else onClose();
    } catch (err) {
      setErrors(err.response?.data?.errors || [getErrorMessage(err)]);
    } finally {
      setSaving(false);
    }
  };

  const inputCls = "mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text focus:border-primary focus:outline-none disabled:bg-bg disabled:text-muted";
  const labelCls = "block text-sm font-medium text-text";
  const hint = "mt-1 text-xs text-muted";

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 px-4 py-8">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit(false);
        }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="se-title"
        className="w-full max-w-lg space-y-3 rounded-2xl bg-surface p-6 shadow-xl"
      >
        <div className="flex items-center justify-between">
          <h2 id="se-title" className="font-display text-xl font-semibold text-text">New Stock Entry</h2>
          <button type="button" onClick={onClose} className="text-muted hover:text-text" aria-label="Close">✕</button>
        </div>
        <p className="text-xs text-muted">Pick an existing product to add to its stock, or type a new name to add a new product.</p>

        <div className="relative">
          <label className={labelCls} htmlFor="se-name">Product Name</label>
          <input
            id="se-name"
            ref={nameRef}
            autoFocus
            autoComplete="off"
            maxLength={150}
            value={form.productName}
            onChange={(e) => {
              const productName = e.target.value;
              // Typing a different name lets go of the product picked before.
              if (match && form.productCode && norm(productName) !== norm(match.name)) set({ productName, productCode: "", category: "", sellingPrice: "" });
              else set({ productName });
              setShowSuggest(true);
            }}
            onFocus={() => setShowSuggest(true)}
            onBlur={() => setTimeout(() => setShowSuggest(false), 150)}
            className={inputCls}
            placeholder="Search existing or type a new product"
          />
          {showSuggest && suggestions.length > 0 && (
            <ul className="absolute z-10 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border border-border bg-surface py-1 shadow-lg" role="listbox">
              {suggestions.map((p) => (
                <li key={p._id}>
                  <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(p)} className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-bg">
                    <span className="text-text">{p.name} <span className="font-mono text-xs text-muted">({p.productCode})</span></span>
                    <span className="shrink-0 text-xs text-muted">{stockDisplay(p)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {match && !codeClash && (
          <div className="rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-xs text-text" role="status">
            Existing product <strong>{match.name}</strong> ({match.productCode}) · stock now <strong>{stockDisplay(match)}</strong>. The quantity will be added to it.
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={labelCls} htmlFor="se-code">Product Code</label>
            <input id="se-code" maxLength={30} value={form.productCode} onChange={(e) => set({ productCode: e.target.value.toUpperCase().replace(/\s/g, "") })} className={`${inputCls} font-mono`} placeholder="Auto if blank" />
          </div>
          <div>
            <label className={labelCls} htmlFor="se-category">Category</label>
            <input id="se-category" list="se-categories" maxLength={60} value={match ? match.category?.name || "Uncategorized" : form.category} disabled={Boolean(match)} onChange={(e) => set({ category: e.target.value })} className={inputCls} placeholder="Uncategorized" />
            <datalist id="se-categories">
              {categories.map((c) => <option key={c._id} value={c.name} />)}
            </datalist>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={labelCls} htmlFor="se-qty">Quantity</label>
            <input id="se-qty" type="number" min="1" step="1" inputMode="numeric" value={form.qty} onChange={(e) => set({ qty: e.target.value })} className={inputCls} />
          </div>
          <div>
            <label className={labelCls} htmlFor="se-unit">Unit</label>
            <select id="se-unit" value={match ? match.packUnit : form.unit} disabled={Boolean(match)} onChange={(e) => set({ unit: e.target.value })} className={inputCls}>
              {PACK_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={labelCls} htmlFor="se-cost">Purchase Price (₹)</label>
            <input id="se-cost" type="number" min="0" step="0.01" inputMode="decimal" value={form.purchasePrice} onChange={(e) => set({ purchasePrice: e.target.value })} className={inputCls} placeholder={match ? "Latest cost" : ""} />
            <p className={hint}>Per {(match ? match.packUnit : form.unit).toLowerCase()}</p>
          </div>
          <div>
            <label className={labelCls} htmlFor="se-price">Selling Price (₹)</label>
            <input id="se-price" type="number" min="0" step="0.01" inputMode="decimal" value={form.sellingPrice} onChange={(e) => set({ sellingPrice: e.target.value })} className={inputCls} />
            {match && <p className={hint}>Changing it updates the product's price.</p>}
          </div>
        </div>

        <div className="sm:w-1/2 sm:pr-1.5">
          <label className={labelCls} htmlFor="se-date">Entry Date</label>
          <input id="se-date" type="date" max={todayLocal()} value={form.entryDate} onChange={(e) => set({ entryDate: e.target.value })} className={inputCls} />
        </div>

        {touched && problems.length > 0 && (
          <ul className="space-y-0.5 text-sm text-danger" role="alert">
            {problems.map((p) => <li key={p}>{p}</li>)}
          </ul>
        )}
        {errors.length > 0 && (
          <ul className="space-y-0.5 text-sm text-danger" role="alert">
            {errors.map((p) => <li key={p}>{p}</li>)}
          </ul>
        )}

        <div className="flex flex-wrap gap-2 pt-2">
          <button type="submit" disabled={saving} className="rounded-lg bg-primary px-5 py-2 text-sm font-semibold text-white hover:bg-primary-dark disabled:cursor-not-allowed disabled:opacity-50">
            {saving ? "Saving…" : "Save"}
          </button>
          <button type="button" disabled={saving} onClick={() => submit(true)} className="rounded-lg border border-primary px-5 py-2 text-sm font-semibold text-primary hover:bg-primary/10 disabled:opacity-50">
            Save &amp; add another
          </button>
          <button type="button" onClick={onClose} className="rounded-lg px-5 py-2 text-sm font-semibold text-muted hover:bg-bg">Cancel</button>
        </div>
      </form>
    </div>
  );
}
