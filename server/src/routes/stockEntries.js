import { Router } from "express";
import mongoose from "mongoose";
import Product from "../models/Product.js";
import StockEntry from "../models/StockEntry.js";
import StockImport from "../models/StockImport.js";
import { nextSequence } from "../models/Counter.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { transactional, runInTransaction, cleanClientRef, isDuplicateOf } from "../utils/transaction.js";
import { mapHeaders, rowFields, streamTemplate, text } from "../utils/excelImport.js";
import { checkStockRows, applyStockEntry, StockEntryProblem, STOCK_ALIASES, FIELD_LABEL, PACK_UNITS, MAX_ROWS } from "../utils/stockEntry.js";
import { streamExcelReport, streamPdfReport, shopDay, formatDateTime, periodLabel } from "../utils/reportExport.js";
import { dayRange } from "../utils/queryFilters.js";

// Stock Entry (Stock Management > Stock Entry), Admin only.
//
//   POST /api/stock-entries                 one entry from the form
//   GET  /api/stock-entries                 the Stock Entry report (filters below)
//   GET  /api/stock-entries/export          ...as Excel or PDF
//   GET  /api/stock-entries/template        the Excel template
//   POST /api/stock-entries/import/check    check an uploaded file - saves nothing
//   POST /api/stock-entries/import          save the file's valid rows
//   GET  /api/stock-entries/imports         upload history
//   GET  /api/stock-entries/imports/:id     one upload, with its failed rows
//
// The browser reads the Excel file and sends its rows as
// { row, cells: { "<header>": value } } (client/src/utils/readExcel.js).
// Matching, validation and the stock update are in utils/stockEntry.js.

const router = Router();
router.use(requireAuth, requireRole("admin"));

const round2 = (n) => Number(Number(n || 0).toFixed(2));
const seq = (prefix, n) => `${prefix}-${String(n).padStart(6, "0")}`;
const escapeRegex = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ---------- manual entry ----------

router.post("/", transactional(async (req, res) => {
  const b = req.body || {};
  const clientRef = cleanClientRef(b.clientRef);
  if (clientRef) {
    const prev = await StockEntry.findOne({ clientRef }).lean();
    if (prev) return res.json({ entry: prev, alreadySaved: true, warnings: [] });
  }
  const given = { name: b.productName, code: b.productCode, category: b.category, qty: b.qty, unit: b.unit, purchasePrice: b.purchasePrice, sellingPrice: b.sellingPrice, date: b.entryDate };
  const f = Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== ""));
  const [checked] = await checkStockRows([{ row: 1, f }]);
  if (checked.status !== "ready") return res.status(400).json({ message: checked.errors.join(" "), errors: checked.errors });
  try {
    const entry = await applyStockEntry(checked, { source: "manual", clientRef, userId: req.user._id });
    res.status(201).json({ entry, action: checked.action, warnings: checked.warnings });
  } catch (e) {
    if (e instanceof StockEntryProblem) return res.status(400).json({ message: e.message, errors: [e.message] });
    if (isDuplicateOf(e, "productCode")) return res.status(400).json({ message: `Product Code ${checked.data.code} is already used by another product.` });
    throw e;
  }
}));

// ---------- template ----------

