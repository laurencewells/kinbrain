/**
 * Given-name equivalence for people: "Jake" is "Jacob", "Jess" is "Jessica".
 *
 * Spelling similarity can't see these (Jake/Jacob share one letter pair), so
 * nicknames come from a table and short forms from a prefix rule. Both are
 * evidence, not proof: the scorer still decides merge / ask / create.
 */

/** Words before a name that aren't part of it ("Dr Raj Patel" is Raj Patel). */
export const PERSON_TITLES: ReadonlySet<string> = new Set([
  "dr", "mr", "mrs", "ms", "miss", "mx", "prof", "sir", "auntie", "aunt", "uncle", "nanny", "grandma", "grandpa",
]);

/** Fold accents so "Zoë" compares as "Zoe" (and isn't cut to "Zo"). */
export function foldAccents(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "");
}

/**
 * Full name → common nicknames (UK-leaning). A nickname may sit under
 * several full names (Alex: Alexander, Alexandra).
 */
const NICKNAMES: Record<string, string[]> = {
  abigail: ["abi", "abby", "abbie", "gail"],
  alexander: ["alex", "alec", "al", "sandy", "xander", "lex"],
  alexandra: ["alex", "lexi", "lexie", "sandra", "sandy", "ali"],
  alfred: ["alf", "alfie", "fred", "freddie"],
  alison: ["ali", "ally", "allie"],
  amanda: ["mandy", "manda"],
  andrew: ["andy", "drew"],
  angela: ["angie", "ange"],
  anne: ["annie", "nan", "nancy"],
  anthony: ["tony", "ant"],
  archibald: ["archie", "archy"],
  arthur: ["art", "artie"],
  barbara: ["barb", "babs", "barbie"],
  benjamin: ["ben", "benji", "benny"],
  bernard: ["bernie", "barney"],
  beatrice: ["bea", "bee", "trixie"],
  bradley: ["brad"],
  catherine: ["cath", "cathy", "kate", "katie", "cat", "kitty", "kat"],
  katherine: ["kath", "kathy", "kate", "katie", "kat", "kitty", "kay"],
  kathryn: ["kath", "kathy", "kate", "katie", "kat"],
  caroline: ["caro", "carrie", "lina"],
  charles: ["charlie", "chas", "chuck", "chaz"],
  charlotte: ["charlie", "lottie", "lotte", "char"],
  christopher: ["chris", "kit", "topher"],
  christine: ["chris", "chrissie", "tina"],
  christina: ["chris", "chrissie", "tina"],
  cynthia: ["cindy"],
  daniel: ["dan", "danny"],
  danielle: ["dani", "elle"],
  david: ["dave", "davey", "davy"],
  deborah: ["debbie", "deb", "debs"],
  dominic: ["dom"],
  donald: ["don", "donny"],
  dorothy: ["dot", "dottie", "dolly"],
  douglas: ["doug", "dougie"],
  edward: ["ed", "eddie", "ted", "teddy", "ned"],
  eleanor: ["ellie", "elle", "nell", "nellie", "nora"],
  elizabeth: ["liz", "lizzie", "beth", "betty", "eliza", "libby", "lisa", "bess", "betsy", "elsie", "lily"],
  emily: ["em", "emmy", "millie"],
  emma: ["em", "emmy"],
  eugene: ["gene"],
  florence: ["flo", "florrie", "flossie"],
  frances: ["fran", "frankie", "fanny"],
  francesca: ["fran", "frankie", "chesca", "cesca"],
  francis: ["frank", "frankie"],
  frederick: ["fred", "freddie", "freddy"],
  gabriel: ["gabe", "gabby"],
  gabriella: ["gabby", "ella", "gabi"],
  gabrielle: ["gabby", "elle", "gabi"],
  geoffrey: ["geoff", "jeff"],
  georgina: ["georgie", "gina"],
  george: ["georgie"],
  gerald: ["gerry", "jerry"],
  gregory: ["greg"],
  harold: ["harry", "hal"],
  harriet: ["hattie", "harry"],
  henry: ["harry", "hal", "hank"],
  isabel: ["izzy", "issy", "bella", "belle", "isa"],
  isabella: ["izzy", "issy", "bella", "belle", "isa"],
  isabelle: ["izzy", "issy", "bella", "belle", "isa"],
  jacob: ["jake", "jakey", "jakob"],
  jacqueline: ["jackie", "jacqui", "jacky"],
  james: ["jim", "jimmy", "jamie", "jimbo", "jas"],
  jennifer: ["jen", "jenny", "jenna"],
  jessica: ["jess", "jessie", "jessy"],
  john: ["jack", "johnny", "jonny"],
  jonathan: ["jon", "jonny", "johnny", "nathan"],
  joseph: ["joe", "joey", "jos"],
  josephine: ["jo", "josie", "jose"],
  joanne: ["jo", "joey"],
  joanna: ["jo"],
  judith: ["judy", "jude"],
  julian: ["jules"],
  juliet: ["jules", "julie"],
  kenneth: ["ken", "kenny"],
  kimberley: ["kim"],
  kimberly: ["kim"],
  laurence: ["laurie", "larry", "lol", "laz"],
  lawrence: ["laurie", "larry", "lol"],
  leonard: ["len", "lenny", "leo"],
  louisa: ["lou", "lulu"],
  louise: ["lou", "lulu"],
  lucinda: ["lucy", "cindy"],
  madeleine: ["maddie", "maddy"],
  madison: ["maddie", "maddy"],
  margaret: ["maggie", "meg", "peggy", "madge", "marge", "greta", "daisy", "mags"],
  matilda: ["tilly", "tilda", "mattie"],
  matthew: ["matt", "matty"],
  maximilian: ["max"],
  maxwell: ["max"],
  michael: ["mike", "mick", "mickey", "micky", "mikey", "mich"],
  michelle: ["shell", "shelly", "michy"],
  natalie: ["nat", "tali"],
  natasha: ["tash", "tasha", "nat"],
  nathan: ["nate", "nat"],
  nathaniel: ["nate", "nat", "nathan"],
  nicholas: ["nick", "nicky", "nico"],
  nicola: ["nicky", "nikki", "nic"],
  olivia: ["liv", "livvy", "ollie"],
  oliver: ["ollie", "olly", "ol"],
  pamela: ["pam"],
  patricia: ["pat", "patty", "trish", "tricia"],
  patrick: ["pat", "paddy"],
  penelope: ["penny", "pen"],
  peter: ["pete"],
  philip: ["phil", "pip"],
  phillip: ["phil", "pip"],
  rebecca: ["becky", "becca", "bex", "becks"],
  richard: ["rich", "richie", "rick", "ricky", "dick"],
  robert: ["rob", "robbie", "bob", "bobby", "bert", "robby"],
  roberta: ["bobbie", "robbie"],
  ronald: ["ron", "ronnie"],
  rosemary: ["rose", "rosie"],
  samantha: ["sam", "sammy", "sammie"],
  samuel: ["sam", "sammy", "sammie"],
  sarah: ["sally", "sadie", "sal"],
  sebastian: ["seb", "bash"],
  sophia: ["sophie", "soph"],
  stephanie: ["steph", "stephie", "steffi"],
  stephen: ["steve", "stevie"],
  steven: ["steve", "stevie"],
  stuart: ["stu"],
  susan: ["sue", "susie", "suzy"],
  suzanne: ["sue", "suzy", "susie"],
  terence: ["terry", "tel"],
  theodore: ["theo", "ted", "teddy"],
  theresa: ["tess", "tessa", "terri", "tracy"],
  thomas: ["tom", "tommy"],
  timothy: ["tim", "timmy"],
  valerie: ["val"],
  victoria: ["vicky", "vicki", "tori", "vic"],
  vincent: ["vince", "vinny"],
  walter: ["walt", "wally"],
  william: ["will", "bill", "billy", "willy", "liam", "wills"],
  zachary: ["zach", "zack", "zac"],
};

