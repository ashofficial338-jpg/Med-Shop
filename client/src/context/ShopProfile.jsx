import { createContext, useContext, useEffect, useState } from "react";
import { BRAND, CONTACT } from "../config/brand";
import { getShopProfile, shopLogoUrl } from "../api/shopProfile";
import { useLiveRefresh } from "./LiveSync";
import { setDownloadPrefix } from "../utils/downloadFile";

// The Shop Profile (Settings > Shop Profile) for every screen: the shop name
// in the header, logo, login page, dashboard, public homepage and download
// file names. It is kept in the browser so the right name shows at once, then
// refreshed from the server - and again whenever an Admin saves it.
//
// BRAND and CONTACT (config/brand.js) are updated in place, so code that
// reads them gets the saved values; components that show them call
// useShopProfile() so they re-render when the profile changes.

const KEY = "shop-profile";
const ShopProfileContext = createContext(null);

function apply(p) {
  if (!p?.name) return;
  BRAND.name = p.name;
  BRAND.shortName = p.shortName;
  CONTACT.phone = p.phone || "";
  CONTACT.email = p.email || "";
  CONTACT.addressLine1 = p.addressLine1 || "";
  CONTACT.addressLine2 = p.addressLine2 || "";
  setDownloadPrefix(p.name);
}

function cached() {
  try {
    return JSON.parse(localStorage.getItem(KEY) || "null");
  } catch {
    return null;
  }
}

const initial = cached();
apply(initial);

export function ShopProfileProvider({ children }) {
  const [profile, setProfile] = useState(initial);

  const applyProfile = (p) => {
    if (!p?.name) return;
    apply(p);
    setProfile(p);
    try {
      localStorage.setItem(KEY, JSON.stringify(p));
    } catch {
      // storage blocked: the profile still applies for this visit
    }
  };
  const refresh = () => getShopProfile().then(applyProfile).catch(() => {});

  useEffect(() => {
    refresh();
  }, []);
  useLiveRefresh(["shop-profile"], refresh);

  return <ShopProfileContext.Provider value={{ profile, refresh, applyProfile }}>{children}</ShopProfileContext.Provider>;
}

// { profile, refresh, applyProfile, logoUrl } - logoUrl is null while the built-in logo applies.
export function useShopProfile() {
  const ctx = useContext(ShopProfileContext) || { profile: initial, refresh: () => {}, applyProfile: () => {} };
  const p = ctx.profile;
  return { ...ctx, logoUrl: p?.hasLogo ? shopLogoUrl(p.logoVersion) : null };
}
