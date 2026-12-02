import Product from "../models/Product.js";
import Batch from "../models/Batch.js";
import StockLedger from "../models/StockLedger.js";
import StockEntry from "../models/StockEntry.js";
import { nextSequence } from "../models/Counter.js";
import { normalizeName } from "./productAutoCreate.js";
import { computeLooseRate, generateProductCode, resolveCategory } from "./productHelpers.js";
import { text, num, parseDate, todayIso, headerKey } from "./excelImport.js";

// Stock Entry: the rules shared by the manual form and the Excel upload.
//
// Each row is matched to a product, never duplicating one:
//   - Product Code given and known  -> that product (its name must agree)
//   - Product Code given, not known -> a new product with that code, unless
//                                      the name is already a product
//   - no Product Code               -> the product with that name, or a new
//                                      product with a code made up for it
// Names are compared ignoring case, spaces and punctuation ("Dolo 650" =
// "DOLO-650"). A matched product's stock goes up by the quantity; a new
// product is added to the Product List with it as opening stock.

export const PACK_UNITS = ["Strip", "Bottle", "Box", "Tube", "Vial", "Jar", "Piece"];
const UNIT_ALIASES = { tab: "Strip", tablet: "Strip", btl: "Bottle", pc: "Piece", pcs: "Piece", no: "Piece", nos: "Piece", unit: "Piece", pack: "Box", pkt: "Box", packet: "Box" };
export const MAX_ROWS = 5000;
const MAX_QTY = 1_000_000;
const MAX_PRICE = 10_000_000;
const CODE_RE = /^[A-Z0-9][A-Z0-9\-_/.]{0,29}$/;

// The Excel file's headers -> fields. Other common spellings work too.
export const STOCK_ALIASES = {
  name: ["productname", "product", "name", "item", "itemname", "medicine", "medicinename", "description"],
  code: ["productcode", "code", "itemcode", "sku", "skucode", "medicinecode"],
  category: ["category", "productcategory", "categoryname", "group"],
  qty: ["quantity", "qty", "stock", "stockqty", "openingstock", "qtypacks", "quantitypacks"],
  unit: ["unit", "uom", "packunit", "pack", "units"],
  purchasePrice: ["purchaseprice", "costprice", "cost", "purchaserate", "ptr", "buyingprice"],
  sellingPrice: ["sellingprice", "saleprice", "mrp", "sellingrate", "salerate", "price"],
  date: ["entrydate", "date", "stockdate", "dateofentry"],
};
export const FIELD_LABEL = {
  name: "Product Name",
  code: "Product Code",
  category: "Category",
  qty: "Quantity",
  unit: "Unit",
  purchasePrice: "Purchase Price",
  sellingPrice: "Selling Price",
  date: "Entry Date",
};

const round2 = (n) => Number(Number(n || 0).toFixed(2));
const dmy = (iso) => iso.split("-").reverse().join("-");
const plural = (n, unit) => `${n} ${unit}${n === 1 ? "" : "s"}`;

// "strips", "BOXES", "pcs" -> a pack unit; anything else -> null.
export function readUnit(v) {
  const k = headerKey(v);
  for (const form of [k, k.replace(/s$/, ""), k.replace(/es$/, "")]) {
    const unit = PACK_UNITS.find((u) => u.toLowerCase() === form) || UNIT_ALIASES[form];
    if (unit) return unit;
  }
  return null;
}

// A problem with one entry that is shown to the user as it is.
export class StockEntryProblem extends Error {}

// A price cell: undefined when blank, a number, or NaN when it isn't one.
function readPrice(v, label, errors) {
  const n = num(v);
  if (n === undefined) return undefined;
  if (!Number.isFinite(n) || n < 0) errors.push(`${label} "${v}" must be an amount of 0 or more, like 25.50.`);
  else if (n > MAX_PRICE) errors.push(`${label} ${v} is too large.`);
  else return round2(n);
  return undefined;
}

const stockOf = (p) => (p.soldAs === "pack-and-loose" && p.unitsPerPack ? Math.floor(p.qty / p.unitsPerPack) : p.qty);

