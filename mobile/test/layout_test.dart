import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kinbrain_mobile/net/session_storage.dart';
import 'package:kinbrain_mobile/screens/home_shell.dart';
import 'package:kinbrain_mobile/screens/household/profile_screen.dart';
import 'package:kinbrain_mobile/screens/todos/shopping_view.dart';
import 'package:kinbrain_mobile/state/app_controller.dart';

import 'fake_admin_api.dart';
import 'fake_kinbrain_api.dart';

Future<AppController> _signedIn() async {
  final controller = AppController(
    api: FakeKinbrainApi(),
    storage: MemorySessionStorage(),
  );
  await controller.init();
  await controller.verifyLoginCode('a@example.com', '123456');
  return controller;
}

Future<void> _pump(WidgetTester tester, Size size) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final controller = await _signedIn();
  await tester.pumpWidget(MaterialApp(home: HomeShell(controller: controller)));
  await tester.pumpAndSettle();
}

Future<void> _openTodo(WidgetTester tester) async {
  await tester.tap(find.text('To-dos'));
  await tester.pumpAndSettle();
  await tester.tap(find.text('Book MOT for Volvo'));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('phone width uses the bottom NavigationBar', (tester) async {
    await _pump(tester, const Size(400, 800));
    expect(find.byType(NavigationBar), findsOneWidget);
    expect(find.byType(NavigationRail), findsNothing);
  });

  testWidgets('wide width uses the NavigationRail', (tester) async {
    await _pump(tester, const Size(1280, 800));
    expect(find.byType(NavigationRail), findsOneWidget);
    expect(find.byType(NavigationBar), findsNothing);
  });

  testWidgets('wide: to-do editor opens as a side panel, not a bottom sheet', (
    tester,
  ) async {
    await _pump(tester, const Size(1280, 800));
    await _openTodo(tester);
    expect(find.byKey(const Key('todo_title_field')), findsOneWidget);
    expect(find.byType(BottomSheet), findsNothing);
  });

  testWidgets('phone: to-do editor is a bottom sheet', (tester) async {
    await _pump(tester, const Size(400, 800));
    await _openTodo(tester);
    expect(find.byKey(const Key('todo_title_field')), findsOneWidget);
    expect(find.byType(BottomSheet), findsOneWidget);
  });

  testWidgets(
    'phone: bottom sheet content respects bottom system navigation bar inset',
    (tester) async {
      const screenHeight = 800.0;
      const navBarHeight = 48.0;
      tester.view.padding = const FakeViewPadding(bottom: navBarHeight);
      tester.view.viewPadding = const FakeViewPadding(bottom: navBarHeight);
      await _pump(tester, const Size(400, screenHeight));
      await _openTodo(tester);

      final deleteButton = find.byKey(const Key('todo_delete_button'));
      expect(deleteButton, findsOneWidget);
      await tester.ensureVisible(deleteButton);
      await tester.pumpAndSettle();
      expect(
        tester.getRect(deleteButton).bottom,
        lessThanOrEqualTo(screenHeight - navBarHeight),
      );
    },
  );

  testWidgets(
    'wide: chat composer respects bottom system navigation bar inset',
    (tester) async {
      const screenHeight = 800.0;
      const navBarHeight = 48.0;
      tester.view.padding = const FakeViewPadding(bottom: navBarHeight);
      tester.view.viewPadding = const FakeViewPadding(bottom: navBarHeight);
      await _pump(tester, const Size(1280, screenHeight));

      final sendButton = find.byKey(const Key('chat_send_button'));
      expect(sendButton, findsOneWidget);
      expect(
        tester.getRect(sendButton).bottom,
        lessThanOrEqualTo(screenHeight - navBarHeight),
      );
    },
  );

  testWidgets(
    'pushed household screen (ProfileScreen) clears bottom system navigation bar inset',
    (tester) async {
      const screenHeight = 420.0;
      const navBarHeight = 48.0;
      tester.view.physicalSize = const Size(400, screenHeight);
      tester.view.devicePixelRatio = 1;
      tester.view.padding = const FakeViewPadding(bottom: navBarHeight);
      tester.view.viewPadding = const FakeViewPadding(bottom: navBarHeight);
      addTearDown(tester.view.reset);

      final admin = FakeHouseholdAdminApi()
        ..profile = List.filled(30, 'Household detail line').join('\n');
      final controller = AppController(
        api: FakeKinbrainApi(),
        storage: MemorySessionStorage(),
        adminApi: admin,
      );
      await controller.init();
      await controller.verifyLoginCode('a@example.com', '123456');

      await tester.pumpWidget(
        MaterialApp(home: ProfileScreen(controller: controller)),
      );
      await tester.pumpAndSettle();

      final scrollable = tester.state<ScrollableState>(
        find.byType(Scrollable).first,
      );
      scrollable.position.jumpTo(scrollable.position.maxScrollExtent);
      await tester.pumpAndSettle();

      final saveButton = find.byKey(const Key('profile_save'));
      expect(saveButton, findsOneWidget);
      expect(
        tester.getRect(saveButton).bottom,
        lessThanOrEqualTo(screenHeight - navBarHeight),
      );
    },
  );

  testWidgets(
    'wide: ShoppingView clears bottom system navigation bar inset when scrolled',
    (tester) async {
      const screenHeight = 420.0;
      const navBarHeight = 48.0;
      tester.view.physicalSize = const Size(1280, screenHeight);
      tester.view.devicePixelRatio = 1;
      tester.view.padding = const FakeViewPadding(bottom: navBarHeight);
      tester.view.viewPadding = const FakeViewPadding(bottom: navBarHeight);
      addTearDown(tester.view.reset);

      final api = FakeKinbrainApi();
      for (var i = 1; i <= 15; i++) {
        api.shopping.addItem(name: 'Pantry item $i', category: 'pantry');
      }
      final controller = AppController(
        api: api,
        storage: MemorySessionStorage(),
      );
      await controller.init();
      await controller.verifyLoginCode('a@example.com', '123456');

      await tester.pumpWidget(
        MaterialApp(home: HomeShell(controller: controller)),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('To-dos'));
      await tester.pumpAndSettle();
      final switcher = find.byKey(const Key('todos_mode_switcher'));
      await tester.tap(
        find.descendant(of: switcher, matching: find.text('Shopping')),
      );
      await tester.pumpAndSettle();

      final scrollable = tester.state<ScrollableState>(
        find.descendant(
          of: find.descendant(
            of: find.byType(ShoppingView),
            matching: find.byType(RefreshIndicator),
          ),
          matching: find.byType(Scrollable),
        ),
      );
      for (var pass = 0; pass < 3; pass++) {
        scrollable.position.jumpTo(scrollable.position.maxScrollExtent);
        await tester.pumpAndSettle();
      }

      final clearBought = find.byKey(const Key('shopping_clear_bought_button'));
      expect(clearBought, findsOneWidget);
      expect(
        tester.getRect(clearBought).bottom,
        lessThanOrEqualTo(screenHeight - navBarHeight),
      );
    },
  );
}
