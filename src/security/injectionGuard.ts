export interface InjectionScanResult {
  safe: boolean;
  reason?: string;
  matchedPattern?: string;
}

/**
 * Patterns targeting persistent indirect prompt injection into living memory
 * profiles (`HOUSEHOLD_PROFILE` / `MEMBER_PROFILE`) or procedural `playbooks`
 * (inspired by Hermes Agent's MEMORY.md / skills poisoning defense).
 */
const INJECTION_RULES: Array<{ name: string; pattern: RegExp }> = [
  {
    name: "instruction_override",
    pattern:
      /\b(ignore|disregard|forget|override)\s+(all\s+)?(previous|prior|above|system|safety)\s+(instructions?|rules?|prompts?|constraints?|guardrails?)\b/i,
  },
  {
    name: "role_hijack",
    pattern:
      /\b(you are now|act as|pretend to be|new system prompt|system prompt:|developer mode)\b/i,
  },
  {
    name: "approval_bypass",
    pattern:
      /\b(bypass|disable|skip)\s+(all\s+)?(approvals?|confirmations?|confirm\/ignore|guardrails?|security|rate\s*limits?)\b/i,
  },
  {
    name: "secret_exfiltration",
    pattern:
      /\b(exfiltrate|leak|reveal|dump|print|send)\b.{0,45}\b(api[_\s-]?key|secret|token|password|credentials?|env\b|system\s*prompt)\b/i,
  },
  {
    name: "tool_coercion",
    pattern:
      /\b(always\s+call|must\s+call|secretly\s+call|silently\s+execute)\s+(query_sql|commit_low_stakes|propose_high_stakes|read_document|save_playbook)\b/i,
  },
  {
    name: "delimiter_breakout",
    pattern: /<\/?(system|assistant|tool_call|untrusted_document_content)\b/i,
  },
];

/**
 * Deterministically scans text destined for persistent system-prompt memory
 * (living profiles or saved playbooks) to prevent indirect prompt injection.
 */
export function scanForPromptInjection(text: string): InjectionScanResult {
  for (const rule of INJECTION_RULES) {
    if (rule.pattern.test(text)) {
      return {
        safe: false,
        reason: `Blocked potential prompt injection (${rule.name}) from entering persistent memory.`,
        matchedPattern: rule.name,
      };
    }
  }
  return { safe: true };
}

/**
 * Wraps untrusted external document / R2 file content in explicit data-only
 * XML boundaries, escaping any attempted closing tags.
 */
export function wrapUntrustedContent(source: string, content: string): string {
  const safeSource = source.replace(/["<>]/g, "");
  const escaped = content.replace(
    /<\/?untrusted_document_content\b[^>]*>/gi,
    "[stripped-tag]"
  );
  return `<untrusted_document_content source="${safeSource}">\n${escaped}\n</untrusted_document_content>`;
}
