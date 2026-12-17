import type { KinbrainEnv } from "./env";

/**
 * Default public name for the self-hosted family assistant.
 * Override per deployment via the `APP_NAME` environment variable in wrangler config
 * (e.g. `"APP_NAME": "Hearth"` to give your deployment its own name).
 */
export const DEFAULT_APP_NAME = "Kinbrain";

export function resolveAppName(env?: Pick<KinbrainEnv, "APP_NAME">): string {
  const custom = env?.APP_NAME?.trim();
  return custom ? custom : DEFAULT_APP_NAME;
}

export function resolveOperatorName(
  env?: Pick<KinbrainEnv, "OPERATOR_NAME">
): string | undefined {
  const custom = env?.OPERATOR_NAME?.trim();
  return custom ? custom : undefined;
}
