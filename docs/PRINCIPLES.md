# Kinbrain — Product Principles & Scorecard

**North Star:** Kinbrain exists to **take mental load off a household** — not to be another app to manage. What separates it from chatting with a generic AI + a graph database is that it lives where the family already talks, remembers the household as connected people/places/projects/documents, spots what you would have missed, and gently fills its own blind spots.

---

## Scoring Scale (0–5)

| Score | Meaning |
|---|---|
| **0** | Broken or missing |
| **1** | Prototype exists, but dropped or not reaching the family |
| **2** | Inconsistent — works sometimes, still causes friction or silence |
| **3** | Reliable basics — works cleanly in tests/evals and solo use |
| **4** | Consistently strong in real household use across a full week |
| **5** | The family relies on it without thinking or double-checking |

> **Rule:** Real household experience always overrides synthetic eval scores. A 100% eval pass rate does not make a principle a 4 if a tired parent still bounces off it.

---

## The 6 Principles

### P1. Carry the Mental Load, Don't Add to It
- **What it feels like:** A tired parent doesn't have to remember tomorrow's kit, chase who's driving, or wade through walls of text. Kinbrain absorbs the remembering and hands back one calm, clear answer — never extra admin or homework.
- **What breaks it:** Having to double-check Kinbrain's work, clean up its mistakes, or read 12 bullet points at 07:30.
- **Signals:** Eval rubric `concise`, `no-duplicate-noise`; real check: *"Did Kinbrain remove work from my head this week, or add to it?"*
- **3 vs 5:** `3` = replies are short and calm with 1-tap `[ Undo ]` / Confirm cards. `5` = the morning briefing and replies genuinely replace sticky notes and mental checklists.

### P2. Never Go Quiet, Never Get the Basics Wrong
- **What it feels like:** Every message gets a fast, visible reply. Dates, times, and who's doing what are right — or Kinbrain explicitly asks instead of guessing. If something breaks, it says so honestly.
- **What breaks it:** Sending a message and getting silence, or trusting the wrong Thursday and losing confidence in the whole tool.
- **Signals:** Eval categories `routing`, `reschedule`, `duplicates`, `weekend-context`, `missed-events`; rubric `honest-about-staging`, `clarifies-when-ambiguous`, `complete`; real check: zero silent drops or wrong dates in a real family week.
- **3 vs 5:** `3` = deterministic date checks + evals pass reliably. `5` = multiple family members use it all week with zero silent drops and zero date errors.

### P3. Connect the Dots So You Don't Have To
- **What it feels like:** Kinbrain doesn't just echo back a calendar row or to-do — it links the school letter, the kit needed, who's driving, the car's MOT, or your busy project week, and surfaces the *one thing* you would have missed.
- **What breaks it:** Feeling like a transactional reminder bot that only repeats back what you just typed.
- **Signals:** Eval categories `graph`, `briefing`, `memory`, `long-memory`; rubric `joined-up`; real check: *"Did Kinbrain surface at least one genuinely useful connection I hadn't already joined up myself?"*
- **3 vs 5:** `3` = graph links reliably enrich briefings and answers (kit, driver, source doc, clashes). `5` = Kinbrain regularly spots non-obvious cross-object connections across family life and active projects.

### P4. Fill In the Blanks Gently
- **What it feels like:** When a useful piece of the picture is missing ("Who's driving Ella to swimming?" or "Which garage do you use?"), Kinbrain asks one short, well-timed question so its memory compounds over time without feeling like a form.
- **What breaks it:** Either never asking (so the graph stays thin) or peppering you with 5 questions when you're busy.
- **Signals:** Rate of gap-filling questions asked vs. answered (target: 1–3/week, high answer rate, zero irritation); graph connectivity (% of active entities with meaningful links).
- **3 vs 5:** `3` = Kinbrain surfaces 1–2 concise gap-filling questions on a calm cadence and saves the answers into the graph. `5` = questions feel remarkably well-timed and visibly improve the next week's answers and briefings.

### P5. Show Each Person What Matters to Them
- **What it feels like:** Everyone shares one household truth, but another adult's morning isn't cluttered with your side-project deadlines — while *your* week reflects both family commitments and the personal projects eating your time.
- **What breaks it:** Spamming the family with one person's stuff, or pretending big personal time-sinks don't exist when planning your week.
- **Signals:** Per-person briefing relevance; clean separation between shared household items and member-scoped personal `Project` nodes.
- **3 vs 5:** `3` = per-person briefings and personal vs. shared to-dos/projects stay cleanly separated. `5` = each person feels Kinbrain is tuned to their actual week without ever leaking noise to someone else.

