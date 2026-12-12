export type Env = {
  DB: D1Database;
  /** "dev" | "preview" | "production". Dev accepts the X-Dev-User header instead of Cloudflare Access. */
  ENVIRONMENT: string;
  /** e.g. "myteam.cloudflareaccess.com" */
  ACCESS_TEAM_DOMAIN?: string;
  /** Cloudflare Access application audience tag. */
  ACCESS_AUD?: string;
  /** Comma-separated emails that are always system admins (bootstraps the first admin). */
  BOOTSTRAP_ADMIN_EMAILS?: string;
  /** Default provider. */
  DEEPSEEK_API_KEY?: string;
  /** Only needed when a model override names a claude-* model. */
  ANTHROPIC_API_KEY?: string;
  /** Default model for agents; per-project overrides live in projects.agent_config. */
  DEFAULT_MODEL?: string;
  /** 32 random bytes, base64. Encrypts channel credentials (S-2). */
  MASTER_KEY?: string;
  /** Price per post read through the X API, for the project budget. Check it in the X developer portal. */
  X_READ_USD?: string;
};
