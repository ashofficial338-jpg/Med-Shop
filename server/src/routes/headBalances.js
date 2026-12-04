import { Router } from "express";
import mongoose from "mongoose";
import { requireAuth, requireRole } from "../middleware/auth.js";
import HeadBalanceEntry, { HEAD_MODULES, ENTRY_KINDS } from "../models/HeadBalanceEntry.js";
import { dayStart, isHead, moduleSummary, headHistory } from "../utils/headBalances.js";

// Opening Entry / Closing Entry for every Sales, Purchase and Expense head.
// A separate add-on: it only reads sales, purchases and expenses, and only
// ever writes its own HeadBalanceEntry records. Admin only, like Expenses.
const router = Router();
router.use(requireAuth, requireRole("admin"));

const MAX_DAYS = 3 * 366;

function period(req, res) {
  const from = dayStart(req.query.from);
  const to = dayStart(req.query.to);
  if (!from || !to) {
    res.status(400).json({ message: "Please choose a From and To date." });
    return null;
  }
  if (to < from) {
    res.status(400).json({ message: "The To date must be on or after the From date." });
    return null;
  }
  if ((to - from) / 86_400_000 > MAX_DAYS) {
    res.status(400).json({ message: "Please choose a period of up to 3 years." });
    return null;
  }
  return { from, to };
}

function checkModule(req, res) {
  const { module } = req.query;
  if (!HEAD_MODULES[module]) {
    res.status(400).json({ message: "Please choose Sales, Purchase or Expense." });
    return null;
  }
  return module;
}

// The heads, per module.
router.get("/heads", (req, res) => {
  res.json(Object.entries(HEAD_MODULES).map(([key, m]) => ({ key, label: m.label, heads: m.heads })));
});

// Opening, transactions, calculated closing and recorded closing for every
// head of a module over a period.
router.get("/summary", async (req, res) => {
  const module = checkModule(req, res);
  if (!module) return;
  const p = period(req, res);
  if (!p) return;
  res.json({ module, heads: await moduleSummary(module, p.from, p.to) });
});

// Day-by-day history and entries of one head.
router.get("/history", async (req, res) => {
  const module = checkModule(req, res);
  if (!module) return;
  if (!isHead(module, req.query.head)) return res.status(400).json({ message: "Please choose a valid head." });
  const p = period(req, res);
  if (!p) return;
  res.json(await headHistory(module, req.query.head, p.from, p.to));
});

// The entries themselves, newest first.
router.get("/", async (req, res) => {
  const filter = {};
  if (HEAD_MODULES[req.query.module]) filter.module = req.query.module;
  if (req.query.head) filter.head = String(req.query.head);
  if (ENTRY_KINDS.includes(req.query.kind)) filter.kind = req.query.kind;
  const from = req.query.from ? dayStart(req.query.from) : null;
  const to = req.query.to ? dayStart(req.query.to) : null;
  if (from || to) {
    filter.date = {};
    if (from) filter.date.$gte = from;
    if (to) filter.date.$lt = new Date(to.getFullYear(), to.getMonth(), to.getDate() + 1);
  }
  res.json(await HeadBalanceEntry.find(filter).sort({ date: -1, createdAt: -1 }).limit(1000).populate("createdBy", "name").lean());
});

function readEntry(body) {
  const module = body.module;
  if (!HEAD_MODULES[module]) return { error: "Please choose Sales, Purchase or Expense." };
  if (!isHead(module, body.head)) return { error: "Please choose a valid head." };
  if (!ENTRY_KINDS.includes(body.kind)) return { error: "Please choose Opening Entry or Closing Entry." };
  const amount = Number(body.amount);
  if (body.amount === "" || body.amount === null || body.amount === undefined || !Number.isFinite(amount) || amount < 0) {
    return { error: "Please enter a valid amount." };
  }
  const date = dayStart(body.date);
  if (!date) return { error: "Please choose a valid date." };
  const remarks = String(body.remarks ?? "").trim();
  if (remarks.length > 300) return { error: "Remarks can be up to 300 characters." };
  return { value: { module, head: body.head, kind: body.kind, amount: Math.round(amount * 100) / 100, date, remarks } };
}

router.post("/", async (req, res) => {
  const { error, value } = readEntry(req.body || {});
  if (error) return res.status(400).json({ message: error });
  const entry = await HeadBalanceEntry.create({ ...value, createdBy: req.user._id });
  res.status(201).json(entry);
});

router.put("/:id", async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: "No records found." });
  const { error, value } = readEntry(req.body || {});
  if (error) return res.status(400).json({ message: error });
  const entry = await HeadBalanceEntry.findByIdAndUpdate(req.params.id, { ...value, editedBy: req.user._id }, { new: true, runValidators: true });
  if (!entry) return res.status(404).json({ message: "No records found." });
  res.json(entry);
});

// Deletes only the Opening/Closing Entry itself; sales, purchases and
// expenses are untouched.
router.delete("/:id", async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: "No records found." });
  const entry = await HeadBalanceEntry.findByIdAndDelete(req.params.id);
  if (!entry) return res.status(404).json({ message: "No records found." });
  res.json({ message: "Entry deleted." });
});

export default router;
