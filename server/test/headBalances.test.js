// Opening Entry / Closing Entry for Sales, Purchase and Expense heads: the
// balances it works out, its history, validation, and that it never touches
// the sales, purchases or expenses it reads. Real HTTP against a throwaway
// in-memory database.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";
import mongoose from "mongoose";

process.env.TZ = "Asia/Kolkata";
const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 5101;
const API = `http://127.0.0.1:${PORT}/api`;
const PASSWORD = "Test-password-1";
let mongo, server, token;

before(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const uri = mongo.getUri("head_balances_test");
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:/);
  const env = { ...process.env, MONGO_URI: uri, JWT_SECRET: "head-balances-test-".padEnd(48, "x"), PORT: String(PORT), ADMIN_SEED_EMAIL: "admin@test.local", ADMIN_SEED_PASSWORD: PASSWORD };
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

async function call(method, url, body, auth = true) {
  const headers = { "Content-Type": "application/json" };
  if (auth) headers.Authorization = `Bearer ${token}`;
  const r = await fetch(API + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
}
const ok = async (method, url, body) => {
  const r = await call(method, url, body);
  assert.ok([200, 201].includes(r.status), `${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const rowOf = (summary, head) => summary.heads.find((h) => h.head === head);

test("heads cover every Sales, Purchase and Expense head", async () => {
  const list = await ok("GET", "/head-balances/heads");
  const by = Object.fromEntries(list.map((m) => [m.key, m.heads]));
  assert.deepEqual(by.sales, ["Cash", "Card", "UPI", "Other", "Credit"]);
  assert.deepEqual(by.purchase, ["Cash", "Bank Transfer", "Cheque", "UPI", "Credit", "Other"]);
  assert.deepEqual(by.expense, ["Rent", "Salary", "Utilities", "Other", "Interest", "Taxes", "Depreciation", "Amortization"]);
  for (const m of ["sales", "purchase", "expense"]) {
    const s = await ok("GET", `/head-balances/summary?module=${m}&from=2020-01-01&to=2020-01-31`);
    assert.deepEqual(s.heads.map((h) => h.head), by[m]);
  }
  assert.equal((await call("GET", "/head-balances/heads", null, false)).status, 401);
});

test("expense head: opening, transactions, calculated and recorded closing, history", async () => {
  // Existing Expenses feature, used exactly as before.
  const e1 = await ok("POST", "/expenses", { category: "Rent", amount: 200, date: "2020-01-05", notes: "jan a" });
  const e2 = await ok("POST", "/expenses", { category: "Rent", amount: 300, date: "2020-01-20", notes: "jan b" });
  await ok("POST", "/expenses", { category: "Salary", amount: 999, date: "2020-01-20" });
  const expensesBefore = await ok("GET", "/expenses?from=2020-01-01&to=2020-01-31");

  // Before any entry: no opening, closing = the period's transactions.
  let s = await ok("GET", "/head-balances/summary?module=expense&from=2020-01-10&to=2020-01-31");
  assert.equal(rowOf(s, "Rent").openingBalance, null);
  assert.equal(rowOf(s, "Rent").transactions, 300);
  assert.equal(rowOf(s, "Rent").calculatedClosing, 300);

  const opening = await ok("POST", "/head-balances", { module: "expense", head: "Rent", kind: "opening", amount: 1000, date: "2020-01-01", remarks: "Brought forward" });
  assert.equal(opening.remarks, "Brought forward");
  await ok("POST", "/head-balances", { module: "expense", head: "Rent", kind: "closing", amount: 1450, date: "2020-01-31", remarks: "Counted" });

  s = await ok("GET", "/head-balances/summary?module=expense&from=2020-01-10&to=2020-01-31");
  const rent = rowOf(s, "Rent");
  assert.equal(rent.openingBalance, 1200); // 1000 + 200 on the 5th
  assert.equal(rent.transactions, 300);
  assert.equal(rent.calculatedClosing, 1500);
  assert.equal(rent.recordedClosing, 1450);
  assert.equal(rent.difference, -50);
  assert.equal(rent.entries, 1); // only the closing entry is inside the period
  // Other heads stay separate.
  assert.equal(rowOf(s, "Salary").openingBalance, null);
  assert.equal(rowOf(s, "Salary").transactions, 999);

  // Opening on the From date itself counts as that day's opening.
  s = await ok("GET", "/head-balances/summary?module=expense&from=2020-01-01&to=2020-01-31");
  assert.equal(rowOf(s, "Rent").openingBalance, 1000);
  assert.equal(rowOf(s, "Rent").calculatedClosing, 1500);

  const h = await ok("GET", "/head-balances/history?module=expense&head=Rent&from=2020-01-01&to=2020-01-31");
  assert.deepEqual(
    h.days.map((d) => [d.date, d.opening, d.transactions, d.calculatedClosing, d.recordedClosing, d.difference]),
    [
      ["2020-01-01", 1000, 0, 1000, null, null],
      ["2020-01-05", 1000, 200, 1200, null, null],
      ["2020-01-20", 1200, 300, 1500, null, null],
      ["2020-01-31", 1500, 0, 1500, 1450, -50],
    ]
  );
  assert.equal(h.entries.length, 2);

  // A new opening inside the period resets the running balance from its day.
  const reset = await ok("POST", "/head-balances", { module: "expense", head: "Rent", kind: "opening", amount: 50, date: "2020-01-15" });
  s = await ok("GET", "/head-balances/summary?module=expense&from=2020-01-10&to=2020-01-31");
  assert.equal(rowOf(s, "Rent").openingBalance, 1200);
  assert.equal(rowOf(s, "Rent").calculatedClosing, 350);

  // Edit and delete the entries themselves.
  const edited = await ok("PUT", `/head-balances/${reset._id}`, { module: "expense", head: "Rent", kind: "opening", amount: 100, date: "2020-01-15", remarks: "fixed" });
  assert.equal(edited.amount, 100);
  s = await ok("GET", "/head-balances/summary?module=expense&from=2020-01-10&to=2020-01-31");
  assert.equal(rowOf(s, "Rent").calculatedClosing, 400);
  await ok("DELETE", `/head-balances/${reset._id}`);
  s = await ok("GET", "/head-balances/summary?module=expense&from=2020-01-10&to=2020-01-31");
  assert.equal(rowOf(s, "Rent").calculatedClosing, 1500);
  assert.equal((await call("DELETE", `/head-balances/${reset._id}`)).status, 404);

  // The expenses themselves are exactly as they were.
  assert.deepEqual(await ok("GET", "/expenses?from=2020-01-01&to=2020-01-31"), expensesBefore);
  assert.ok(expensesBefore.some((e) => e._id === e1._id) && expensesBefore.some((e) => e._id === e2._id));
});

test("sales and purchase heads follow payment modes", async () => {
  const day = today();
  const before = rowOf(await ok("GET", `/head-balances/summary?module=sales&from=${day}&to=${day}`), "UPI");
  await ok("POST", "/head-balances", { module: "sales", head: "UPI", kind: "opening", amount: 500, date: day });

  const added = await ok("POST", "/stock-entries", { productName: "Head Balance Soap", qty: 20, unit: "Piece", purchasePrice: 20, sellingPrice: 30 });
  const product = added.entry.product;
  const sale = await ok("POST", "/sales", { paymentMode: "UPI", items: [{ product, unitType: "pack", qty: 2 }] });
  const s = rowOf(await ok("GET", `/head-balances/summary?module=sales&from=${day}&to=${day}`), "UPI");
  assert.equal(s.openingBalance, 500);
  assert.equal(Math.round((s.transactions - before.transactions) * 100) / 100, sale.total);
  assert.equal(s.calculatedClosing, Math.round((500 + s.transactions) * 100) / 100);

  const pi = await ok("POST", "/purchases", { invoiceNo: "HB-1", paymentMode: "Cheque", items: [{ product, qtyPacks: 1, costPrice: 10 }] });
  const p = rowOf(await ok("GET", `/head-balances/summary?module=purchase&from=${day}&to=${day}`), "Cheque");
  assert.ok(p.transactions >= pi.total);
  assert.equal(p.openingBalance, null);
});

test("bad input is refused", async () => {
  const base = { module: "expense", head: "Rent", kind: "opening", amount: 10, date: "2020-02-01" };
  for (const bad of [{ module: "stock" }, { head: "Petrol" }, { head: "Cheque" }, { kind: "middle" }, { amount: -1 }, { amount: "" }, { amount: "abc" }, { date: "not a date" }, { remarks: "x".repeat(301) }]) {
    assert.equal((await call("POST", "/head-balances", { ...base, ...bad })).status, 400, JSON.stringify(bad));
  }
  assert.equal((await call("GET", "/head-balances/summary?module=expense&from=2020-02-10&to=2020-02-01")).status, 400);
  assert.equal((await call("GET", "/head-balances/summary?module=nope&from=2020-02-01&to=2020-02-10")).status, 400);
  assert.equal((await call("GET", "/head-balances/history?module=sales&head=Rent&from=2020-02-01&to=2020-02-10")).status, 400);
  assert.equal((await call("PUT", "/head-balances/123", base)).status, 404);
});
