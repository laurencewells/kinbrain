import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kinbrain_mobile/net/session_storage.dart';
import 'package:kinbrain_mobile/screens/home_shell.dart';
import 'package:kinbrain_mobile/state/app_controller.dart';

import 'fake_kinbrain_api.dart';

const _offline = "Can't reach Kinbrain. Check your connection and try again.";

/// Signs in, then makes the next [failLoads] list loads fail, then opens
/// [tab] at [size].
Future<FakeKinbrainApi> _openFailing(
  WidgetTester tester,
  Size size,
  String tab, {
  int failLoads = 1,
}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final api = FakeKinbrainApi();
  final controller = AppController(api: api, storage: MemorySessionStorage());
  await controller.init();
  await controller.verifyLoginCode('a@example.com', '123456');
  api.failLoads = failLoads;
  await tester.pumpWidget(MaterialApp(home: HomeShell(controller: controller)));
  await tester.pumpAndSettle();
  await tester.tap(find.text(tab));
  await tester.pumpAndSettle();
  return api;
}

const _wide = Size(1280, 800);
const _phone = Size(400, 800);

void main() {
  // The four tabs all load at start-up (IndexedStack); fail all four loads
  // so whichever tab is opened shows its error.
  const failAll = 4;

  for (final (tab, loaded) in [
    ('Chat', 'Welcome back! How can I help today?'),
    ('To-dos', 'Book MOT for Volvo'),
    ('Calendar', 'Leo Swimming'),
    ('Brain', 'Leo'),
  ]) {
    testWidgets('$tab: wide screen shows Retry, and Retry recovers', (
      tester,
    ) async {
      await _openFailing(tester, _wide, tab, failLoads: failAll);
      expect(find.text(_offline), findsOneWidget);
      await tester.tap(find.widgetWithText(OutlinedButton, 'Retry'));
      await tester.pumpAndSettle();
      expect(find.text(_offline), findsNothing);
      // Wide screens open the Brain on its graph; its names are drawn, not text.
      if (tab == 'Brain') await tester.tap(find.text('List'));
      await tester.pumpAndSettle();
      expect(find.textContaining(loaded), findsWidgets);
    });

    testWidgets('$tab: phone has no Retry button; pulling down recovers', (
      tester,
    ) async {
      await _openFailing(tester, _phone, tab, failLoads: failAll);
      expect(find.text(_offline), findsOneWidget);
      expect(find.widgetWithText(OutlinedButton, 'Retry'), findsNothing);
      await tester.fling(find.text(_offline), const Offset(0, 400), 1000);
      await tester.pumpAndSettle();
      expect(find.text(_offline), findsNothing);
      expect(find.textContaining(loaded), findsWidgets);
    });
  }
}
