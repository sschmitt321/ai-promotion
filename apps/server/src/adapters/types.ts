/** A publishing adapter (PRD §9.2): check, publish, backfill and metrics. M1 implements publish and test. */
export type PublishRequest = { title: string | null; body: string };
export type PublishResult = { externalId: string; url: string };

export interface PublishAdapter {
  id: string;
  publish(req: PublishRequest): Promise<PublishResult>;
  remove?(externalId: string): Promise<void>;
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
