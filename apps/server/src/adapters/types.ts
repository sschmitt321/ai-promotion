/** A publishing adapter (PRD §9.2): check, publish, backfill and metrics. M1 implements publish and test. */
export type PublishRequest = { title: string | null; body: string };
/** pending: the post exists but is not live yet (website: the pull request still has to merge). */
export type PublishResult = { externalId: string; url: string; pending?: boolean };
/** E-2 numbers for one post. null = the channel does not report it. X numbers come from twitterapi.io. */
export type PostMetrics = { impressions: number | null; clicks: number | null; engagements: number; raw: Record<string, number> };

export interface PublishAdapter {
  id: string;
  publish(req: PublishRequest): Promise<PublishResult>;
  remove?(externalId: string): Promise<void>;
  /** Channels whose publish returns pending (website) report progress here. */
  checkMerge?(externalId: string): Promise<{ state: "merged"; url: string } | { state: "waiting" | "failed"; reason: string }>;
  /** "Test connection" (§9.3): returns the account name on success. */
  test(): Promise<string>;
}

/** Preview and dev environments record instead of sending (PRD §11.1). */
export class DryRunAdapter implements PublishAdapter {
  constructor(public id: string) {}
  async publish(): Promise<PublishResult> {
    const externalId = `dry-${crypto.randomUUID()}`;
    return { externalId, url: `dry-run://${this.id}/${externalId}` };
  }
  async remove() {}
  async test() {
    return "dry run";
  }
}
