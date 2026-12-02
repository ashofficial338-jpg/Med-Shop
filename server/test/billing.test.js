// Billing: a unit typed on a bill line (Kg, Litres, Boxes...) is saved, printed
// and kept on correction, while stock and GST work exactly as before. Runs
// over real HTTP against a throwaway in-memory database (never a real one).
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
const PORT = 5099;
const API = `http://127.0.0.1:${PORT}/api`;
const PASSWORD = "Test-password-1";
let mongo, server, token;

before(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const uri = mongo.getUri("billing_unit_test");
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:/);
  const env = { ...process.env, MONGO_URI: uri, JWT_SECRET: "billing-unit-test-".padEnd(48, "x"), PORT: String(PORT), ADMIN_SEED_EMAIL: "admin@test.local", ADMIN_SEED_PASSWORD: PASSWORD };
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

test("manual unit on a bill line: optional, printed, kept on edit; stock and GST unchanged", async () => {
  const added = await ok("POST", "/stock-entries", { productName: "Unit Test Rice", qty: 10, unit: "Box", purchasePrice: 40, sellingPrice: 55 });
  await Product.updateOne({ _id: added.entry.product }, { $set: { gstPercent: 12 } });
  const product = await Product.findById(added.entry.product).lean();
  const before = await stockOf(product._id);

  const sale = await ok("POST", "/sales", {
    paymentMode: "Cash",
    items: [{ product: product._id, unitType: "pack", qty: 2, unitLabel: "  Kg  " }],
  });
  const line = sale.items[0];
  assert.equal(line.unitLabel, "Kg", "typed unit saved, trimmed");
  assert.equal(line.amount, Number((2 * product.packRate).toFixed(2)));
  assert.equal(line.gstAmount, Number(((line.amount * product.gstPercent) / 100).toFixed(2)), "GST worked out automatically");
  assert.equal(sale.total, Number((line.amount + line.gstAmount).toFixed(2)), "total includes GST");
  assert.equal(await stockOf(product._id), before - 2, "stock taken as before");
  await assertBatchesAgree(product._id);

  const full = await ok("GET", `/sales/${sale._id}`);
  assert.match(full.billText, /2 Kg/, "the printed bill shows the unit");

  // Correcting the bill keeps the typed unit unless a new one is given.
  const edited = await ok("PUT", `/sales/${sale._id}`, { paymentMode: "Cash", items: [{ product: product._id, unitType: "pack", qty: 3 }] });
  assert.equal(edited.items?.[0]?.unitLabel ?? (await ok("GET", `/sales/${sale._id}`)).items[0].unitLabel, "Kg");
  assert.equal(await stockOf(product._id), before - 3);

  // Not mandatory: no unit -> the product's own unit, exactly as before.
  const plain = await ok("POST", "/sales", { paymentMode: "Cash", items: [{ product: product._id, unitType: "pack", qty: 1 }] });
  assert.equal(plain.items[0].unitLabel, product.packUnit);
  // Junk is cleaned and capped.
  const odd = await ok("POST", "/sales", { paymentMode: "Cash", items: [{ product: product._id, unitType: "pack", qty: 1, unitLabel: "<b>Litres</b> and a very long extra name" }] });
  assert.equal(odd.items[0].unitLabel, "bLitres/b and a very"); // tags stripped, 20 characters
});
