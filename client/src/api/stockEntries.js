import api from "./client";
import { downloadFile, reportFileName } from "../utils/downloadFile";

// Stock Entry: manual entry, Excel template / upload, and its report.
// See server/src/routes/stockEntries.js.

export function addStockEntry(data) {
  return api.post("/stock-entries", data).then((r) => r.data);
}

// { rows, byProduct, byCategory, categories, totals }
export function getStockEntryReport(params) {
  return api.get("/stock-entries", { params }).then((r) => r.data);
}

export function exportStockEntryReport(format, params) {
  return downloadFile("/stock-entries/export", { ...params, format }, reportFileName("GuganMedicals_Stock_Entry_Report", format));
}

export function downloadStockTemplate() {
  return downloadFile("/stock-entries/template", {}, "GuganMedicals_Stock_Entry_Template.xlsx");
}

// Checks the file's rows; nothing is saved.
export function checkStockUpload(body) {
  return api.post("/stock-entries/import/check", body, { timeout: 120_000 }).then((r) => r.data);
}

// Saves the file's valid rows. Large files take a while.
export function importStockUpload(body) {
  return api.post("/stock-entries/import", body, { timeout: 600_000 }).then((r) => r.data);
}

export function listStockImports() {
  return api.get("/stock-entries/imports").then((r) => r.data);
}

export function getStockImport(id) {
  return api.get(`/stock-entries/imports/${id}`).then((r) => r.data);
}
