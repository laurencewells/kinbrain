import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:kinbrain_mobile/net/api_client.dart';
import 'package:kinbrain_mobile/net/demo_api.dart';
import 'package:kinbrain_mobile/net/models.dart';
import 'package:kinbrain_mobile/net/transport.dart';
import 'package:kinbrain_mobile/screens/todos/uk_grocery_lexicon.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'fake_kinbrain_api.dart';

void main() {
  group('Shopping models', () {
    test('kShoppingCategories and shoppingCategoryLabel match fixed supermarket order', () {
      expect(kShoppingCategories, [
        'produce',
        'bakery',
        'dairy',
        'meat_fish',
        'pantry',
        'frozen',
        'drinks',
        'household',
        'other',
      ]);

      expect(
        kShoppingCategories.map(shoppingCategoryLabel).toList(),
        [
          'Produce',
          'Bakery',
          'Dairy & Eggs',
          'Meat & Fish',
          'Pantry',
          'Frozen',
          'Drinks',
          'Household',
          'Other',
        ],
      );
      expect(shoppingCategoryLabel('unknown_aisle'), 'Other');
    });

    test('ShoppingSnapshot.fromJson parses open, bought, and history cleanly', () {
      final snapshot = ShoppingSnapshot.fromJson({
        'open': [
          {
            'id': 'shop:whole-milk',
            'name': 'Whole milk',
            'normalized_name': 'whole milk',
            'quantity': '2 pints',
            'category': 'dairy',
            'notes': 'Organic',
            'status': 'open',
            'added_by': 'sarah@example.com',
            'bought_at': null,
            'bought_by': null,
            'created_at': '2026-12-10T08:00:00Z',
            'updated_at': '2026-12-10T08:00:00Z',
          },
        ],
        'bought': [
          {
            'id': 'shop:bananas',
            'name': 'Bananas',
            'normalized_name': 'bananas',
            'quantity': null,
            'category': 'produce',
            'notes': null,
            'status': 'bought',
            'added_by': 'sam@example.com',
            'bought_at': '2026-12-10T09:15:00Z',
            'bought_by': 'sarah@example.com',
            'created_at': '2026-12-09T18:00:00Z',
            'updated_at': '2026-12-10T09:15:00Z',
          },
        ],
        'history': [
          {
            'normalized_name': 'oat milk',
            'display_name': 'Oat milk',
            'category': 'dairy',
            'default_quantity': '2L',
            'buy_count': 7,
            'last_bought_at': '2026-12-08T10:00:00Z',
          },
        ],
      });

      expect(snapshot.open, hasLength(1));
      final openItem = snapshot.open.single;
      expect(openItem.id, 'shop:whole-milk');
      expect(openItem.name, 'Whole milk');
      expect(openItem.normalizedName, 'whole milk');
      expect(openItem.quantity, '2 pints');
      expect(openItem.category, 'dairy');
      expect(openItem.notes, 'Organic');
      expect(openItem.status, 'open');
      expect(openItem.addedBy, 'sarah@example.com');
      expect(openItem.boughtAt, isNull);
      expect(openItem.boughtBy, isNull);
      expect(openItem.createdAt, '2026-12-10T08:00:00Z');
      expect(openItem.updatedAt, '2026-12-10T08:00:00Z');

      expect(snapshot.bought, hasLength(1));
      final boughtItem = snapshot.bought.single;
      expect(boughtItem.id, 'shop:bananas');
      expect(boughtItem.status, 'bought');
      expect(boughtItem.boughtAt, '2026-12-10T09:15:00Z');
      expect(boughtItem.boughtBy, 'sarah@example.com');

      expect(snapshot.history, hasLength(1));
      final hist = snapshot.history.single;
      expect(hist.normalizedName, 'oat milk');
      expect(hist.displayName, 'Oat milk');
      expect(hist.category, 'dairy');
      expect(hist.defaultQuantity, '2L');
      expect(hist.buyCount, 7);
      expect(hist.lastBoughtAt, '2026-12-08T10:00:00Z');
    });

    test('ShoppingItem.copyWith updates fields and can clear nullable fields', () {
      const item = ShoppingItem(
        id: 'shop:oat-milk',
        name: 'Oat milk',
        normalizedName: 'oat milk',
        quantity: '2L',
        category: 'dairy',
        notes: 'Barista',
        status: 'bought',
        addedBy: 'sarah@example.com',
        boughtAt: '2026-12-10T09:00:00Z',
        boughtBy: 'sarah@example.com',
        createdAt: '2026-12-09T09:00:00Z',
        updatedAt: '2026-12-10T09:00:00Z',
      );

      final reopened = item.copyWith(
        status: 'open',
        quantity: null,
        notes: null,
        boughtAt: null,
        boughtBy: null,
      );
      expect(reopened.name, 'Oat milk');
      expect(reopened.status, 'open');
      expect(reopened.quantity, isNull);
      expect(reopened.notes, isNull);
      expect(reopened.boughtAt, isNull);
      expect(reopened.boughtBy, isNull);
    });
  });

  group('HttpKinbrainApi shopping methods', () {
    late http.Request seen;

    HttpKinbrainApi apiFor(Object response, {int status = 200}) {
      return HttpKinbrainApi(
        transport: ApiTransport(
          baseUrl: 'https://f.test',
          client: MockClient((r) async {
            seen = r;
            return http.Response(
              jsonEncode(response),
              status,
              headers: {'content-type': 'application/json'},
            );
          }),
        ),
      );
    }

    Object? body() => jsonDecode(seen.body);

    test('getShopping sends GET /api/mobile/shopping with auth header', () async {
      final api = apiFor({
        'open': [
          {
            'id': 'shop:apples',
            'name': 'Apples',
            'normalized_name': 'apples',
            'quantity': '6',
            'category': 'produce',
            'notes': null,
            'status': 'open',
            'added_by': 'sarah@example.com',
            'bought_at': null,
            'bought_by': null,
            'created_at': '2026-12-10T08:00:00Z',
            'updated_at': '2026-12-10T08:00:00Z',
          },
        ],
        'bought': [],
        'history': [],
      });

      final snap = await api.getShopping('tok_123');
      expect(seen.method, 'GET');
      expect(seen.url.path, '/api/mobile/shopping');
      expect(seen.headers['Authorization'], 'Bearer tok_123');
      expect(snap.open.single.id, 'shop:apples');
    });

    test('addShoppingItem sends POST /api/mobile/shopping and decodes item', () async {
      final api = apiFor({
        'ok': true,
        'action': 'created',
        'item': {
          'id': 'shop:oat-milk',
          'name': 'Oat milk',
          'normalized_name': 'oat milk',
          'quantity': '2L',
          'category': 'dairy',
          'notes': 'Barista',
          'status': 'open',
          'added_by': 'sarah@example.com',
          'bought_at': null,
          'bought_by': null,
          'created_at': '2026-12-10T08:00:00Z',
          'updated_at': '2026-12-10T08:00:00Z',
        },
      }, status: 201);

      final item = await api.addShoppingItem(
        'tok_123',
        name: 'Oat milk',
        quantity: '2L',
        category: 'dairy',
        notes: 'Barista',
      );
      expect(seen.method, 'POST');
      expect(seen.url.path, '/api/mobile/shopping');
      expect(seen.headers['Authorization'], 'Bearer tok_123');
      expect(body(), {
        'name': 'Oat milk',
        'quantity': '2L',
        'category': 'dairy',
        'notes': 'Barista',
      });
      expect(item.id, 'shop:oat-milk');
      expect(item.category, 'dairy');
    });

    test('updateShoppingItem sends PATCH /api/mobile/shopping/<encodedId>', () async {
      final api = apiFor({
        'ok': true,
        'item': {
          'id': 'shop:oat-milk',
          'name': 'Oat milk',
          'normalized_name': 'oat milk',
          'quantity': null,
          'category': 'dairy',
          'notes': null,
          'status': 'bought',
          'added_by': 'sarah@example.com',
          'bought_at': '2026-12-10T10:00:00Z',
          'bought_by': 'sarah@example.com',
          'created_at': '2026-12-10T08:00:00Z',
          'updated_at': '2026-12-10T10:00:00Z',
        },
      });

      final updated = await api.updateShoppingItem(
        'tok_123',
        'shop:oat-milk',
        quantity: '',
        status: 'bought',
      );
      expect(seen.method, 'PATCH');
      expect(seen.url.path, '/api/mobile/shopping/shop%3Aoat-milk');
      expect(seen.headers['Authorization'], 'Bearer tok_123');
      expect(body(), {'quantity': null, 'status': 'bought'});
      expect(updated.status, 'bought');
      expect(updated.boughtBy, 'sarah@example.com');
    });

    test('deleteShoppingItem sends DELETE /api/mobile/shopping/<encodedId>', () async {
      final api = apiFor({'deleted': true});

      await api.deleteShoppingItem('tok_123', 'shop:oat-milk');
      expect(seen.method, 'DELETE');
      expect(seen.url.path, '/api/mobile/shopping/shop%3Aoat-milk');
      expect(seen.headers['Authorization'], 'Bearer tok_123');
    });

    test('clearBoughtShopping sends POST /api/mobile/shopping/clear-bought and returns deletedCount', () async {
      final api = apiFor({'deletedCount': 3});

      final count = await api.clearBoughtShopping('tok_123');
      expect(seen.method, 'POST');
      expect(seen.url.path, '/api/mobile/shopping/clear-bought');
      expect(seen.headers['Authorization'], 'Bearer tok_123');
      expect(count, 3);
    });
  });

  group('UK grocery lexicon & suggestion ranking', () {
    test('lexicon includes curated UK items in expected categories', () {
      expect(kUkGroceryLexicon.length, greaterThanOrEqualTo(250));
      expect(kUkGroceryLexicon, contains(('Oat milk', 'dairy')));
      expect(kUkGroceryLexicon, contains(('Orange juice', 'drinks')));
      expect(kUkGroceryLexicon, contains(('Toilet roll', 'household')));
      expect(kUkGroceryLexicon, contains(('Tinned tomatoes', 'pantry')));
    });

    test('normalizeShoppingQuery folds case, accents, apostrophes, and punctuation', () {
      expect(normalizeShoppingQuery('  Oat Milk! '), 'oat milk');
      expect(normalizeShoppingQuery("Crème fraîche"), 'creme fraiche');
      expect(normalizeShoppingQuery("Chef's choice"), 'chefs choice');
      expect(normalizeShoppingQuery('Semi-skimmed milk'), 'semi skimmed milk');
    });

    test('rankShoppingSuggestions prioritizes history by buyCount then lastBoughtAt, deduplicates, excludes open, and preserves remembered category', () {
      const history = [
        ShoppingHistoryItem(
          normalizedName: 'whole milk',
          displayName: 'Whole milk',
          category: 'dairy',
          defaultQuantity: '2 pints',
          buyCount: 12,
          lastBoughtAt: '2026-12-09T10:00:00Z',
        ),
        ShoppingHistoryItem(
          normalizedName: 'oat milk',
          displayName: 'Oat milk',
          // Remembered household override category (instead of default dairy)
          category: 'drinks',
          defaultQuantity: '2L',
          buyCount: 5,
          lastBoughtAt: '2026-12-08T10:00:00Z',
        ),
        ShoppingHistoryItem(
          normalizedName: 'almond milk',
          displayName: 'Almond milk',
          category: 'dairy',
          defaultQuantity: null,
          buyCount: 5,
          lastBoughtAt: '2026-12-09T12:00:00Z',
        ),
        ShoppingHistoryItem(
          normalizedName: 'soya milk',
          displayName: 'Soya milk',
          category: 'dairy',
          defaultQuantity: '1L',
          buyCount: 2,
          lastBoughtAt: '2026-12-01T10:00:00Z',
        ),
      ];

      final results = rankShoppingSuggestions(
        query: 'mil',
        history: history,
        openNormalizedNames: {'whole milk'},
        limit: 6,
      );

      // 'whole milk' is excluded because it is already open.
      expect(
        results.map((s) => s.normalizedName),
        isNot(contains('whole milk')),
      );

      // History matches come first: Almond milk (5, Dec 9) before Oat milk (5, Dec 8) before Soya milk (2).
      expect(results[0].name, 'Almond milk');
      expect(results[0].fromHistory, isTrue);

      expect(results[1].name, 'Oat milk');
      expect(results[1].fromHistory, isTrue);
      expect(results[1].category, 'drinks');
      expect(results[1].defaultQuantity, '2L');

      expect(results[2].name, 'Soya milk');
      expect(results[2].fromHistory, isTrue);

      // Lexicon items follow and must not duplicate history items.
      expect(results.length, 6);
      expect(
        results.map((s) => s.normalizedName).toSet().length,
        results.length,
      );
      expect(results.sublist(3).every((s) => !s.fromHistory), isTrue);
    });

    test('rankShoppingSuggestions returns empty list for blank query', () {
      const history = [
        ShoppingHistoryItem(
          normalizedName: 'milk',
          displayName: 'Milk',
          category: 'dairy',
          buyCount: 4,
          lastBoughtAt: '2026-12-08T10:00:00Z',
        ),
      ];
      expect(
        rankShoppingSuggestions(
          query: '   ',
          history: history,
          openNormalizedNames: const {},
        ),
        isEmpty,
      );
    });
  });

  group('DemoKinbrainApi and FakeKinbrainApi shopping support', () {
    test('DemoKinbrainApi supports full shopping CRUD lifecycle', () async {
      final api = DemoKinbrainApi();
      final initial = await api.getShopping('tok');
      expect(initial.open, isNotEmpty);

      final added = await api.addShoppingItem(
        'tok',
        name: 'Orange juice',
        quantity: '1L',
      );
      expect(added.category, 'drinks');

      final bought = await api.updateShoppingItem(
        'tok',
        added.id,
        status: 'bought',
      );
      expect(bought.status, 'bought');

      final cleared = await api.clearBoughtShopping('tok');
      expect(cleared, greaterThanOrEqualTo(1));
      final afterClear = await api.getShopping('tok');
      expect(afterClear.bought, isEmpty);
    });

    test('FakeKinbrainApi supports shopping CRUD lifecycle', () async {
      final api = FakeKinbrainApi();
      final added = await api.addShoppingItem(
        'tok',
        name: 'Pesto',
        category: 'pantry',
      );
      await api.updateShoppingItem('tok', added.id, status: 'bought');
      var snap = await api.getShopping('tok');
      expect(snap.bought.any((i) => i.id == added.id), isTrue);

      await api.deleteShoppingItem('tok', added.id);
      snap = await api.getShopping('tok');
      expect(snap.bought.any((i) => i.id == added.id), isFalse);
    });
  });
}
