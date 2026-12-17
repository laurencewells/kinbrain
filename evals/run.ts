import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EvalClient, TurnTimeoutError } from "./lib/client";
import { weekdaysConsistent } from "./lib/checks";
import { renderReview, writeResults, writeReview } from "./lib/output";
import type {
  CheckResult,
  Ctx,
  EvalAi,
  EvalSnapshot,
  EvalTurnRecord,
  Scenario,
  ScenarioResult,
} from "./lib/types";

const DEFAULT_CONCURRENCY = 4;
/** The pipeline's generic error reply — usually a provider quota/rate-limit, not agent behaviour. */
export const SNAG_REPLY = /temporary snag/i;
/** After a turn times out, keep polling this long so a still-running turn can finish before cleanup. */
export const TURN_GRACE_MS = 90_000;
const SCENARIOS_MODULE = "./scenarios/index";

export interface ScenarioRun {
  result: ScenarioResult;
  review: string;
}

function replyText(turn: EvalTurnRecord | undefined): string {
  if (!turn) return "";
  return turn.replies
    .filter((r) => r.kind === "text" || r.kind === "buttons" || r.kind === "edit")
    .map((r) => r.body)
    .join("\n");
}

export async function runScenario(
  client: EvalClient,
  scenario: Scenario,
  ctx: Ctx,
  familyId: string,
  repeat = 0,
  graceMs = TURN_GRACE_MS
): Promise<ScenarioRun> {
  // Turn text that depends on the run's clock is fixed once, so the review shows what was sent.
  scenario = {
    ...scenario,
    turns: scenario.turns.map((t) => (t.textFor ? { ...t, text: t.textFor(ctx) } : t)),
  };
  const result: ScenarioResult = {
    scenarioId: scenario.id,
    category: scenario.category,
    repeat,
    checks: [],
    codePass: false,
    turns: [],
  };
  const records: EvalTurnRecord[] = [];
  let snapshot: EvalSnapshot = { calendar: [], todos: [], shopping: { open: [], bought: [] }, nodes: [], edges: [], stagedActions: [], turns: [] };
  let turnError = false;

  try {
    // Only members who send a turn need a KV routing entry (KV free tier: 1k writes/day).
    const seed = scenario.seed(ctx);
    const senders = new Set(scenario.turns.map((t) => t.from));
    await client.createFamily({
      ...seed,
      ...(ctx.ai ? { ai: ctx.ai } : {}),
      familyId,
      members: seed.members.map((m) => ({ ...m, routable: senders.has(m.key) })),
    });
    for (const turn of scenario.turns) {
      const file = turn.file ? await turn.file(ctx) : undefined;
      const started = Date.now();
      const { messageId } = await client.send(familyId, {
        from: turn.from,
        ...(turn.text !== undefined ? { text: turn.text } : {}),
        ...(file
          ? {
              file: {
                filename: file.filename,
                mimeType: file.mimeType,
                base64: Buffer.from(file.bytes).toString("base64"),
              },
            }
          : {}),
      });
      const entry: ScenarioResult["turns"][number] = {
        messageId,
        latencyMs: 0,
        ...(file ? { filename: file.filename } : {}),
      };
      result.turns.push(entry);
      let rec: EvalTurnRecord;
      try {
        try {
          rec = await client.waitForTurn(familyId, messageId);
        } catch (e) {
          if (e instanceof TurnTimeoutError) {
            // Let the in-flight turn drain before cleanup wipes the family.
            await client.waitForTurn(familyId, messageId, { ceilingMs: graceMs }).catch(() => {});
          }
          throw e;
        }
      } finally {
        entry.latencyMs = Date.now() - started;
      }
      records.push(rec);
      if (rec.error) {
        entry.error = rec.error;
        turnError = true;
      } else if (!rec.agent && !turn.text?.startsWith("/")) {
        // Slash commands (e.g. /today) are answered without the agent.
        entry.error = rec.replies.some((r) => SNAG_REPLY.test(r.body))
          ? "infra: pipeline snag reply (likely LLM provider quota/rate limit)"
          : "no agent trace (agent error)";
        turnError = true;
      } else if (rec.agent) {
        result.modelId = rec.agent.modelId;
        result.promptFingerprint = rec.agent.promptFingerprint;
      }
      if (rec.agent?.usage) {
        const u = (result.usage ??= { calls: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0 });
        u.calls += rec.agent.usage.calls;
        u.inputTokens += rec.agent.usage.inputTokens;
        u.cachedInputTokens += rec.agent.usage.cachedInputTokens;
        u.outputTokens += rec.agent.usage.outputTokens;
        u.reasoningTokens += rec.agent.usage.reasoningTokens;
      }

      if (turn.confirmStaged === "all") {
        const snap = await client.snapshot(familyId);
        for (const sa of snap.stagedActions.filter((s) => s.status === "pending")) {
          const act = await client.act(familyId, {
            from: turn.from,
            stagedActionId: sa.id,
            decision: "confirm",
          });
          await client.waitForTurn(familyId, act.messageId);
        }
      }
      if (turn.answerTidy === "all-yes") {
        // Each card is tried once: one that can't take a plain Yes (a typed question) is left as it is.
        const tried = new Set<string>();
        for (;;) {
          const cards = (await client.listTidyCards(familyId)).filter((c) => !tried.has(c.id));
          if (cards.length === 0) break;
          for (const card of cards) {
            tried.add(card.id);
            const value = card.input === "pick" ? card.options?.[0]?.id : undefined;
            await client.answerTidyCard(familyId, card.id, { answer: "yes", ...(value ? { value } : {}) });
          }
        }
      }
    }
    // Snapshot BEFORE the caller deletes the family.
    snapshot = await client.snapshot(familyId);
    const finalReply = replyText(records[records.length - 1]);
    // weekdaysConsistent applies to every scenario: wrong weekday/date pairs were the top baseline failure.
    const checkResults: CheckResult[] = [...scenario.checks, weekdaysConsistent()].map((c) => {
      try {
        return c.run({ ctx, snapshot, turns: records, finalReply });
      } catch (e) {
        return { name: c.name, pass: false, detail: `check threw: ${(e as Error).message}` };
      }
    });
    result.checks = checkResults;
    result.codePass = !turnError && checkResults.every((c) => c.pass);
  } catch (e) {
    result.error =
      e instanceof TurnTimeoutError ? e.message : e instanceof Error ? e.message : String(e);
    result.codePass = false;
    try {
      snapshot = await client.snapshot(familyId);
    } catch {
      /* best effort */
    }
  }

  return { result, review: renderReview(scenario, result, records, snapshot) };
}

