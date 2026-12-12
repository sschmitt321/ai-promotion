import { defillama } from "./defillama";
import { github } from "./github";
import { searchConsole } from "./gsc";
import { hackerNews } from "./hn";
import { notion } from "./notion";
import type { SourceDef } from "./types";
import { zendesk } from "./zendesk";

/** First-version automatic sources (§9.1). Support logs come from Zendesk or are pasted by hand (services/support.ts). */
export const SOURCES: Record<string, SourceDef> = Object.fromEntries([github, notion, defillama, searchConsole, hackerNews, zendesk].map((s) => [s.id, s]));

export function getSource(id: string): SourceDef | undefined {
  return SOURCES[id];
}
