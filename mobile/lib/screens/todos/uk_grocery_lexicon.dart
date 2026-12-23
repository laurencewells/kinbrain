import '../../net/models.dart';

/// A ranked autocomplete suggestion for the shopping list quick-add bar.
class ShoppingSuggestion {
  const ShoppingSuggestion({
    required this.name,
    required this.normalizedName,
    required this.category,
    this.defaultQuantity,
    required this.fromHistory,
  });

  final String name;
  final String normalizedName;
  final String category;
  final String? defaultQuantity;
  final bool fromHistory;
}

/// Curated UK grocery lexicon matching `src/shopping/categories.ts`,
/// ordered by supermarket aisle.
const List<(String, String)> kUkGroceryLexicon = [
  // Produce
  ('Apples', 'produce'),
  ('Bananas', 'produce'),
  ('Oranges', 'produce'),
  ('Easy peelers', 'produce'),
  ('Satsumas', 'produce'),
  ('Lemons', 'produce'),
  ('Limes', 'produce'),
  ('Pears', 'produce'),
  ('Grapes', 'produce'),
  ('Strawberries', 'produce'),
  ('Raspberries', 'produce'),
  ('Blueberries', 'produce'),
  ('Kiwi', 'produce'),
  ('Mango', 'produce'),
  ('Pineapple', 'produce'),
  ('Melon', 'produce'),
  ('Avocados', 'produce'),
  ('Peaches', 'produce'),
  ('Plums', 'produce'),
  ('Tomatoes', 'produce'),
  ('Cherry tomatoes', 'produce'),
  ('Cucumber', 'produce'),
  ('Lettuce', 'produce'),
  ('Rocket', 'produce'),
  ('Spinach', 'produce'),
  ('Watercress', 'produce'),
  ('Kale', 'produce'),
  ('Cabbage', 'produce'),
  ('Broccoli', 'produce'),
  ('Tenderstem broccoli', 'produce'),
  ('Cauliflower', 'produce'),
  ('Carrots', 'produce'),
  ('Potatoes', 'produce'),
  ('Sweet potatoes', 'produce'),
  ('New potatoes', 'produce'),
  ('Onions', 'produce'),
  ('Red onions', 'produce'),
  ('Spring onions', 'produce'),
  ('Shallots', 'produce'),
  ('Garlic', 'produce'),
  ('Ginger', 'produce'),
  ('Chillies', 'produce'),
  ('Peppers', 'produce'),
  ('Courgettes', 'produce'),
  ('Aubergine', 'produce'),
  ('Mushrooms', 'produce'),
  ('Peas', 'produce'),
  ('Mangetout', 'produce'),
  ('Green beans', 'produce'),
  ('Sweetcorn', 'produce'),
  ('Leeks', 'produce'),
  ('Celery', 'produce'),
  ('Parsnips', 'produce'),
  ('Butternut squash', 'produce'),
  ('Beetroot', 'produce'),
  ('Fresh coriander', 'produce'),
  ('Fresh basil', 'produce'),
  ('Fresh parsley', 'produce'),
  ('Salad bag', 'produce'),

  // Bakery
  ('Bread', 'bakery'),
  ('White bread', 'bakery'),
  ('Wholemeal bread', 'bakery'),
  ('Seeded bread', 'bakery'),
  ('Sourdough', 'bakery'),
  ('Baguette', 'bakery'),
  ('Ciabatta', 'bakery'),
  ('Focaccia', 'bakery'),
  ('Bread rolls', 'bakery'),
  ('Brioche buns', 'bakery'),
  ('Burger buns', 'bakery'),
  ('Bagels', 'bakery'),
  ('Crumpets', 'bakery'),
  ('English muffins', 'bakery'),
  ('Pitta bread', 'bakery'),
  ('Naan bread', 'bakery'),
  ('Tortilla wraps', 'bakery'),
  ('Wraps', 'bakery'),
  ('Croissants', 'bakery'),
  ('Pain au chocolat', 'bakery'),
  ('Hot cross buns', 'bakery'),
  ('Teacakes', 'bakery'),
  ('Scones', 'bakery'),
  ('Garlic bread', 'bakery'),

  // Dairy & Eggs
  ('Milk', 'dairy'),
  ('Whole milk', 'dairy'),
  ('Semi-skimmed milk', 'dairy'),
  ('Skimmed milk', 'dairy'),
  ('Oat milk', 'dairy'),
  ('Almond milk', 'dairy'),
  ('Soya milk', 'dairy'),
  ('Chocolate milk', 'dairy'),
  ('Butter', 'dairy'),
  ('Salted butter', 'dairy'),
  ('Unsalted butter', 'dairy'),
  ('Spreadable butter', 'dairy'),
  ('Margarine', 'dairy'),
  ('Eggs', 'dairy'),
  ('Free range eggs', 'dairy'),
  ('Cheddar', 'dairy'),
  ('Mature cheddar', 'dairy'),
  ('Mozzarella', 'dairy'),
  ('Parmesan', 'dairy'),
  ('Brie', 'dairy'),
  ('Feta', 'dairy'),
  ('Halloumi', 'dairy'),
  ('Cream cheese', 'dairy'),
  ('Cottage cheese', 'dairy'),
  ('Grated cheese', 'dairy'),
  ('Yoghurt', 'dairy'),
  ('Yogurt', 'dairy'),
  ('Greek yoghurt', 'dairy'),
  ('Double cream', 'dairy'),
  ('Single cream', 'dairy'),
  ('Sour cream', 'dairy'),
  ('Creme fraiche', 'dairy'),

  // Meat & Fish
  ('Chicken', 'meat_fish'),
  ('Whole chicken', 'meat_fish'),
  ('Chicken breast', 'meat_fish'),
  ('Chicken breasts', 'meat_fish'),
  ('Chicken thighs', 'meat_fish'),
  ('Chicken drumsticks', 'meat_fish'),
  ('Turkey mince', 'meat_fish'),
  ('Beef mince', 'meat_fish'),
  ('Steak', 'meat_fish'),
  ('Sirloin steak', 'meat_fish'),
  ('Pork chops', 'meat_fish'),
  ('Pork mince', 'meat_fish'),
  ('Lamb chops', 'meat_fish'),
  ('Lamb mince', 'meat_fish'),
  ('Bacon', 'meat_fish'),
  ('Streaky bacon', 'meat_fish'),
  ('Back bacon', 'meat_fish'),
  ('Sausages', 'meat_fish'),
  ('Pork sausages', 'meat_fish'),
  ('Chorizo', 'meat_fish'),
  ('Ham', 'meat_fish'),
  ('Cooked ham', 'meat_fish'),
  ('Salami', 'meat_fish'),
  ('Burgers', 'meat_fish'),
  ('Salmon', 'meat_fish'),
  ('Salmon fillets', 'meat_fish'),
  ('Smoked salmon', 'meat_fish'),
  ('Cod', 'meat_fish'),
  ('Haddock', 'meat_fish'),
  ('Prawns', 'meat_fish'),
  ('King prawns', 'meat_fish'),
  ('Tofu', 'meat_fish'),

  // Pantry
  ('Pasta', 'pantry'),
  ('Spaghetti', 'pantry'),
  ('Penne', 'pantry'),
  ('Fusilli', 'pantry'),
  ('Rice', 'pantry'),
  ('Basmati rice', 'pantry'),
  ('Noodles', 'pantry'),
  ('Couscous', 'pantry'),
  ('Oats', 'pantry'),
  ('Porridge oats', 'pantry'),
  ('Cereal', 'pantry'),
  ('Granola', 'pantry'),
  ('Muesli', 'pantry'),
  ('Flour', 'pantry'),
  ('Plain flour', 'pantry'),
  ('Self raising flour', 'pantry'),
  ('Sugar', 'pantry'),
  ('Caster sugar', 'pantry'),
  ('Olive oil', 'pantry'),
  ('Vegetable oil', 'pantry'),
  ('Sunflower oil', 'pantry'),
  ('Vinegar', 'pantry'),
  ('Balsamic vinegar', 'pantry'),
  ('Soy sauce', 'pantry'),
  ('Baked beans', 'pantry'),
  ('Tinned tomatoes', 'pantry'),
  ('Chopped tomatoes', 'pantry'),
  ('Passata', 'pantry'),
  ('Tomato puree', 'pantry'),
  ('Kidney beans', 'pantry'),
  ('Chickpeas', 'pantry'),
  ('Lentils', 'pantry'),
  ('Tinned tuna', 'pantry'),
  ('Coconut milk', 'pantry'),
  ('Tomato soup', 'pantry'),
  ('Pesto', 'pantry'),
  ('Pasta sauce', 'pantry'),
  ('Curry paste', 'pantry'),
  ('Stock cubes', 'pantry'),
  ('Chicken stock', 'pantry'),
  ('Vegetable stock', 'pantry'),
  ('Ketchup', 'pantry'),
  ('Tomato ketchup', 'pantry'),
  ('Mayonnaise', 'pantry'),
  ('Mustard', 'pantry'),
  ('Jam', 'pantry'),
  ('Marmalade', 'pantry'),
  ('Honey', 'pantry'),
  ('Peanut butter', 'pantry'),
  ('Marmite', 'pantry'),
  ('Salt', 'pantry'),
  ('Black pepper', 'pantry'),
  ('Crisps', 'pantry'),
  ('Biscuits', 'pantry'),
  ('Digestives', 'pantry'),
  ('Chocolate', 'pantry'),
  ('Crackers', 'pantry'),
  ('Nuts', 'pantry'),

  // Frozen
  ('Frozen peas', 'frozen'),
  ('Frozen sweetcorn', 'frozen'),
  ('Frozen spinach', 'frozen'),
  ('Frozen berries', 'frozen'),
  ('Frozen raspberries', 'frozen'),
  ('Frozen blueberries', 'frozen'),
  ('Frozen chips', 'frozen'),
  ('Oven chips', 'frozen'),
  ('Hash browns', 'frozen'),
  ('Fish fingers', 'frozen'),
  ('Frozen prawns', 'frozen'),
  ('Frozen pizza', 'frozen'),
  ('Ice cream', 'frozen'),
  ('Ice lollies', 'frozen'),
  ('Sorbet', 'frozen'),
  ('Puff pastry', 'frozen'),
  ('Yorkshire puddings', 'frozen'),
  ('Ice cubes', 'frozen'),

  // Drinks
  ('Water', 'drinks'),
  ('Sparkling water', 'drinks'),
  ('Still water', 'drinks'),
  ('Tonic water', 'drinks'),
  ('Orange juice', 'drinks'),
  ('Apple juice', 'drinks'),
  ('Cranberry juice', 'drinks'),
  ('Squash', 'drinks'),
  ('Orange squash', 'drinks'),
  ('Lemonade', 'drinks'),
  ('Cola', 'drinks'),
  ('Ginger beer', 'drinks'),
  ('Tea', 'drinks'),
  ('Tea bags', 'drinks'),
  ('Teabags', 'drinks'),
  ('Green tea', 'drinks'),
  ('Coffee', 'drinks'),
  ('Ground coffee', 'drinks'),
  ('Coffee beans', 'drinks'),
  ('Instant coffee', 'drinks'),
  ('Hot chocolate', 'drinks'),
  ('Smoothie', 'drinks'),
  ('Beer', 'drinks'),
  ('Cider', 'drinks'),
  ('Wine', 'drinks'),
  ('Prosecco', 'drinks'),

  // Household
  ('Loo roll', 'household'),
  ('Toilet roll', 'household'),
  ('Toilet paper', 'household'),
  ('Kitchen roll', 'household'),
  ('Tissues', 'household'),
  ('Washing-up liquid', 'household'),
  ('Dishwasher tablets', 'household'),
  ('Rinse aid', 'household'),
  ('Laundry detergent', 'household'),
  ('Washing powder', 'household'),
  ('Washing pods', 'household'),
  ('Fabric softener', 'household'),
  ('Bleach', 'household'),
  ('Surface cleaner', 'household'),
  ('Kitchen spray', 'household'),
  ('Bathroom cleaner', 'household'),
  ('Sponges', 'household'),
  ('Bin bags', 'household'),
  ('Cling film', 'household'),
  ('Tin foil', 'household'),
  ('Baking paper', 'household'),
  ('Hand soap', 'household'),
  ('Shower gel', 'household'),
  ('Shampoo', 'household'),
  ('Conditioner', 'household'),
  ('Toothpaste', 'household'),
  ('Deodorant', 'household'),
  ('Nappies', 'household'),

  // Other
  ('Cat food', 'other'),
  ('Dog food', 'other'),
  ('Cat litter', 'other'),
  ('Flowers', 'other'),
  ('Birthday card', 'other'),
  ('Batteries', 'other'),
];

