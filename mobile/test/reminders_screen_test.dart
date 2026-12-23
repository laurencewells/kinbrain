import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kinbrain_mobile/net/models.dart';
import 'package:kinbrain_mobile/net/session_storage.dart';
import 'package:kinbrain_mobile/screens/todos/todos_screen.dart';
import 'package:kinbrain_mobile/state/app_controller.dart';

import 'fake_kinbrain_api.dart';

Future<(FakeKinbrainApi, AppController)> _signedIn() async {
  final api = FakeKinbrainApi();
  final controller = AppController(api: api, storage: MemorySessionStorage());
  await controller.init();
  await controller.verifyLoginCode('a@example.com', '123456');
  return (api, controller);
}

Widget _host(Widget child) => MaterialApp(home: Scaffold(body: child));

Future<void> _switchToReminders(WidgetTester tester) async {
  final switcher = find.byKey(const Key('todos_mode_switcher'));
  expect(switcher, findsOneWidget);
  await tester.tap(
    find.descendant(of: switcher, matching: find.text('Reminders')),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets(
    'switching to Reminders shows Needs attention, Today, and Upcoming sections and supports Done & Snooze',
    (tester) async {
      final (api, controller) = await _signedIn();
      final now = DateTime.now();
      api.reminders = [
        ReminderItem(
          id: 'rem:fired-one',
          title: 'Sign trip consent form',
          status: 'fired',
          fireAt: now.subtract(const Duration(minutes: 10)).toUtc().toIso8601String(),
          fireAtMs: now.subtract(const Duration(minutes: 10)).millisecondsSinceEpoch,
          localTime: '08:00',
          recipientPersonId: 'person:mia',
        ),
        ReminderItem(
          id: 'rem:today-one',
          title: 'Pay for school trip',
          status: 'scheduled',
          fireAt: now.add(const Duration(hours: 2)).toUtc().toIso8601String(),
          fireAtMs: now.add(const Duration(hours: 2)).millisecondsSinceEpoch,
          localTime: '20:00',
          recipientPersonId: 'person:mia',
        ),
        ReminderItem(
          id: 'rem:later-one',
          title: 'Pack PE kit',
          status: 'scheduled',
          fireAt: now.add(const Duration(days: 2)).toUtc().toIso8601String(),
          fireAtMs: now.add(const Duration(days: 2)).millisecondsSinceEpoch,
          localTime: '07:45',
          rrule: 'FREQ=WEEKLY;BYDAY=WE',
          recipientPersonId: null,
        ),
      ];

      await tester.pumpWidget(_host(TodosScreen(controller: controller)));
      await tester.pumpAndSettle();

      await _switchToReminders(tester);

      expect(find.byKey(const Key('todo_add_fab')), findsNothing);
      expect(find.byKey(const Key('reminder_add_fab')), findsOneWidget);
      expect(find.text('NEEDS ATTENTION'), findsOneWidget);
      expect(find.text('Sign trip consent form'), findsOneWidget);
      expect(find.text('Pay for school trip'), findsOneWidget);
      expect(find.text('Pack PE kit'), findsOneWidget);

      // Snooze the fired reminder
      await tester.tap(find.byKey(const Key('reminder_snooze_rem:fired-one')));
      await tester.pumpAndSettle();
      expect(api.snoozedReminders.length, 1);
      expect(api.snoozedReminders.first['id'], 'rem:fired-one');

      // Mark today's reminder done
      await tester.tap(find.byKey(const Key('reminder_done_rem:today-one')));
      await tester.pumpAndSettle();
      expect(api.completedReminders, contains('rem:today-one'));
      expect(find.text('Pay for school trip'), findsNothing);

      // Switch to Done chip and see completed reminder
      await tester.tap(find.byKey(const Key('reminders_filter_done')));
      await tester.pumpAndSettle();
      expect(find.text('Pay for school trip'), findsOneWidget);
    },
  );

  testWidgets('creating a new reminder from the sheet adds it to the list', (
    tester,
  ) async {
    final (api, controller) = await _signedIn();
    await tester.pumpWidget(_host(TodosScreen(controller: controller)));
    await tester.pumpAndSettle();

    await _switchToReminders(tester);
    await tester.tap(find.byKey(const Key('reminder_add_fab')));
    await tester.pumpAndSettle();

    await tester.enterText(
      find.byKey(const Key('reminder_title_input')),
      'Call the vet',
    );
    await tester.tap(find.byKey(const Key('reminder_save_button')));
    await tester.pumpAndSettle();

    expect(api.reminders.any((r) => r.title == 'Call the vet'), isTrue);
    expect(find.text('Call the vet'), findsOneWidget);
  });
}
