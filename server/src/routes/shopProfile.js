import { Router } from "express";
import ShopProfile from "../models/ShopProfile.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { SHOP, SHORT_NAME_RE, applyShopProfile, autoShortName, publicProfile, shopLogo } from "../utils/shopProfile.js";

// Settings > Shop Profile.
//   GET    /api/shop-profile        the details (public: they are on every bill)
//   GET    /api/shop-profile/logo   the logo image (public)
//   PUT    /api/shop-profile        save the details (Admin)
//   PUT    /api/shop-profile/logo   upload a logo: { dataUrl } PNG/JPEG, max 500 KB (Admin)
//   DELETE /api/shop-profile/logo   back to the built-in logo (Admin)
// Saving updates the in-memory profile (utils/shopProfile.js) at once, so the
// next bill, document, report or number uses it.

const router = Router();
const MAX_LOGO = 500 * 1024;
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().replace(/\s+/g, " ").slice(0, max);

router.get("/", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(publicProfile());
});

router.get("/logo", (req, res) => {
  const logo = shopLogo();
  if (!logo) return res.status(404).json({ message: "No logo." });
  res.setHeader("Content-Type", SHOP.logo ? SHOP.logoType : "image/png");
  res.setHeader("Cache-Control", "public, max-age=300");
  res.send(logo);
});

async function saveProfile(changes, userId) {
  const current = (await ShopProfile.findById("shop").lean()) || {};
  const doc = await ShopProfile.findOneAndUpdate(
    { _id: "shop" },
    { $set: { name: current.name || SHOP.name, shortName: current.shortName || SHOP.shortName, ...changes, updatedBy: userId } },
    { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true }
  ).lean();
  applyShopProfile(doc);
  return publicProfile();
}

router.put("/", requireAuth, requireRole("admin"), async (req, res) => {
  const b = req.body || {};
  const name = clean(b.name, 80);
  if (!name) return res.status(400).json({ message: "Enter the Shop Name." });
  const shortName = clean(b.shortName, 10).toUpperCase().replace(/\s/g, "") || autoShortName(name);
  if (!SHORT_NAME_RE.test(shortName)) return res.status(400).json({ message: "Short Name can be 1 to 6 letters or numbers, like ABC." });
  const email = clean(b.email, 120);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ message: "Enter a valid email address." });
  const gstin = clean(b.gstin, 20).toUpperCase().replace(/\s/g, "");
  if (gstin && !/^[0-9]{2}[A-Z0-9]{13}$/.test(gstin)) return res.status(400).json({ message: "GST Number should be 15 characters, like 33ABCDE1234F1Z5." });
  const profile = await saveProfile(
    {
      name,
      shortName,
      addressLine1: clean(b.addressLine1, 120),
      addressLine2: clean(b.addressLine2, 120),
      phone: clean(b.phone, 40),
      email,
      gstin,
      dlNo: clean(b.dlNo, 60),
    },
    req.user._id
  );
  res.json(profile);
});

router.put("/logo", requireAuth, requireRole("admin"), async (req, res) => {
  const m = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body?.dataUrl || ""));
  if (!m) return res.status(400).json({ message: "Choose a PNG or JPG image for the logo." });
  const data = Buffer.from(m[2], "base64");
  if (data.length > MAX_LOGO) return res.status(400).json({ message: "The logo is larger than 500 KB. Choose a smaller image." });
  const png = data.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const jpg = data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  if (!png && !jpg) return res.status(400).json({ message: "This file isn't a PNG or JPG image." });
  res.json(await saveProfile({ logo: data, logoType: png ? "image/png" : "image/jpeg" }, req.user._id));
});

router.delete("/logo", requireAuth, requireRole("admin"), async (req, res) => {
  const doc = await ShopProfile.findOneAndUpdate({ _id: "shop" }, { $unset: { logo: 1, logoType: 1 }, $set: { updatedBy: req.user._id } }, { new: true }).lean();
  applyShopProfile(doc || { ...SHOP, logo: null, updatedAt: new Date() });
  res.json(publicProfile());
});

export default router;