/** Runs a scenario and always deletes the family afterwards. */
export async function runWithCleanup(
  client: EvalClient,
  scenario: Scenario,
  ctx: Ctx,
  familyId: string,
  repeat = 0,
  graceMs = TURN_GRACE_MS
): Promise<ScenarioRun> {
  try {
    return await runScenario(client, scenario, ctx, familyId, repeat, graceMs);
  } finally {
    await client.deleteFamily(familyId).catch((e) => {
      console.error(`cleanup failed for ${familyId}: ${(e as Error).message}`);
    });
  }
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

export function makeRunId(d: Date): string {
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  );
}

export const SLOW_PRESET = {
  concurrency: 1,
  paceMs: 8_000,
  maxRetries: 6,
  backoffMs: 15_000,
  maxBackoffMs: 900_000,
  maxConsecutiveInfra: 3,
} as const;

const INFRA_ERROR_RE = /^infra:|timed out|429|rate.?limit|quota|too many requests|50[0234]|fetch failed|econnreset|etimedout/i;

/** True when a scenario failed due to transient infra / provider quota rather than agent behaviour. */
export function isInfraFailure(result: ScenarioResult): boolean {
  if (result.codePass) return false;
  if (result.error && INFRA_ERROR_RE.test(result.error)) return true;
  return result.turns.some((t) => Boolean(t.error && INFRA_ERROR_RE.test(t.error)));
}

