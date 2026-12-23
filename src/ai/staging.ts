/**
 * Honest wording while a change is still waiting for Confirm. Models write
 * proposal summaries in the past tense ("Added the Golf", "Filed the renewal")
 * and, on a repeat mention, say "already on the calendar" about an item that
 * was only proposed. Both read as done when nothing has been saved yet.
 */

const IMPERATIVE: Record<string, string> = {
  added: "Add", adding: "Add",
  filed: "File", filing: "File",
  recorded: "Record", recording: "Record",
  saved: "Save", saving: "Save",
  scheduled: "Schedule", scheduling: "Schedule",
  rescheduled: "Reschedule", rescheduling: "Reschedule",
  created: "Create", creating: "Create",
  updated: "Update", updating: "Update",
  moved: "Move", moving: "Move",
  cancelled: "Cancel", canceled: "Cancel", cancelling: "Cancel",
  linked: "Link", linking: "Link",
  logged: "Log", logging: "Log",
  stored: "Store", storing: "Store",
  booked: "Book", booking: "Book",
  arranged: "Arrange", arranging: "Arrange",
  reserved: "Reserve", reserving: "Reserve",
  removed: "Remove", removing: "Remove",
  deleted: "Delete", deleting: "Delete",
  changed: "Change", changing: "Change",
  renamed: "Rename", renaming: "Rename",
  marked: "Mark", marking: "Mark",
};

/** "Added X" / "I've added X" / "Filing X" -> "Add X" / "File X" for a summary shown with Confirm/Ignore. */
export function pendingSummary(summary: string): string {
  const t = summary.trim();
  const m = t.match(/^(?:I(?:'ve|’ve| have| am|'m|’m)\s+)?([A-Za-z]+)\b/);
  const imp = m ? IMPERATIVE[m[1]!.toLowerCase()] : undefined;
  return imp ? imp + t.slice(m![0].length) : t;
}

const STOP = new Set([
  "the", "and", "for", "with", "your", "this", "that", "next", "from", "already", "calendar", "list",
  "every", "week", "weekly", "today", "tomorrow", "morning", "afternoon", "evening",
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
  "january", "february", "march", "april", "june", "july", "august", "september", "october", "november", "december",
]);
function words(s: string): Set<string> {
  return new Set(
    (s.toLowerCase().replace(/['’]s\b/g, "").match(/[a-z]{4,}/g) ?? []).filter((w) => !STOP.has(w))
  );
}

const DONE_CLAIMS: Array<[RegExp, string]> = [
  [/\balready (?:on|in) (?:the|your) (?:calendar|diary|schedule)\b/gi, "already proposed (waiting for your Confirm)"],
  [/\balready (?:on|in) (?:the|your) (?:to-?do list|to-?dos|list)\b/gi, "already proposed (waiting for your Confirm)"],
  [/\balready (?:been )?(?:scheduled|added|saved|recorded|booked)\b/gi, "already proposed (waiting for your Confirm)"],
];

/**
 * Rewrites "already on the calendar"-style claims in a reply when a pending
 * (unconfirmed) proposal shares a significant word with the reply, i.e. the
 * reply is about something that has only been proposed.
 */
export function softenDoneClaims(reply: string, pendingSummaries: readonly string[]): string {
  if (pendingSummaries.length === 0 || !DONE_CLAIMS.some(([re]) => (re.lastIndex = 0, re.test(reply)))) return reply;
  const replyWords = words(reply);
  const related = pendingSummaries.some((s) => [...words(s)].some((w) => replyWords.has(w)));
  if (!related) return reply;
  let out = reply;
  for (const [re, rep] of DONE_CLAIMS) out = out.replace(re, rep);
  return out;
}

const GRAPH_WORD = /\b(?:knowledge\s+)?graph\b|\bnodes?\b|\bedges?\b/i;
/** "and save X to the household graph", "linking them in the graph", ", recorded as nodes". */
const GRAPH_CLAUSE =
  /(?:,\s*|\s+)(?:and\s+|&\s+|then\s+|plus\s+)?(?:I(?:'ve|’ve| have)\s+)?(?:also\s+)?(?:save[ds]?|saving|add(?:ed|s|ing)?|record(?:ed|s|ing)?|stor(?:e[ds]?|ing)|link(?:ed|s|ing)?|remember(?:ed|s|ing)?|captur(?:e[ds]?|ing)|updat(?:e[ds]?|ing)|creat(?:e[ds]?|ing)|not(?:e[ds]?|ing))\b[^.!?\n;]*?(?:\b(?:knowledge\s+)?graph\b|\bnodes?\b|\bedges?\b)[^.!?\n;,]*/gi;

/** " (`cal:football-training`)", " (ID: cal:swim-2037-12-08)", " [todo:buy-goggles]", " (shop:oat-milk)". */
const BRACKETED_ID =
  /\s*[([]\s*(?:ids?\s*[:=]?\s*)?`?(?:cal|todo|shop|person|asset|vehicle|place|pet|project|account|doc|org|item|task|event|routine):[\w.:-]+`?\s*[)\]]/gi;

/** Internal ids are for tools; people never see them. Removes ids in brackets. */
function scrubIds(text: string): string {
  return text.replace(BRACKETED_ID, "");
}

/**
 * The graph is Kinbrain's own bookkeeping: users never see the word. Removes
 * clauses about saving to the graph from card text and replies, and drops any
 * sentence that still mentions it. Returns the input if nothing would be left.
 */
export function scrubGraphTalk(input: string): string {
  const text = scrubIds(input);
  if (!GRAPH_WORD.test(text)) return text;
  const lines = text.split("\n").map((line) => {
    if (!GRAPH_WORD.test(line)) return line;
    const cleaned = line.replace(GRAPH_CLAUSE, "");
    const sentences = cleaned.match(/[^.!?]+[.!?]*\s*/g) ?? [cleaned];
    return sentences
      .filter((s) => !GRAPH_WORD.test(s))
      .join("")
      .replace(/\s+([.,!?])/g, "$1")
      .replace(/([.!?])[.!?]+/g, "$1")
      .replace(/\s{2,}/g, " ")
      .trimEnd();
  });
  const out = lines.filter((l, i) => l.trim() !== "" || text.split("\n")[i]!.trim() === "").join("\n").trim();
  return out.length > 0 ? out : text;
}