const clean = (name: string) => foldAccents(name).toLowerCase().replace(/[^a-z-]/g, "");

/**
 * True when one is a full name and the other a known nickname of it ("Jake",
 * "Jacob"). Two nicknames of one name ("Liz", "Beth") or two full names that
 * share a nickname (Alexander, Alexandra) don't count: too loose to act on.
 */
export function areNicknames(a: string, b: string): boolean {
  const x = clean(a);
  const y = clean(b);
  if (!x || !y || x === y) return false;
  const nicks = (full: string) => (Object.hasOwn(NICKNAMES, full) ? NICKNAMES[full]! : []);
  return nicks(x).includes(y) || nicks(y).includes(x);
}

/**
 * "Jess" for "Jessica", "Sam" for "Samantha": the shorter (3+ letters) starts
 * the longer. Hyphenated names are whole names: "Mary" is not "Mary-Jane".
 */
export function isShortGivenName(a: string, b: string): boolean {
  const x = clean(a);
  const y = clean(b);
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.length < 3 || short.length === long.length || short.includes("-")) return false;
  return long.startsWith(short) && long[short.length] !== "-";
}

/**
 * "Jon" / "John", "Ana" / "Anna", "Philip" / "Phillip": one letter added or
 * dropped (3+ letters). Swapped letters don't count: Dan and Don are two people.
 */
export function isOneLetterSlip(a: string, b: string): boolean {
  const x = clean(a);
  const y = clean(b);
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.length < 3 || long.length !== short.length + 1) return false;
  for (let i = 0; i < long.length; i++) {
    if (long.slice(0, i) + long.slice(i + 1) === short) return true;
  }
  return false;
}

/** "J" for "John": a lone letter that starts the other name. */
function isInitialOf(a: string, b: string): boolean {
  const x = clean(a);
  const y = clean(b);
  return (x.length === 1 && y.length > 1 && y[0] === x) || (y.length === 1 && x.length > 1 && x[0] === y);
}

export type GivenNameRelation = "same" | "nickname" | "short" | "spelling" | "initial";

/** How two given names relate: the same, a nickname, a short form, a one-letter slip, an initial, or not at all. */
export function givenNameRelation(a: string, b: string): GivenNameRelation | null {
  const x = clean(a);
  const y = clean(b);
  if (!x || !y) return null;
  if (x === y) return "same";
  if (areNicknames(x, y)) return "nickname";
  if (isShortGivenName(x, y)) return "short";
  if (isOneLetterSlip(x, y)) return "spelling";
  if (isInitialOf(x, y)) return "initial";
  return null;
}

/**
 * Middle names that can belong to one person: one side has none, or each
 * pair agrees ("Jane" / "J"). "Sarah Jane Hartley" and "Sarah Anne Hartley"
 * don't.
 */
export function middleNamesAgree(a: string[], b: string[]): boolean {
  if (a.length === 0 || b.length === 0) return true;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const r = givenNameRelation(a[i]!, b[i]!);
    if (r !== "same" && r !== "initial") return false;
  }
  return true;
}
