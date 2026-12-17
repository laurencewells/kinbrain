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
          {'op': 'upsert', 'title': 'Swimming', 'start_at': '2026-12-10T17:00:00Z'},
        ],
        'todoProposals': [
          {'op': 'upsert', 'title': 'Pack the swim bag', 'due_date': '2026-12-10'},
        ],
      },
    });
    expect(item.changes.map((c) => '${c.verb}: ${c.title}'), [
      'Add: Swimming',
      'Add: Pack the swim bag',
    ]);
  });
}
