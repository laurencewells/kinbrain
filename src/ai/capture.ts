/**
 * Capture at write time: entities that a calendar entry only names as text
 * become graph nodes, so the graph grows with the calendar instead of the
 * calendar holding everything as strings.
 */
import { isSomeoneElsesName } from "../calendar/whose";

const VIRTUAL_LOCATION =
  /\b(teams|zoom|google meet|meet\.google|webex|skype|facetime|whatsapp|online|virtual|remote|phone|call|tbc|tba)\b|https?:\/\//i;
const HOME_LOCATION = /^(home|at home|our house|house)$/i;

export function isPhysicalLocation(location: string): boolean {
  const l = location.trim();
  return l.length >= 3 && !VIRTUAL_LOCATION.test(l) && !HOME_LOCATION.test(l);
}

function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

/** "Hare & Hounds, AB12 3CD" -> { id: place:hare-and-hounds, label: Hare & Hounds, props.address: full string }. */
export function placeFromLocation(location: string): { id: string; type: "Place"; label: string; props: Record<string, string> } {
  const full = location.trim().replace(/\s+/g, " ");
  const label = full.split(",")[0]!.trim() || full;
  return {
    id: `place:${slug(label) || "location"}`,
    type: "Place",
    label,
    props: full !== label ? { address: full } : {},
  };
}

type LinkLike = { node_id: string; relation: string };
type OpLike = { op: string; location?: string | null; links?: LinkLike[] };

/**
 * For each created/updated entry with a physical location and no LOCATED_AT
 * link, adds a Place node (reuse maps it onto an existing place) and the link.
 */
export function capturePlacesFromCalendarOps<O extends OpLike>(
  ops: O[]
): { ops: O[]; places: Array<ReturnType<typeof placeFromLocation>> } {
  const places = new Map<string, ReturnType<typeof placeFromLocation>>();
  const out = ops.map((op) => {
    if (op.op !== "upsert" || !op.location || !isPhysicalLocation(op.location)) return op;
    if ((op.links ?? []).some((l) => l.relation === "LOCATED_AT")) return op;
    const place = placeFromLocation(op.location);
    if (!places.has(place.id)) places.set(place.id, place);
    return { ...op, links: [...(op.links ?? []), { node_id: place.id, relation: "LOCATED_AT" }] };
  });
  return { ops: out, places: [...places.values()] };
}

/** An entity the household already knows, as the linker matches it. */
export interface KnownEntity {
  id: string;
  type: string;
  label: string;
  props?: Record<string, unknown>;
}

const LINKABLE_TYPES = new Set(["Person", "Pet", "Organization", "Place", "Vehicle", "Project", "Asset"]);
/** People and pets are often typed in lower case in chat ("take poppy to swimming"). */
const CASE_FREE_TYPES = new Set(["Person", "Pet"]);
const GENERIC_NAMES = new Set(["home", "house", "work", "school", "office", "car", "the car", "mum", "dad", "me", "us"]);

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function aliasList(props: Record<string, unknown> | undefined): string[] {
  const out: string[] = [];
  for (const key of ["aliases", "alias", "nickname", "nicknames", "also_known_as", "registration"]) {
    const v = props?.[key];
    if (typeof v === "string") out.push(...v.split(/[,;/]/));
  }
  return out.map((s) => s.trim()).filter(Boolean);
}

/** Names an entity answers to in free text: its label, aliases and (when unambiguous) a person's first name. */
function namesFor(entity: KnownEntity, firstNameCounts: Map<string, number>): string[] {
  const names = [entity.label, ...aliasList(entity.props)];
  if (entity.type === "Person") {
    const first = entity.label.trim().split(/\s+/)[0] ?? "";
    if (first && first !== entity.label.trim() && (firstNameCounts.get(first.toLowerCase()) ?? 0) === 1) {
      names.push(first);
    }
  }
  return [...new Set(names.map((n) => n.trim()))].filter(
    (n) => n.length >= 3 && !GENERIC_NAMES.has(n.toLowerCase())
  );
}

/**
 * True when `name` appears in `text` as a whole word (possessive allowed); proper-noun casing unless case-free.
 * With `personLabel`, a one-word name followed by another surname is someone else.
 */
export function mentions(text: string, name: string, caseFree: boolean, personLabel?: string): boolean {
  const re = new RegExp(`(^|[^\\p{L}\\p{N}])(${escapeRegExp(name)})(?='s|’s|[^\\p{L}\\p{N}]|$)`, "giu");
  for (const m of text.matchAll(re)) {
    const found = m[2]!;
    const start = m.index + m[1]!.length;
    if (personLabel && !/\s/.test(name) && isSomeoneElsesName(text, start, start + found.length, personLabel)) continue;
    if (caseFree) return true;
    if (/^\p{Lu}|^\d/u.test(found)) return true;
  }
  return false;
}

