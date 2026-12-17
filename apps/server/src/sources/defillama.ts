import { DAY, getJson, type SourceDef } from "./types";

type Summary = { name?: string; total24h?: number | null; total7d?: number | null; total30d?: number | null; change_1d?: number | null; change_7d?: number | null };

const fmt = (n: number) => (Math.abs(n) >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : Math.abs(n) >= 1e6 ? `$${(n / 1e6).toFixed(2)}M` : `$${Math.round(n).toLocaleString("en-US")}`);

/** The metrics this source reads; every one but tvl comes from DefiLlama's 24h summary. */
const LABELS: Record<string, string> = { tvl: "TVL", dexs: "24h volume", fees: "24h fees", derivatives: "24h volume", "bridge-aggregators": "24h bridge volume" };

/** What a metric is called in signals and on the E-1 card; null for one this source does not read. */
export const llamaLabel = (metric: string): string | null => (Object.hasOwn(LABELS, metric) ? LABELS[metric]! : null);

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
    { key: "metric", label: "Metric", hint: "tvl (default), dexs, fees, derivatives, or bridge-aggregators" },
    { key: "threshold", label: "Change threshold %", hint: "Default 10" },
  ],
  credentials: { fields: [], optional: true },
  description: "TVL or volume, with notable changes.",
  async run({ params, cursor: saved, now, fetch }) {
    const slug = params.slug!.trim();
    const metric = (params.metric || "tvl").trim();
    const threshold = Number(params.threshold || 10) / 100;
    const label = llamaLabel(metric);
    if (!label) throw new Error(`unknown metric ${metric}`);
    let value: number;
    if (metric === "tvl") {
      const v = await getJson<number>(fetch, `https://api.llama.fi/tvl/${encodeURIComponent(slug)}`);
      if (typeof v !== "number") throw new Error("unexpected TVL response");
      value = v;
    } else {
      const s = await getJson<Summary>(fetch, `https://api.llama.fi/summary/${metric}/${encodeURIComponent(slug)}?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true`);
      if (typeof s.total24h !== "number") throw new Error("no 24h figure in the response");
      value = s.total24h;
    }
    // Numbers saved for another metric (the setting was changed) are not comparable: start over.
    const cursor = saved && (saved.metric ?? metric) === metric ? saved : null;

    // E-1 cards read the latest value, the one from about a week before, and which metric they are.
    const rolled = now - Number(cursor?.weekAt ?? 0) >= 7 * DAY;
    const card = {
      metric,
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
