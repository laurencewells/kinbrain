import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kinbrain_mobile/net/models.dart';
import 'package:kinbrain_mobile/net/session_storage.dart';
import 'package:kinbrain_mobile/screens/brain/brain_screen.dart';
import 'package:kinbrain_mobile/screens/calendar/calendar_screen.dart';
import 'package:kinbrain_mobile/screens/calendar/event_sheet.dart';
import 'package:kinbrain_mobile/screens/home_shell.dart';
import 'package:kinbrain_mobile/screens/chat/chat_screen.dart';
import 'package:kinbrain_mobile/screens/todos/todos_screen.dart';
import 'package:kinbrain_mobile/state/app_controller.dart';

import 'fake_kinbrain_api.dart';

String _today() => DateTime.now().toIso8601String().substring(0, 10);

Future<(FakeKinbrainApi, AppController)> _signedIn() async {
  final api = FakeKinbrainApi();
  final controller = AppController(api: api, storage: MemorySessionStorage());
  await controller.init();
  await controller.verifyLoginCode('a@example.com', '123456');
  return (api, controller);
}

Widget _host(Widget child) => MaterialApp(home: Scaffold(body: child));

void _makeSwimmingRepeat(FakeKinbrainApi api) {
  api.calendarEntries = [
    CalendarEntry(
      id: 'cal:swim',
      kind: 'routine',
      title: 'Leo Swimming',
      startAt: _today(),
      allDay: true,
      rrule: 'FREQ=WEEKLY;BYDAY=TU',
      status: 'confirmed',
      instanceDate: _today(),
      isRecurringInstance: true,
    ),
  ];
}

