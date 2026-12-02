import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ShopProfile from "../models/ShopProfile.js";
import { nextSequence } from "../models/Counter.js";

// The shop's details, kept in memory and read whenever a document is made:
// printed bills, Purchase Order / Invoice / Return documents, report titles
// and download file names, and new document numbers. Saving the Shop Profile
// (routes/shopProfile.js) updates this object, so every document made after
// that uses the new details - no template is edited by hand. Documents
// already made keep the number they were given (it is stored on them).

export const DEFAULT_NAME = "Gugan Medicals";

// Live object. Other modules read its fields at the moment they print.
export const SHOP = {
  name: DEFAULT_NAME,
  shortName: "GM",
  addressLine1: "",
  addressLine2: "",
  phone: "",
  email: "",
  gstin: "",
  dlNo: "",
  logo: null, // Buffer of an uploaded logo, or null for the built-in one
  logoType: "",
  updatedAt: null,
};

const DEFAULT_LOGO_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "assets", "logo.png");
let defaultLogo;

// The logo PDFs draw: the uploaded one, else the built-in file, else null.
export function shopLogo() {
  if (SHOP.logo) return SHOP.logo;
  if (defaultLogo === undefined) defaultLogo = fs.existsSync(DEFAULT_LOGO_FILE) ? fs.readFileSync(DEFAULT_LOGO_FILE) : null;
  return defaultLogo;
}

// "ABC Traders" -> "ABC", "Gugan Medicals" -> "GM", "Sri Balaji Pharma" ->
// "SBP", "Medplus" -> "MED". An all-capitals first word (2-6 letters) is taken
// as it is; otherwise the first letter of each word (up to 4), or the first
// three letters of a single word.
export function autoShortName(name) {
  const words = String(name || "").replace(/[^A-Za-z0-9\s]/g, " ").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "SHOP";
  if (/^[A-Z0-9]{2,6}$/.test(words[0]) && /[A-Z]/.test(words[0])) return words[0];
  if (words.length === 1) return words[0].slice(0, 3).toUpperCase();
  return words.slice(0, 4).map((w) => w[0]).join("").toUpperCase();
}

export const SHORT_NAME_RE = /^[A-Z0-9]{1,6}$/;

// GM-SI-0001: the shop's short name, the document type, a running number.
// Types: SI sales invoice (bill), PO purchase order, PI purchase invoice,
// PR purchase return (SO sales order and SR sales return are reserved).
export const docNumber = (type, seq) => `${SHOP.shortName}-${type}-${String(seq).padStart(4, "0")}`;

// The next number of a type. Each type has its own counter that only goes
// up, so numbers never repeat - also after the short name changes. `isTaken`
// (optional) skips a number already used, in case the counter was ever set
// back (a database restored or copied without its counters).
export async function nextDocNumber(type, counter, isTaken) {
  for (;;) {
    const number = docNumber(type, await nextSequence(counter));
    if (!isTaken || !(await isTaken(number))) return number;
  }
}

// Report titles and download names are written with the default shop name;
// these put the current one in its place.
const fileSafe = (s) => String(s).replace(/[^A-Za-z0-9]+/g, "") || "Shop";
export const brandTitle = (text) => String(text ?? "").split(DEFAULT_NAME).join(SHOP.name);
export const brandFileName = (name) => String(name ?? "").replace(/^GuganMedicals/, fileSafe(SHOP.name));

export function applyShopProfile(doc) {
  if (!doc) return;
  for (const k of ["name", "shortName", "addressLine1", "addressLine2", "phone", "email", "gstin", "dlNo"]) if (doc[k] !== undefined) SHOP[k] = doc[k] ?? "";
  SHOP.logo = doc.logo?.length ? Buffer.from(doc.logo.buffer ? doc.logo.buffer : doc.logo) : null;
  SHOP.logoType = SHOP.logo ? doc.logoType || "image/png" : "";
  SHOP.updatedAt = doc.updatedAt || null;
}

// At start-up. Without a saved profile the defaults above are used.
export async function loadShopProfile() {
  applyShopProfile(await ShopProfile.findById("shop").lean());
}

// What the app and the public site may read (everything printed on a bill).
export const publicProfile = () => ({
  name: SHOP.name,
  shortName: SHOP.shortName,
  addressLine1: SHOP.addressLine1,
  addressLine2: SHOP.addressLine2,
  phone: SHOP.phone,
  email: SHOP.email,
  gstin: SHOP.gstin,
  dlNo: SHOP.dlNo,
  hasLogo: Boolean(SHOP.logo),
  logoVersion: SHOP.updatedAt ? new Date(SHOP.updatedAt).getTime() : 0,
  numberExamples: Object.fromEntries(["SI", "PO", "PI", "PR"].map((t) => [t, docNumber(t, 1)])),
});