router.get("/template", async (req, res) => {
  const products = await Product.find({ isActive: true }, "name productCode packUnit packRate qty soldAs unitsPerPack category").populate("category", "name").sort({ name: 1 }).limit(20000).lean();
  await streamTemplate(res, "GuganMedicals_Stock_Entry_Template.xlsx", {
    sheetName: "Stock Entry",
    columns: [
      { header: "Product Name", key: "name", width: 30, required: true, note: "Required. An existing product is recognised by its name (case and spacing don't matter); a new name is added to the Product List." },
      { header: "Product Code", key: "code", width: 15, note: "Optional. An existing code adds stock to that product. A new code is given to the new product. Blank = found by name, or made up for a new product. See the Product List sheet." },
      { header: "Category", key: "category", width: 18, note: "For a new product. A new category is added automatically. Blank = Uncategorized." },
      { header: "Quantity", key: "qty", width: 11, required: true, note: "Required. Whole number of units (packs) to add to stock." },
      { header: "Unit", key: "unit", width: 11, options: PACK_UNITS, note: "Strip, Bottle, Box, Tube, Vial, Jar or Piece. Blank = Strip for a new product, the product's own unit otherwise." },
      { header: "Purchase Price", key: "purchasePrice", width: 15, note: "Cost per unit. Required for a new product; blank for an existing one = its latest cost." },
      { header: "Selling Price", key: "sellingPrice", width: 14, note: "Price per unit. Required for a new product; for an existing one it becomes the new price (blank = unchanged)." },
      { header: "Entry Date", key: "date", width: 13, date: true, note: "DD-MM-YYYY. Blank = today. Can't be in the future." },
    ],
    samples: [
      { name: "Dolo 650", code: "", category: "Tablets", qty: 20, unit: "Strip", purchasePrice: 22.5, sellingPrice: 32, date: "01-12-2026" },
      { name: "Benadryl Cough Syrup 100ml", code: "", category: "Syrups", qty: 12, unit: "Bottle", purchasePrice: 88, sellingPrice: 115, date: "01-12-2026" },
    ],
    extraSheets: [
      {
        name: "Product List",
        columns: [
          { header: "Product Code", key: "productCode", width: 15 },
          { header: "Product Name", key: "name", width: 34 },
          { header: "Category", key: "category", width: 18 },
          { header: "Unit", key: "packUnit", width: 10 },
          { header: "Current Stock", key: "stock", width: 14 },
          { header: "Selling Price", key: "packRate", width: 13 },
        ],
        rows: products.map((p) => ({
          productCode: p.productCode,
          name: p.name,
          category: p.category?.name || "Uncategorized",
          packUnit: p.packUnit,
          stock: p.soldAs === "pack-and-loose" && p.unitsPerPack ? Math.floor(p.qty / p.unitsPerPack) : p.qty,
          packRate: p.packRate,
        })),
      },
    ],
    instructions: [
      "How to add stock from Excel",
      "1. Fill the Stock Entry sheet: one row per product. Product Name and Quantity are required; a new product also needs its Purchase Price and Selling Price.",
      "2. Products already in the shop are recognised by Product Code or name, and the Quantity is added to their stock - no duplicate product is created. The Product List sheet shows every product and its code.",
      "3. Put each product on one row only. The same Product Code or name on two rows is reported as a duplicate.",
      "4. Save the file, then in Stock Management > Stock Entry choose Upload Excel. The file is checked first: you see every problem with its row number before anything is saved.",
      "5. Press Import. Rows without problems are saved; rows with problems are listed so you can fix and upload just those again.",
      "Quantity is in whole units of the product (strips, bottles...). Dates are DD-MM-YYYY. Prices are per unit, without the ₹ sign.",
      "The Example and Product List sheets are for reference only. They are never uploaded.",
    ],
  });
});

// ---------- Excel upload ----------

// Body { rows: [{ row, cells }] } -> { rows: [{ row, f }], columns } or { error }.
function readFileRows(body) {
  const rows = Array.isArray(body?.rows) ? body.rows : null;
  if (!rows) return { error: "Choose an Excel file to upload." };
  if (!rows.length) return { error: "The file has no rows. Fill the template below its header row." };
  if (rows.length > MAX_ROWS) return { error: `The file has ${rows.length} rows; upload at most ${MAX_ROWS} at a time.` };
  const headers = [...new Set(rows.flatMap((r) => Object.keys(r?.cells || {})))];
  const { fieldByHeader, mapped, unknown } = mapHeaders(headers, STOCK_ALIASES);
  const have = new Set(mapped.map((m) => m.field));
  if (!have.has("qty")) return { error: "The file has no Quantity column. Please use the Stock Entry template." };
  if (!have.has("name") && !have.has("code")) return { error: "The file has no Product Name or Product Code column. Please use the Stock Entry template." };
  const out = rows.map((r) => ({ row: Number(r?.row) || 0, f: rowFields(r?.cells, fieldByHeader) })).filter((r) => Object.keys(r.f).length > 0);
  if (!out.length) return { error: "The file has no rows. Fill the template below its header row." };
  return {
    rows: out,
    columns: { used: mapped.map((m) => ({ header: m.header, field: FIELD_LABEL[m.field] })), ignored: unknown },
  };
}

const cleanHash = (v) => (/^[a-f0-9]{64}$/.test(String(v || "")) ? String(v) : "");

function countsOf(checked) {
  const ready = checked.filter((c) => c.status === "ready");
  return {
    total: checked.length,
    ready: ready.length,
    errors: checked.length - ready.length,
    create: ready.filter((c) => c.action === "create").length,
    update: ready.filter((c) => c.action === "update").length,
    qty: ready.reduce((s, c) => s + c.data.qty, 0),
    purchaseValue: round2(ready.reduce((s, c) => s + c.data.qty * c.data.purchasePrice, 0)),
  };
}