const Map<String, String> _latinFoldMap = {
  'à': 'a',
  'á': 'a',
  'â': 'a',
  'ã': 'a',
  'ä': 'a',
  'å': 'a',
  'ç': 'c',
  'è': 'e',
  'é': 'e',
  'ê': 'e',
  'ë': 'e',
  'ì': 'i',
  'í': 'i',
  'î': 'i',
  'ï': 'i',
  'ñ': 'n',
  'ò': 'o',
  'ó': 'o',
  'ô': 'o',
  'õ': 'o',
  'ö': 'o',
  'ù': 'u',
  'ú': 'u',
  'û': 'u',
  'ü': 'u',
  'ý': 'y',
  'ÿ': 'y',
};

final RegExp _combiningMarksRe = RegExp(r'[\u0300-\u036f]');
final RegExp _apostropheRe = RegExp(r"['’]");
final RegExp _nonAlnumRe = RegExp(r'[^a-z0-9]+');

/// Normalizes a shopping query or item name for deduplication and matching,
/// mirroring `normalizeShoppingName` on the backend.
String normalizeShoppingQuery(String raw) {
  final stripped = raw
      .replaceAll(_combiningMarksRe, '')
      .toLowerCase();
  final buffer = StringBuffer();
  for (final codeUnit in stripped.runes) {
    final ch = String.fromCharCode(codeUnit);
    buffer.write(_latinFoldMap[ch] ?? ch);
  }
  return buffer
      .toString()
      .replaceAll(_apostropheRe, '')
      .replaceAll(_nonAlnumRe, ' ')
      .trim();
}

