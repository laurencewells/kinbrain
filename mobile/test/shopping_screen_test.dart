import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kinbrain_mobile/net/api_client.dart';
import 'package:kinbrain_mobile/net/models.dart';
import 'package:kinbrain_mobile/net/session_storage.dart';
import 'package:kinbrain_mobile/screens/todos/todos_screen.dart';
import 'package:kinbrain_mobile/state/app_controller.dart';

import 'fake_kinbrain_api.dart';

class _FailingUpdateShoppingApi extends FakeKinbrainApi {
  @override
  Future<ShoppingItem> updateShoppingItem(
    String token,
    String id, {
    String? name,
    String? quantity,
    String? category,
    String? notes,
    String? status,
  }) async {
    throw const ApiException(500, 'Internal server error');
  }
}

Future<(FakeKinbrainApi, AppController)> _signedIn() async {
  final api = FakeKinbrainApi();
  final controller = AppController(api: api, storage: MemorySessionStorage());
  await controller.init();
  await controller.verifyLoginCode('a@example.com', '123456');
  return (api, controller);
}

Widget _host(Widget child) => MaterialApp(home: Scaffold(body: child));

Future<void> _switchToShopping(WidgetTester tester) async {
  final switcher = find.byKey(const Key('todos_mode_switcher'));
  expect(switcher, findsOneWidget);
  await tester.tap(
    find.descendant(of: switcher, matching: find.text('Shopping')),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets(
    'switching To-dos | Shopping loads getShopping, hides To-dos FAB, and groups open items in supermarket order',
    (tester) async {
      final (_, controller) = await _signedIn();
      await tester.pumpWidget(_host(TodosScreen(controller: controller)));
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('todo_add_fab')), findsOneWidget);
      expect(find.text('Book MOT for Volvo'), findsOneWidget);

      await _switchToShopping(tester);

      expect(find.byKey(const Key('todo_add_fab')), findsNothing);
      expect(find.text('Produce'), findsOneWidget);
      expect(find.text('Dairy & Eggs'), findsOneWidget);
      expect(find.text('Apples'), findsOneWidget);
      expect(find.text('6'), findsOneWidget);
      expect(find.text('Whole milk'), findsOneWidget);
      expect(find.text('2 pints'), findsOneWidget);
      expect(find.text('Bought (1)'), findsOneWidget);
      expect(find.text('Bread'), findsNothing);

      final produceY = tester.getTopLeft(find.text('Produce')).dy;
      final dairyY = tester.getTopLeft(find.text('Dairy & Eggs')).dy;
      expect(produceY, lessThan(dairyY));
    },
  );

  testWidgets(
    'typing in quick-add ranks history before lexicon, excludes open items, and tapping a suggestion adds it',
    (tester) async {
      final (api, controller) = await _signedIn();
      await tester.pumpWidget(_host(TodosScreen(controller: controller)));
      await tester.pumpAndSettle();
      await _switchToShopping(tester);

      await tester.enterText(
        find.byKey(const Key('shopping_quick_add_field')),
        'mil',
      );
      await tester.pumpAndSettle();

      final firstSuggestion = find.byKey(const Key('shopping_suggestion_0'));
      final secondSuggestion = find.byKey(const Key('shopping_suggestion_1'));
      expect(firstSuggestion, findsOneWidget);
      expect(secondSuggestion, findsOneWidget);
      expect(
        find.descendant(of: firstSuggestion, matching: find.text('Oat milk')),
        findsOneWidget,
      );
      expect(
        tester.getTopLeft(firstSuggestion).dy,
        lessThan(tester.getTopLeft(secondSuggestion).dy),
      );
      // Whole milk is already on the open list, so it appears once (in the list) and not as a suggestion.
      expect(find.text('Whole milk'), findsOneWidget);

      await tester.tap(firstSuggestion);
      await tester.pumpAndSettle();

      expect(api.shoppingAdds, hasLength(1));
      expect(api.shoppingAdds.single['name'], 'Oat milk');
      expect(api.shoppingAdds.single['category'], 'dairy');
      expect(api.shoppingAdds.single['quantity'], '2L');
      expect(find.byKey(const Key('shopping_suggestion_0')), findsNothing);
      expect(
        find.byKey(const Key('shopping_item_shop:oat-milk')),
        findsOneWidget,
      );
      expect(find.text('Oat milk'), findsOneWidget);
    },
  );

  testWidgets(
    'submitting via quick-add button adds a custom item in its inferred category',
    (tester) async {
      final (api, controller) = await _signedIn();
      await tester.pumpWidget(_host(TodosScreen(controller: controller)));
      await tester.pumpAndSettle();
      await _switchToShopping(tester);

      await tester.enterText(
        find.byKey(const Key('shopping_quick_add_field')),
        'Bananas',
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('shopping_quick_add_button')));
      await tester.pumpAndSettle();

      expect(api.shoppingAdds.single['name'], 'Bananas');
      expect(
        find.byKey(const Key('shopping_item_shop:bananas')),
        findsOneWidget,
      );
      expect(find.text('Bananas'), findsOneWidget);
    },
  );

  testWidgets(
    'tapping an open item checkbox calls updateShoppingItem(status: bought) and moves it to Bought',
    (tester) async {
      final (api, controller) = await _signedIn();
      await tester.pumpWidget(_host(TodosScreen(controller: controller)));
      await tester.pumpAndSettle();
      await _switchToShopping(tester);

      final appleCheck = find.descendant(
        of: find.byKey(const Key('shopping_item_shop:apples')),
        matching: find.byType(Checkbox),
      );
      await tester.tap(appleCheck);
      await tester.pumpAndSettle();

      expect(api.shoppingUpdates, hasLength(1));
      expect(api.shoppingUpdates.single['id'], 'shop:apples');
      expect(api.shoppingUpdates.single['status'], 'bought');
      expect(find.text('Produce'), findsNothing);
      expect(find.text('Bought (2)'), findsOneWidget);
      expect(find.byKey(const Key('shopping_item_shop:apples')), findsNothing);

      await tester.tap(find.byKey(const Key('shopping_bought_toggle')));
      await tester.pumpAndSettle();
      final boughtApple = find.byKey(const Key('shopping_item_shop:apples'));
      expect(boughtApple, findsOneWidget);
      final cb = tester.widget<Checkbox>(
        find.descendant(of: boughtApple, matching: find.byType(Checkbox)),
      );
      expect(cb.value, isTrue);
    },
  );

  testWidgets(
    'expanding Bought lets user uncheck an item back to open and clear bought items',
    (tester) async {
      final (api, controller) = await _signedIn();
      api.shopping.bought = [
        ...api.shopping.bought,
        const ShoppingItem(
          id: 'shop:eggs',
          name: 'Eggs',
          normalizedName: 'eggs',
          category: 'dairy',
          status: 'bought',
          addedBy: 'robin@example.com',
          boughtAt: '2037-12-09T09:00:00Z',
          boughtBy: 'robin@example.com',
          createdAt: '2037-12-08T09:00:00Z',
          updatedAt: '2037-12-09T09:00:00Z',
        ),
      ];
      await tester.pumpWidget(_host(TodosScreen(controller: controller)));
      await tester.pumpAndSettle();
      await _switchToShopping(tester);

      expect(find.text('Bought (2)'), findsOneWidget);
      await tester.tap(find.byKey(const Key('shopping_bought_toggle')));
      await tester.pumpAndSettle();

      expect(find.text('Bread'), findsOneWidget);
      expect(find.text('Eggs'), findsOneWidget);

      final breadCheck = find.descendant(
        of: find.byKey(const Key('shopping_item_shop:bread')),
        matching: find.byType(Checkbox),
      );
      await tester.tap(breadCheck);
      await tester.pumpAndSettle();

      expect(api.shoppingUpdates.single['id'], 'shop:bread');
      expect(api.shoppingUpdates.single['status'], 'open');
      expect(find.text('Bakery'), findsOneWidget);
      expect(find.text('Bought (1)'), findsOneWidget);

      await tester.tap(find.byKey(const Key('shopping_clear_bought_button')));
      await tester.pumpAndSettle();

      expect(api.clearBoughtCalls, 1);
      expect(find.text('Eggs'), findsNothing);
      expect(find.byKey(const Key('shopping_bought_toggle')), findsNothing);
    },
  );

  testWidgets(
    'tapping an item opens edit sheet with all fields, Save/Delete, and Delete clears 48px bottom inset',
    (tester) async {
      const screenHeight = 800.0;
      const navBarHeight = 48.0;
      tester.view.physicalSize = const Size(400, screenHeight);
      tester.view.devicePixelRatio = 1;
      tester.view.padding = const FakeViewPadding(bottom: navBarHeight);
      tester.view.viewPadding = const FakeViewPadding(bottom: navBarHeight);
      tester.view.viewInsets = FakeViewPadding.zero;
      addTearDown(tester.view.reset);

      final (api, controller) = await _signedIn();
      await tester.pumpWidget(
        MaterialApp(
          builder: (context, child) => MediaQuery(
            data: MediaQuery.of(context).copyWith(
              padding: const EdgeInsets.only(bottom: navBarHeight),
              viewPadding: const EdgeInsets.only(bottom: navBarHeight),
              viewInsets: EdgeInsets.zero,
            ),
            child: child!,
          ),
          home: Scaffold(body: TodosScreen(controller: controller)),
        ),
      );
      await tester.pumpAndSettle();
      await _switchToShopping(tester);

      await tester.tap(find.byKey(const Key('shopping_item_shop:whole-milk')));
      await tester.pumpAndSettle();

      expect(find.byType(BottomSheet), findsOneWidget);
      expect(find.text('Name'), findsOneWidget);
      expect(find.text('Quantity'), findsOneWidget);
      expect(find.text('Category'), findsOneWidget);
      expect(find.text('Notes'), findsOneWidget);
      expect(
        find.byType(DropdownButtonFormField<String>),
        findsOneWidget,
      );

      final saveBtn = find.byKey(const Key('shopping_edit_save_button'));
      final deleteBtn = find.byKey(const Key('shopping_edit_delete_button'));
      expect(saveBtn, findsOneWidget);
      expect(deleteBtn, findsOneWidget);

      final sheetMedia = MediaQuery.of(tester.element(find.byType(BottomSheet)));
      expect(sheetMedia.padding.bottom, navBarHeight);
      expect(sheetMedia.viewInsets, EdgeInsets.zero);

      expect(
        tester.getRect(deleteBtn).bottom,
        lessThanOrEqualTo(screenHeight - navBarHeight),
        reason:
            'Delete button must stay above the 48px Android system navigation bar',
      );

      // Edit fields and save
      final textFields = find.descendant(
        of: find.byType(BottomSheet),
        matching: find.byType(TextField),
      );
      await tester.enterText(textFields.at(0), 'Organic whole milk');
      await tester.enterText(textFields.at(1), '4 pints');
      await tester.enterText(textFields.at(2), 'From Waitrose');
      await tester.tap(find.byType(DropdownButtonFormField<String>));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Drinks').last);
      await tester.pumpAndSettle();
      await tester.tap(saveBtn);
      await tester.pumpAndSettle();

      expect(api.shoppingUpdates, hasLength(1));
      expect(api.shoppingUpdates.single['id'], 'shop:whole-milk');
      expect(api.shoppingUpdates.single['name'], 'Organic whole milk');
      expect(api.shoppingUpdates.single['quantity'], '4 pints');
      expect(api.shoppingUpdates.single['category'], 'drinks');
      expect(api.shoppingUpdates.single['notes'], 'From Waitrose');
      expect(find.text('Organic whole milk'), findsOneWidget);
      expect(find.text('4 pints'), findsOneWidget);
      expect(find.text('Drinks'), findsOneWidget);
    },
  );

  testWidgets(
    'deleting an item from the edit sheet confirms and calls deleteShoppingItem',
    (tester) async {
      final (api, controller) = await _signedIn();
      await tester.pumpWidget(_host(TodosScreen(controller: controller)));
      await tester.pumpAndSettle();
      await _switchToShopping(tester);

      await tester.tap(find.byKey(const Key('shopping_item_shop:apples')));
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const Key('shopping_edit_delete_button')));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(FilledButton, 'Delete'));
      await tester.pumpAndSettle();

      expect(api.shoppingDeletes, ['shop:apples']);
      expect(find.byKey(const Key('shopping_item_shop:apples')), findsNothing);
    },
  );

  testWidgets(
    'shopping load error displays LoadErrorView and retries cleanly',
    (tester) async {
      final (api, controller) = await _signedIn();
      tester.view.physicalSize = const Size(1280, 800);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);

      await tester.pumpWidget(_host(TodosScreen(controller: controller)));
      await tester.pumpAndSettle();

      api.failLoads = 1;
      await _switchToShopping(tester);

      expect(
        find.text("Can't reach Kinbrain. Check your connection and try again."),
        findsOneWidget,
      );
      await tester.tap(find.widgetWithText(OutlinedButton, 'Retry'));
      await tester.pumpAndSettle();

      expect(find.text('Apples'), findsOneWidget);
      expect(find.text('Whole milk'), findsOneWidget);
    },
  );

  testWidgets(
    'switching back from Shopping to To-dos restores To-dos FAB and list',
    (tester) async {
      final (_, controller) = await _signedIn();
      await tester.pumpWidget(_host(TodosScreen(controller: controller)));
      await tester.pumpAndSettle();

      await _switchToShopping(tester);
      expect(find.byKey(const Key('todo_add_fab')), findsNothing);

      final switcher = find.byKey(const Key('todos_mode_switcher'));
      await tester.tap(
        find.descendant(of: switcher, matching: find.text('To-dos')),
      );
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('todo_add_fab')), findsOneWidget);
      expect(find.text('Book MOT for Volvo'), findsOneWidget);
    },
  );

  testWidgets(
    'failed check-off rolls item back to open list and shows error snackbar',
    (tester) async {
      final api = _FailingUpdateShoppingApi();
      final controller = AppController(
        api: api,
        storage: MemorySessionStorage(),
      );
      await controller.init();
      await controller.verifyLoginCode('a@example.com', '123456');

      await tester.pumpWidget(_host(TodosScreen(controller: controller)));
      await tester.pumpAndSettle();
      await _switchToShopping(tester);

      final appleCheck = find.descendant(
        of: find.byKey(const Key('shopping_item_shop:apples')),
        matching: find.byType(Checkbox),
      );
      await tester.tap(appleCheck);
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('shopping_item_shop:apples')), findsOneWidget);
      expect(find.text('Bought (1)'), findsOneWidget);
      expect(find.textContaining("Couldn't save that."), findsOneWidget);
    },
  );

  testWidgets(
    'autocomplete suggestions do not overflow on short phone height',
    (tester) async {
      tester.view.physicalSize = const Size(360, 380);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);

      final (_, controller) = await _signedIn();
      await tester.pumpWidget(_host(TodosScreen(controller: controller)));
      await tester.pumpAndSettle();
      await _switchToShopping(tester);

      await tester.enterText(
        find.byKey(const Key('shopping_quick_add_field')),
        'mil',
      );
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('shopping_suggestion_0')), findsOneWidget);
    },
  );
}
