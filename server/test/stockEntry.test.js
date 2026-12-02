// Stock Entry add-on: manual entry, Excel template, check, import (with the
// summary), duplicate protection and the Stock Entry report, over real HTTP
// against a throwaway in-memory database (never a real one).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";
import mongoose from "mongoose";
import Product from "../src/models/Product.js";
import Batch from "../src/models/Batch.js";
import StockLedger from "../src/models/StockLedger.js";
import StockEntry from "../src/models/StockEntry.js";
import "../src/models/Category.js";

process.env.TZ = "Asia/Kolkata";
const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 5098;
const API = `http://127.0.0.1:${PORT}/api`;
const PASSWORD = "Test-password-1";
let mongo, server, token;

before(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const uri = mongo.getUri("stock_entry_test");
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:/);
  const env = { ...process.env, MONGO_URI: uri, JWT_SECRET: "stock-entry-test-".padEnd(48, "x"), PORT: String(PORT), ADMIN_SEED_EMAIL: "admin@test.local", ADMIN_SEED_PASSWORD: PASSWORD };
  for (const f of ["seedAdmin.js", "seedDemoData.js"]) await promisify(execFile)(process.execPath, [path.join("src/utils", f)], { cwd: SERVER, env, timeout: 60_000 });
  await mongoose.connect(uri);
  server = spawn(process.execPath, ["src/server.js"], { cwd: SERVER, env, stdio: ["ignore", "ignore", "pipe"] });
  server.errors = "";
  server.stderr.on("data", (d) => (server.errors += d));
  for (let i = 0; ; i++) {
    if (await fetch(`${API}/health`).then((r) => r.ok, () => false)) break;
    assert.ok(i < 100 && server.exitCode === null, `server did not start: ${server.errors}`);
    await new Promise((r) => setTimeout(r, 200));
  }
  const r = await fetch(`${API}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "admin@test.local", password: PASSWORD }) });
  token = (await r.json()).token;
  assert.ok(token);
});

after(async () => {
  server?.kill();
  await mongoose.disconnect();
  await mongo?.stop();
});

async function call(method, url, body) {
  const r = await fetch(API + url, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const type = r.headers.get("content-type") || "";
  return { status: r.status, type, body: type.includes("json") ? await r.json() : Buffer.from(await r.arrayBuffer()) };
}
const ok = async (method, url, body) => {
  const r = await call(method, url, body);
  assert.ok([200, 201].includes(r.status), `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const stockOf = async (id) => (await Product.findById(id).lean()).qty;
async function assertBatchesAgree(id) {
  const batches = await Batch.find({ product: id }).lean();
  assert.equal(batches.reduce((s, b) => s + b.qtyRemaining, 0), await stockOf(id), "batches add up to the product's stock");
}
const today = () => new Date().toLocaleDateString("en-CA");
const rowsOf = (list) => list.map((cells, i) => ({ row: i + 2, cells }));

test("template downloads as an Excel file", async () => {
  const r = await call("GET", "/stock-entries/template");
  assert.equal(r.status, 200);
  assert.match(r.type, /spreadsheetml/);
  assert.equal(r.body.subarray(0, 2).toString(), "PK");
});

test("manual entry: new product, existing product, validation, repeat save", async () => {
  // Missing fields are reported, nothing saved.
  let r = await call("POST", "/stock-entries", { productName: "Zincovit Tablet New", qty: "" });
  assert.equal(r.status, 400);
  assert.ok(r.body.errors.includes("Quantity is missing."));
  assert.ok(r.body.errors.some((e) => /Purchase Price is missing/.test(e)));
  assert.ok(r.body.errors.some((e) => /Selling Price is missing/.test(e)));
  r = await call("POST", "/stock-entries", { productName: "Zincovit Tablet New", qty: "2.5", purchasePrice: "x", sellingPrice: 10, entryDate: new Date(Date.now() + 2 * 86400000).toLocaleDateString("en-CA") });
  assert.equal(r.status, 400);
  assert.ok(r.body.errors.some((e) => /whole number/.test(e)));
  assert.ok(r.body.errors.some((e) => /Purchase Price "x"/.test(e)));
  assert.ok(r.body.errors.some((e) => /future/.test(e)));
  assert.equal(await Product.countDocuments({ name: "Zincovit Tablet New" }), 0);

  // New product.
  const created = await ok("POST", "/stock-entries", { productName: "Zincovit Tablet New", category: "Vitamins Test", qty: 15, unit: "Strip", purchasePrice: 80, sellingPrice: 105, entryDate: today(), clientRef: "manual-ref-0001" });
  assert.equal(created.action, "create");
  const p = await Product.findById(created.entry.product).populate("category", "name").lean();
  assert.equal(p.qty, 15);
  assert.equal(p.packRate, 105);
  assert.equal(p.category.name, "Vitamins Test");
  assert.ok(p.productCode);
  const batch = await Batch.findOne({ product: p._id }).lean();
  assert.equal(batch.costPrice, 80);
  assert.equal(batch.batchNo, created.entry.entryNo);
  assert.equal(await StockLedger.countDocuments({ product: p._id, type: "stock-entry", qtyChange: 15 }), 1);

  // Save pressed twice: recorded once.
  const again = await ok("POST", "/stock-entries", { productName: "Zincovit Tablet New", qty: 15, purchasePrice: 80, sellingPrice: 105, clientRef: "manual-ref-0001" });
  assert.equal(again.alreadySaved, true);
  assert.equal(await stockOf(p._id), 15);

  // Same name typed differently: stock added to it, no duplicate; new selling price taken.
  const upd = await ok("POST", "/stock-entries", { productName: "ZINCOVIT  tablet-new", qty: 5, sellingPrice: 110 });
  assert.equal(upd.action, "update");
  assert.equal(await Product.countDocuments({ name: /zincovit/i }), 1);
  assert.equal(await stockOf(p._id), 20);
  assert.equal((await Product.findById(p._id).lean()).packRate, 110);
  // Purchase Price left blank: valued at the latest cost.
  assert.equal(upd.entry.purchasePrice, 80);
  await assertBatchesAgree(p._id);

  // Wrong code for this name is refused.
  r = await call("POST", "/stock-entries", { productName: "Zincovit Tablet New", productCode: "NOPE-1", qty: 1, purchasePrice: 1, sellingPrice: 2 });
  assert.equal(r.status, 400);
  assert.match(r.body.message, /already exists with code/);
});

test("Excel check finds missing fields, duplicates and bad formats; import updates stock without duplicates", async () => {
  const existing = await Product.findOne({ isActive: true, soldAs: "pack-only", name: { $not: /zincovit/i } }).lean();
  const other = await Product.findOne({ isActive: true, _id: { $ne: existing._id }, name: { $not: /zincovit/i } }).lean();
  const before = await stockOf(existing._id);
  const productCount = await Product.countDocuments();

  const rows = rowsOf([
    /* 2 */ { "Product Name": "Excel New Syrup", "Product Code": "XLSYR-01", Category: "Syrups Test", Quantity: 12, Unit: "Bottles", "Purchase Price": "₹ 55", "Selling Price": 75, "Entry Date": "01-11-2026" },
    /* 3 */ { "Product Name": existing.name, "Product Code": existing.productCode, Quantity: 4 },
    /* 4 */ { "Product Code": "", Quantity: 3, "Purchase Price": 1, "Selling Price": 2 },
    /* 5 */ { "Product Name": "Bad Qty Item", Quantity: "abc", "Purchase Price": 1, "Selling Price": 2 },
    /* 6 */ { "Product Name": "Dup A", "Product Code": "DUP-1", Quantity: 1, "Purchase Price": 1, "Selling Price": 2 },
    /* 7 */ { "Product Name": "Dup B", "Product Code": "DUP-1", Quantity: 1, "Purchase Price": 1, "Selling Price": 2 },
    /* 8 */ { "Product Name": "Odd Unit", Quantity: 1, Unit: "Crate", "Purchase Price": 1, "Selling Price": 2 },
    /* 9 */ { "Product Name": "Bad Date", Quantity: 1, "Purchase Price": 1, "Selling Price": 2, "Entry Date": "31-02-2026" },
    /* 10 */ { "Product Name": "Not The Right Name", "Product Code": other.productCode, Quantity: 1 },
    /* 11 */ { "Product Name": "No Prices New", Quantity: 6 },
    /* 12 */ { "Product Name": "Code Space", "Product Code": "AB 12", Quantity: 1, "Purchase Price": 1, "Selling Price": 2 },
  ]);
  const hash = "a".repeat(64);
  const check = await ok("POST", "/stock-entries/import/check", { rows, fileName: "stock.xlsx", fileHash: hash });
  const byRow = new Map(check.rows.map((r) => [r.row, r]));
  assert.equal(byRow.get(2).status, "ready");
  assert.equal(byRow.get(2).action, "create");
  assert.equal(byRow.get(2).data.unit, "Bottle");
  assert.equal(byRow.get(2).data.purchasePrice, 55);
  assert.equal(byRow.get(3).action, "update");
  assert.match(byRow.get(4).errors.join(), /Product Name is missing/);
  assert.match(byRow.get(5).errors.join(), /Quantity "abc" must be a whole number/);
  assert.match(byRow.get(6).errors.join(), /Product Code DUP-1 appears more than once in the file \(rows 6, 7\)/);
  assert.match(byRow.get(7).errors.join(), /DUP-1 appears more than once/);
  assert.match(byRow.get(8).errors.join(), /Unit "Crate" must be one of/);
  assert.match(byRow.get(9).errors.join(), /Entry Date "31-02-2026" isn't a date/);
  assert.match(byRow.get(10).errors.join(), new RegExp(`belongs to "${other.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`));
  assert.match(byRow.get(11).errors.join(), /Purchase Price is missing/);
  assert.match(byRow.get(12).errors.join(), /can only use letters/);
  assert.deepEqual({ total: check.counts.total, ready: check.counts.ready, errors: check.counts.errors, create: check.counts.create, update: check.counts.update }, { total: 11, ready: 2, errors: 9, create: 1, update: 1 });
  assert.equal(check.previousImport, null);
  // Checking saved nothing.
  assert.equal(await Product.countDocuments(), productCount);

  // A file without a Quantity column is refused as a whole.
  const noQty = await call("POST", "/stock-entries/import/check", { rows: rowsOf([{ "Product Name": "X", Price: 1 }]) });
  assert.equal(noQty.status, 400);
  assert.match(noQty.body.message, /no Quantity column/);

  const result = await ok("POST", "/stock-entries/import", { rows, fileName: "stock.xlsx", fileHash: hash, clientRef: "import-ref-0001" });
  assert.equal(result.imported, 2);
  assert.equal(result.failed, 9);
  assert.equal(result.created, 1);
  assert.equal(result.updated, 1);
  assert.equal(result.totalQty, 16);
  assert.equal(result.failures.length, 9);
  assert.deepEqual(result.failures.map((f) => f.row), [4, 5, 6, 7, 8, 9, 10, 11, 12]);

  assert.equal(await stockOf(existing._id), before + 4);
  const syrup = await Product.findOne({ productCode: "XLSYR-01" }).lean();
  assert.equal(syrup.qty, 12);
  assert.equal(syrup.packUnit, "Bottle");
  assert.equal(await Product.countDocuments(), productCount + 1);
  const entry = await StockEntry.findOne({ product: syrup._id }).lean();
  assert.equal(entry.entryDate.toISOString().slice(0, 10), "2026-11-01");
  await assertBatchesAgree(existing._id);
  await assertBatchesAgree(syrup._id);

  // The same import sent again (lost answer): nothing added twice.
  const repeat = await ok("POST", "/stock-entries/import", { rows, fileName: "stock.xlsx", fileHash: hash, clientRef: "import-ref-0001" });
  assert.equal(repeat.alreadySaved, true);
  assert.equal(await stockOf(existing._id), before + 4);
  assert.equal((await Product.findById(syrup._id).lean()).qty, 12);

  // The same file checked again is recognised.
  const recheck = await ok("POST", "/stock-entries/import/check", { rows, fileName: "stock.xlsx", fileHash: hash });
  assert.equal(recheck.previousImport.importNo, result.importNo);
  // ...and the new product is now an existing one: uploading again updates it, never duplicates it.
  assert.equal(recheck.rows.find((r) => r.row === 2).action, "update");

  const history = await ok("GET", "/stock-entries/imports");
  assert.equal(history[0].importNo, result.importNo);
  const detail = await ok("GET", `/stock-entries/imports/${history[0].id}`);
  assert.equal(detail.failures.length, 9);
});

test("loose-sold product: quantity is in packs", async () => {
  const loose = await Product.findOne({ isActive: true, soldAs: "pack-and-loose", unitsPerPack: { $gt: 1 } }).lean();
  if (!loose) return; // demo data without one
  const result = await ok("POST", "/stock-entries/import", { rows: rowsOf([{ "Product Code": loose.productCode, Quantity: 2 }]), fileName: "loose.xlsx", clientRef: "import-ref-0002" });
  assert.equal(result.imported, 1);
  assert.equal(await stockOf(loose._id), loose.qty + 2 * loose.unitsPerPack);
  await assertBatchesAgree(loose._id);
});

test("Stock Entry report, filters and downloads", async () => {
  const all = await ok("GET", "/stock-entries");
  assert.ok(all.totals.entries >= 4);
  assert.equal(all.totals.manual, 2);
  assert.ok(all.totals.excel >= 2);
  assert.equal(all.rows.length, all.totals.entries);
  const zinc = all.byProduct.find((p) => p.productName === "Zincovit Tablet New");
  assert.equal(zinc.entries, 2);
  assert.equal(zinc.qty, 20);
  assert.equal(zinc.currentStock, "20 Strips");
  assert.ok(all.categories.includes("Syrups Test"));

  const manual = await ok("GET", "/stock-entries?source=manual");
  assert.equal(manual.totals.entries, 2);
  const created = await ok("GET", "/stock-entries?action=created");
  assert.ok(created.rows.every((r) => r.action === "created"));
  const search = await ok("GET", "/stock-entries?q=xlsyr");
  assert.equal(search.rows.length, 1);
  const nov = await ok("GET", "/stock-entries?from=2026-11-01&to=2026-11-01");
  assert.equal(nov.rows.length, 1);
  assert.equal(nov.rows[0].productCode, "XLSYR-01");

  const xl = await call("GET", "/stock-entries/export?format=excel");
  assert.equal(xl.status, 200);
  assert.equal(xl.body.subarray(0, 2).toString(), "PK");
  const pdf = await call("GET", "/stock-entries/export?format=pdf");
  assert.equal(pdf.type, "application/pdf");
  assert.equal(pdf.body.subarray(0, 5).toString(), "%PDF-");

  // Stock entries show up in the stock ledger under their own type.
  const ledger = await ok("GET", "/stock-ledger?type=stock-entry");
  assert.ok(ledger.length >= 4);
});
