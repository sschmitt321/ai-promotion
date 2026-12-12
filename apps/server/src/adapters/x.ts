/**
 * X (Twitter) API v2 with OAuth 1.0a user context, which does not expire and suits a
 * project account. Credentials come decrypted from the publisher only.
 */
import type { PostMetrics, PublishAdapter, PublishRequest, PublishResult } from "./types";

export type XCredentials = { apiKey: string; apiSecret: string; accessToken: string; accessSecret: string };

const enc = (s: string) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

async function hmacSha1(key: string, data: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data)));
  let s = "";
  for (const b of sig) s += String.fromCharCode(b);
  return btoa(s);
}

/** OAuth 1.0a header. JSON bodies are not part of the signature base string. */
export async function oauthHeader(
  creds: XCredentials,
  method: string,
  url: string,
  opts: { nonce?: string; timestamp?: string; formParams?: Record<string, string> } = {},
): Promise<string> {
  const u = new URL(url);
  const oauth: Record<string, string> = {
    oauth_consumer_key: creds.apiKey,
    oauth_nonce: opts.nonce ?? crypto.randomUUID().replace(/-/g, ""),
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: opts.timestamp ?? String(Math.floor(Date.now() / 1000)),
    oauth_token: creds.accessToken,
    oauth_version: "1.0",
  };
  const params: [string, string][] = [...Object.entries(oauth), ...[...u.searchParams.entries()], ...Object.entries(opts.formParams ?? {})];
  const paramString = params
    .map(([k, v]) => [enc(k), enc(v)] as const)
    .sort(([a, av], [b, bv]) => (a === b ? (av < bv ? -1 : 1) : a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const base = [method.toUpperCase(), enc(`${u.origin}${u.pathname}`), enc(paramString)].join("&");
  const signature = await hmacSha1(`${enc(creds.apiSecret)}&${enc(creds.accessSecret)}`, base);
  const header = { ...oauth, oauth_signature: signature };
  return "OAuth " + Object.entries(header).map(([k, v]) => `${enc(k)}="${enc(v)}"`).join(", ");
}

export class XAdapter implements PublishAdapter {
  id = "x";
  constructor(
    private creds: XCredentials,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  private async call(method: string, url: string, body?: unknown) {
    const res = await this.fetchImpl(url, {
      method,
      headers: { authorization: await oauthHeader(this.creds, method, url), ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`X API ${res.status}: ${text.slice(0, 300)}`);
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  }

  async publish(req: PublishRequest): Promise<PublishResult> {
    const out = (await this.call("POST", "https://api.x.com/2/tweets", { text: req.body })) as { data?: { id: string } };
    const id = out.data?.id;
    if (!id) throw new Error("X API returned no post id");
    return { externalId: id, url: `https://x.com/i/web/status/${id}` };
  }

  async remove(externalId: string) {
    await this.call("DELETE", `https://api.x.com/2/tweets/${externalId}`);
  }

  /** Owned posts under 30 days old also report link clicks; older ones fall back to public numbers. */
  async metrics(externalIds: string[]): Promise<Record<string, PostMetrics>> {
    const out: Record<string, PostMetrics> = {};
    for (let i = 0; i < externalIds.length; i += 100) {
      const ids = externalIds.slice(i, i + 100).join(",");
      type Tweet = { id: string; public_metrics?: Record<string, number>; non_public_metrics?: Record<string, number> };
      let data: Tweet[] | undefined;
      try {
        data = ((await this.call("GET", `https://api.x.com/2/tweets?ids=${ids}&tweet.fields=public_metrics,non_public_metrics`)) as { data?: Tweet[] }).data;
      } catch {
        data = ((await this.call("GET", `https://api.x.com/2/tweets?ids=${ids}&tweet.fields=public_metrics`)) as { data?: Tweet[] }).data;
      }
      for (const t of data ?? []) {
        const pm = t.public_metrics ?? {};
        const np = t.non_public_metrics ?? {};
        out[t.id] = {
          impressions: pm.impression_count ?? np.impression_count ?? null,
          clicks: np.url_link_clicks ?? null,
          engagements: (pm.like_count ?? 0) + (pm.retweet_count ?? 0) + (pm.reply_count ?? 0) + (pm.quote_count ?? 0) + (pm.bookmark_count ?? 0),
          raw: { ...pm, ...np },
        };
      }
    }
    return out;
  }

  async test() {
    const out = (await this.call("GET", "https://api.x.com/2/users/me")) as { data?: { username: string } };
    return out.data?.username ? `@${out.data.username}` : "connected";
  }
}
