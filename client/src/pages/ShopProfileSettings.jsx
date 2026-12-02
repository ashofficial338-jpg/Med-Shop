import { useEffect, useRef, useState } from "react";
import { toast } from "react-toastify";
import Layout from "../components/Layout";
import { BrandMark } from "../components/BrandLogo";
import { getErrorMessage } from "../api/client";
import { getShopProfile, saveShopProfile, uploadShopLogo, removeShopLogo } from "../api/shopProfile";
import { useShopProfile } from "../context/ShopProfile";

// Settings > Shop Profile (Admin). One place for the shop's name, short name,
// logo and contact details. Saving updates every bill, Purchase Order /
// Invoice / Return document, print preview, PDF, report and download made
// from then on, and new document numbers use the short name. Documents
// already made keep their numbers.

// Same rule as the server's autoShortName (utils/shopProfile.js).
function autoShortName(name) {
  const words = String(name || "").replace(/[^A-Za-z0-9\s]/g, " ").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "";
  if (/^[A-Z0-9]{2,6}$/.test(words[0]) && /[A-Z]/.test(words[0])) return words[0];
  if (words.length === 1) return words[0].slice(0, 3).toUpperCase();
  return words.slice(0, 4).map((w) => w[0]).join("").toUpperCase();
}

const FIELDS = ["name", "shortName", "addressLine1", "addressLine2", "phone", "email", "gstin", "dlNo"];
const DOCS = [
  ["SI", "Sales Invoice (Bill)"],
  ["PO", "Purchase Order"],
  ["PI", "Purchase Invoice"],
  ["PR", "Purchase Return"],
];

