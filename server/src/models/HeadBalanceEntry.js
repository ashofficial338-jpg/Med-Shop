import mongoose from "mongoose";
import { EXPENSE_CATEGORIES } from "./Expense.js";

// Opening Entry / Closing Entry for a Sales, Purchase or Expense head - an
// optional add-on kept in its own collection. It never changes a sale,
// purchase or expense: balances are worked out by reading those records
// (utils/headBalances.js).
//
// The heads are the ones the app already has:
//   Sales    - a bill's payment mode   (Sale.paymentMode)
//   Purchase - an invoice's payment mode (Purchase.paymentMode)
//   Expense  - an expense's category    (Expense.category)
export const HEAD_MODULES = {
  sales: { label: "Sales", heads: ["Cash", "Card", "UPI", "Other", "Credit"] },
  purchase: { label: "Purchase", heads: ["Cash", "Bank Transfer", "Cheque", "UPI", "Credit", "Other"] },
  expense: { label: "Expense", heads: EXPENSE_CATEGORIES },
};
export const ENTRY_KINDS = ["opening", "closing"];

const headBalanceEntrySchema = new mongoose.Schema(
  {
    module: { type: String, enum: Object.keys(HEAD_MODULES), required: true },
    head: { type: String, required: true, trim: true },
    kind: { type: String, enum: ENTRY_KINDS, required: true },
    amount: { type: Number, required: true, min: 0 },
    date: { type: Date, required: true },
    remarks: { type: String, trim: true, maxlength: 300, default: "" },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    editedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);

headBalanceEntrySchema.index({ module: 1, head: 1, kind: 1, date: -1 });

export default mongoose.model("HeadBalanceEntry", headBalanceEntrySchema);
