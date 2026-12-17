import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kinbrain_mobile/net/api_client.dart';
import 'package:kinbrain_mobile/net/session_storage.dart';
import 'package:kinbrain_mobile/net/tidy_models.dart';
import 'package:kinbrain_mobile/screens/home_shell.dart';
import 'package:kinbrain_mobile/screens/settings/settings_screen.dart';
import 'package:kinbrain_mobile/screens/settings/tidy_queue_screen.dart';
import 'package:kinbrain_mobile/state/app_controller.dart';

import 'fake_kinbrain_api.dart';

Future<(FakeKinbrainApi, AppController)> _signedIn({
  String role = 'admin',
}) async {
  final api = FakeKinbrainApi()..role = role;
  final controller = AppController(api: api, storage: MemorySessionStorage());
  await controller.init();
  await controller.verifyLoginCode('a@example.com', '123456');
  return (api, controller);
}

TidyCard _yesNo(String id) => TidyCard.fromJson({
  'id': id,
  'kind': 'person_pair',
  'prompt': 'Are these the same person?',
  'detail': 'Money summary here',
  'input': 'yes_no',
  'options': [
    {'id': 'a', 'label': 'Gran', 'hint': '4 events'},
    {'id': 'b', 'label': 'Granny Pat', 'hint': '1 event'},
  ],
});

TidyCard _pick(String id) => TidyCard.fromJson({
  'id': id,
  'kind': 'pick_match',
  'prompt': 'Which Sam is this?',
  'input': 'pick',
  'options': [
    {'id': 'p1', 'label': 'Sam Kendall'},
    {'id': 'p2', 'label': 'Sam Hartley', 'hint': 'Cousin'},
  ],
});

TidyCard _text(String id) => TidyCard.fromJson({
  'id': id,
  'kind': 'gap_question',
  'prompt': "What's Rosie's school called?",
  'input': 'text',
});

Future<void> _open(WidgetTester tester, AppController c) async {
  await tester.pumpWidget(MaterialApp(home: TidyQueueScreen(controller: c)));
  await tester.pumpAndSettle();
}