const importInfo = (imp) => ({
  id: String(imp._id),
  importNo: imp.importNo,
  fileName: imp.fileName,
  at: formatDateTime(imp.createdAt),
  user: imp.performedBy?.username || "",
  status: imp.status,
  totalRows: imp.totalRows,
  imported: imp.imported,
  failed: imp.failed,
  created: imp.created,
  updated: imp.updated,
  totalQty: imp.totalQty,
  purchaseValue: imp.purchaseValue,
});

router.post("/import/check", async (req, res) => {
  const read = readFileRows(req.body);
  if (read.error) return res.status(400).json({ message: read.error });
  const checked = await checkStockRows(read.rows);
  const hash = cleanHash(req.body.fileHash);
  const previous = hash ? await StockImport.findOne({ fileHash: hash, status: "done", imported: { $gt: 0 } }).sort({ createdAt: -1 }).populate("performedBy", "username").lean() : null;
  res.json({ columns: read.columns, counts: countsOf(checked), rows: checked, previousImport: previous ? importInfo(previous) : null });
});

router.post("/import", async (req, res) => {
  const clientRef = cleanClientRef(req.body?.clientRef);
  if (!clientRef) return res.status(400).json({ message: "Upload the file again." });
  const read = readFileRows(req.body);
  if (read.error) return res.status(400).json({ message: read.error });

  // The same request sent again carries on with the first one.
  let imp = await StockImport.findOne({ clientRef });
  if (!imp) {
    try {
      imp = await StockImport.create({
        importNo: seq("SI", await nextSequence("stockImportNo")),
        fileName: text(req.body.fileName).slice(0, 200),
        fileHash: cleanHash(req.body.fileHash),
        clientRef,
        totalRows: read.rows.length,
        performedBy: req.user._id,
      });
    } catch (e) {
      if (!isDuplicateOf(e, "clientRef")) throw e;
      imp = await StockImport.findOne({ clientRef });
    }
  }
  if (imp.status === "done") return res.json({ ...importInfo(await imp.populate("performedBy", "username")), failures: imp.failures, alreadySaved: true });

  const done = new Set((await StockEntry.find({ import: imp._id }, "row").lean()).map((e) => e.row));
  const checked = await checkStockRows(read.rows);
  const failures = [];
  const label = (c) => c.data.name || c.data.code || "";
  for (const c of checked) {
    if (done.has(c.row)) continue;
    if (c.status !== "ready") {
      failures.push({ row: c.row, product: label(c), errors: c.errors });
      continue;
    }
    try {
      await runInTransaction(() => applyStockEntry(c, { source: "excel", importId: imp._id, row: c.row, userId: req.user._id }));
    } catch (e) {
      if (isDuplicateOf(e, "import")) continue; // saved by a repeat of this request
      const message =
        e instanceof StockEntryProblem ? e.message
        : isDuplicateOf(e, "productCode") ? `Product Code ${c.data.code} is already used by another product.`
        : "Could not be saved. Upload this row again.";
      if (!(e instanceof StockEntryProblem)) console.error(`Stock import ${imp.importNo} row ${c.row}:`, e);
      failures.push({ row: c.row, product: label(c), errors: [message] });
    }
  }

  const entries = await StockEntry.find({ import: imp._id }, "action qty purchasePrice").lean();
  failures.sort((a, b) => a.row - b.row);
  Object.assign(imp, {
    status: "done",
    totalRows: read.rows.length,
    imported: entries.length,
    failed: failures.length,
    created: entries.filter((e) => e.action === "created").length,
    updated: entries.filter((e) => e.action === "updated").length,
    totalQty: entries.reduce((s, e) => s + e.qty, 0),
    purchaseValue: round2(entries.reduce((s, e) => s + e.qty * e.purchasePrice, 0)),
    failures: failures.slice(0, 1000),
  });
  await imp.save();
  await imp.populate("performedBy", "username");
  res.json({ ...importInfo(imp), failures: imp.failures });
});

router.get("/imports", async (req, res) => {
  const list = await StockImport.find({}, "-failures").sort({ createdAt: -1 }).limit(30).populate("performedBy", "username").lean();
  res.json(list.map(importInfo));
});

router.get("/imports/:id", async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: "No records found." });
  const imp = await StockImport.findById(req.params.id).populate("performedBy", "username").lean();
  if (!imp) return res.status(404).json({ message: "No records found." });
  res.json({ ...importInfo(imp), failures: imp.failures || [] });
});

// ---------- Stock Entry report ----------
// Every entry (manual and Excel) with filters, and the same entries totalled
// per product (with today's stock) and per category.

