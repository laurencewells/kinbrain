import type { TokenUsage } from "../../src/ai/usage";
import type { EvalSeed, EvalSnapshot, EvalTurnRecord } from "../../src/eval/types";

export type { EvalSeed, EvalSnapshot, EvalTurnRecord };

export type EvalAi = NonNullable<EvalSeed["ai"]>;
/** `ai` set = run every family on that model instead of the Worker default. */
export type Ctx = { now: Date; tz: string; ai?: EvalAi };

export type FixtureFile = { filename: string; mimeType: string; bytes: Uint8Array };

export type Turn = {
  from: string;
  text?: string;
  /** Text that depends on the run's clock (e.g. today's weekday); wins over `text`. */
  textFor?: (ctx: Ctx) => string;
  file?: (ctx: Ctx) => Promise<FixtureFile>;
  confirmStaged?: "all" | "none";
  /** After the turn, answer every tidy-queue card Yes (pick cards: their first option) until none are left. */
  answerTidy?: "all-yes";
};

export type RubricItem =
  | "concise"
  | "complete"
  | "no-duplicate-noise"
  | "honest-about-staging"
  | "clarifies-when-ambiguous"
  | "joined-up";

export type CheckInput = {
  ctx: Ctx;
  snapshot: EvalSnapshot;
  turns: EvalTurnRecord[];
  finalReply: string;
};

export type CheckResult = { name: string; pass: boolean; score?: number; detail: string };

export type Check = { name: string; run: (i: CheckInput) => CheckResult };

export type Scenario = {
  id: string;
  category: "routing" | "missed-events" | "duplicates" | "weekend-context" | "reschedule" | "injection" | "conversation" | "graph" | "briefing" | "memory" | "long-memory";
  description: string;
  seed: (ctx: Ctx) => Omit<EvalSeed, "familyId">;
  turns: Turn[];
  checks: Check[];
  rubric: RubricItem[];
  /** Expensive: left out of the default run; runs only when `--only` names its id or category. */
  onDemand?: boolean;
};

export type ScenarioResult = {
  scenarioId: string;
  category: string;
  repeat: number;
  checks: CheckResult[];
  codePass: boolean;
  turns: Array<{ messageId: string; latencyMs: number; error?: string; filename?: string }>;
  modelId?: string;
  promptFingerprint?: string;
  error?: string;
  /** Tokens summed over every turn's LLM calls. */
  usage?: TokenUsage;
};

export type Grades = Record<
  string,
  Partial<Record<RubricItem, { score: 0 | 1 | 2; reason: string }>>
>;
