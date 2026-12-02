import mongoose from "mongoose";

// Stock Entry (Stock Management > Stock Entry): stock added by hand or from
// the Stock Entry Excel upload. Each entry adds its quantity to the product
// (creating the product when it's new) as its own batch, with a stock ledger
// line of type "stock-entry". The product details are copied here as they
// were entered, so the Stock Entry report reads the same later even if the
// product is renamed.
const stockEntrySchema = new mongoose.Schema(
  {
    entryNo: { type: String, required: true, unique: true }, // SE-000001
    product: { type: mongoose.Schema.Types.ObjectId, ref: "Product", required: true },
    batch: { type: mongoose.Schema.Types.ObjectId, ref: "Batch", default: null },
    productName: { type: String, required: true, trim: true },
    productCode: { type: String, required: true, trim: true },
    category: { type: String, trim: true, default: "" },
    qty: { type: Number, required: true, min: 1 }, // in `unit`s (packs)
    unit: { type: String, required: true },
    purchasePrice: { type: Number, required: true, min: 0 }, // per unit
    sellingPrice: { type: Number, required: true, min: 0 }, // per unit
    entryDate: { type: Date, required: true },
    // "created": the product was new and added to the Product List by this
    // entry; "updated": stock was added to a product that already existed.
    action: { type: String, enum: ["created", "updated"], required: true },
    source: { type: String, enum: ["manual", "excel"], required: true },
    import: { type: mongoose.Schema.Types.ObjectId, ref: "StockImport", default: null },
    row: { type: Number, default: undefined }, // the Excel row it came from
    // Manual entries: the form's id, so Save pressed twice saves once.
    clientRef: { type: String, default: undefined },
    performedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true }
);

stockEntrySchema.index({ entryDate: -1, createdAt: -1 });
stockEntrySchema.index({ product: 1 });
// An import that is retried never applies the same row twice.
stockEntrySchema.index({ import: 1, row: 1 }, { unique: true, partialFilterExpression: { import: { $type: "objectId" } } });
stockEntrySchema.index({ clientRef: 1 }, { unique: true, partialFilterExpression: { clientRef: { $type: "string" } } });

export default mongoose.model("StockEntry", stockEntrySchema);
