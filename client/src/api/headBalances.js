import api from "./client";

// Opening Entry / Closing Entry for Sales, Purchase and Expense heads.
export function listHeads() {
  return api.get("/head-balances/heads").then((r) => r.data);
}

export function headSummary(params) {
  return api.get("/head-balances/summary", { params }).then((r) => r.data);
}

export function headHistory(params) {
  return api.get("/head-balances/history", { params }).then((r) => r.data);
}

export function createHeadEntry(data) {
  return api.post("/head-balances", data).then((r) => r.data);
}

export function updateHeadEntry(id, data) {
  return api.put(`/head-balances/${id}`, data).then((r) => r.data);
}

export function deleteHeadEntry(id) {
  return api.delete(`/head-balances/${id}`).then((r) => r.data);
}