/** Exponential backoff with +-20% jitter, capped at maxMs. Attempt is 1-based. */
export function computeBackoffMs(
  attempt: number,
  baseMs: number,
  maxMs: number,
  rand: () => number = Math.random
): number {
  const exp = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));
  const jittered = Math.round(exp * (0.8 + rand() * 0.4));
  return Math.max(0, Math.min(maxMs, jittered));
}

export interface BackoffOptions {
  maxRetries: number;
  backoffMs: number;
  maxBackoffMs: number;
  sleep?: (ms: number) => Promise<void>;
  rand?: () => number;
  onRetry?: (attempt: number, delayMs: number, out: ScenarioRun) => void;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Retries a scenario only when it fails with an infra / rate-limit error. */
export async function runWithBackoff(
  runOnce: (attempt: number) => Promise<ScenarioRun>,
  opts: BackoffOptions
): Promise<ScenarioRun> {
  const sleep = opts.sleep ?? defaultSleep;
  for (let attempt = 0; ; attempt++) {
    const out = await runOnce(attempt);
    if (!isInfraFailure(out.result) || attempt >= opts.maxRetries) {
      return out;
    }
    const delayMs = computeBackoffMs(attempt + 1, opts.backoffMs, opts.maxBackoffMs, opts.rand);
    opts.onRetry?.(attempt + 1, delayMs, out);
    if (delayMs > 0) await sleep(delayMs);
  }
}

export function jobKey(scenarioId: string, repeat: number): string {
  return `${scenarioId}#${repeat}`;
}

/** Loads completed non-infra runs from a progress.jsonl file so --resume skips only settled jobs. */
export function loadProgress(progressPath: string): Map<string, ScenarioRun> {
  const map = new Map<string, ScenarioRun>();
  if (!existsSync(progressPath)) return map;
  const lines = readFileSync(progressPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line) as ScenarioRun;
      if (entry?.result?.scenarioId !== undefined) {
        const k = jobKey(entry.result.scenarioId, entry.result.repeat ?? 0);
        if (isInfraFailure(entry.result)) map.delete(k);
        else map.set(k, entry);
      }
    } catch {
      /* ignore truncated last line */
    }
  }
  return map;
}

export function appendProgress(progressPath: string, entry: ScenarioRun): void {
  appendFileSync(progressPath, JSON.stringify(entry) + "\n", "utf8");
}

export interface ParsedArgs {
  only?: string;
  repeats: number;
  concurrency: number;
  ai?: EvalAi;
  paceMs: number;
  maxRetries: number;
  backoffMs: number;
  maxBackoffMs: number;
  maxConsecutiveInfra: number;
  limit: number;
  resume?: string;
  slow: boolean;
}

