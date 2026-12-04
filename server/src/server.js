import "./tz.js"; // must stay first - see tz.js
import "dotenv/config";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import express from "express";
// Express 4 doesn't catch errors thrown in async route handlers - they become
// unhandled rejections that crash the whole process. This routes them to the
// error handler below instead, so one bad request returns a 500, not a 502.
import "express-async-errors";
import cors from "cors";
import morgan from "morgan";
import { connectDB } from "./config/db.js";
import { syncBatchLocations } from "./utils/syncBatchLocations.js";
import { ensureOptionalIndexes } from "./utils/optionalIndexes.js";
import authRoutes from "./routes/auth.js";
import profileRoutes from "./routes/profile.js";
import usersRoutes from "./routes/users.js";
import categoriesRoutes from "./routes/categories.js";
import productsRoutes from "./routes/products.js";
import racksRoutes from "./routes/racks.js";
import vendorsRoutes from "./routes/vendors.js";
import purchasesRoutes from "./routes/purchases.js";
import stockLedgerRoutes from "./routes/stockLedger.js";
import purchaseOrdersRoutes from "./routes/purchaseOrders.js";
import purchaseReturnsRoutes from "./routes/purchaseReturns.js";
import { backfillPiNumbers } from "./utils/purchaseOrders.js";
import customersRoutes from "./routes/customers.js";
import salesRoutes from "./routes/sales.js";
import expensesRoutes from "./routes/expenses.js";
import dashboardRoutes from "./routes/dashboard.js";
import daybookRoutes from "./routes/daybook.js";
import reportsRoutes from "./routes/reports.js";
import publicRoutes from "./routes/public.js";
import invoiceArchiveRoutes from "./routes/invoiceArchive.js";
import importsRoutes from "./routes/imports.js";
import stockEntriesRoutes from "./routes/stockEntries.js";
import shopProfileRoutes from "./routes/shopProfile.js";
import { loadShopProfile } from "./utils/shopProfile.js";
import maintenanceRoutes from "./routes/maintenance.js";
import headBalancesRoutes from "./routes/headBalances.js";
import { announceChanges, eventsRoute } from "./utils/liveEvents.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();

// The frontend is deployed separately, so its origin must be allowed here.
// CORS_ORIGIN is a comma-separated list of extra frontend URLs (e.g.
// "https://med-shop-web.onrender.com"). Any localhost port is always allowed,
// since Vite moves to 5174, 5175, ... when 5173 is already in use, and so is
// the production Vercel frontend, so a missing/misset CORS_ORIGIN on the host
// can't block logins.
const allowedOrigins = [
  // Local dev, including opening Vite from another device on the same network
  // (10.x.x.x, 172.16-31.x.x, 192.168.x.x).
  /^http:\/\/(localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|192\.168\.\d+\.\d+):\d+$/,
  "https://med-frontend-three.vercel.app",
  "https://med-shop-lac.vercel.app",
  "https://med-shop-delta.vercel.app",
  ...(process.env.CORS_ORIGIN?.split(",").map((o) => o.trim().replace(/\/$/, "")).filter(Boolean) ?? []),
];
const corsOptions = {
  origin: allowedOrigins,
  credentials: true,
  methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
  exposedHeaders: ["Content-Disposition"], // the file name of a download
  optionsSuccessStatus: 204,
};
app.use(cors(corsOptions));
// Answer every preflight up front, before auth or any route can reject it.
app.options("*", cors(corsOptions));
// Large enough for an Excel upload of thousands of rows (routes/imports.js).
app.use(express.json({ limit: "15mb" }));
app.use(morgan("dev"));
app.use("/uploads", express.static(path.join(__dirname, "..", "uploads")));

// RENDER_GIT_COMMIT is set by Render on each deploy - lets anyone confirm which commit is live without logging in.
app.get("/api/health", (req, res) => res.json({ status: "ok", commit: (process.env.RENDER_GIT_COMMIT || "local").slice(0, 7) }));

// Live updates: the change stream, and a notice after every saved change.
app.get("/api/events", ...eventsRoute);
app.use("/api", announceChanges);

