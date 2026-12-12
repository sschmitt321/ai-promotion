import { DAY, getJson, type SourceDef } from "./types";

type Summary = { name?: string; total24h?: number | null; total7d?: number | null; total30d?: number | null; change_1d?: number | null; change_7d?: number | null };

const fmt = (n: number) => (Math.abs(n) >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : Math.abs(n) >= 1e6 ? `$${(n / 1e6).toFixed(2)}M` : `$${Math.round(n).toLocaleString("en-US")}`);

/**
 * Daily numbers from DefiLlama's public API: TVL, or a volume/fees summary. A signal is
 * recorded when the number moves by more than the threshold since the last signal, and once a week regardless.
 */
export const defillama: SourceDef = {
  id: "defillama",
  label: "DefiLlama",
  everyMs: DAY,
  params: [
    { key: "slug", label: "Protocol slug", required: true, hint: "As in defillama.com/protocol/<slug>" },
    { key: "metric", label: "Metric", hint: "tvl (default), dexs, fees, or derivatives" },
    { key: "threshold", label: "Change threshold %", hint: "Default 10" },
  ],
  credentials: { fields: [], optional: true },
  description: "TVL or volume, with notable changes.",
  async run({ params, cursor, now, fetch }) {
    const slug = params.slug!.trim();
    const metric = (params.metric || "tvl").trim();
    const threshold = Number(params.threshold || 10) / 100;
    let value: number;
    let label: string;
    if (metric === "tvl") {
      const v = await getJson<number>(fetch, `https://api.llama.fi/tvl/${encodeURIComponent(slug)}`);
      if (typeof v !== "number") throw new Error("unexpected TVL response");
      value = v;
      label = "TVL";
    } else if (["dexs", "fees", "derivatives"].includes(metric)) {
      const s = await getJson<Summary>(fetch, `https://api.llama.fi/summary/${metric}/${encodeURIComponent(slug)}?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true`);
      if (typeof s.total24h !== "number") throw new Error("no 24h figure in the response");
      value = s.total24h;
      label = metric === "fees" ? "24h fees" : "24h volume";
    } else throw new Error(`unknown metric ${metric}`);

    // E-1 cards read the latest value and the one from about a week before.
    const rolled = now - Number(cursor?.weekAt ?? 0) >= 7 * DAY;
    const card = {
      current: value,
      currentAt: now,
      weekAgo: rolled ? (typeof cursor?.current === "number" ? cursor.current : null) : (cursor?.weekAgo ?? null),
      weekAt: rolled ? now : cursor?.weekAt,
    };
    const last = typeof cursor?.value === "number" ? (cursor.value as number) : null;
    const lastAt = typeof cursor?.at === "number" ? (cursor.at as number) : 0;
    const change = last ? (value - last) / last : null;
    const weekly = now - lastAt >= 7 * DAY;
    if (last !== null && !weekly && change !== null && Math.abs(change) < threshold) return { signals: [], cursor: { ...cursor, ...card } };
    const day = new Date(now).toISOString().slice(0, 10);
    const delta = change === null ? "" : ` (${change >= 0 ? "+" : ""}${(change * 100).toFixed(1)}% since ${new Date(lastAt).toISOString().slice(0, 10)})`;
    return {
      signals: [
        {
          kind: "metric",
          occurredAt: now,
          summary: `${slug} ${label}: ${fmt(value)}${delta}`,
          url: `https://defillama.com/protocol/${encodeURIComponent(slug)}`,
          dedupeKey: `llama:${slug}:${metric}:${day}`,
          detail: JSON.stringify({ metric, value, previous: last }),
        },
      ],
      cursor: { value, at: now, ...card },
    };
  },
};
