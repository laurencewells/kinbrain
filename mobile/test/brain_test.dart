import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kinbrain_mobile/net/models.dart';
import 'package:kinbrain_mobile/net/session_storage.dart';
import 'package:kinbrain_mobile/screens/brain/brain_graph.dart';
import 'package:kinbrain_mobile/screens/brain/brain_screen.dart';
import 'package:kinbrain_mobile/state/app_controller.dart';

import 'fake_kinbrain_api.dart';

Future<(FakeKinbrainApi, AppController)> _signedIn() async {
  final api = FakeKinbrainApi();
  api.brain = const BrainSnapshot(
    nodes: [
      BrainNode(id: 'person:leo', type: 'Person', label: 'Leo', props: {}),
      BrainNode(
        id: 'vehicle:volvo',
        type: 'Vehicle',
        label: 'Volvo XC60',
        props: {'mot_due': 'next week'},
      ),
    ],
    profiles: [LivingProfile(key: 'household', content: 'The Hartleys.')],
    playbooks: [],
    edges: [
      BrainEdge(sourceId: 'person:leo', targetId: 'vehicle:volvo', relation: 'OWNS'),
    ],
  );
  final controller = AppController(api: api, storage: MemorySessionStorage());
  await controller.init();
  await controller.verifyLoginCode('a@example.com', '123456');
  return (api, controller);
}

Widget _host(Widget child) => MaterialApp(home: Scaffold(body: child));

void main() {
  test('detail keys read as words', () {
    expect(humanizeKey('mot_due'), 'MOT due');
    expect(humanizeKey('renews'), 'Renews');
    expect(humanizeKey('dateOfBirth'), 'Date of birth');
  });

  testWidgets('phone: list rows show what a record is, never its id', (tester) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final (_, controller) = await _signedIn();
    await tester.pumpWidget(_host(BrainScreen(controller: controller)));
    await tester.pumpAndSettle();

    expect(find.byType(BrainGraph), findsNothing);
    expect(find.textContaining('vehicle:volvo'), findsNothing);
    expect(find.textContaining('MOT due next week'), findsOneWidget);
    expect(find.text('About your household'), findsOneWidget);
  });

  testWidgets('wide: opens on the graph, and List switches back', (tester) async {
    tester.view.physicalSize = const Size(1280, 840);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final (_, controller) = await _signedIn();
    await tester.pumpWidget(_host(BrainScreen(controller: controller)));
    await tester.pump(const Duration(seconds: 3));

    expect(find.byType(BrainGraph), findsOneWidget);
    await tester.tap(find.text('List'));
    await tester.pumpAndSettle();
    expect(find.byType(BrainGraph), findsNothing);
    expect(find.text('Leo'), findsOneWidget);
  });

  testWidgets('a record shows what it is connected to, and details are editable', (tester) async {
    final (api, controller) = await _signedIn();
    await tester.pumpWidget(_host(BrainScreen(controller: controller)));
    await tester.pumpAndSettle();
    await tester.tap(find.text('List'));
    await tester.pumpAndSettle();

    await tester.tap(find.text('Volvo XC60'));
    await tester.pumpAndSettle();
    expect(find.text('Connected to'), findsOneWidget);
    expect(find.text('Owned by Leo'), findsOneWidget);
    expect(find.text('MOT due'), findsOneWidget);
  });

  testWidgets(
    'phone: Brain edit sheet Forget button clears the bottom system nav bar',
    (tester) async {
      const screenHeight = 844.0;
      const navBarHeight = 48.0;
      tester.view.physicalSize = const Size(390, screenHeight);
      tester.view.devicePixelRatio = 1;
      tester.view.padding = const FakeViewPadding(bottom: navBarHeight);
      tester.view.viewPadding = const FakeViewPadding(bottom: navBarHeight);
      addTearDown(tester.view.reset);

      final (_, controller) = await _signedIn();
      await tester.pumpWidget(_host(BrainScreen(controller: controller)));
      await tester.pumpAndSettle();

      await tester.tap(find.text('Leo'));
      await tester.pumpAndSettle();

      final forget = find.byKey(const Key('brain_forget_button'));
      expect(forget, findsOneWidget);
      final forgetRect = tester.getRect(forget);
      expect(
        forgetRect.bottom,
        lessThanOrEqualTo(screenHeight - navBarHeight),
        reason:
            'Forget button must stay above the Android system navigation bar',
      );
    },
  );
}