// Checks rows [{ row, f: { name, code, category, qty, unit, purchasePrice,
// sellingPrice, date } }] against the Product List. Nothing is saved.
// Returns one result per row:
//   { row, status: "ready" | "error", action: "create" | "update" | null,
//     productId, data: {...clean values}, current, errors: [], warnings: [] }
export async function checkStockRows(rows) {
  const today = todayIso();
  const products = await Product.find({}, "name productCode packUnit packRate soldAs unitsPerPack qty isActive category").populate("category", "name").lean();
  const byCode = new Map(products.map((p) => [String(p.productCode).toUpperCase(), p]));
  const byName = new Map();
  for (const p of products) if (p.isActive && !byName.has(normalizeName(p.name))) byName.set(normalizeName(p.name), p);

  const results = rows.map(({ row, f }) => {
    const errors = [];
    const warnings = [];
    const name = text(f.name);
    const nameKey = normalizeName(name);
    const code = text(f.code).toUpperCase();
    const category = text(f.category);

    const codeOk = CODE_RE.test(code);
    // A known Product Code alone is enough to find the product.
    if (!nameKey && !(codeOk && byCode.has(code))) {
      errors.push(f.name === undefined || !name ? "Product Name is missing." : `Product Name "${f.name}" has no letters or numbers.`);
    } else if (name.length > 150) errors.push("Product Name is longer than 150 characters.");
    if (code && !codeOk) errors.push(`Product Code "${f.code}" can only use letters, numbers and - _ / . (no spaces, up to 30).`);
    if (category.length > 60) errors.push("Category is longer than 60 characters.");

    const qty = num(f.qty);
    if (qty === undefined) errors.push("Quantity is missing.");
    else if (!Number.isInteger(qty) || qty <= 0) errors.push(`Quantity "${f.qty}" must be a whole number above 0.`);
    else if (qty > MAX_QTY) errors.push(`Quantity ${f.qty} is too large.`);

    let unit;
    if (f.unit !== undefined) {
      unit = readUnit(f.unit);
      if (!unit) errors.push(`Unit "${f.unit}" must be one of ${PACK_UNITS.join(", ")}.`);
    }

    let purchasePrice = readPrice(f.purchasePrice, "Purchase Price", errors);
    let sellingPrice = readPrice(f.sellingPrice, "Selling Price", errors);

    let date = today;
    if (f.date !== undefined) {
      const d = parseDate(f.date);
      if (!d) errors.push(`Entry Date "${f.date}" isn't a date. Use DD-MM-YYYY.`);
      else if (d > today) errors.push(`Entry Date ${dmy(d)} is in the future.`);
      else date = d;
    }

    // Which product it is.
    let product = null;
    if (code && codeOk) {
      product = byCode.get(code) || null;
      if (product && nameKey && normalizeName(product.name) !== nameKey) {
        errors.push(`Product Code ${code} belongs to "${product.name}", not "${name}". Correct the name or the code.`);
      } else if (!product && nameKey && byName.has(nameKey)) {
        const other = byName.get(nameKey);
        errors.push(`"${other.name}" already exists with code ${other.productCode}. Use that code, or leave Product Code blank.`);
      }
    } else if (!code && nameKey) {
      product = byName.get(nameKey) || null;
    }

    if (product) {
      if (unit && unit !== product.packUnit) errors.push(`${product.name} is stocked in ${product.packUnit}s, but the Unit says ${unit}.`);
      if (category && normalizeName(category) !== normalizeName(product.category?.name)) warnings.push(`Category kept as "${product.category?.name || "Uncategorized"}" (already set on this product).`);
      if (!product.isActive) warnings.push("This product had been deleted; it will be brought back.");
    } else {
      if (purchasePrice === undefined && !errors.some((e) => e.startsWith("Purchase Price"))) errors.push("Purchase Price is missing (needed for a new product).");
      if (sellingPrice === undefined && !errors.some((e) => e.startsWith("Selling Price"))) errors.push("Selling Price is missing (needed for a new product).");
    }
    if (purchasePrice !== undefined && sellingPrice !== undefined && sellingPrice < purchasePrice) warnings.push(`Selling Price ₹${sellingPrice} is below the Purchase Price ₹${purchasePrice}.`);

    return {
      row,
      errors,
      warnings,
      product,
      data: {
        name: product ? product.name : name,
        code: product ? product.productCode : code,
        category: product ? product.category?.name || "Uncategorized" : category || "Uncategorized",
        qty,
        unit: product ? product.packUnit : unit || "Strip",
        purchasePrice,
        sellingPrice,
        date,
      },
    };
  });

  // The same product twice in one file would add its stock twice by mistake.
  // Rows clash on the same product, the same Product Code or the same name.
  const seen = new Map();
  for (const r of results) {
    const keys = r.product ? [`id:${r.product._id}`] : [];
    if (r.data.code) keys.push(`code:${r.data.code}`);
    if (normalizeName(r.data.name)) keys.push(`name:${normalizeName(r.data.name)}`);
    for (const k of keys) {
      if (!seen.has(k)) seen.set(k, []);
      seen.get(k).push(r);
    }
  }
  for (const [key, group] of seen) {
    if (group.length < 2) continue;
    const rowsList = group.map((r) => r.row).join(", ");
    const what = key.startsWith("code:") ? `Product Code ${key.slice(5)}` : `"${group[0].data.name}"`;
    const msg = `${what} appears more than once in the file (rows ${rowsList}). Keep one row per product with the quantities added together.`;
    for (const r of group) if (!r.errors.some((e) => e.includes(`(rows ${rowsList})`))) r.errors.push(msg);
  }

  // Purchase Price left blank on an existing product: its latest cost.
  const needCost = results.filter((r) => r.product && r.data.purchasePrice === undefined && !r.errors.length).map((r) => r.product._id);
  const lastCost = new Map();
  if (needCost.length) {
    const latest = await Batch.aggregate([
      { $match: { product: { $in: needCost } } },
      { $sort: { receivedAt: -1 } },
      { $group: { _id: "$product", costPrice: { $first: "$costPrice" } } },
    ]);
    for (const b of latest) lastCost.set(String(b._id), round2(b.costPrice));
  }

  return results.map((r) => {
    const p = r.product;
    const data = { ...r.data };
    if (p && data.purchasePrice === undefined) {
      data.purchasePrice = lastCost.get(String(p._id)) ?? 0;
      if (!r.errors.length) r.warnings.push(`Purchase Price blank: using its latest cost ₹${data.purchasePrice}.`);
    }
    if (p && data.sellingPrice === undefined) data.sellingPrice = round2(p.packRate);
    const ok = r.errors.length === 0;
    return {
      row: r.row,
      status: ok ? "ready" : "error",
      action: ok ? (p ? "update" : "create") : null,
      productId: p ? String(p._id) : null,
      current: p ? { qty: stockOf(p), display: plural(stockOf(p), p.packUnit) } : null,
      data,
      errors: r.errors,
      warnings: r.warnings,
    };
  });
}

