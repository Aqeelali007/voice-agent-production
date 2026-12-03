/** The only Zoho data centres we talk to. A workspace picks a key; it never supplies a domain (SSRF). */
export const ZOHO_REGION_ENDPOINTS = {
  us: {
    accountsOrigin: "https://accounts.zoho.com",
    apiOrigin: "https://www.zohoapis.com",
  },
  eu: {
    accountsOrigin: "https://accounts.zoho.eu",
    apiOrigin: "https://www.zohoapis.eu",
  },
  in: {
    accountsOrigin: "https://accounts.zoho.in",
    apiOrigin: "https://www.zohoapis.in",
  },
  au: {
    accountsOrigin: "https://accounts.zoho.com.au",
    apiOrigin: "https://www.zohoapis.com.au",
  },
  cn: {
    accountsOrigin: "https://accounts.zoho.com.cn",
    apiOrigin: "https://www.zohoapis.com.cn",
  },
  jp: {
    accountsOrigin: "https://accounts.zoho.jp",
    apiOrigin: "https://www.zohoapis.jp",
  },
  sa: {
    accountsOrigin: "https://accounts.zoho.sa",
    apiOrigin: "https://www.zohoapis.sa",
  },
  ca: {
    accountsOrigin: "https://accounts.zohocloud.ca",
    apiOrigin: "https://www.zohoapis.ca",
  },
} as const;

export type ZohoRegion = keyof typeof ZOHO_REGION_ENDPOINTS;

export const isZohoRegion = (value: unknown): value is ZohoRegion =>
  typeof value === "string" && Object.hasOwn(ZOHO_REGION_ENDPOINTS, value);

/** Trusted endpoints and connection settings for a region, or undefined for anything not allowlisted. */
export function zohoRegionSettings(value: unknown) {
  if (!isZohoRegion(value)) return undefined;
  const { accountsOrigin, apiOrigin } = ZOHO_REGION_ENDPOINTS[value];
  return {
    region: value,
    accountsOrigin,
    apiOrigin,
    accountsDomain: new URL(accountsOrigin).hostname,
    apiDomain: new URL(apiOrigin).hostname,
  };
}
