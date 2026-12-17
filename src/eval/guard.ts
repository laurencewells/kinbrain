/** Dev-only eval guard helpers. Eval features are active only when EVAL_MODE === "1". */

export const EVAL_UPLOAD_PREFIX = "_eval_uploads";

const EVAL_FAMILY_RE = /^eval-[a-z0-9-]{1,80}$/;
const MEMBER_KEY_RE = /^[a-z0-9_-]{1,40}$/;

export function isEvalEnabled(env: { EVAL_MODE?: string }): boolean {
  return env.EVAL_MODE === "1";
}

export function isEvalFamilyId(id: string): boolean {
  return EVAL_FAMILY_RE.test(id);
}

export function encodeEvalRecipient(familyId: string, memberKey: string): string {
  return `${familyId}~${memberKey}`;
}

export function parseEvalRecipient(
  id: string,
): { familyId: string; memberKey: string } | null {
  const idx = id.indexOf("~");
  if (idx < 0) return null;
  const familyId = id.slice(0, idx);
  const memberKey = id.slice(idx + 1);
  if (!isEvalFamilyId(familyId) || !MEMBER_KEY_RE.test(memberKey)) return null;
  return { familyId, memberKey };
}
