import mongoose from "mongoose";
import { nextDocNumber } from "../utils/shopProfile.js";

const purchaseItemSchema = new mongoose.Schema(
  {
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: true,
    },
    qtyPacks: {
      type: Number,
      required: true,
      min: 1,
    },
    costPrice: {
      type: Number,
      default: 0,
      min: 0,
    },
    // Trade discount on this line. lineAmount, GST and the stock's cost are all
    // after it; costPrice stays the rate printed on the supplier's bill.
    discountPercent: {
      type: Number,
      default: 0,
      min: 0,
      max: 100,
    },
    batchNo: {
      type: String,
      trim: true,
      default: "",
    },
    expiryDate: {
      type: Date,
      default: null,
    },
    // The rate this product was last bought at (from this supplier when
    // possible, else from anyone) when this line was saved - a snapshot for
    // "previous vs new rate"; costPrice above is what was actually paid.
    previousCostPrice: { type: Number, default: null },
    // Rack this line's stock was shelved on.
    rack: {
      type: String,
      trim: true,
      uppercase: true,
      maxlength: 20,
      default: "",
    },
    batch: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Batch",
      default: null,
    },
    lineAmount: {
      type: Number,
      required: true,
    },
    lineGst: {
      type: Number,
      required: true,
    },
  },
  { _id: false }
);

const purchaseSchema = new mongoose.Schema(
  {
    // Null for a direct purchase (bought without a registered supplier, e.g.
    // from a local market). Those are always settled up front - never Credit -
    // so they never show up in any supplier ledger or payable.
    vendor: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Vendor",
      default: null,
    },
    // Optional free-text "bought from" note for direct purchases.
    supplierName: {
      type: String,
      trim: true,
      maxlength: 100,
      default: "",
    },
    // The supplier's own bill number (unique per supplier).
    invoiceNo: {
      type: String,
      required: true,
      trim: true,
    },
    // The shop's own Purchase Invoice number (PI-000001), given to every
    // purchase when it is first saved (hook below).
    piNo: { type: String, trim: true, default: undefined },
    // The Purchase Order this invoice receives goods against, if any.
    purchaseOrder: { type: mongoose.Schema.Types.ObjectId, ref: "PurchaseOrder", default: null },
    date: {
      type: Date,
      required: true,
    },
    items: {
      type: [purchaseItemSchema],
      validate: (v) => Array.isArray(v) && v.length > 0,
    },
    subtotal: { type: Number, required: true },
    gstAmount: { type: Number, required: true },
    tdsAmount: { type: Number, default: 0 },
    total: { type: Number, required: true },
    paymentMode: {
      type: String,
      enum: ["Cash", "Bank Transfer", "Cheque", "UPI", "Credit", "Other"],
      default: "Credit",
    },
    // Only ever mutated by creating a SupplierPayment (see ledgerHelpers.js) -
    // never edited directly, so the sum of payments always matches this field.
    amountPaid: { type: Number, required: true, default: 0 },
    // Set when an admin corrects the purchase after it was saved.
    editedAt: { type: Date, default: null },
    editedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    // Archive copy saved to the shop PC (reports/<sales|purchase>/...) by
    // tools/invoice-saver - see utils/invoiceArchive.js. archiveNo is a
    // separate, continuous number (SALES-001 / PUR-001) used for the file
    // names; archivedAt is set once both files are saved.
    archiveNo: { type: String, default: undefined },
    archivedAt: { type: Date, default: null },
    // Bumped by every edit/void of a numbered invoice; the saver then saves
    // a new copy ("SALES-001 (edited 1)") next to the untouched original.
    // archiveCopies = how many copies have been saved so far (0 = none yet).
    archiveVersion: { type: Number, default: 0 },
    archiveCopies: { type: Number, default: 0 },
    archiveChange: { type: String, enum: ["edited", "void"], default: "edited" },
    // The entry form's own id, so one form is never saved twice (utils/transaction.js).
    clientRef: { type: String },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
  },
  { timestamps: true, toJSON: { virtuals: true }, toObject: { virtuals: true } }
);

purchaseSchema.index({ vendor: 1, invoiceNo: 1 }, { unique: true });
purchaseSchema.index({ piNo: 1 }, { unique: true, partialFilterExpression: { piNo: { $type: "string" } } });
purchaseSchema.index({ purchaseOrder: 1 });

// The next Purchase Invoice number: GM-PI-0001, GM-PI-0002, ... (the Shop
// Profile's short name; earlier invoices keep PI-000001 style numbers) from an atomic
// counter, so users saving at the same moment never get the same number
// (inside a transaction the counter update makes concurrent saves retry).
// A number already on a purchase or a cancelled purchase is skipped: if the
// counter is ever behind the saved numbers (a database restored or copied
// without its counters), saving carries on with the next free number instead
// of failing on the unique index.
export function nextPiNo() {
  const Cancelled = mongoose.models.CancelledPurchase;
  return nextDocNumber("PI", "purchaseInvoiceNo", async (piNo) => (await mongoose.model("Purchase").exists({ piNo })) || (Cancelled && (await Cancelled.exists({ piNo }))));
}

// Validate (not save) middleware, so insertMany from the Excel import numbers them too.
purchaseSchema.pre("validate", async function assignPiNo() {
  if (this.isNew && !this.piNo) this.piNo = await nextPiNo();
});
purchaseSchema.index({ clientRef: 1 }, { unique: true, partialFilterExpression: { clientRef: { $type: "string" } } });
purchaseSchema.index({ archiveNo: 1 }, { unique: true, sparse: true });
purchaseSchema.index({ archivedAt: 1, createdAt: 1 });

// Purchases recorded before this field existed have no amountPaid - treat
// them as fully paid rather than manufacturing historical payables out of nowhere.
purchaseSchema.virtual("balanceDue").get(function () {
  const paid = this.amountPaid ?? this.total;
  return Number((this.total - paid).toFixed(2));
});

// Date-range reads (day book, reports) and a product's last purchase rate.
purchaseSchema.index({ date: -1 });
purchaseSchema.index({ "items.product": 1, date: -1 });

export default mongoose.model("Purchase", purchaseSchema);