final List<({String name, String norm, String category})> _normalizedLexicon = [
  for (final (name, category) in kUkGroceryLexicon)
    (name: name, norm: normalizeShoppingQuery(name), category: category),
];

/// Infers a supermarket aisle category from [kUkGroceryLexicon], defaulting to `'other'`.
String inferShoppingCategoryFromLexicon(String name) {
  final norm = normalizeShoppingQuery(name);
  if (norm.isEmpty) return 'other';
  for (final entry in _normalizedLexicon) {
    if (entry.norm == norm) return entry.category;
  }
  // Longest word-boundary phrase fallback.
  final byLen = [..._normalizedLexicon]
    ..sort((a, b) => b.norm.length.compareTo(a.norm.length));
  for (final entry in byLen) {
    if (norm == entry.norm ||
        norm.startsWith('${entry.norm} ') ||
        norm.endsWith(' ${entry.norm}') ||
        norm.contains(' ${entry.norm} ')) {
      return entry.category;
    }
  }
  return 'other';
}

/// Ranks autocomplete suggestions for [query]:
/// 1. Household [history] matches (by `buyCount` desc, then `lastBoughtAt` desc),
///    preserving the household's remembered `category`.
/// 2. Bundled [kUkGroceryLexicon] matches, deduplicated against history.
/// Excludes any item whose normalized name is in [openNormalizedNames].
List<ShoppingSuggestion> rankShoppingSuggestions({
  required String query,
  required List<ShoppingHistoryItem> history,
  required Set<String> openNormalizedNames,
  int limit = 6,
}) {
  final normQuery = normalizeShoppingQuery(query);
  if (normQuery.isEmpty || limit <= 0) return const [];

  final seenNorms = <String>{};

  final matchedHistory = <({ShoppingHistoryItem item, String norm})>[];
  for (final h in history) {
    final norm = normalizeShoppingQuery(
      h.normalizedName.isNotEmpty ? h.normalizedName : h.displayName,
    );
    if (norm.isEmpty || openNormalizedNames.contains(norm)) continue;
    if (!norm.contains(normQuery)) continue;
    if (seenNorms.add(norm)) {
      matchedHistory.add((item: h, norm: norm));
    }
  }

  matchedHistory.sort((a, b) {
    final countCmp = b.item.buyCount.compareTo(a.item.buyCount);
    if (countCmp != 0) return countCmp;
    final dateCmp = b.item.lastBoughtAt.compareTo(a.item.lastBoughtAt);
    if (dateCmp != 0) return dateCmp;
    return a.item.displayName.toLowerCase().compareTo(
      b.item.displayName.toLowerCase(),
    );
  });

  final results = <ShoppingSuggestion>[
    for (final match in matchedHistory)
      ShoppingSuggestion(
        name: match.item.displayName,
        normalizedName: match.norm,
        category: kShoppingCategories.contains(match.item.category)
            ? match.item.category
            : 'other',
        defaultQuantity: match.item.defaultQuantity,
        fromHistory: true,
      ),
  ];

  if (results.length >= limit) {
    return results.sublist(0, limit);
  }

  final lexiconMatches =
      <({String name, String norm, String category, int rank})>[];
  for (final entry in _normalizedLexicon) {
    if (entry.norm.isEmpty || openNormalizedNames.contains(entry.norm)) {
      continue;
    }
    if (seenNorms.contains(entry.norm)) continue;
    if (!entry.norm.contains(normQuery)) continue;

    final int rank;
    if (entry.norm == normQuery) {
      rank = 0;
    } else if (entry.norm.startsWith(normQuery)) {
      rank = 1;
    } else if (entry.norm.contains(' $normQuery')) {
      rank = 2;
    } else {
      rank = 3;
    }

    if (seenNorms.add(entry.norm)) {
      lexiconMatches.add((
        name: entry.name,
        norm: entry.norm,
        category: entry.category,
        rank: rank,
      ));
    }
  }

  lexiconMatches.sort((a, b) {
    final rankCmp = a.rank.compareTo(b.rank);
    if (rankCmp != 0) return rankCmp;
    return a.name.toLowerCase().compareTo(b.name.toLowerCase());
  });

  for (final match in lexiconMatches) {
    if (results.length >= limit) break;
    results.add(
      ShoppingSuggestion(
        name: match.name,
        normalizedName: match.norm,
        category: match.category,
        fromHistory: false,
      ),
    );
  }

  return results;
}
