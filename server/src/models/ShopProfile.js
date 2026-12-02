import mongoose from "mongoose";

// The shop's own details (Settings > Shop Profile): one record, _id "shop".
// Bills, Purchase Orders / Invoices / Returns, report titles, download file
// names and new document numbers all read it through utils/shopProfile.js,
// so a change here shows everywhere at once. Numbers already given to
// documents are stored on those documents and never change.
const shopProfileSchema = new mongoose.Schema(
  {
    _id: { type: String, default: "shop" },
    name: { type: String, trim: true, maxlength: 80, required: true },
    // Used in document numbers (GM-SI-0001) and headers. 1-6 letters/digits.
    shortName: { type: String, trim: true, uppercase: true, maxlength: 6, required: true },
    addressLine1: { type: String, trim: true, maxlength: 120, default: "" },
    addressLine2: { type: String, trim: true, maxlength: 120, default: "" },
    phone: { type: String, trim: true, maxlength: 40, default: "" },
    email: { type: String, trim: true, maxlength: 120, default: "" },
    gstin: { type: String, trim: true, uppercase: true, maxlength: 20, default: "" },
    dlNo: { type: String, trim: true, maxlength: 60, default: "" }, // Drug Licence No.
    // Uploaded logo (PNG or JPEG, which PDFs can draw). Unset = the built-in logo.
    logo: { type: Buffer, default: undefined },
    logoType: { type: String, default: undefined },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);

export default mongoose.model("ShopProfile", shopProfileSchema);