app.use("/api/auth", authRoutes);
app.use("/api/profile", profileRoutes);
app.use("/api/users", usersRoutes);
app.use("/api/categories", categoriesRoutes);
app.use("/api/products", productsRoutes);
app.use("/api/racks", racksRoutes);
app.use("/api/vendors", vendorsRoutes);
app.use("/api/purchases", purchasesRoutes);
app.use("/api/stock-ledger", stockLedgerRoutes);
app.use("/api/stock-entries", stockEntriesRoutes);
app.use("/api/shop-profile", shopProfileRoutes);
app.use("/api/purchase-orders", purchaseOrdersRoutes);
app.use("/api/purchase-returns", purchaseReturnsRoutes);
app.use("/api/customers", customersRoutes);
app.use("/api/sales", salesRoutes);
app.use("/api/expenses", expensesRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/day-book", daybookRoutes);
app.use("/api/reports", reportsRoutes);
app.use("/api/public", publicRoutes);
app.use("/api/invoice-archive", invoiceArchiveRoutes);
app.use("/api/imports", importsRoutes);
app.use("/api/maintenance", maintenanceRoutes);
app.use("/api/head-balances", headBalancesRoutes);

// In a single combined deploy this same process also serves the built React
// app, under the same origin as the API, so no CORS setup or separate
// frontend host is needed. When the frontend is deployed as its own static
// site (client/dist is never built into this service), this block simply
// finds nothing at clientDist and is skipped - the API keeps working on its
// own for a separately-hosted frontend using CORS_ORIGIN + VITE_API_URL.
const clientDist = path.join(__dirname, "..", "..", "client", "dist");
if (process.env.NODE_ENV === "production" && fs.existsSync(path.join(clientDist, "index.html"))) {
  app.use(express.static(clientDist));
  app.get(/^(?!\/api|\/uploads).*/, (req, res) => {
    res.sendFile(path.join(clientDist, "index.html"));
  });
}

app.use((req, res) => {
  res.status(404).json({ message: "No records found." });
});

app.use((err, req, res, next) => {
  // A download that fails part-way can only be cut off; one that fails before
  // it starts answers with a message, not under the file's headers.
  if (res.headersSent) {
    console.error(err);
    return next(err);
  }
  res.removeHeader("Content-Disposition");
  res.removeHeader("Content-Type");
  // A malformed id in the URL (e.g. an old or mistyped link) is a missing
  // record, not a server fault; a model rule that rejects the input is the
  // user's to fix. Everything else is a real error.
  if (err?.name === "CastError") return res.status(404).json({ message: "No records found." });
  if (err?.name === "ValidationError") {
    const first = Object.values(err.errors || {})[0];
    return res.status(400).json({ message: first?.message || "Please check the details and try again." });
  }
  if (err?.type === "entity.parse.failed") return res.status(400).json({ message: "Please check the details and try again." });
  console.error(err);
  res.status(500).json({ message: "Something went wrong. Please try again." });
});

const PORT = process.env.PORT || 5000;

// Fail at startup (visible in the host's deploy logs) rather than on the
// first login, when a missing secret would otherwise surface as a 500.
const missingEnv = ["MONGO_URI", "JWT_SECRET"].filter((key) => !process.env[key]);
if (missingEnv.length) {
  console.error(`Missing required environment variables: ${missingEnv.join(", ")}`);
  process.exit(1);
}
// Every token is signed with JWT_SECRET: it must stay the same across
// deploys and restarts (set it once in the host's environment, never
// generate it at startup), or every signed-in user gets 401s.
if (process.env.JWT_SECRET.length < 32) {
  console.warn("JWT_SECRET is shorter than 32 characters - use a long random value.");
}

connectDB()
  // The Shop Profile is read before the first request, so the first bill
  // already carries the saved name and number format.
  .then(() => loadShopProfile().catch((e) => console.error("Shop profile load failed:", e.message)))
  .then(() => {
    // 0.0.0.0 so the host's router (Render) can reach it, not just localhost.
    app.listen(PORT, "0.0.0.0", () => console.log(`Server running on port ${PORT}`));
    syncBatchLocations().catch((e) => console.error("Rack location sync failed:", e.message));
    ensureOptionalIndexes().catch((e) => console.error("Optional-field index update failed:", e.message));
    backfillPiNumbers().catch((e) => console.error("Purchase invoice numbering failed:", e.message));
  })
  .catch((err) => {
    console.error("Failed to connect to MongoDB:", err.message);
    process.exit(1);
  });
