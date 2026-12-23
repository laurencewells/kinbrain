import type { JobMessage } from "./backup/transport";

export type SecretBinding = string | SecretsStoreSecret;

/**
 * Runtime secrets supported either via Cloudflare Secrets Store
 * (`secrets_store_secrets` in `wrangler.jsonc`) or Worker secrets
 * (`wrangler secret put` / `.dev.vars`).
 */
export interface KinbrainSecrets {
  GOOGLE_GENERATIVE_AI_API_KEY: SecretBinding;
  TELEGRAM_BOT_TOKEN: SecretBinding;
  TELEGRAM_WEBHOOK_SECRET: SecretBinding;
  ADMIN_API_TOKEN: SecretBinding;
  BYOK_ENCRYPTION_KEY: SecretBinding;
  CF_ACCESS_TEAM_DOMAIN: SecretBinding;
  CF_ACCESS_AUD: SecretBinding;
  AUTH_PEPPER: SecretBinding;
  RESEND_API_KEY: SecretBinding;
  /** Base64url-encoded 32-byte P-256 private scalar `d` for W3C Web Push (VAPID). */
  VAPID_PRIVATE_KEY: SecretBinding;
}

export interface WorkersAiRunner {
  run(model: string, inputs: Record<string, unknown>): Promise<unknown>;
}

export interface KinbrainVars {
  /** Doorbell queue for backup/restore job steps; absent where the queue is not configured. */
  JOBS_QUEUE?: Queue<JobMessage>;
  AI?: WorkersAiRunner;
  /** Static assets (`public/`): the Flutter web build lives under `/app/`. */
  ASSETS?: Fetcher;
  /** Dev-only (env.dev). Eval endpoints/adapter active only when exactly "1". */
  EVAL_MODE?: string;
  /** Dev-only Worker secret: Anthropic key for eval model comparisons (`seed.ai`). Never set on prod. */
  EVAL_ANTHROPIC_API_KEY?: string;
  /** Dev-only Worker secrets: an OpenAI-compatible endpoint (e.g. Databricks) for eval model comparisons. Never set on prod. */
  EVAL_OPENAI_API_KEY?: string;
  EVAL_OPENAI_BASE_URL?: string;
  /** Optional JSON object of extra request headers for EVAL_OPENAI_BASE_URL (e.g. {"X-Databricks-Org-Id":"..."}). */
  EVAL_OPENAI_HEADERS?: string;
  /** Optional public origin override (e.g. `https://kinbrain.example.com`). */
  PUBLIC_BASE_URL?: string;
  /** Optional opt-in (`"true"`) to keep static `ADMIN_API_TOKEN` active alongside Cloudflare Access. */
  ALLOW_ADMIN_TOKEN_WITH_CF_ACCESS?: string;
  /** Sender address for branded mobile login OTP emails via Resend. */
  RESEND_FROM?: string;
  /** Optional reply-to address for outbound OTP emails. */
  RESEND_REPLY_TO?: string;
  /**
   * How sign-in codes reach people: unset or `"email"` sends them with Resend;
   * `"console"` prints them to the server log instead (local, self-run installs
   * with no email service). Never set `"console"` on an install reachable from the internet.
   */
  SIGNIN_CODE_DELIVERY?: string;
  /** Public brand/app name shown on `/`, `/privacy`, `/terms`, emails, and feeds (default `"Kinbrain"`). */
  APP_NAME?: string;
  /** Optional operator/host name shown on `/privacy` and `/terms`. */
  OPERATOR_NAME?: string;
  /** Daily AI token allowance per household (unset or "0" = no limit). Ops can override per household. */
  AI_DAILY_TOKEN_ALLOWANCE?: string;
  /** "true" serves the legacy /admin and /debug routes (self-hosting and dev only). */
  LEGACY_ADMIN_ROUTES?: string;
  /** "true" serves the public landing page (`/`, `/privacy`, `/terms`). Default ("false"/unset) redirects `/` straight to `/app/`. */
  PUBLIC_LANDING?: string;
  /**
   * "true" when this install is a hosted service run for other households: the app then shows the
   * staff-access card (what staff did, and letting support help for 24 hours). Default ("false"/unset)
   * is a self-run install, where the household is its own operator and the card is hidden.
   */
  HOSTED_SERVICE?: string;
  /** Base64url-encoded 65-byte uncompressed P-256 public key for W3C Web Push (VAPID). */
  VAPID_PUBLIC_KEY?: string;
  /** Optional VAPID `sub` claim (e.g. `mailto:you@example.com` or `https://...`); defaults to `PUBLIC_BASE_URL`. */
  VAPID_SUBJECT?: string;
}

export type KinbrainEnv = Omit<Env, keyof KinbrainSecrets | keyof KinbrainVars> &
  Partial<KinbrainSecrets> &
  KinbrainVars;

/**
 * Resolves either a classic Worker secret string or a Cloudflare Secrets Store binding.
 */
export async function resolveSecret(
  binding: SecretBinding | undefined
): Promise<string | undefined> {
  if (!binding) {
    return undefined;
  }
  if (typeof binding === "string") {
    return binding;
  }
  const value = await binding.get();
  return value || undefined;
}