### P6. Just Forward It and Forget It
- **What it feels like:** Drop a school PDF, email, voice note, photo, or half-formed message in the app (or forward an email), and trust it's captured, filed, and linked — no tagging, no folders, no database upkeep.
- **What breaks it:** Still having to copy dates into a calendar yourself or re-explain something you already forwarded.
- **Signals:** End-to-end capture across the web app, email, voice notes, attachments, and optional Telegram; zero manual admin needed after forwarding.
- **3 vs 5:** `3` = all channels ingest cleanly with confirm/undo safety. `5` = forwarding to Kinbrain is an automatic reflex for the whole household.

---

## Current Scorecard (v3 — 2026-12-15)

| Principle | Score | Evidence today | Next `+1` move |
|---|---:|---|---|
| **P1. Carry the Mental Load** | **3.5 / 5** | In-app morning briefings, proactive reminders with Done/Snooze, `[ Undo ]`, Confirm/Ignore cards, ranked/capped Heads-up (`rankAndCapFlags`, max 4), and zero-lag mid-flight turn supersede (`src/debounce.ts`). | Run real multi-person household weeks and trim any noisy or redundant replies. |
| **P2. Never Go Quiet / Basics Right** | **3.5 / 5** | Deterministic date/weekday checks, `SUPERSEDES` diffs, queue-backed turns, native W3C Web Push, and strong `evals/` coverage. | Complete clean real-world household weeks with zero silent drops or wrong dates. |
| **P3. Connect the Dots** | **2.5 / 5** | `src/briefing/insights.ts` connects active projects to busy days (`findProjectSchedulePressure`), off-site child events without a driver (`findUnassignedLogistics`), and upcoming renewals missing a to-do (`findRenewalWithoutTodo`), ranked calmly. | Verify at least one genuinely useful weekly connection in live household use. |
| **P4. Fill In the Blanks Gently** | **3.5 / 5** | `src/graph/questions.ts` + `graph_questions` persist gardener questions with deduplication and a 2/week cap; weekly tidy-up delivers them calmly; `getWorkingMemoryContext` injects recently asked questions and `resolve_question` closes the loop when answered. | Verify high answer rate with zero irritation across a real household week. |
| **P5. Right Context / Person** | **3.0 / 5** | `src/graph/projects.ts` + `KinbrainDO.seedProject()` support `scope: "personal"` + `owner_person_id`, so personal inflight projects inform *your* briefing and Heads-up without ever leaking to another family member. | Verify per-person briefings stay relevant and uncluttered across multiple household members. |
| **P6. Forward & Forget** | **4.0 / 5** | Installable PWA (`/app/`), Cloudflare Email Routing, voice transcription, PDF/image/ICS skills, MCP, and optional Telegram are all live. | Verify real forwarded school letters and attachments end-to-end with zero manual fixups. |

---

## How We Iterate

1. **Pick the lowest-scoring principle** that unlocks the most real value.
2. **Name the exact `+1` evidence** before writing code.
3. **Update the Score History** below once shipped *and* again after a week of real household use.

### Current Focus
1. **Real-world household verification (P1, P2, P4, P6):** Use the PWA + Web Push + forwarded emails across a full family week — zero silent drops, zero wrong dates, calm single replies.
2. **Rich context & insights (P3 & P5):** Verify useful weekly cross-object connections without cluttering other household members.

### Score History

| Date | P1 | P2 | P3 | P4 | P5 | P6 | Notes |
|---|---:|---:|---:|---:|---:|---:|---|
| 2026-12-06 | 2.5 | 3.5 | 1.5 | 1.0 | 2.5 | 3.5 | v0 baseline grounded in live prod + `evals/` + codebase audit. |
| 2026-12-06 | 2.5 | 3.5 | 2.5 | 2.5 | 3.0 | 3.5 | v1: shipped P4 gentle gap questions (`graph_questions`), P5 personal project scoping, and P3 cross-object briefing insights (capped at 4). |
| 2026-12-06 | 3.0 | 3.5 | 2.5 | 3.5 | 3.0 | 3.5 | v2: closed P4 reply loop (`openQuestions` + `resolve_question`) and added zero-lag mid-flight turn supersede (`src/debounce.ts`). |
| 2026-12-15 | 3.5 | 3.5 | 2.5 | 3.5 | 3.0 | 4.0 | v3: installable PWA (`/app/`), zero-Firebase W3C Web Push, in-app briefings & reminders, custom themes/icons, self-service member admin, and turnkey self-hosting. |