export function parseArgs(argv: string[]): ParsedArgs {
  let only: string | undefined;
  let ai: EvalAi | undefined;
  let visionModel: string | undefined;
  let backgroundModel: string | undefined;
  let resume: string | undefined;
  let repeats = 1;
  let slow = false;
  let concurrency: number | undefined;
  let paceMs: number | undefined;
  let maxRetries: number | undefined;
  let backoffMs: number | undefined;
  let maxBackoffMs: number | undefined;
  let maxConsecutiveInfra: number | undefined;
  let limit = 0;

  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--only") only = argv[++i];
    else if (argv[i] === "--repeats") repeats = Math.max(1, Number(argv[++i]) || 1);
    else if (argv[i] === "--concurrency") concurrency = Math.max(1, Number(argv[++i]) || 1);
    else if (argv[i] === "--pace-ms") paceMs = Math.max(0, Number(argv[++i]) || 0);
    else if (argv[i] === "--max-retries") maxRetries = Math.max(0, Number(argv[++i]) || 0);
    else if (argv[i] === "--backoff-ms") backoffMs = Math.max(0, Number(argv[++i]) || 0);
    else if (argv[i] === "--max-backoff-ms") maxBackoffMs = Math.max(0, Number(argv[++i]) || 0);
    else if (argv[i] === "--max-consecutive-infra") maxConsecutiveInfra = Math.max(0, Number(argv[++i]) || 0);
    else if (argv[i] === "--limit") limit = Math.max(0, Number(argv[++i]) || 0);
    else if (argv[i] === "--resume") resume = argv[++i];
    else if (argv[i] === "--slow") slow = true;
    else if (argv[i] === "--vision-model") visionModel = argv[++i]?.trim() || undefined;
    else if (argv[i] === "--background-model") backgroundModel = argv[++i]?.trim() || undefined;
    else if (argv[i] === "--model") {
      const raw = argv[++i] ?? "";
      const m = /^(google|anthropic|openai):(.+)$/.exec(raw);
      if (!m) throw new Error(`--model must be provider:model (google|anthropic|openai), got "${raw}"`);
      ai = { provider: m[1] as EvalAi["provider"], model: m[2]! };
    }
  }
  if ((visionModel || backgroundModel) && !ai) {
    throw new Error("--vision-model / --background-model require --model provider:model");
  }
  if (ai) {
    ai = {
      ...ai,
      ...(visionModel ? { visionModel } : {}),
      ...(backgroundModel ? { backgroundModel } : {}),
    };
  }
  return {
    only,
    repeats,
    concurrency: concurrency ?? (slow ? SLOW_PRESET.concurrency : DEFAULT_CONCURRENCY),
    paceMs: paceMs ?? (slow ? SLOW_PRESET.paceMs : 0),
    maxRetries: maxRetries ?? (slow ? SLOW_PRESET.maxRetries : 0),
    backoffMs: backoffMs ?? SLOW_PRESET.backoffMs,
    maxBackoffMs: maxBackoffMs ?? SLOW_PRESET.maxBackoffMs,
    maxConsecutiveInfra: maxConsecutiveInfra ?? (slow ? SLOW_PRESET.maxConsecutiveInfra : 0),
    limit,
    slow,
    ...(resume ? { resume } : {}),
    ...(ai ? { ai } : {}),
  };
}

/** `--only` id or category; on-demand scenarios run only when named that way. */
export function selectScenarios(all: Scenario[], only?: string): Scenario[] {
  return only ? all.filter((s) => s.id === only || s.category === only) : all.filter((s) => !s.onDemand);
}

async function loadScenarios(): Promise<Scenario[]> {
  try {
    // Scenario registry is added in a later task.
    const mod = (await import(/* @vite-ignore */ SCENARIOS_MODULE)) as { scenarios: Scenario[] };
    return mod.scenarios;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ERR_MODULE_NOT_FOUND" || /Cannot find module/.test(String(e))) {
      return [];
    }
    throw e;
  }
}

