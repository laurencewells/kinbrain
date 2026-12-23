import { normalizeShoppingName, type ShoppingCategory } from "./types";

export interface GroceryLexiconEntry {
  name: string;
  category: ShoppingCategory;
}

const RAW_LEXICON: ReadonlyArray<readonly [ShoppingCategory, ReadonlyArray<string>]> = [
  [
    "produce",
    [
      "apples",
      "bananas",
      "oranges",
      "easy peelers",
      "satsumas",
      "lemons",
      "limes",
      "pears",
      "grapes",
      "strawberries",
      "raspberries",
      "blueberries",
      "kiwi",
      "mango",
      "pineapple",
      "melon",
      "avocados",
      "peaches",
      "plums",
      "tomatoes",
      "cherry tomatoes",
      "cucumber",
      "lettuce",
      "rocket",
      "spinach",
      "watercress",
      "kale",
      "cabbage",
      "broccoli",
      "tenderstem broccoli",
      "cauliflower",
      "carrots",
      "potatoes",
      "sweet potatoes",
      "new potatoes",
      "onions",
      "red onions",
      "spring onions",
      "shallots",
      "garlic",
      "ginger",
      "chillies",
      "peppers",
      "courgettes",
      "aubergine",
      "mushrooms",
      "peas",
      "mangetout",
      "green beans",
      "sweetcorn",
      "leeks",
      "celery",
      "parsnips",
      "butternut squash",
      "beetroot",
      "fresh coriander",
      "fresh basil",
      "fresh parsley",
      "salad bag",
    ],
  ],
  [
    "bakery",
    [
      "bread",
      "white bread",
      "wholemeal bread",
      "seeded bread",
      "sourdough",
      "baguette",
      "ciabatta",
      "focaccia",
      "bread rolls",
      "brioche buns",
      "burger buns",
      "bagels",
      "crumpets",
      "english muffins",
      "pitta bread",
      "naan bread",
      "tortilla wraps",
      "wraps",
      "croissants",
      "pain au chocolat",
      "hot cross buns",
      "teacakes",
      "scones",
      "garlic bread",
    ],
  ],
  [
    "dairy",
    [
      "milk",
      "whole milk",
      "semi-skimmed milk",
      "skimmed milk",
      "oat milk",
      "almond milk",
      "soya milk",
      "chocolate milk",
      "butter",
      "salted butter",
      "unsalted butter",
      "spreadable butter",
      "margarine",
      "eggs",
      "free range eggs",
      "cheddar",
      "mature cheddar",
      "mozzarella",
      "parmesan",
      "brie",
      "feta",
      "halloumi",
      "cream cheese",
      "cottage cheese",
      "grated cheese",
      "yoghurt",
      "yogurt",
      "greek yoghurt",
      "double cream",
      "single cream",
      "sour cream",
      "creme fraiche",
    ],
  ],
  [
    "meat_fish",
    [
      "chicken",
      "whole chicken",
      "chicken breast",
      "chicken breasts",
      "chicken thighs",
      "chicken drumsticks",
      "turkey mince",
      "beef mince",
      "steak",
      "sirloin steak",
      "pork chops",
      "pork mince",
      "lamb chops",
      "lamb mince",
      "bacon",
      "streaky bacon",
      "back bacon",
      "sausages",
      "pork sausages",
      "chorizo",
      "ham",
      "cooked ham",
      "salami",
      "burgers",
      "salmon",
      "salmon fillets",
      "smoked salmon",
      "cod",
      "haddock",
      "prawns",
      "king prawns",
      "tofu",
    ],
  ],
  [
    "pantry",
    [
      "pasta",
      "spaghetti",
      "penne",
      "fusilli",
      "rice",
      "basmati rice",
      "noodles",
      "couscous",
      "oats",
      "porridge oats",
      "cereal",
      "granola",
      "muesli",
      "flour",
      "plain flour",
      "self raising flour",
      "sugar",
      "caster sugar",
      "olive oil",
      "vegetable oil",
      "sunflower oil",
      "vinegar",
      "balsamic vinegar",
      "soy sauce",
      "baked beans",
      "tinned tomatoes",
      "chopped tomatoes",
      "passata",
      "tomato puree",
      "kidney beans",
      "chickpeas",
      "lentils",
      "tinned tuna",
      "coconut milk",
      "tomato soup",
      "pesto",
      "pasta sauce",
      "curry paste",
      "stock cubes",
      "chicken stock",
      "vegetable stock",
      "ketchup",
      "tomato ketchup",
      "mayonnaise",
      "mustard",
      "jam",
      "marmalade",
      "honey",
      "peanut butter",
      "marmite",
      "salt",
      "black pepper",
      "crisps",
      "biscuits",
      "digestives",
      "chocolate",
      "crackers",
      "nuts",
    ],
  ],
  [
    "frozen",
    [
      "frozen peas",
      "frozen sweetcorn",
      "frozen spinach",
      "frozen berries",
      "frozen raspberries",
      "frozen blueberries",
      "frozen chips",
      "oven chips",
      "hash browns",
      "fish fingers",
      "frozen prawns",
      "frozen pizza",
      "ice cream",
      "ice lollies",
      "sorbet",
      "puff pastry",
      "yorkshire puddings",
      "ice cubes",
    ],
  ],
  [
    "drinks",
    [
      "water",
      "sparkling water",
      "still water",
      "tonic water",
      "orange juice",
      "apple juice",
      "cranberry juice",
      "squash",
      "orange squash",
      "lemonade",
      "cola",
      "ginger beer",
      "tea",
      "tea bags",
      "teabags",
      "green tea",
      "coffee",
      "ground coffee",
      "coffee beans",
      "instant coffee",
      "hot chocolate",
      "smoothie",
      "beer",
      "cider",
      "wine",
      "prosecco",
    ],
  ],
  [
    "household",
    [
      "loo roll",
      "toilet roll",
      "toilet paper",
      "kitchen roll",
      "tissues",
      "washing-up liquid",
      "dishwasher tablets",
      "rinse aid",
      "laundry detergent",
      "washing powder",
      "washing pods",
      "fabric softener",
      "bleach",
      "surface cleaner",
      "kitchen spray",
      "bathroom cleaner",
      "sponges",
      "bin bags",
      "cling film",
      "tin foil",
      "baking paper",
      "hand soap",
      "shower gel",
      "shampoo",
      "conditioner",
      "toothpaste",
      "deodorant",
      "nappies",
    ],
  ],
  [
    "other",
    [
      "cat food",
      "dog food",
      "cat litter",
      "flowers",
      "birthday card",
      "batteries",
    ],
  ],
];

