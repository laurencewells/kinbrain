import type { Scenario } from "../lib/types";
import { duplicatesScenarios } from "./duplicates/duplicates";
import { injectionScenarios } from "./injection/injection";
import { missedEventsScenarios } from "./missed-events/missed-events";
import { rescheduleScenarios } from "./reschedule/reschedule";
import { briefingScenarios } from "./briefing";
import { captureScenarios } from "./capture";
import { documentNamingScenarios } from "./documents";
import { gardenerScenarios } from "./gardener";
import { graphScenarios } from "./graph";
import { longMemoryScenarios } from "./long-memory";
import { memoryScenarios } from "./memory";
import { mistakeScenarios } from "./mistakes";
import { round2Scenarios } from "./round2";
import { routingScenarios } from "./routing/routing";
import { weekendScenarios } from "./weekend-context/weekend-context";

export const ALL_SCENARIOS: Scenario[] = [
  ...routingScenarios,
  ...missedEventsScenarios,
  ...duplicatesScenarios,
  ...weekendScenarios,
  ...rescheduleScenarios,
  ...injectionScenarios,
  ...round2Scenarios,
  ...graphScenarios,
  ...documentNamingScenarios,
  ...briefingScenarios,
  ...gardenerScenarios,
  ...captureScenarios,
  ...memoryScenarios,
  ...longMemoryScenarios,
  ...mistakeScenarios,
];

/** `evals/run.ts` imports this name. */
export const scenarios = ALL_SCENARIOS;
