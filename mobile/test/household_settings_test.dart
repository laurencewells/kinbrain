import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kinbrain_mobile/main.dart';
import 'package:kinbrain_mobile/net/admin_models.dart';
import 'package:kinbrain_mobile/net/session_storage.dart';
import 'package:kinbrain_mobile/state/app_controller.dart';

import 'fake_admin_api.dart';
import 'fake_kinbrain_api.dart';

Future<void> _pump(
  WidgetTester tester,
  FakeKinbrainApi api,
  FakeHouseholdAdminApi admin, {
  String? open,
}) async {
  final controller = AppController(
    api: api,
    storage: MemorySessionStorage(),
    adminApi: admin,
  );
  await controller.init();
  await controller.verifyLoginCode('robin@example.com', '123456');
  await tester.pumpWidget(KinbrainApp(controller: controller));
  await tester.pumpAndSettle();
  await tester.tap(find.byKey(const Key('home_settings_button')));
  await tester.pumpAndSettle();
  if (open == null) return;
  await tester.tap(find.byKey(const Key('settings_household')));
  await tester.pumpAndSettle();
  await tester.scrollUntilVisible(
    find.byKey(Key(open)),
    100,
    scrollable: find.byType(Scrollable).last,
  );
  await tester.pumpAndSettle();
  await tester.scrollUntilVisible(
    find.byKey(Key(open)),
    200,
    scrollable: find.byType(Scrollable).last,
  );
  await tester.tap(find.byKey(Key(open)));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('briefing: switch todos off and save', (tester) async {
    final admin = FakeHouseholdAdminApi();
    await _pump(tester, FakeKinbrainApi(), admin, open: 'household_briefing');
    await tester.tap(find.byKey(const Key('briefing_include_todos')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('briefing_save')));
    await tester.pumpAndSettle();
    expect(admin.calls, contains('briefing-save'));
    expect(admin.briefing.includeTodos, isFalse);
    expect(admin.briefing.includeCalendar, isTrue);
    expect(admin.briefing.timezone, 'Europe/London');
  });

  testWidgets('profile: save sends edited text', (tester) async {
    final admin = FakeHouseholdAdminApi()..profile = 'old';
    await _pump(tester, FakeKinbrainApi(), admin, open: 'household_profile');
    expect(find.text('old'), findsOneWidget);
    await tester.enterText(
      find.byKey(const Key('profile_field')),
      'We live in Kent',
    );
    await tester.tap(find.byKey(const Key('profile_save')));
    await tester.pumpAndSettle();
    expect(admin.calls, contains('profile-save:We live in Kent'));
  });

  testWidgets('calendar links: create and revoke with confirm', (tester) async {
    final admin = FakeHouseholdAdminApi()
      ..feeds = const [
        CalendarFeed(
          token: 'tok1',
          label: 'Phone',
          subscribeUrl: 'https://f.test/c/tok1.ics',
        ),
      ];
    await _pump(
      tester,
      FakeKinbrainApi(),
      admin,
      open: 'household_calendar_links',
    );
    expect(find.text('Phone'), findsOneWidget);
    expect(find.text('https://f.test/c/tok1.ics'), findsOneWidget);

    await tester.enterText(find.byKey(const Key('feed_label_field')), 'Laptop');
    await tester.tap(find.byKey(const Key('feed_create_button')));
    await tester.pumpAndSettle();
    expect(admin.calls, contains('feed-create:Laptop'));

    await tester.tap(find.byKey(const Key('feed_revoke_tok1')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('confirm_yes')));
    await tester.pumpAndSettle();
    expect(admin.calls, contains('feed-revoke:tok1'));
  });

  testWidgets('rotate creates a new link then revokes the old', (tester) async {
    final admin = FakeHouseholdAdminApi()
      ..feeds = const [
        CalendarFeed(
          token: 'feedtok9',
          label: 'Family',
          subscribeUrl: 'https://f.test/c/feedtok9.ics',
        ),
      ];
    await _pump(
      tester,
      FakeKinbrainApi(),
      admin,
      open: 'household_calendar_links',
    );

    await tester.tap(find.byKey(const Key('feed_rotate_feedtok9')));
    await tester.pumpAndSettle();
    expect(admin.calls, isNot(contains('feed-create:Family')));
    await tester.tap(find.byKey(const Key('confirm_yes')));
    await tester.pumpAndSettle();

    final create = admin.calls.indexOf('feed-create:Family');
    final revoke = admin.calls.indexOf('feed-revoke:feedtok9');
    expect(create, isNonNegative);
    expect(revoke, greaterThan(create));
    expect(admin.feeds.map((f) => f.token), isNot(contains('feedtok9')));
    expect(admin.feeds, hasLength(1));
    expect(find.text('https://f.test/c/feedtok9.ics'), findsNothing);
  });

  testWidgets('rotate when revoke fails keeps both links', (tester) async {
    final admin = FakeHouseholdAdminApi()
      ..failRevokeWith = Exception('x')
      ..feeds = const [
        CalendarFeed(
          token: 'feedtok9',
          label: 'Family',
          subscribeUrl: 'https://f.test/c/feedtok9.ics',
        ),
      ];
    await _pump(
      tester,
      FakeKinbrainApi(),
      admin,
      open: 'household_calendar_links',
    );

    await tester.tap(find.byKey(const Key('feed_rotate_feedtok9')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('confirm_yes')));
    await tester.pumpAndSettle();

    expect(admin.feeds, hasLength(2));
    expect(find.text('Family'), findsNWidgets(2));
    expect(tester.takeException(), isNull);
  });

  testWidgets('records: merge with confirm and run tidy-up', (tester) async {
    final admin = FakeHouseholdAdminApi()
      ..stagedCount = 3
      ..hygiene = const HygieneSummary(
        duplicateMerges: 2,
        duplicateCalendarEvents: 0,
        duplicateTodos: 1,
        expiredEvents: 0,
        overdueTasks: 0,
        expiringWarranties: 0,
      );
    await _pump(tester, FakeKinbrainApi(), admin, open: 'household_records');

    await tester.tap(find.byKey(const Key('merge_duplicate')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Leo (Person)').last);
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('merge_keep')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Volvo XC60 (Vehicle)').last);
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('merge_button')));
    await tester.pumpAndSettle();
    expect(find.textContaining('Leo'), findsWidgets);
    await tester.tap(find.byKey(const Key('confirm_yes')));
    await tester.pumpAndSettle();
    expect(admin.calls, contains('merge:person:leo:vehicle:volvo'));

    await tester.pump(const Duration(seconds: 6)); // let the toast clear
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(
      find.byKey(const Key('hygiene_run')),
      100,
      scrollable: find.byType(Scrollable).last,
    );
    await tester.tap(find.byKey(const Key('hygiene_run')));
    await tester.pumpAndSettle();
    expect(admin.calls, contains('hygiene-run'));
    expect(find.textContaining('3 suggestions sent to chat'), findsOneWidget);
  });

  testWidgets('approval mode: Relaxed is recorded', (tester) async {
    final api = FakeKinbrainApi();
    await _pump(
      tester,
      api,
      FakeHouseholdAdminApi(),
      open: 'household_approval',
    );
    await tester.tap(find.text('Relaxed'));
    await tester.pumpAndSettle();
    expect(api.lastApprovalMode, 'relaxed');
  });

  testWidgets('settings no longer shows approval mode', (tester) async {
    await _pump(
      tester,
      FakeKinbrainApi()..role = 'member',
      FakeHouseholdAdminApi(),
    );
    expect(find.text('Strict'), findsNothing);
    expect(find.text('Approval Mode'), findsNothing);
  });
}