// Saves one checked row (status "ready"). Call inside a transaction.
// Returns the StockEntry.
export async function applyStockEntry(checked, { source, importId = null, row, clientRef, userId }) {
  const d = checked.data;
  const entryNo = `SE-${String(await nextSequence("stockEntryNo")).padStart(6, "0")}`;
  let product;

  if (checked.action === "update") {
    product = await Product.findById(checked.productId);
    if (!product) throw new StockEntryProblem("The product was deleted meanwhile. Upload this row again.");
    if (d.sellingPrice !== undefined && d.sellingPrice !== product.packRate) {
      product.packRate = d.sellingPrice;
      if (product.soldAs === "pack-and-loose") product.looseRate = computeLooseRate(product) ?? product.looseRate;
    }
    product.isActive = true;
  } else {
    // A brand-new product - unless one with this name or code was added
    // since the check (by another row's save, or someone else).
    const sameName = { isActive: true, name: new RegExp(`^${d.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") };
    const clash = await Product.findOne(d.code ? { $or: [{ productCode: d.code }, sameName] } : sameName, "name productCode").lean();
    if (clash) throw new StockEntryProblem(`"${clash.name}" (${clash.productCode}) was added meanwhile. Upload this row again to add stock to it.`);
    const category = await resolveCategory(d.category || "Uncategorized");
    let productCode = d.code;
    for (let i = 0; !productCode && i < 5; i++) {
      const c = await generateProductCode(d.name);
      if (!(await Product.exists({ productCode: c }))) productCode = c;
    }
    if (!productCode) throw new StockEntryProblem("Couldn't make a Product Code. Enter one in the Product Code column.");
    product = new Product({
      name: d.name,
      productCode,
      category: category._id,
      soldAs: "pack-only",
      packUnit: d.unit,
      packRate: d.sellingPrice,
      gstPercent: 0,
      qty: 0,
    });
    d.code = productCode;
    d.category = category.name;
  }

  // Stock on hand is kept in loose units for products sold loose.
  const internalQty = product.soldAs === "pack-and-loose" && product.unitsPerPack ? d.qty * product.unitsPerPack : d.qty;
  const entryDate = new Date(d.date); // UTC midnight: the same calendar day in India
  const batch = await Batch.create({
    product: product._id,
    batchNo: entryNo,
    expiryDate: null,
    costPrice: d.purchasePrice,
    qtyReceived: internalQty,
    qtyRemaining: internalQty,
    receivedAt: entryDate,
    rack: product.rack || "",
  });
  product.qty += internalQty;
  await product.save();

  await StockLedger.create({
    product: product._id,
    batch: batch._id,
    type: "stock-entry",
    qtyChange: internalQty,
    rack: batch.rack || "",
    reason: source === "excel" ? "Stock entry (Excel upload)" : "Stock entry",
    remarks: entryNo,
    entryDate,
    refId: null,
    performedBy: userId,
  });

  const [entry] = await StockEntry.create([
    {
      entryNo,
      product: product._id,
      batch: batch._id,
      productName: product.name,
      productCode: product.productCode,
      category: d.category,
      qty: d.qty,
      unit: product.packUnit,
      purchasePrice: d.purchasePrice,
      sellingPrice: d.sellingPrice ?? product.packRate,
      entryDate,
      action: checked.action === "update" ? "updated" : "created",
      source,
      import: importId,
      row,
      clientRef: clientRef || undefined,
      performedBy: userId,
    },
  ]);
  return entry;
}