function reportFilter(q) {
  const filter = {};
  const range = dayRange(q.from, q.to);
  if (range) filter.entryDate = range;
  if (["manual", "excel"].includes(q.source)) filter.source = q.source;
  if (["created", "updated"].includes(q.action)) filter.action = q.action;
  if (q.category) filter.category = new RegExp(`^${escapeRegex(String(q.category).trim())}$`, "i");
  if (q.import && mongoose.isValidObjectId(q.import)) filter.import = q.import;
  const search = String(q.q || "").trim();
  if (search) {
    const re = new RegExp(escapeRegex(search), "i");
    filter.$or = [{ productName: re }, { productCode: re }, { entryNo: re }];
  }
  return filter;
}

const stockText = (p) => {
  if (!p) return "Product deleted";
  const packs = p.soldAs === "pack-and-loose" && p.unitsPerPack ? Math.floor(p.qty / p.unitsPerPack) : p.qty;
  return `${packs} ${p.packUnit}${packs === 1 ? "" : "s"}`;
};

async function buildReport(q) {
  const entries = await StockEntry.find(reportFilter(q)).sort({ entryDate: -1, createdAt: -1 }).populate("performedBy", "username").populate("import", "importNo").lean();
  const rows = entries.map((e) => ({
    id: String(e._id),
    entryNo: e.entryNo,
    date: shopDay(e.entryDate),
    productId: String(e.product),
    productName: e.productName,
    productCode: e.productCode,
    category: e.category || "Uncategorized",
    qty: e.qty,
    unit: e.unit,
    purchasePrice: e.purchasePrice,
    sellingPrice: e.sellingPrice,
    purchaseValue: round2(e.qty * e.purchasePrice),
    sellingValue: round2(e.qty * e.sellingPrice),
    action: e.action,
    actionLabel: e.action === "created" ? "New product" : "Stock added",
    source: e.source,
    sourceLabel: e.source === "excel" ? `Excel${e.import?.importNo ? ` (${e.import.importNo})` : ""}` : "Manual",
    user: e.performedBy?.username || "",
    recordedAt: formatDateTime(e.createdAt),
  }));

  const products = await Product.find({ _id: { $in: [...new Set(rows.map((r) => r.productId))] } }, "name productCode qty packUnit soldAs unitsPerPack packRate isActive").lean();
  const productById = new Map(products.map((p) => [String(p._id), p]));
  const byProductMap = new Map();
  for (const r of rows) {
    let g = byProductMap.get(r.productId);
    if (!g) {
      const p = productById.get(r.productId);
      g = { productId: r.productId, productCode: p?.productCode || r.productCode, productName: p?.name || r.productName, category: r.category, unit: r.unit, entries: 0, qty: 0, purchaseValue: 0, lastEntry: r.date, currentStock: stockText(p?.isActive ? p : null), sellingPrice: p ? p.packRate : r.sellingPrice };
      byProductMap.set(r.productId, g);
    }
    g.entries += 1;
    g.qty += r.qty;
    g.purchaseValue = round2(g.purchaseValue + r.purchaseValue);
  }
  const byProduct = [...byProductMap.values()].sort((a, b) => a.productName.localeCompare(b.productName));

  const byCategoryMap = new Map();
  for (const r of rows) {
    const g = byCategoryMap.get(r.category) || { category: r.category, entries: 0, products: new Set(), qty: 0, purchaseValue: 0, sellingValue: 0 };
    g.entries += 1;
    g.products.add(r.productId);
    g.qty += r.qty;
    g.purchaseValue = round2(g.purchaseValue + r.purchaseValue);
    g.sellingValue = round2(g.sellingValue + r.sellingValue);
    byCategoryMap.set(r.category, g);
  }
  const byCategory = [...byCategoryMap.values()].map((g) => ({ ...g, products: g.products.size })).sort((a, b) => a.category.localeCompare(b.category));

  return {
    rows,
    byProduct,
    byCategory,
    categories: [...new Set((await StockEntry.distinct("category")).filter(Boolean))].sort(),
    totals: {
      entries: rows.length,
      products: byProduct.length,
      qty: rows.reduce((s, r) => s + r.qty, 0),
      purchaseValue: round2(rows.reduce((s, r) => s + r.purchaseValue, 0)),
      sellingValue: round2(rows.reduce((s, r) => s + r.sellingValue, 0)),
      created: rows.filter((r) => r.action === "created").length,
      updated: rows.filter((r) => r.action === "updated").length,
      manual: rows.filter((r) => r.source === "manual").length,
      excel: rows.filter((r) => r.source === "excel").length,
    },
  };
}

router.get("/", async (req, res) => {
  res.json(await buildReport(req.query));
});