type LinkableOp = {
  op: string;
  title?: string | null;
  notes?: string | null;
  location?: string | null;
  assignee_person_id?: string | null;
  links?: Array<{ node_id: string; relation: string; props?: Record<string, unknown> }>;
};

/**
 * Deterministic capture: every created/updated calendar entry or TODO that
 * names a person, pet, organisation, place, vehicle, project or asset the
 * household already knows gets linked to it, whether or not the model
 * remembered to. Links are additive, so this never removes anything.
 */
export function linkKnownEntities<O extends LinkableOp>(
  ops: O[],
  known: KnownEntity[],
  target: "calendar" | "todo"
): { ops: O[]; added: number } {
  // Tagged so the TODO de-duplicator can tell these from links the user asked for.
  const linkProps = { auto: true };
  const entities = known.filter((e) => LINKABLE_TYPES.has(e.type));
  const firstNameCounts = new Map<string, number>();
  for (const e of entities) {
    if (e.type !== "Person") continue;
    const first = (e.label.trim().split(/\s+/)[0] ?? "").toLowerCase();
    if (first) firstNameCounts.set(first, (firstNameCounts.get(first) ?? 0) + 1);
  }
  let added = 0;
  const out = ops.map((op) => {
    if (op.op !== "upsert") return op;
    const title = op.title ?? "";
    const notes = op.notes ?? "";
    if (!title && !notes) return op;
    const links = [...(op.links ?? [])];
    const linked = new Set(links.map((l) => l.node_id));
    if (op.assignee_person_id) linked.add(op.assignee_person_id);
    const hasPlace = links.some((l) => l.relation === "LOCATED_AT");
    for (const e of entities) {
      if (linked.has(e.id)) continue;
      const caseFree = CASE_FREE_TYPES.has(e.type);
      const names = namesFor(e, firstNameCounts);
      const personLabel = e.type === "Person" ? e.label : undefined;
      const inTitle = names.some((n) => mentions(title, n, caseFree, personLabel));
      const inNotes = !inTitle && names.some((n) => mentions(notes, n, caseFree, personLabel));
      if (!inTitle && !inNotes) continue;
      let relation: string;
      if (e.type === "Place") {
        if (hasPlace) continue;
        relation = "LOCATED_AT";
      } else if (e.type === "Person" && target === "calendar" && inTitle) {
        relation = "ATTENDS";
      } else {
        relation = "ABOUT";
      }
      links.push({ node_id: e.id, relation, props: linkProps });
      linked.add(e.id);
      added++;
    }
    return links.length === (op.links ?? []).length ? op : { ...op, links };
  });
  return { ops: out, added };
}

const LINK_STUB_TYPES: Record<string, "Person" | "Place" | "Organization" | "Pet" | "Vehicle" | "Asset" | "Project"> = {
  "person:": "Person",
  "place:": "Place",
  "org:": "Organization",
  "pet:": "Pet",
  "vehicle:": "Vehicle",
  "asset:": "Asset",
  "project:": "Project",
};

/**
 * A link to an id that names nobody yet ("person:dan-price" with no node):
 * the node the model meant to create, labelled as the user wrote it ("Dan
 * Price"). With user words that don't name it, null; with none (a document),
 * the id's words. Null for other kinds.
 */
export function nodeFromLinkId(
  id: string,
  userText: string | undefined
): { id: string; type: (typeof LINK_STUB_TYPES)[string]; label: string; props: Record<string, never> } | null {
  const prefix = Object.keys(LINK_STUB_TYPES).find((p) => id.startsWith(p));
  if (!prefix) return null;
  const words = id.slice(prefix.length).split("-").filter(Boolean);
  if (words.length === 0 || words.some((w) => !/^[a-z0-9]+$/.test(w))) return null;
  // Match on the user's words with apostrophes dropped ("St Mary's" -> "St Marys" for "st-marys").
  const pattern = new RegExp(String.raw`(?<!\w)(${words.join(String.raw`\s+`)})(?!\w)`, "i");
  const said = userText ? pattern.exec(userText.replace(/['‘’]/g, ""))?.[1] : undefined;
  // In chat, only someone the user actually named: never a node from an id the model made up.
  if (userText && !said) return null;
  const label = said ?? words.map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ");
  return { id, type: LINK_STUB_TYPES[prefix]!, label, props: {} };
}
