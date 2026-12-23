import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kinbrain_mobile/net/api_client.dart';
import 'package:kinbrain_mobile/net/mistake_models.dart';
import 'package:kinbrain_mobile/net/session_storage.dart';
import 'package:kinbrain_mobile/screens/chat/chat_screen.dart';
import 'package:kinbrain_mobile/screens/settings/reported_mistakes_screen.dart';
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

MistakeReport _report({String status = 'open'}) => MistakeReport.fromJson({
  'id': 'mr_1',
  'createdAt': '2037-12-09T08:10:00Z',
  'reporterName': 'Viv',
  'source': 'app_event',
  'reason': 'wrong_date',
  'comment': 'Tuesday not Wednesday',
  'status': status,
  'snapshot': {
    'events': [
      {
        'id': 'cal:eye',
        'title': 'Hearing test Tilly',
        'start_at': '2037-12-10T09:00:00Z',
        'all_day': false,
        'forPeople': ['Tilly'],
        'role': 'target',
      },
      {
        'id': 'cal:eye2',
        'title': 'Tilly hearing test',
        'start_at': '2037-12-11T09:00:00Z',
        'all_day': false,
        'forPeople': <String>[],
        'role': 'near_duplicate',
      },
    ],
    'messages': [
      {'role': 'user', 'senderName': 'Viv', 'text': 'Hearing test Tues', 'createdAt': '2037-12-08T10:00:00Z'},
      {'role': 'assistant', 'senderName': 'Kinbrain', 'text': 'Added for Wednesday', 'createdAt': '2037-12-08T10:00:05Z'},
    ],
  },
});

void main() {
  testWidgets('a thumbs-down on a Kinbrain reply sends a report with reason and comment', (tester) async {
    final (api, controller) = await _signedIn();
    await tester.pumpWidget(_host(ChatScreen(controller: controller)));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('chat_report_m1')));
    await tester.pumpAndSettle();
    expect(find.text('Report a mistake'), findsOneWidget);

    await tester.tap(find.byKey(const Key('mistake_reason_wrong_date')));
    await tester.enterText(find.byKey(const Key('mistake_comment_field')), 'Tuesday not Wednesday');
    await tester.tap(find.byKey(const Key('mistake_send_button')));
    await tester.pumpAndSettle();

    expect(api.reportedMistakes, [
      {
        'source': 'app_chat',
        'targetKind': 'message',
        'targetId': 'm1',
        'reason': 'wrong_date',
        'comment': 'Tuesday not Wednesday',
      },
    ]);
    expect(find.text('Thanks — noted for review.'), findsOneWidget);
    await tester.tap(find.byKey(const Key('mistake_done_button')));
    await tester.pumpAndSettle();
    expect(find.text('Report a mistake'), findsNothing);
  });

  testWidgets('a report can be sent with no reason or comment', (tester) async {
    final (api, controller) = await _signedIn();
    await tester.pumpWidget(_host(ChatScreen(controller: controller)));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('chat_report_m1')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('mistake_send_button')));
    await tester.pumpAndSettle();
    expect(api.reportedMistakes.single['reason'], isNull);
    expect(api.reportedMistakes.single['comment'], '');
  });

  testWidgets('a failed report keeps the sheet open with the error', (tester) async {
    final (api, controller) = await _signedIn();
    api.reportMistakeError = const ApiException(429, 'Too many reports this hour — try again later.');
    await tester.pumpWidget(_host(ChatScreen(controller: controller)));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('chat_report_m1')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('mistake_send_button')));
    await tester.pumpAndSettle();
    expect(find.text('Too many reports this hour — try again later.'), findsOneWidget);
    expect(find.text('Report a mistake'), findsOneWidget);
  });

  testWidgets('admins see reports with what Kinbrain had, and can mark one reviewed', (tester) async {
    final (api, controller) = await _signedIn();
    api.mistakes = [_report()];
    await tester.pumpWidget(MaterialApp(home: ReportedMistakesScreen(controller: controller)));
    await tester.pumpAndSettle();

    expect(find.text('Hearing test Tilly'), findsOneWidget);
    await tester.tap(find.byKey(const Key('mistake_row_mr_1')));
    await tester.pumpAndSettle();

    expect(find.text('“Tuesday not Wednesday”'), findsOneWidget);
    expect(find.textContaining('Possible duplicate'), findsOneWidget);
    expect(find.textContaining('Added for Wednesday'), findsOneWidget);

    await tester.ensureVisible(find.byKey(const Key('mistake_mark_reviewed')));
    await tester.tap(find.byKey(const Key('mistake_mark_reviewed')));
    await tester.pumpAndSettle();
    expect(api.reviewedMistakes, ['mr_1']);
  });

  testWidgets('an empty list explains where reports come from', (tester) async {
    final (_, controller) = await _signedIn();
    await tester.pumpWidget(MaterialApp(home: ReportedMistakesScreen(controller: controller)));
    await tester.pumpAndSettle();
    expect(find.text('Nothing to review'), findsOneWidget);
  });
}