router.get("/export", async (req, res) => {
  const r = await buildReport(req.query);
  const t = r.totals;
  const subtitle = [
    periodLabel(req.query.from, req.query.to),
    req.query.source === "manual" ? "Manual entries" : req.query.source === "excel" ? "Excel uploads" : "",
    req.query.category ? `Category: ${req.query.category}` : "",
    req.query.q ? `Search: ${req.query.q}` : "",
  ].filter(Boolean).join(" · ");
  const summaryLines = [
    `Entries: ${t.entries} (manual ${t.manual}, Excel ${t.excel}) · Products: ${t.products} (new ${t.created}, stock added ${t.updated})`,
    `Quantity added: ${t.qty} · Purchase value: Rs. ${t.purchaseValue.toFixed(2)} · Selling value: Rs. ${t.sellingValue.toFixed(2)}`,
  ];

  if (req.query.format === "pdf") {
    return streamPdfReport(res, "GuganMedicals_Stock_Entry_Report.pdf", {
      title: "Gugan Medicals - Stock Entry Report",
      subtitle,
      summaryLines,
      columns: [
        { header: "Date", key: "date", flex: 0.9 },
        { header: "Entry", key: "entryNo", flex: 0.9 },
        { header: "Product", key: "productName", flex: 2 },
        { header: "Code", key: "productCode", flex: 0.9 },
        { header: "Category", key: "category" },
        { header: "Qty", key: "qtyText", align: "right", flex: 0.8 },
        { header: "Purchase", key: "purchaseText", align: "right", flex: 0.9 },
        { header: "Selling", key: "sellingText", align: "right", flex: 0.9 },
        { header: "Value", key: "valueText", align: "right", flex: 1 },
        { header: "Source", key: "sourceLabel" },
      ],
      rows: r.rows.map((x) => ({
        ...x,
        qtyText: `${x.qty} ${x.unit}`,
        purchaseText: x.purchasePrice.toFixed(2),
        sellingText: x.sellingPrice.toFixed(2),
        valueText: x.purchaseValue.toFixed(2),
      })),
    });
  }

  return streamExcelReport(res, "GuganMedicals_Stock_Entry_Report.xlsx", [
    {
      name: "Stock Entries",
      columns: [
        { header: "Entry Date", key: "date", width: 12 },
        { header: "Entry No", key: "entryNo", width: 12 },
        { header: "Product Name", key: "productName", width: 30 },
        { header: "Product Code", key: "productCode", width: 14 },
        { header: "Category", key: "category", width: 18 },
        { header: "Quantity", key: "qty", width: 10 },
        { header: "Unit", key: "unit", width: 9 },
        { header: "Purchase Price", key: "purchasePrice", width: 14 },
        { header: "Selling Price", key: "sellingPrice", width: 13 },
        { header: "Purchase Value", key: "purchaseValue", width: 15 },
        { header: "Selling Value", key: "sellingValue", width: 14 },
        { header: "Result", key: "actionLabel", width: 13 },
        { header: "Source", key: "sourceLabel", width: 18 },
        { header: "Entered By", key: "user", width: 14 },
        { header: "Recorded At", key: "recordedAt", width: 17 },
      ],
      rows: r.rows,
    },
    {
      name: "By Product",
      columns: [
        { header: "Product Code", key: "productCode", width: 14 },
        { header: "Product Name", key: "productName", width: 30 },
        { header: "Category", key: "category", width: 18 },
        { header: "Entries", key: "entries", width: 9 },
        { header: "Qty Added", key: "qty", width: 11 },
        { header: "Unit", key: "unit", width: 9 },
        { header: "Purchase Value", key: "purchaseValue", width: 15 },
        { header: "Current Selling Price", key: "sellingPrice", width: 19 },
        { header: "Stock Now", key: "currentStock", width: 16 },
        { header: "Last Entry", key: "lastEntry", width: 12 },
      ],
      rows: r.byProduct,
    },
    {
      name: "By Category",
      columns: [
        { header: "Category", key: "category", width: 22 },
        { header: "Products", key: "products", width: 10 },
        { header: "Entries", key: "entries", width: 9 },
        { header: "Qty Added", key: "qty", width: 11 },
        { header: "Purchase Value", key: "purchaseValue", width: 15 },
        { header: "Selling Value", key: "sellingValue", width: 14 },
      ],
      rows: [...r.byCategory, { category: "Total", products: t.products, entries: t.entries, qty: t.qty, purchaseValue: t.purchaseValue, sellingValue: t.sellingValue }],
    },
  ]);
});

export default router;