async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++]!;
      await fn(item);
    }
  });
  await Promise.all(workers);
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  const url = process.env.KINBRAIN_DEV_URL;
  const token = process.env.KINBRAIN_DEV_ADMIN_TOKEN;
  if (!url || !token) {
    console.error("Missing KINBRAIN_DEV_URL and/or KINBRAIN_DEV_ADMIN_TOKEN environment variables.");
    return 1;
  }
  const args = parseArgs(argv);
  const { only, repeats, concurrency, ai, paceMs, maxRetries, backoffMs, maxBackoffMs, maxConsecutiveInfra, limit, resume } = args;
  const all = await loadScenarios();
  const selected = selectScenarios(all, only);
  if (selected.length === 0) {
    console.error(only ? `No scenarios match "${only}".` : "No scenarios registered.");
    return 1;
  }

  const client = new EvalClient(url, token);
  const runId = resume ?? makeRunId(new Date());
  const ctx: Ctx = { now: new Date(), tz: "Europe/London", ...(ai ? { ai } : {}) };
  const outDir = join(dirname(fileURLToPath(import.meta.url)), "results", runId);
  mkdirSync(outDir, { recursive: true });
  const progressPath = join(outDir, "progress.jsonl");
  const prior = resume ? loadProgress(progressPath) : new Map<string, ScenarioRun>();
  const rubrics = Object.fromEntries(selected.map((s) => [s.id, s.rubric]));

  let swept = false;
  const finalSweep = async () => {
    if (swept) return;
    swept = true;
    await client.sweep(`eval-${runId}`).catch((e) => console.error(`final sweep failed: ${e.message}`));
  };
  process.once("SIGINT", () => {
    void finalSweep().finally(() => process.exit(130));
  });

  try {
    await client.sweep("eval-");
  } catch (e) {
    console.error(`Initial sweep failed (is KINBRAIN_DEV_URL / token correct?): ${(e as Error).message}`);
    return 1;
  }

  const jobs = selected.flatMap((s) => Array.from({ length: repeats }, (_, r) => ({ s, r })));
  const outputs: Array<ScenarioRun | undefined> = new Array(jobs.length);
  const writeSnapshot = () => {
    const done = outputs.filter((o): o is ScenarioRun => !!o);
    writeResults(
      outDir,
      {
        runId,
        startedAt: ctx.now.toISOString(),
        tz: ctx.tz,
        repeats,
        only: only ?? null,
        model: ai ?? null,
        rubrics,
        paceMs,
        maxRetries,
        backoffMs,
        maxBackoffMs,
      },
      done.map((o) => o.result)
    );
    writeReview(outDir, done.map((o) => o.review));
  };

  let consecutiveInfra = 0;
  let trippedCircuit = false;
  let hitLimit = false;
  let ranCount = 0;

  await pool(
    jobs.map((j, idx) => ({ ...j, idx })),
    concurrency,
    async ({ s, r, idx }) => {
      const k = jobKey(s.id, r);
      const cached = prior.get(k);
      if (cached) {
        outputs[idx] = cached;
        console.log(`SKIP ${s.id} #${r} (resumed: ${cached.result.codePass ? "PASS" : "FAIL"})`);
        return;
      }
      if (trippedCircuit) return;
      if (limit > 0 && ranCount >= limit) {
        hitLimit = true;
        return;
      }
      if (paceMs > 0 && ranCount > 0) {
        await defaultSleep(paceMs);
      }
      if (trippedCircuit) return;
      ranCount++;

      const out = await runWithBackoff(
        (attempt) => {
          const suffix = attempt > 0 ? `-a${attempt}` : "";
          const familyId = `eval-${runId}-${s.id}-${r}${suffix}`.toLowerCase();
          return runWithCleanup(client, s, ctx, familyId, r);
        },
        {
          maxRetries,
          backoffMs,
          maxBackoffMs,
          onRetry: (attempt, delayMs, failed) => {
            const reason = failed.result.error ?? failed.result.turns.find((t) => t.error)?.error ?? "infra error";
            console.log(
              `RETRY ${s.id} #${r} attempt ${attempt}/${maxRetries} in ${Math.round(delayMs / 1000)}s (${reason})`
            );
          },
        }
      );

      outputs[idx] = out;
      appendProgress(progressPath, out);
      writeSnapshot();
      const infra = isInfraFailure(out.result);
      console.log(`${out.result.codePass ? "PASS" : "FAIL"} ${s.id} #${r}${out.result.error ? ` (${out.result.error})` : ""}`);

      if (infra) {
        consecutiveInfra++;
        if (maxConsecutiveInfra > 0 && consecutiveInfra >= maxConsecutiveInfra) {
          trippedCircuit = true;
          console.error(
            `Circuit breaker tripped after ${consecutiveInfra} consecutive infra failures (likely daily quota). ` +
              `Resume later with: --resume ${runId}`
          );
        }
      } else {
        consecutiveInfra = 0;
      }
    }
  );
  await finalSweep();
  writeSnapshot();

  const done = outputs.filter((o): o is ScenarioRun => !!o);
  const results = done.map((o) => o.result);

  const cats = new Map<string, { pass: number; total: number }>();
  for (const r of results) {
    const c = cats.get(r.category) ?? { pass: 0, total: 0 };
    c.total++;
    if (r.codePass) c.pass++;
    cats.set(r.category, c);
  }
  for (const [cat, c] of cats) console.log(`${cat}: ${c.pass}/${c.total} code checks passed`);
  console.log(`Results: ${outDir}`);
  if (trippedCircuit) return 2;
  if (hitLimit) {
    console.log(`Chunk limit (${limit}) reached; resume with: --resume ${runId}`);
    return 3;
  }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().then((code) => process.exit(code));
}