void main() {
  for (final role in ['admin', 'member']) {
    testWidgets('settings shows the Tidy up tile with a count ($role)', (
      tester,
    ) async {
      final (api, controller) = await _signedIn(role: role);
      api.tidyWaiting = 6;
      await tester.pumpWidget(
        MaterialApp(home: SettingsScreen(controller: controller)),
      );
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('settings_tidy_up')), findsOneWidget);
      expect(find.text('Tidy up'), findsOneWidget);
      expect(find.text('6 waiting'), findsOneWidget);
    });
  }

  testWidgets('settings says All tidy at zero', (tester) async {
    final (_, controller) = await _signedIn();
    await tester.pumpWidget(
      MaterialApp(home: SettingsScreen(controller: controller)),
    );
    await tester.pumpAndSettle();
    expect(find.text('All tidy'), findsOneWidget);
  });

  testWidgets('buttons send yes / no / later and move on', (tester) async {
    final (api, controller) = await _signedIn();
    api.tidyQueue = [_yesNo('c1'), _yesNo('c2'), _yesNo('c3'), _yesNo('c4')];
    await _open(tester, controller);
    expect(find.text('1 of 4'), findsOneWidget);
    expect(find.text('Money summary here'), findsOneWidget);
    // yes_no options are display only.
    expect(find.text('Gran'), findsOneWidget);
    expect(find.text('Granny Pat'), findsOneWidget);
    expect(find.byKey(const Key('tidy_option_a')), findsNothing);

    await tester.tap(find.byKey(const Key('tidy_yes')));
    await tester.pumpAndSettle();
    expect(find.text('2 of 4'), findsOneWidget);
    await tester.tap(find.byKey(const Key('tidy_no')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('tidy_later')));
    await tester.pumpAndSettle();
    expect(api.tidyAnswers.map((a) => a['answer']), ['yes', 'no', 'later']);
    expect(api.tidyAnswers.map((a) => a['id']), ['c1', 'c2', 'c3']);
  });

  testWidgets('swipe right is yes, swipe left is no', (tester) async {
    final (api, controller) = await _signedIn();
    api.tidyQueue = [_yesNo('c1'), _yesNo('c2'), _yesNo('c3')];
    await _open(tester, controller);
    await tester.drag(find.byKey(const Key('tidy_card')), const Offset(400, 0));
    await tester.pumpAndSettle();
    expect(find.text('2 of 3'), findsOneWidget);
    await tester.drag(
      find.byKey(const Key('tidy_card')),
      const Offset(-400, 0),
    );
    await tester.pumpAndSettle();
    expect(find.text('3 of 3'), findsOneWidget);
    expect(api.tidyAnswers.map((a) => a['answer']), ['yes', 'no']);
  });

  testWidgets('a pick card sends the chosen option as the value', (
    tester,
  ) async {
    final (api, controller) = await _signedIn();
    api.tidyQueue = [_pick('c1')];
    await _open(tester, controller);
    expect(find.byKey(const Key('tidy_no')), findsOneWidget);
    expect(find.byKey(const Key('tidy_later')), findsOneWidget);
    expect(find.byKey(const Key('tidy_yes')), findsNothing);
    await tester.tap(find.byKey(const Key('tidy_option_p2')));
    await tester.pumpAndSettle();
    expect(api.tidyAnswers.single, {
      'id': 'c1',
      'answer': 'yes',
      'value': 'p2',
    });
  });

  testWidgets('a text card saves, skips or says don\'t know', (tester) async {
    final (api, controller) = await _signedIn();
    api.tidyQueue = [_text('c1'), _text('c2'), _text('c3')];
    await _open(tester, controller);

    final save = find.widgetWithText(FilledButton, 'Save');
    expect(tester.widget<FilledButton>(save).onPressed, isNull);
    await tester.enterText(find.byKey(const Key('tidy_text')), '  Oakfield  ');
    await tester.pump();
    expect(tester.widget<FilledButton>(save).onPressed, isNotNull);
    await tester.tap(save);
    await tester.pumpAndSettle();

    await tester.tap(find.text('Skip'));
    await tester.pumpAndSettle();
    await tester.tap(find.text("Don't know"));
    await tester.pumpAndSettle();

    expect(api.tidyAnswers, [
      {'id': 'c1', 'answer': 'yes', 'value': 'Oakfield'},
      {'id': 'c2', 'answer': 'later', 'value': null},
      {'id': 'c3', 'answer': 'no', 'value': null},
    ]);
  });

  testWidgets('a 409 skips silently to the next card', (tester) async {
    final (api, controller) = await _signedIn();
    api.tidyQueue = [_yesNo('c1'), _yesNo('c2')];
    api.tidyAnswerError = const TidyConflict();
    await _open(tester, controller);
    await tester.tap(find.byKey(const Key('tidy_yes')));
    await tester.pumpAndSettle();
    expect(find.text('2 of 2'), findsOneWidget);
    expect(find.textContaining("Couldn't save"), findsNothing);
  });

  testWidgets('a server error keeps the card and says so', (tester) async {
    final (api, controller) = await _signedIn();
    api.tidyQueue = [_yesNo('c1'), _yesNo('c2')];
    api.tidyAnswerError = const ApiException(502, 'boom');
    await _open(tester, controller);
    await tester.tap(find.byKey(const Key('tidy_yes')));
    await tester.pumpAndSettle();
    expect(find.text('1 of 2'), findsOneWidget);
    expect(find.text("Couldn't save that — try again"), findsOneWidget);
    await tester.tap(find.byKey(const Key('tidy_yes')));
    await tester.pumpAndSettle();
    expect(find.text('2 of 2'), findsOneWidget);
    expect(find.textContaining("Couldn't save"), findsNothing);
  });

  testWidgets('a 404 skips silently to the next card', (tester) async {
    final (api, controller) = await _signedIn();
    api.tidyQueue = [_yesNo('c1'), _yesNo('c2')];
    api.tidyAnswerError = const ApiException(404, 'gone');
    await _open(tester, controller);
    await tester.tap(find.byKey(const Key('tidy_yes')));
    await tester.pumpAndSettle();
    expect(find.text('2 of 2'), findsOneWidget);
    expect(find.textContaining("Couldn't save"), findsNothing);
  });

  group('banner', () {
    final t0 = DateTime(2026, 12, 10, 9);
    test('shouldShowTidyBanner rules', () {
      expect(shouldShowTidyBanner(waiting: 4, now: t0), isFalse);
      expect(shouldShowTidyBanner(waiting: 5, now: t0), isTrue);
      final d = TidyDismissal(count: 6, at: t0);
      final later = t0.add(const Duration(days: 1));
      expect(
        shouldShowTidyBanner(waiting: 8, dismissed: d, now: later),
        isFalse,
      );
      expect(
        shouldShowTidyBanner(waiting: 9, dismissed: d, now: later),
        isTrue,
      );
      final days3 = t0.add(const Duration(days: 3, minutes: 1));
      expect(
        shouldShowTidyBanner(waiting: 6, dismissed: d, now: days3),
        isTrue,
      );
      expect(shouldShowTidyBanner(waiting: 0, now: t0), isFalse);
      expect(
        shouldShowTidyBanner(waiting: 0, dismissed: d, now: days3),
        isFalse,
      );
    });

    Future<void> openShell(WidgetTester tester, AppController c) async {
      await tester.pumpWidget(MaterialApp(home: HomeShell(controller: c)));
      await tester.pumpAndSettle();
    }

    testWidgets('shows on open and Start opens the queue', (tester) async {
      final (api, controller) = await _signedIn();
      api.tidyWaiting = 6;
      await openShell(tester, controller);
      expect(find.byKey(const Key('tidy_banner')), findsOneWidget);
      expect(find.text('6 quick things to tidy up'), findsOneWidget);
      await tester.tap(find.text('Start'));
      await tester.pumpAndSettle();
      expect(find.byType(TidyQueueScreen), findsOneWidget);
    });

    testWidgets('close hides it and stores the dismissal', (tester) async {
      final (api, controller) = await _signedIn();
      api.tidyWaiting = 6;
      await openShell(tester, controller);
      await tester.tap(find.byKey(const Key('tidy_banner_close')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('tidy_banner')), findsNothing);
      final d = await controller.storage.readTidyDismissal();
      expect(d?.count, 6);
    });

    testWidgets('stays hidden when dismissed recently with little new', (
      tester,
    ) async {
      final (api, controller) = await _signedIn();
      api.tidyWaiting = 7;
      await controller.storage.writeTidyDismissal(
        TidyDismissal(count: 6, at: DateTime.now()),
      );
      await openShell(tester, controller);
      expect(find.byKey(const Key('tidy_banner')), findsNothing);
    });

    testWidgets('a failed summary shows nothing', (tester) async {
      final (api, controller) = await _signedIn();
      api.tidyWaiting = 6;
      api.tidySummaryError = const ApiException(500, 'boom');
      await openShell(tester, controller);
      expect(find.byKey(const Key('tidy_banner')), findsNothing);
      expect(find.textContaining('boom'), findsNothing);
      expect(find.textContaining('Something went wrong'), findsNothing);
    });

    testWidgets('returning from the queue re-fetches the count', (
      tester,
    ) async {
      final (api, controller) = await _signedIn();
      api.tidyWaiting = 6;
      await openShell(tester, controller);
      await tester.tap(find.text('Start'));
      await tester.pumpAndSettle();
      api.tidyWaiting = 0;
      await tester.pageBack();
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('tidy_banner')), findsNothing);
    });
  });

  testWidgets('an empty queue says All tidy straight away', (tester) async {
    final (_, controller) = await _signedIn();
    await _open(tester, controller);
    expect(find.text('All tidy'), findsOneWidget);
  });

  testWidgets('after the last card the end screen lists what changed', (
    tester,
  ) async {
    final (api, controller) = await _signedIn();
    api.tidyQueue = [_yesNo('c1')];
    api.tidyApplied = 'Gran and Granny Pat are now one person';
    await _open(tester, controller);
    await tester.tap(find.byKey(const Key('tidy_yes')));
    await tester.pumpAndSettle();
    expect(find.text('All tidy'), findsOneWidget);
    expect(find.text('Gran and Granny Pat are now one person'), findsOneWidget);
  });
}
