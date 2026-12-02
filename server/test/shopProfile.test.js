// Shop Profile: name, short name, logo and contact details shown on every
// document; new document numbers use the short name while numbers already
// given never change. Real HTTP against a throwaway in-memory database.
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

process.env.TZ = "Asia/Kolkata";
const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 5100;
const API = `http://127.0.0.1:${PORT}/api`;
const PASSWORD = "Test-password-1";
let mongo, server, token;

before(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const uri = mongo.getUri("shop_profile_test");
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:/);
  const env = { ...process.env, MONGO_URI: uri, JWT_SECRET: "shop-profile-test-".padEnd(48, "x"), PORT: String(PORT), ADMIN_SEED_EMAIL: "admin@test.local", ADMIN_SEED_PASSWORD: PASSWORD };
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

const PNG_1PX = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const seqOf = (no) => Number(/(\d+)$/.exec(no)[1]);

test("Shop Profile drives names, logo and document numbers; old numbers stay", async () => {
  // Public read, with the defaults.
  const pub = await fetch(`${API}/shop-profile`).then((r) => r.json());
  assert.equal(pub.name, "Gugan Medicals");
  assert.equal(pub.shortName, "GM");
  assert.equal(pub.numberExamples.SI, "GM-SI-0001");

  const added = await ok("POST", "/stock-entries", { productName: "Profile Test Soap", qty: 20, unit: "Piece", purchasePrice: 20, sellingPrice: 30 });
  const product = added.entry.product;
  const bill = () => ok("POST", "/sales", { paymentMode: "Cash", items: [{ product, unitType: "pack", qty: 1 }] });
  const before = await bill();
  assert.match(before.billNo, /^GM-SI-\d{4,}$/);

  // Only an Admin may change it; bad values are refused.
  assert.equal((await fetch(`${API}/shop-profile`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "X" }) })).status, 401);
  assert.equal((await call("PUT", "/shop-profile", { name: "" })).status, 400);
  assert.equal((await call("PUT", "/shop-profile", { name: "ABC Traders", shortName: "AB-1" })).status, 400);
  assert.equal((await call("PUT", "/shop-profile", { name: "ABC Traders", email: "not-an-email" })).status, 400);
  assert.equal((await call("PUT", "/shop-profile", { name: "ABC Traders", gstin: "123" })).status, 400);

  // Short name worked out from the name when left blank.
  const saved = await ok("PUT", "/shop-profile", { name: "ABC Traders", shortName: "", addressLine1: "12 Main Road", phone: "9876543210", email: "abc@example.com", gstin: "33abcde1234f1z5", dlNo: "TN-01-123" });
  assert.equal(saved.shortName, "ABC");
  assert.equal(saved.gstin, "33ABCDE1234F1Z5");
  assert.equal(saved.numberExamples.PI, "ABC-PI-0001");

  // New documents use it; the next number continues; the old bill keeps its number.
  const after = await bill();
  assert.match(after.billNo, /^ABC-SI-\d{4,}$/);
  assert.equal(seqOf(after.billNo), seqOf(before.billNo) + 1);
  assert.equal((await ok("GET", `/sales/${before._id}`)).billNo, before.billNo);
  const full = await ok("GET", `/sales/${after._id}`);
  assert.match(full.billText, /ABC Traders/);
  assert.match(full.billText, /GSTIN: 33ABCDE1234F1Z5/);
  assert.match(full.billText, /12 Main Road/);
  const pi = await ok("POST", "/purchases", { invoiceNo: "SP-1", paymentMode: "Cash", items: [{ product, qtyPacks: 1, costPrice: 10 }] });
  assert.match(pi.piNo, /^ABC-PI-\d{4,}$/);
  const vendor = await ok("POST", "/vendors", { name: "Profile Vendor" });
  const po = await ok("POST", "/purchase-orders", { vendor: vendor._id, status: "Pending", items: [{ product, qty: 2, rate: 10 }] });
  assert.match(po.poNo, /^ABC-PO-\d{4,}$/);

  // Report titles and file names carry the new name.
  const pdf = await call("GET", "/stock-entries/export?format=pdf");
  assert.equal(pdf.type, "application/pdf");
  const xl = await fetch(`${API}/stock-entries/export?format=excel`, { headers: { Authorization: `Bearer ${token}` } });
  assert.match(xl.headers.get("content-disposition"), /ABCTraders_Stock_Entry_Report_/);

  // Manual short name.
  assert.equal((await ok("PUT", "/shop-profile", { name: "ABC Traders", shortName: "abct" })).shortName, "ABCT");
  assert.match((await bill()).billNo, /^ABCT-SI-\d{4,}$/);

  // Logo: upload, served, drawn on PDFs, removed.
  assert.equal((await call("PUT", "/shop-profile/logo", { dataUrl: "data:image/png;base64,AAAA" })).status, 400);
  assert.equal((await ok("PUT", "/shop-profile/logo", { dataUrl: PNG_1PX })).hasLogo, true);
  const logo = await fetch(`${API}/shop-profile/logo`);
  assert.equal(logo.headers.get("content-type"), "image/png");
  const billPdf = await call("GET", `/sales/${after._id}/pdf`);
  assert.equal(billPdf.body.subarray(0, 5).toString(), "%PDF-");
  const piPdf = await call("GET", `/purchases/${pi._id}/pdf`);
  assert.equal(piPdf.body.subarray(0, 5).toString(), "%PDF-");
  assert.equal((await ok("DELETE", "/shop-profile/logo")).hasLogo, false);
  assert.equal((await ok("GET", "/shop-profile")).name, "ABC Traders", "details kept when the logo is removed");
});