void main() {
  test('repeat rules round-trip', () {
    final tuesday = DateTime(2026, 12, 8);
    expect(rruleFor(Repeat.weekly, tuesday), 'FREQ=WEEKLY;BYDAY=TU');
    expect(rruleFor(Repeat.fortnightly, tuesday), 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU');
    expect(rruleFor(Repeat.never, tuesday), '');
    for (final r in Repeat.values) {
      expect(repeatFromRrule(rruleFor(r, tuesday)), r);
    }
  });

  testWidgets('editing one occurrence of a repeating event sends its date', (tester) async {
    final (api, controller) = await _signedIn();
    _makeSwimmingRepeat(api);
    await tester.pumpWidget(_host(CalendarScreen(controller: controller)));
    await tester.pumpAndSettle();

    expect(find.textContaining('Every week'), findsOneWidget);
    await tester.tap(find.text('Leo Swimming'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('calendar_title_field')), 'Leo Swimming (gala)');
    await tester.ensureVisible(find.byKey(const Key('calendar_save_button')));
    await tester.tap(find.byKey(const Key('calendar_save_button')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('scope_one_button')));
    await tester.pumpAndSettle();

    final update = api.calendarUpdates.single;
    expect(update['title'], 'Leo Swimming (gala)');
    expect(update['instanceDate'], _today());
    expect(update['rrule'], isNull);
  });

  testWidgets('deleting one occurrence skips just that date', (tester) async {
    final (api, controller) = await _signedIn();
    _makeSwimmingRepeat(api);
    await tester.pumpWidget(_host(CalendarScreen(controller: controller)));
    await tester.pumpAndSettle();

    await tester.tap(find.byIcon(Icons.delete_outline));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('scope_one_button')));
    await tester.pumpAndSettle();

    expect(api.calendarDeletes.single, ('cal:swim', _today()));
  });

  testWidgets('a to-do can be renamed', (tester) async {
    final (api, controller) = await _signedIn();
    await tester.pumpWidget(_host(TodosScreen(controller: controller)));
    await tester.pumpAndSettle();

    await tester.tap(find.text('Book MOT for Volvo'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('todo_title_field')), 'Book MOT and service');
    await tester.tap(find.byKey(const Key('todo_save_button')));
    await tester.pumpAndSettle();

    expect(api.todoUpdates.single['title'], 'Book MOT and service');
    expect(find.text('Book MOT and service'), findsOneWidget);
  });

  testWidgets('a person can be added from the Brain tab', (tester) async {
    final (api, controller) = await _signedIn();
    await tester.pumpWidget(_host(BrainScreen(controller: controller)));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('brain_add_fab')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('brain_add_label_field')), 'Granny Pat');
    await tester.tap(find.byKey(const Key('brain_add_save_button')));
    await tester.pumpAndSettle();

    expect(api.createdNodes.single.type, 'Person');
    expect(api.createdNodes.single.label, 'Granny Pat');
  });

  testWidgets('Clear empties the chat after asking', (tester) async {
    final (api, controller) = await _signedIn();
    await tester.pumpWidget(MaterialApp(home: HomeShell(controller: controller)));
    await tester.pumpAndSettle();
    expect(find.text('Welcome back! How can I help today?'), findsOneWidget);

    await tester.tap(find.byKey(const Key('chat_clear_button')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('chat_clear_confirm')));
    await tester.pumpAndSettle();

    expect(api.chatCleared, isTrue);
    expect(find.text('Welcome back! How can I help today?'), findsNothing);
  });

  testWidgets('Load earlier fetches the previous page', (tester) async {
    final (api, controller) = await _signedIn();
    api.messages = [
      for (var i = 0; i < 55; i++)
        ChatMessage(
          id: 'm$i',
          channel: 'app',
          senderName: 'U',
          role: 'user',
          text: 'message $i',
          createdAt: '2026-12-07T10:${(i ~/ 60).toString().padLeft(2, '0')}:${(i % 60).toString().padLeft(2, '0')}Z',
        ),
    ];
    await tester.pumpWidget(MaterialApp(home: HomeShell(controller: controller)));
    await tester.pumpAndSettle();

    final listFinder = find.byType(Scrollable).first;
    await tester.scrollUntilVisible(find.byKey(const Key('chat_load_earlier')), -400, scrollable: listFinder);
    await tester.tap(find.byKey(const Key('chat_load_earlier')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('chat_load_earlier')), findsNothing);
    await tester.scrollUntilVisible(find.text('message 0'), -400, scrollable: listFinder);
    expect(find.text('message 0'), findsOneWidget);
  });

  test('chat replies render bold and bullets', () {
    String plain(List<InlineSpan> spans) =>
        spans.map((s) => (s as TextSpan).text ?? '').join();
    final spans = chatTextSpans('- **13:00**: Dog walker\nok');
    expect(plain(spans), '•  13:00: Dog walker\nok');
    final bold = spans.whereType<TextSpan>().firstWhere((s) => s.text == '13:00');
    expect(bold.style?.fontWeight, FontWeight.w700);
    expect(plain(chatTextSpans('a ** b')), 'a ** b');
  });
  testWidgets('the event sheet sets who is going', (tester) async {
    final (api, controller) = await _signedIn();
    await tester.pumpWidget(_host(CalendarScreen(controller: controller)));
    await tester.pumpAndSettle();

    await tester.tap(find.text('Leo Swimming'));
    await tester.pumpAndSettle();
    final everyone = find.byKey(const Key('who_chip_everyone'));
    await tester.ensureVisible(everyone);
    expect(tester.widget<FilterChip>(everyone).selected, isTrue);
    // Only members with a Kinbrain account can be who it's for.
    expect(find.byKey(const Key('who_chip_person:ella')), findsNothing);
    final mia = find.byKey(const Key('who_chip_person:mia'));
    await tester.ensureVisible(mia);
    await tester.tap(mia);
    await tester.pumpAndSettle();
    expect(tester.widget<FilterChip>(everyone).selected, isFalse);
    await tester.ensureVisible(find.byKey(const Key('calendar_save_button')));
    await tester.tap(find.byKey(const Key('calendar_save_button')));
    await tester.pumpAndSettle();

    expect(api.calendarUpdates.single['attendees'], ['person:mia']);
  });

  testWidgets('a new event can be for one person', (tester) async {
    final (api, controller) = await _signedIn();
    api.calendarEntries = [];
    await tester.pumpWidget(_host(CalendarScreen(controller: controller)));
    await tester.pumpAndSettle();

    await tester.tap(find.byType(FloatingActionButton));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('calendar_title_field')), 'London');
    final leo = find.byKey(const Key('who_chip_person:leo'));
    await tester.ensureVisible(leo);
    await tester.tap(leo);
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.byKey(const Key('calendar_save_button')));
    await tester.tap(find.byKey(const Key('calendar_save_button')));
    await tester.pumpAndSettle();

    expect(api.calendarCreates.single['attendees'], ['person:leo']);
    expect(api.calendarCreates.single['involves'], isEmpty);
  });

  testWidgets('events show names, and Everyone when shared', (tester) async {
    final (api, controller) = await _signedIn();
    api.calendarEntries = [
      CalendarEntry(
        id: 'cal:swim',
        kind: 'event',
        title: 'Swimming',
        startAt: _today(),
        allDay: true,
        status: 'confirmed',
        links: const [
          CalendarEntryLink(nodeId: 'person:ella', relation: 'ATTENDS', label: 'Ella'),
          CalendarEntryLink(nodeId: 'item:goggles', relation: 'REQUIRES', label: 'Goggles'),
        ],
      ),
      CalendarEntry(id: 'cal:zoo', kind: 'event', title: 'Zoo', startAt: _today(), allDay: true, status: 'confirmed'),
    ];
    await tester.pumpWidget(_host(CalendarScreen(controller: controller)));
    await tester.pumpAndSettle();

    expect(find.text('Ella'), findsOneWidget);
    expect(find.text('ATTENDS: Ella'), findsNothing);
    expect(find.text('Needs: Goggles'), findsOneWidget);
    expect(find.text('Whole household'), findsOneWidget);
  });

  testWidgets('a non-member is linked, not made whose event it is', (tester) async {
    final (api, controller) = await _signedIn();
    api.calendarEntries = [];
    await tester.pumpWidget(_host(CalendarScreen(controller: controller)));
    await tester.pumpAndSettle();

    await tester.tap(find.byType(FloatingActionButton));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('calendar_title_field')), 'Ella swimming');
    final add = find.byKey(const Key('involves_add_chip'));
    await tester.ensureVisible(add);
    await tester.tap(add);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Ella'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('involves_chip_person:ella')), findsOneWidget);
    await tester.ensureVisible(find.byKey(const Key('calendar_save_button')));
    await tester.tap(find.byKey(const Key('calendar_save_button')));
    await tester.pumpAndSettle();

    final created = api.calendarCreates.single;
    expect(created['attendees'], isEmpty);
    expect(created['involves'], ['person:ella']);
  });

  testWidgets('timed events have an end time, an hour after the start by default', (tester) async {
    final (api, controller) = await _signedIn();
    api.calendarEntries = [];
    await tester.pumpWidget(_host(CalendarScreen(controller: controller)));
    await tester.pumpAndSettle();

    await tester.tap(find.byType(FloatingActionButton));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('calendar_title_field')), 'Dentist');
    expect(find.textContaining('Ends'), findsOneWidget);
    await tester.ensureVisible(find.byKey(const Key('calendar_save_button')));
    await tester.tap(find.byKey(const Key('calendar_save_button')));
    await tester.pumpAndSettle();

    final start = DateTime.parse(api.calendarEntries.single.startAt);
    final end = DateTime.parse(api.calendarCreates.single['endAt'] as String);
    expect(end.difference(start), const Duration(hours: 1));
  });

  test('calendar links read the server node_label', () {
    final e = CalendarEntry.fromJson({
      'id': 'cal:x',
      'title': 'X',
      'start_at': '2026-12-08',
      'links': [
        {'node_id': 'person:ella', 'relation': 'ATTENDS', 'node_label': 'Ella Hartley'},
      ],
    });
    expect(e.links.single.label, 'Ella Hartley');
    expect(e.attendeeIds, ['person:ella']);
  });
  testWidgets('changing who on just this one occurrence sends it with that occurrence', (tester) async {
    final (api, controller) = await _signedIn();
    _makeSwimmingRepeat(api);
    await tester.pumpWidget(_host(CalendarScreen(controller: controller)));
    await tester.pumpAndSettle();

    await tester.tap(find.text('Leo Swimming'));
    await tester.pumpAndSettle();
    final mia = find.byKey(const Key('who_chip_person:mia'));
    await tester.ensureVisible(mia);
    await tester.tap(mia);
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.byKey(const Key('calendar_save_button')));
    await tester.tap(find.byKey(const Key('calendar_save_button')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('scope_one_button')));
    await tester.pumpAndSettle();

    final update = api.calendarUpdates.single;
    expect(update['instanceDate'], _today());
    expect(update['attendees'], ['person:mia']);
  });
}
