import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kinbrain_mobile/net/models.dart';
import 'package:kinbrain_mobile/net/session_storage.dart';
import 'package:kinbrain_mobile/screens/chat/chat_screen.dart';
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

void main() {
  testWidgets('your message shows at once, with Kinbrain thinking, before the reply', (tester) async {
    final (api, controller) = await _signedIn();
    api.sendGate = Completer<void>();
    await tester.pumpWidget(_host(ChatScreen(controller: controller)));
    await tester.pumpAndSettle();

    await tester.enterText(find.byKey(const Key('chat_input_field')), 'Add oat milk');
    await tester.tap(find.byKey(const Key('chat_send_button')));
    await tester.pump();

    expect(find.text('Add oat milk'), findsOneWidget);
    expect(find.text('Kinbrain is thinking…'), findsOneWidget);

    api.sendGate!.complete();
    await tester.pumpAndSettle();
    expect(find.text('Kinbrain is thinking…'), findsNothing);
    expect(find.text('Added Oat Milk to your shopping list.'), findsOneWidget);
  });

  testWidgets('a failed send keeps what you wrote and offers Retry', (tester) async {
    final (api, controller) = await _signedIn();
    api.failSend = true;
    await tester.pumpWidget(_host(ChatScreen(controller: controller)));
    await tester.pumpAndSettle();

    await tester.enterText(find.byKey(const Key('chat_input_field')), 'Book the vet');
    await tester.tap(find.byKey(const Key('chat_send_button')));
    await tester.pumpAndSettle();

    final field = tester.widget<TextField>(find.byKey(const Key('chat_input_field')));
    expect(field.controller!.text, 'Book the vet');
    expect(find.byKey(const Key('chat_retry_button')), findsOneWidget);

    api.failSend = false;
    await tester.tap(find.byKey(const Key('chat_retry_button')));
    await tester.pumpAndSettle();
    expect(find.text('Added Oat Milk to your shopping list.'), findsOneWidget);
    expect(find.byKey(const Key('chat_retry_button')), findsNothing);
  });

  test('a staged action lists the events and to-dos it would add', () {
    final item = StagedActionItem.fromJson({
      'id': 'sa_1',
      'payload': {
        'summary': 'Add swimming and a reminder?',
        'calendarProposals': [
          {'op': 'upsert', 'title': 'Swimming', 'start_at': '2037-12-10T17:00:00Z'},
        ],
        'todoProposals': [
          {'op': 'upsert', 'title': 'Pack the swim bag', 'due_date': '2037-12-10'},
        ],
      },
    });
    expect(item.changes.map((c) => '${c.verb}: ${c.title}'), [
      'Add: Swimming',
      'Add: Pack the swim bag',
    ]);
  });

  testWidgets('a message with a saved change offers Undo until it is used', (tester) async {
    final (api, controller) = await _signedIn();
    api.messages = [
      ChatMessage.fromJson(const {
        'id': 'email-reply:em1:mobile:a@example.com',
        'role': 'assistant',
        'sender_name': 'Kinbrain',
        'text': 'Saved the trip slip.',
        'created_at': '2037-12-04T08:00:00Z',
        'undo_mutation_id': 'mut_email',
        'undo_summary': 'Saved the trip slip',
      }),
    ];
    await tester.pumpWidget(_host(ChatScreen(controller: controller)));
    await tester.pumpAndSettle();

    final undo = find.byKey(const Key('chat_message_undo_email-reply:em1:mobile:a@example.com'));
    expect(undo, findsOneWidget);
    await tester.tap(undo);
    await tester.pumpAndSettle();

    expect(api.undoneMutations, contains('mut_email'));
    expect(undo, findsNothing);
    expect(find.text('Undone'), findsOneWidget);
  });

  testWidgets('an answered reminder keeps its answer after a reload', (tester) async {
    Map<String, dynamic> ping(String slug, Map<String, dynamic> extra) => {
      'id': 'reminder:rem:$slug:2144516400000:mobile:a@example.com',
      'role': 'assistant',
      'sender_name': 'Kinbrain',
      'text': 'Reminder: $slug',
      'created_at': '2037-12-15T19:00:00Z',
      ...extra,
    };
    final until = DateTime(2037, 12, 16, 9);
    final (api, controller) = await _signedIn();
    api.messages = [
        ChatMessage.fromJson(ping('bottles', {'reminder_status': 'done'})),
        ChatMessage.fromJson(ping('vet', {
          'reminder_status': 'snoozed',
          'reminder_snoozed_until': until.toUtc().toIso8601String(),
        })),
        ChatMessage.fromJson(ping('oven', const {})),
      ];
    await tester.pumpWidget(_host(ChatScreen(controller: controller)));
    await tester.pumpAndSettle();

    Finder part(String kind, String slug) => find.byKey(
      Key('chat_reminder_${kind}_reminder:rem:$slug:2144516400000:mobile:a@example.com'),
    );
    expect(part('done', 'bottles'), findsNothing);
    expect(tester.widget<Text>(part('status', 'bottles')).data, 'Done');
    expect(part('done', 'vet'), findsNothing);
    expect(
      tester.widget<Text>(part('status', 'vet')).data,
      'Snoozed until Wed 16 Dec, 09:00',
    );
    expect(part('done', 'oven'), findsOneWidget);
  });
}
