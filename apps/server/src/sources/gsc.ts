import { DAY, getJson, type SourceDef } from "./types";

type ServiceAccount = { client_email: string; private_key: string };

const b64url = (b: ArrayBuffer | Uint8Array | string) => {
  const bytes = typeof b === "string" ? new TextEncoder().encode(b) : b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = "";
  for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

/** Exchanges a service-account key for an access token (OAuth 2.0 JWT bearer flow, RS256). */
export async function googleAccessToken(f: typeof fetch, sa: ServiceAccount, scope: string, now = Date.now()): Promise<string> {
  const iat = Math.floor(now / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({ iss: sa.client_email, scope, aud: "https://oauth2.googleapis.com/token", iat, exp: iat + 3600 }));
  const pem = sa.private_key.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${header}.${claims}`));
  const res = await getJson<{ access_token: string }>(f, "https://oauth2.googleapis.com/token", { "content-type": "application/x-www-form-urlencoded" }, {
    method: "POST",
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${header}.${claims}.${b64url(sig)}` }),
  });
  return res.access_token;
}

type Row = { keys: string[]; clicks: number; impressions: number; position: number };

/** Weekly search queries from Google Search Console: rising and new queries become demand signals. */
export const searchConsole: SourceDef = {
  id: "gsc",
  label: "Google Search Console",
  everyMs: 7 * DAY,
  params: [{ key: "siteUrl", label: "Property", required: true, hint: "e.g. sc-domain:stableflow.ai or https://stableflow.ai/" }],
  credentials: { fields: ["serviceAccountJson"], optional: false },
  description: "Top search queries each week; new and rising ones.",
  async run({ params, credentials, cursor, now, fetch }) {
    let sa: ServiceAccount;
    try {
      sa = JSON.parse(credentials!.serviceAccountJson!) as ServiceAccount;
    } catch {
      throw new Error("service account key is not valid JSON");
    }
    const token = await googleAccessToken(fetch, sa, "https://www.googleapis.com/auth/webmasters.readonly", now);
    // Search data lags about three days.
    const end = new Date(now - 3 * DAY).toISOString().slice(0, 10);
    const start = new Date(now - 9 * DAY).toISOString().slice(0, 10);
    const site = encodeURIComponent(params.siteUrl!.trim());
    const data = await getJson<{ rows?: Row[] }>(fetch, `https://www.googleapis.com/webmasters/v3/sites/${site}/searchAnalytics/query`, { authorization: `Bearer ${token}`, "content-type": "application/json" }, {
      method: "POST",
      body: JSON.stringify({ startDate: start, endDate: end, dimensions: ["query"], rowLimit: 50 }),
    });
    const prev = (cursor?.impressions ?? {}) as Record<string, number>;
    const next: Record<string, number> = {};
    const signals = [];
    for (const r of data.rows ?? []) {
      const q = r.keys[0]!;
      next[q] = r.impressions;
      const before = prev[q];
      const rising = before === undefined ? Object.keys(prev).length > 0 : r.impressions >= before * 1.3 && r.impressions - before >= 20;
      if (!rising && Object.keys(prev).length > 0) continue;
      const trend = before === undefined ? (Object.keys(prev).length ? "new this week" : "top query") : `up from ${before}`;
      signals.push({
        kind: "search" as const,
        occurredAt: now,
        summary: `Search "${q}": ${r.impressions} impressions (${trend}), ${r.clicks} clicks, position ${r.position.toFixed(1)}`,
        url: null,
        dedupeKey: `gsc:${q}:${end}`,
        detail: null,
      });
    }
    return { signals: signals.slice(0, 20), cursor: { impressions: next } };
  },
};
