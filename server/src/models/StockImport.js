import mongoose from "mongoose";

// One Stock Entry Excel upload: what was in the file and what became of it.
// Its rows that passed the checks are StockEntry records pointing back here;
// the rows that didn't are kept in `failures` with the reasons.
const stockImportSchema = new mongoose.Schema(
  {
    importNo: { type: String, required: true, unique: true }, // SI-000001
    fileName: { type: String, trim: true, default: "" },
    // SHA-256 of the file, to warn when the same file is uploaded again.
    fileHash: { type: String, default: "" },
    status: { type: String, enum: ["running", "done"], default: "running" },
    totalRows: { type: Number, default: 0 },
    imported: { type: Number, default: 0 }, // rows saved
    failed: { type: Number, default: 0 }, // rows not saved
    created: { type: Number, default: 0 }, // new products added
    updated: { type: Number, default: 0 }, // existing products whose stock went up
    totalQty: { type: Number, default: 0 },
    purchaseValue: { type: Number, default: 0 },
    failures: { type: [{ row: Number, product: String, errors: [String], _id: false }], default: [] },
    // The request's id: the same import sent again (lost answer, double
    // click) continues the first one instead of starting another.
    clientRef: { type: String, required: true, unique: true },
    performedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true }
);

stockImportSchema.index({ createdAt: -1 });
stockImportSchema.index({ fileHash: 1 });

export default mongoose.model("StockImport", stockImportSchema);
