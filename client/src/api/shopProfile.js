import api, { API_URL } from "./client";

// Settings > Shop Profile - see server/src/routes/shopProfile.js.

export function getShopProfile() {
  return api.get("/shop-profile").then((r) => r.data);
}

export function saveShopProfile(data) {
  return api.put("/shop-profile", data).then((r) => r.data);
}

// `dataUrl`: "data:image/png;base64,..." (PNG or JPEG, max 500 KB).
export function uploadShopLogo(dataUrl) {
  return api.put("/shop-profile/logo", { dataUrl }).then((r) => r.data);
}

export function removeShopLogo() {
  return api.delete("/shop-profile/logo").then((r) => r.data);
}

// The logo's address; `version` changes whenever the profile is saved, so a
// new logo is never hidden by the browser's cache.
export const shopLogoUrl = (version = 0) => `${API_URL}/shop-profile/logo?v=${version}`;