export default function ShopProfileSettings() {
  const { applyProfile } = useShopProfile();
  const [form, setForm] = useState(null);
  const [autoShort, setAutoShort] = useState(false);
  const [saving, setSaving] = useState(false);
  const [logoBusy, setLogoBusy] = useState(false);
  const [error, setError] = useState("");
  const [hasLogo, setHasLogo] = useState(false);
  const fileRef = useRef(null);

  useEffect(() => {
    getShopProfile()
      .then((p) => {
        setForm(Object.fromEntries(FIELDS.map((k) => [k, p[k] || ""])));
        setAutoShort(p.shortName === autoShortName(p.name));
        setHasLogo(p.hasLogo);
      })
      .catch((e) => setError(getErrorMessage(e)));
  }, []);

  const set = (patch) => {
    setError("");
    setForm((f) => {
      const next = { ...f, ...patch };
      if (autoShort && patch.name !== undefined) next.shortName = autoShortName(patch.name);
      return next;
    });
  };

  const short = (form?.shortName || "").toUpperCase();
  const shortOk = /^[A-Z0-9]{1,6}$/.test(short);

  const save = async (e) => {
    e.preventDefault();
    if (!form.name.trim()) return setError("Enter the Shop Name.");
    if (!shortOk) return setError("Short Name can be 1 to 6 letters or numbers, like ABC.");
    setSaving(true);
    try {
      const p = await saveShopProfile({ ...form, shortName: short });
      applyProfile(p);
      setForm(Object.fromEntries(FIELDS.map((k) => [k, p[k] || ""])));
      toast.success("Shop Profile saved. New bills and documents use it from now on.");
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const pickLogo = (file) => {
    if (!file) return;
    if (!/^image\/(png|jpeg)$/.test(file.type)) return toast.error("Choose a PNG or JPG image.");
    if (file.size > 500 * 1024) return toast.error("The logo is larger than 500 KB. Choose a smaller image.");
    const reader = new FileReader();
    reader.onload = async () => {
      setLogoBusy(true);
      try {
        const p = await uploadShopLogo(reader.result);
        applyProfile(p);
        setHasLogo(true);
        toast.success("Logo updated.");
      } catch (err) {
        toast.error(getErrorMessage(err));
      } finally {
        setLogoBusy(false);
        if (fileRef.current) fileRef.current.value = "";
      }
    };
    reader.readAsDataURL(file);
  };

  const dropLogo = async () => {
    setLogoBusy(true);
    try {
      const p = await removeShopLogo();
      applyProfile(p);
      setHasLogo(false);
      toast.success("Logo removed. The built-in logo is used again.");
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setLogoBusy(false);
    }
  };

  const inputCls = "mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text focus:border-primary focus:outline-none";
  const labelCls = "block text-sm font-medium text-text";

  return (
    <Layout>
      <h1 className="font-display text-2xl font-bold tracking-tight text-text sm:text-[28px]">Shop Profile</h1>
      <p className="mt-1 text-sm text-muted">These details appear on every bill, purchase document, print preview, PDF and report. Changes apply to everything made after you save; documents already made keep their numbers.</p>

      {!form && !error && <p className="mt-6 text-sm text-muted">Loading…</p>}
      {!form && error && <p className="mt-6 text-sm text-danger">{error}</p>}
      {form && (
        <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_320px]">
          <form onSubmit={save} className="space-y-4 rounded-2xl bg-surface p-5 shadow-sm">
            <div className="grid gap-4 sm:grid-cols-[1fr_180px]">
              <div>
                <label className={labelCls} htmlFor="sp-name">Shop Name</label>
                <input id="sp-name" maxLength={80} value={form.name} onChange={(e) => set({ name: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label className={labelCls} htmlFor="sp-short">Short Name</label>
                <input
                  id="sp-short"
                  maxLength={6}
                  value={form.shortName}
                  onChange={(e) => {
                    setAutoShort(false);
                    set({ shortName: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "") });
                  }}
                  className={`${inputCls} font-mono uppercase ${shortOk ? "" : "border-danger"}`}
                />
                <label className="mt-1 flex items-center gap-1.5 text-xs text-muted">
                  <input
                    type="checkbox"
                    checked={autoShort}
                    onChange={(e) => {
                      setAutoShort(e.target.checked);
                      if (e.target.checked) setForm((f) => ({ ...f, shortName: autoShortName(f.name) }));
                    }}
                  />
                  Make from the Shop Name
                </label>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className={labelCls} htmlFor="sp-a1">Address line 1</label>
                <input id="sp-a1" maxLength={120} value={form.addressLine1} onChange={(e) => set({ addressLine1: e.target.value })} className={inputCls} placeholder="12 Main Street" />
              </div>
              <div>
                <label className={labelCls} htmlFor="sp-a2">Address line 2</label>
                <input id="sp-a2" maxLength={120} value={form.addressLine2} onChange={(e) => set({ addressLine2: e.target.value })} className={inputCls} placeholder="Chennai 600001" />
              </div>
              <div>
                <label className={labelCls} htmlFor="sp-phone">Phone</label>
                <input id="sp-phone" maxLength={40} inputMode="tel" value={form.phone} onChange={(e) => set({ phone: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label className={labelCls} htmlFor="sp-email">Email</label>
                <input id="sp-email" type="email" maxLength={120} value={form.email} onChange={(e) => set({ email: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label className={labelCls} htmlFor="sp-gst">GST Number</label>
                <input id="sp-gst" maxLength={15} value={form.gstin} onChange={(e) => set({ gstin: e.target.value.toUpperCase() })} className={`${inputCls} font-mono uppercase`} placeholder="33ABCDE1234F1Z5" />
              </div>
              <div>
                <label className={labelCls} htmlFor="sp-dl">Drug Licence No.</label>
                <input id="sp-dl" maxLength={60} value={form.dlNo} onChange={(e) => set({ dlNo: e.target.value })} className={inputCls} />
              </div>
            </div>

            {error && <p className="text-sm text-danger" role="alert">{error}</p>}
            <button type="submit" disabled={saving} className="rounded-lg bg-primary px-6 py-2.5 text-sm font-semibold text-white hover:bg-primary-dark disabled:opacity-50">
              {saving ? "Saving…" : "Save Shop Profile"}
            </button>
          </form>

          <div className="space-y-4">
            <div className="rounded-2xl bg-surface p-5 shadow-sm">
              <p className="text-sm font-semibold text-text">Logo</p>
              <div className="mt-3 flex items-center gap-4">
                <BrandMark size={64} />
                <div className="space-y-2 text-sm">
                  <label className="inline-block cursor-pointer rounded-lg border border-primary px-3 py-1.5 font-semibold text-primary hover:bg-primary/10">
                    {logoBusy ? "Uploading…" : hasLogo ? "Change logo" : "Upload logo"}
                    <input ref={fileRef} type="file" accept="image/png,image/jpeg" className="sr-only" disabled={logoBusy} onChange={(e) => pickLogo(e.target.files[0])} />
                  </label>
                  {hasLogo && (
                    <button type="button" onClick={dropLogo} disabled={logoBusy} className="block text-xs font-semibold text-danger hover:underline">
                      Remove (use the built-in logo)
                    </button>
                  )}
                </div>
              </div>
              <p className="mt-2 text-xs text-muted">PNG or JPG, up to 500 KB. A square image works best.</p>
            </div>

            <div className="rounded-2xl bg-surface p-5 shadow-sm">
              <p className="text-sm font-semibold text-text">New document numbers</p>
              <ul className="mt-2 space-y-1 text-sm">
                {DOCS.map(([type, label]) => (
                  <li key={type} className="flex justify-between gap-3">
                    <span className="text-muted">{label}</span>
                    <span className="font-mono text-text">{shortOk ? `${short}-${type}-0001` : "—"}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-muted">Each kind keeps counting on from its last number; changing the Short Name never re-uses or changes a number already given.</p>
            </div>
          </div>
        </div>
      )}
    </Layout>
  );
}
