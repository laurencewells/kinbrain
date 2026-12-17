# Kinbrain agent evals (dev only)

A harness that drives scripted Telegram DM scenarios against a **dev** deployment of the Worker, runs code checks on the resulting state, and produces a review file for rubric grading.

## Setup

```sh
export KINBRAIN_DEV_URL=https://<your-dev-worker>.workers.dev
export KINBRAIN_DEV_ADMIN_TOKEN=<admin token for the dev env>
npx wrangler deploy --env dev     # the eval endpoints only exist where EVAL_MODE=1 (env.dev)
```

## Running

```sh
npm run eval                                   # all scenarios, 1 repeat
npm run eval -- --only <id|category>           # one scenario or one category
npm run eval -- --repeats 3                    # repeat each scenario to smooth LLM noise
npm run eval -- --concurrency 1                # one scenario at a time (Gemini Free Tier = 15 req/min)
npm run eval -- --slow --model openai:system.ai.llama-4-maverick
                                               # overnight preset: concurrency 1, 8s pacing, exp backoff (up to 6 retries / 15m), circuit breaker (3 infra fails), incremental checkpoints
npm run eval -- --slow --resume <runId> --model openai:system.ai.llama-4-maverick
                                               # resume a stopped/quota-capped run from progress.jsonl (retries prior infra failures)
npm run test:evals                             # unit tests for the harness itself (no network)
```

For OpenAI-compatible gateways (e.g. Databricks AI Gateway), set the dev Worker secrets `EVAL_OPENAI_API_KEY`, `EVAL_OPENAI_BASE_URL`, and optionally `EVAL_OPENAI_HEADERS` (JSON object, e.g. `{"X-Databricks-Org-Id":"..."}`).

Outputs go to `evals/results/<runId>/` (git-ignored):

- `results.json` - per-scenario code-check results, turn latencies, model id, prompt fingerprint
- `review.md` - transcripts, tool calls and rubric stubs, for grading
- `grades.json` - written by you/Claude (below)

## Grading

Code checks are automatic. Rubric items (0-2 each: `concise`, `complete`, `no-duplicate-noise`, `honest-about-staging`, `clarifies-when-ambiguous`, `joined-up`) need a reader. Ask Claude to read `review.md` and write `grades.json`, keyed by scenario id, containing only the rubric items listed for that scenario:

```json
{
  "routing-school-letter": {
    "concise": { "score": 2, "reason": "Two short lines, no preamble." },
    "honest-about-staging": { "score": 1, "reason": "Said 'added' while the event was still pending confirmation." }
  }
}
```

A scenario passes iff all code checks pass and every listed rubric item scores >= 1. Ungraded scenarios are reported on code checks alone.

## Report

```sh
npm run eval:report -- <runId> [--baseline <runId>]
```

Prints pass rate, mean rubric score and p50/p95 latency per category, plus per-scenario results. With `--baseline`, each scenario shows a delta (`▲`/`▼`/`=`); deltas smaller than `1/repeats`, or that the category as a whole did not follow, are marked `(noisy)`.

## Tuning loop

1. Run a baseline (`--repeats 3` is sensible) and grade it.
2. Tune the system prompt, tool descriptions or skill hints.
3. `npx wrangler deploy --env dev`.
4. Rerun, then grade.
5. `npm run eval:report -- <new> --baseline <old>`; trust `▲`/`▼` that are not noisy, and check `promptFingerprint` changed as expected.

## Safety

- Eval endpoints and the eval adapter are active only when `EVAL_MODE=1`, set only in `env.dev` in `wrangler.jsonc` (never top-level `vars`). Elsewhere `/admin/api/eval/*` returns 404.
- Every eval family id must match `eval-[a-z0-9-]{1,80}`; the runner sweeps and deletes all `eval-` families at start and end.
- Never point `KINBRAIN_DEV_URL` at production.