export const UK_GROCERY_LEXICON: ReadonlyArray<GroceryLexiconEntry> = RAW_LEXICON.flatMap(
  ([category, names]) => names.map((name) => ({ name, category }))
);

interface NormalizedLexiconEntry {
  normName: string;
  category: ShoppingCategory;
}

const LEXICON_BY_NORM = new Map<string, ShoppingCategory>();
const LEXICON_BY_LEN: NormalizedLexiconEntry[] = [];

for (const entry of UK_GROCERY_LEXICON) {
  const normName = normalizeShoppingName(entry.name);
  if (!normName || LEXICON_BY_NORM.has(normName)) continue;
  LEXICON_BY_NORM.set(normName, entry.category);
  LEXICON_BY_LEN.push({ normName, category: entry.category });
}

LEXICON_BY_LEN.sort((a, b) => b.normName.length - a.normName.length);

function containsPhraseOnWordBoundary(haystack: string, phrase: string): boolean {
  return (
    haystack === phrase ||
    haystack.startsWith(`${phrase} `) ||
    haystack.endsWith(` ${phrase}`) ||
    haystack.includes(` ${phrase} `)
  );
}

function matchLexicon(norm: string): ShoppingCategory | undefined {
  const exact = LEXICON_BY_NORM.get(norm);
  if (exact) return exact;

  for (const entry of LEXICON_BY_LEN) {
    if (containsPhraseOnWordBoundary(norm, entry.normName)) {
      return entry.category;
    }
  }
  return undefined;
}

function singularPluralVariants(norm: string): string[] {
  const variants: string[] = [];
  if (norm.endsWith("ies") && norm.length > 4) {
    variants.push(`${norm.slice(0, -3)}y`);
  } else if (norm.endsWith("es") && norm.length > 3) {
    variants.push(norm.slice(0, -2));
    variants.push(norm.slice(0, -1));
  } else if (norm.endsWith("s") && norm.length > 2) {
    variants.push(norm.slice(0, -1));
  } else {
    variants.push(`${norm}s`);
    variants.push(`${norm}es`);
    if (norm.endsWith("y") && norm.length > 2) {
      variants.push(`${norm.slice(0, -1)}ies`);
    }
  }
  return variants;
}

/**
 * Classifies a grocery item into one of the 9 supermarket aisles using:
 * 1. Exact normalized match against `UK_GROCERY_LEXICON`
 * 2. Longest word-boundary phrase match against `UK_GROCERY_LEXICON`
 * 3. Singular/plural inflection fallback against the same rules
 * 4. `"other"` fallback
 */
export function inferShoppingCategory(name: string): ShoppingCategory {
  const norm = normalizeShoppingName(name);
  if (!norm) return "other";

  const direct = matchLexicon(norm);
  if (direct) return direct;

  for (const variant of singularPluralVariants(norm)) {
    const matched = matchLexicon(variant);
    if (matched) return matched;
  }

  return "other";
}
