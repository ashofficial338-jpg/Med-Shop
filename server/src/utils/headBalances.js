import Sale from "../models/Sale.js";
import Purchase from "../models/Purchase.js";
import Expense from "../models/Expense.js";
import HeadBalanceEntry, { HEAD_MODULES } from "../models/HeadBalanceEntry.js";

// Balances for the Opening Entry / Closing Entry add-on. Read-only over the
// existing records - nothing here writes to a sale, purchase or expense.
//
// An Opening Entry of A on day D means "this head stood at A at the start of
// D"; from then on the head's own transactions are added to it:
//   balance at the start of day X = latest Opening Entry on or before X
//                                   + the head's transactions from its day to X
// A Closing Entry is the amount the user counted/recorded at the end of its
// day; it's shown next to the calculated closing with the difference, and
// never changes the calculation.

// How each module's head maps onto the existing records.
const SOURCES = {
  sales: { model: Sale, field: "paymentMode", dateField: "createdAt", amount: "total", extra: { paymentStatus: { $ne: "void" } } },
  purchase: { model: Purchase, field: "paymentMode", dateField: "date", amount: "total", extra: {} },
  expense: { model: Expense, field: "category", dateField: "date", amount: "amount", extra: {} },
};

const round = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

// "yyyy-mm-dd" (or a Date) -> start of that day in the shop's time zone.
export function dayStart(value) {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [y, m, d] = value.split("-").map(Number);
    return new Date(y, m - 1, d);
  }
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  d.setHours(0, 0, 0, 0);
  return d;
}
export const nextDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
export const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export const isHead = (module, head) => Boolean(HEAD_MODULES[module]?.heads.includes(head));

function match(module, head, start, endExcl) {
  const s = SOURCES[module];
  return { ...s.extra, [s.field]: head, [s.dateField]: { $gte: start, $lt: endExcl } };
}

// Total of a head's transactions in [start, endExcl).
export async function transactionsTotal(module, head, start, endExcl) {
  if (!(endExcl > start)) return 0;
  const s = SOURCES[module];
  const [row] = await s.model.aggregate([
    { $match: match(module, head, start, endExcl) },
    { $group: { _id: null, total: { $sum: `$${s.amount}` }, count: { $sum: 1 } } },
  ]);
  return round(row?.total || 0);
}

// Day-by-day totals and counts of a head's transactions in [start, endExcl).
async function dailyTransactions(module, head, start, endExcl) {
  const s = SOURCES[module];
  const rows = await s.model.aggregate([
    { $match: match(module, head, start, endExcl) },
    {
      $group: {
        _id: { $dateToString: { format: "%Y-%m-%d", date: `$${s.dateField}`, timezone: process.env.TZ || "Asia/Kolkata" } },
        total: { $sum: `$${s.amount}` },
        count: { $sum: 1 },
      },
    },
  ]);
  return new Map(rows.map((r) => [r._id, { total: round(r.total), count: r.count }]));
}

// Latest Opening Entry dated before `beforeExcl`.
const latestOpening = (module, head, beforeExcl) =>
  HeadBalanceEntry.findOne({ module, head, kind: "opening", date: { $lt: beforeExcl } }).sort({ date: -1, createdAt: -1 }).lean();

// Balance at the start of `day` (null when no Opening Entry on or before it).
async function balanceAtStart(module, head, day) {
  const anchor = await latestOpening(module, head, nextDay(day));
  if (!anchor) return { balance: null, anchor: null };
  const anchorDay = dayStart(anchor.date);
  return { balance: round(anchor.amount + (await transactionsTotal(module, head, anchorDay, day))), anchor };
}

// One head's balances for the period [from, to] (whole days).
export async function headSummary(module, head, from, to) {
  const endExcl = nextDay(to);
  const [opening, closingAnchor, periodTotal, closingEntry, entryCount] = await Promise.all([
    balanceAtStart(module, head, from),
    latestOpening(module, head, endExcl),
    transactionsTotal(module, head, from, endExcl),
    HeadBalanceEntry.findOne({ module, head, kind: "closing", date: { $gte: from, $lt: endExcl } }).sort({ date: -1, createdAt: -1 }).lean(),
    HeadBalanceEntry.countDocuments({ module, head, date: { $gte: from, $lt: endExcl } }),
  ]);

  // Calculated closing at the end of `to`: from the latest Opening Entry on or
  // before `to` (which may fall inside the period), else from zero at `from`.
  let calculatedClosing;
  if (closingAnchor) {
    const anchorDay = dayStart(closingAnchor.date);
    calculatedClosing = round(closingAnchor.amount + (await transactionsTotal(module, head, anchorDay, endExcl)));
  } else {
    calculatedClosing = periodTotal;
  }
  const recordedClosing = closingEntry ? round(closingEntry.amount) : null;

  return {
    head,
    openingBalance: opening.balance,
    openingSetOn: opening.anchor ? opening.anchor.date : closingAnchor ? closingAnchor.date : null,
    transactions: periodTotal,
    calculatedClosing,
    recordedClosing,
    recordedClosingOn: closingEntry ? closingEntry.date : null,
    difference: recordedClosing === null ? null : round(recordedClosing - calculatedClosing),
    entries: entryCount,
  };
}

export async function moduleSummary(module, from, to) {
  return Promise.all(HEAD_MODULES[module].heads.map((head) => headSummary(module, head, from, to)));
}

// Day-by-day history of one head over [from, to]: opening, transactions,
// calculated closing and any entries recorded that day. Days with nothing
// happening are left out.
export async function headHistory(module, head, from, to) {
  const endExcl = nextDay(to);
  const [start, daily, entries] = await Promise.all([
    balanceAtStart(module, head, from),
    dailyTransactions(module, head, from, endExcl),
    HeadBalanceEntry.find({ module, head, date: { $gte: from, $lt: endExcl } })
      .sort({ date: 1, createdAt: 1 })
      .populate("createdBy", "name")
      .lean(),
  ]);

  const entriesByDay = new Map();
  for (const e of entries) {
    const k = dayKey(dayStart(e.date));
    if (!entriesByDay.has(k)) entriesByDay.set(k, []);
    entriesByDay.get(k).push(e);
  }

  const days = [];
  let running = start.balance; // null until an Opening Entry is known
  for (let d = new Date(from); d < endExcl; d = nextDay(d)) {
    const k = dayKey(d);
    const dayEntries = entriesByDay.get(k) || [];
    const txn = daily.get(k) || { total: 0, count: 0 };
    // An Opening Entry on this day sets the balance at the start of the day.
    const openingEntry = [...dayEntries].reverse().find((e) => e.kind === "opening");
    if (openingEntry) running = round(openingEntry.amount);
    const opening = running;
    const closing = round((running ?? 0) + txn.total);
    running = running === null && !txn.total ? null : closing;
    if (!dayEntries.length && !txn.count) continue;
    const closingEntry = [...dayEntries].reverse().find((e) => e.kind === "closing");
    days.push({
      date: k,
      opening,
      transactions: txn.total,
      count: txn.count,
      calculatedClosing: closing,
      recordedClosing: closingEntry ? round(closingEntry.amount) : null,
      difference: closingEntry ? round(closingEntry.amount - closing) : null,
      entries: dayEntries.map((e) => ({ _id: e._id, kind: e.kind, amount: e.amount, remarks: e.remarks })),
    });
  }

  return {
    head,
    openingBalance: start.balance,
    entries,
    days,
  };
}
