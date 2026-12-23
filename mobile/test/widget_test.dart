import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kinbrain_mobile/main.dart';
import 'package:kinbrain_mobile/net/session_storage.dart';
import 'package:kinbrain_mobile/state/app_controller.dart';

import 'fake_kinbrain_api.dart';

void main() {
  testWidgets('2-step OTP login lands on 4-tab HomeShell and supports Chat, Calendar, TODOs, Brain & Sign out',
      (tester) async {
    final api = FakeKinbrainApi();
    final storage = MemorySessionStorage();
    final controller = AppController(api: api, storage: storage);
    await controller.init();

    await tester.pumpWidget(KinbrainApp(controller: controller));
    await tester.pumpAndSettle();

    // Step 1: Enter email and request OTP
    expect(find.text('Kinbrain'), findsOneWidget);
    await tester.enterText(
      find.byKey(const Key('login_email_field')),
      'robin@example.com',
    );
    await tester.tap(find.byKey(const Key('login_send_code_button')));
    await tester.pumpAndSettle();
    expect(api.lastRequestedEmail, 'robin@example.com');

    // Step 2: Enter 6-digit OTP and sign in
    await tester.enterText(
      find.byKey(const Key('login_code_field')),
      '123456',
    );
    await tester.tap(find.byKey(const Key('login_verify_button')));
    await tester.pumpAndSettle();

    // Chat tab loads history + pending staged action
    expect(find.text('Welcome back! How can I help today?'), findsOneWidget);
    expect(find.text('Add swimming lesson for Leo on Thursday'), findsOneWidget);

    // Confirm staged action card
    await tester.tap(find.byKey(const Key('confirm_action_act_1')));
    await tester.pumpAndSettle();
    expect(api.confirmedActions, contains('act_1'));

    // Dismiss SnackBar before interacting with the bottom composer
    await tester.pump(const Duration(seconds: 5));
    await tester.pumpAndSettle();

    // Send a chat message & tap 1-tap Undo
    await tester.enterText(
      find.byKey(const Key('chat_input_field')),
      'Add oat milk',
    );
    await tester.tap(find.byKey(const Key('chat_send_button')));
    await tester.pumpAndSettle();
    expect(find.text('Added Oat Milk to your shopping list.'), findsOneWidget);
    await tester.tap(find.byKey(const Key('chat_undo_button')));
    await tester.pumpAndSettle();
    expect(api.undoneMutations, contains('mut_1'));

    // Switch to Calendar tab
    await tester.tap(find.text('Calendar'));
    await tester.pumpAndSettle();
    expect(find.text('Leo Swimming'), findsOneWidget);

    // Switch to TODOs tab and complete a TODO
    await tester.tap(find.text('To-dos'));
    await tester.pumpAndSettle();
    expect(find.text('Book MOT for Volvo'), findsOneWidget);
    await tester.tap(find.byKey(const Key('todo_check_todo:1')));
    await tester.pumpAndSettle();
    expect(api.completedTodos, contains('todo:1'));
    // Let the row slide away and the "Done" snackbar time out.
    await tester.pump(const Duration(seconds: 6));
    await tester.pumpAndSettle();

    // Switch to Brain tab and search
    await tester.tap(find.text('Brain'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('List'));
    await tester.pumpAndSettle();
    expect(find.text('Volvo XC60'), findsOneWidget);
    expect(find.text('About your household'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('brain_search_field')), 'volvo');
    await tester.pumpAndSettle();
    expect(find.text('Volvo XC60'), findsOneWidget);
    expect(find.text('Leo'), findsNothing);

    // Open Settings & Sign Out
    await tester.tap(find.byKey(const Key('home_settings_button')));
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(
      find.byKey(const Key('settings_sign_out_button')),
      300,
      scrollable: find.byType(Scrollable).last,
    );
    await tester.drag(find.byType(Scrollable).last, const Offset(0, -400));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('settings_sign_out_button')));
    await tester.pumpAndSettle();
    expect(api.loggedOut, isTrue);
    expect(find.byKey(const Key('login_email_field')), findsOneWidget);
  });
}
