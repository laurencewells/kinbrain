import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kinbrain_mobile/main.dart';
import 'package:kinbrain_mobile/net/admin_models.dart';
import 'package:kinbrain_mobile/net/api_client.dart';
import 'package:kinbrain_mobile/net/session_storage.dart';
import 'package:kinbrain_mobile/screens/household/security_screen.dart';
import 'package:kinbrain_mobile/state/app_controller.dart';

import 'fake_admin_api.dart';
import 'fake_kinbrain_api.dart';

Future<AppController> _pump(
  WidgetTester tester,
  FakeHouseholdAdminApi admin,
) async {
  final controller = AppController(
    api: FakeKinbrainApi()..familyId = 'fam-a',
    storage: MemorySessionStorage(),
    adminApi: admin,
  );
  await controller.init();
  await controller.verifyLoginCode('robin@example.com', '123456');
  await tester.pumpWidget(KinbrainApp(controller: controller));
  await tester.pumpAndSettle();
  await tester.tap(find.byKey(const Key('home_settings_button')));
  await tester.pumpAndSettle();
  await tester.tap(find.byKey(const Key('settings_household')));
  await tester.pumpAndSettle();
  await tester.scrollUntilVisible(
    find.byKey(const Key('household_security')),
    100,
    scrollable: find.byType(Scrollable).last,
  );
  await tester.pumpAndSettle();
  await tester.tap(find.byKey(const Key('household_security')));
  await tester.pumpAndSettle();
  return controller;
}

Future<void> _openDanger(WidgetTester tester, String key) async {
  await tester.scrollUntilVisible(
    find.byKey(Key(key)),
    100,
    scrollable: find.byType(Scrollable).last,
  );
  await tester.ensureVisible(find.byKey(Key(key)));
  await tester.pumpAndSettle();
  await tester.tap(find.byKey(Key(key)));
  await tester.pumpAndSettle();
}

void main() {
  test('dangerConfirmed trims but is case sensitive', () {
    expect(dangerConfirmed(' fam-a ', 'fam-a'), isTrue);
    expect(dangerConfirmed('FAM-A', 'fam-a'), isFalse);
    expect(dangerConfirmed('', ''), isFalse);
  });

  testWidgets('vault card shows counts; rotate confirms', (tester) async {
    final admin = FakeHouseholdAdminApi()
      ..vault = const VaultStatus(
        activeVersion: 3,
        encryptedDocs: 12,
        legacyUnencryptedDocs: 4,
        shreddedDocs: 2,
        shredCount: 1,
      );
    await _pump(tester, admin);
    expect(find.textContaining('12'), findsWidgets);
    await tester.tap(find.byKey(const Key('rotate_key')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('confirm_yes')));
    await tester.pumpAndSettle();
    expect(admin.calls, contains('rotate'));
  });

  testWidgets('staff access card lists staff actions and grants support', (
    tester,
  ) async {
    final admin = FakeHouseholdAdminApi()
      ..staffAccess = StaffAccess(
        entries: [
          StaffAccessEntry(
            at: DateTime(2037, 12, 11, 9, 30),
            actor: 'ops@kinbrain.example',
            action: 'Changed AI limits',
            detail: 'paused',
          ),
        ],
        supportGrant: null,
      );
    await _pump(tester, admin);
    expect(admin.calls, contains('staff-access'));
    expect(find.text('Changed AI limits'), findsOneWidget);
    expect(find.text('paused'), findsOneWidget);

    await tester.tap(find.byKey(const Key('support_grant')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('confirm_yes')));
    await tester.pumpAndSettle();
    expect(admin.calls, contains('support-grant:24'));
    expect(find.byKey(const Key('support_status')), findsOneWidget);

    await tester.tap(find.byKey(const Key('support_end')));
    await tester.pumpAndSettle();
    expect(admin.calls, contains('support-end'));
    expect(find.byKey(const Key('support_grant')), findsOneWidget);
  });

  testWidgets('self-hosted install hides the staff access card', (
    tester,
  ) async {
    final admin = FakeHouseholdAdminApi()
      ..staffAccess = const StaffAccess(
        entries: [],
        supportGrant: null,
        hosted: false,
      );
    await _pump(tester, admin);
    expect(admin.calls, contains('staff-access'));
    expect(find.byKey(const Key('staff_access_card')), findsNothing);
    expect(find.byKey(const Key('support_grant')), findsNothing);
  });

  testWidgets('non-admin member sees staff activity without grant button', (
    tester,
  ) async {
    final admin = FakeHouseholdAdminApi()
      ..staffAccess = StaffAccess(
        entries: [
          StaffAccessEntry(
            at: DateTime(2037, 12, 11, 9, 30),
            actor: 'ops@kinbrain.example',
            action: 'Changed AI limits',
            detail: 'paused',
          ),
        ],
        supportGrant: null,
      );
    final controller = AppController(
      api: FakeKinbrainApi()
        ..familyId = 'fam-a'
        ..role = 'member',
      storage: MemorySessionStorage(),
      adminApi: admin,
    );
    await controller.init();
    await controller.verifyLoginCode('viv@example.com', '123456');
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(body: StaffAccessCard(controller: controller)),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('Changed AI limits'), findsOneWidget);
    expect(find.byKey(const Key('support_grant')), findsNothing);
    expect(find.byKey(const Key('support_admin_only')), findsOneWidget);
  });

  testWidgets('wipe is disabled until the household ID is typed', (
    tester,
  ) async {
    final admin = FakeHouseholdAdminApi();
    final controller = await _pump(tester, admin);
    await _openDanger(tester, 'wipe_household');
    expect(find.text('fam-a'), findsWidgets);
    FilledButton go() =>
        tester.widget<FilledButton>(find.byKey(const Key('wipe_go')));
    expect(go().onPressed, isNull);
    await tester.enterText(
      find.byKey(const Key('danger_confirm_field')),
      'fam-b',
    );
    await tester.pump();
    expect(go().onPressed, isNull);
    await tester.enterText(
      find.byKey(const Key('danger_confirm_field')),
      'fam-a',
    );
    await tester.pump();
    expect(go().onPressed, isNotNull);
    await tester.tap(find.byKey(const Key('wipe_go')));
    await tester.pumpAndSettle();
    expect(admin.calls, contains('wipe:WIPE fam-a'));
    expect(controller.isSignedIn, isFalse);
    expect(find.byKey(const Key('login_email_field')), findsOneWidget);
    expect(find.byKey(const Key('wipe_go')), findsNothing);
    expect(find.byKey(const Key('wipe_household')), findsNothing);
  });

  testWidgets('back during a wipe cannot leave you signed in', (tester) async {
    final gate = Completer<void>();
    final admin = FakeHouseholdAdminApi()..wipeGate = gate.future;
    final controller = await _pump(tester, admin);
    await _openDanger(tester, 'wipe_household');
    await tester.enterText(
      find.byKey(const Key('danger_confirm_field')),
      'fam-a',
    );
    await tester.pump();
    await tester.tap(find.byKey(const Key('wipe_go')));
    await tester.pump();
    await tester.binding.handlePopRoute(); // Android back / browser back
    await tester.pump();
    gate.complete();
    await tester.pumpAndSettle();
    expect(admin.calls, contains('wipe:WIPE fam-a'));
    expect(controller.isSignedIn, isFalse);
    expect(find.byKey(const Key('login_email_field')), findsOneWidget);
  });

  testWidgets('failed wipe keeps you signed in', (tester) async {
    final admin = FakeHouseholdAdminApi();
    final controller = await _pump(tester, admin);
    await _openDanger(tester, 'wipe_household');
    admin.failWith = const ApiException(500, 'Boom');
    await tester.enterText(
      find.byKey(const Key('danger_confirm_field')),
      'fam-a',
    );
    await tester.pump();
    await tester.tap(find.byKey(const Key('wipe_go')));
    await tester.pumpAndSettle();
    expect(controller.isSignedIn, isTrue);
  });

  testWidgets('shred sends SHRED confirm only after typing ID', (tester) async {
    final admin = FakeHouseholdAdminApi();
    final controller = await _pump(tester, admin);
    await _openDanger(tester, 'shred_files');
    expect(
      tester.widget<FilledButton>(find.byKey(const Key('shred_go'))).onPressed,
      isNull,
    );
    await tester.enterText(
      find.byKey(const Key('danger_confirm_field')),
      'fam-a',
    );
    await tester.pump();
    await tester.tap(find.byKey(const Key('shred_go')));
    await tester.pumpAndSettle();
    expect(admin.calls, contains('shred:SHRED fam-a'));
    expect(controller.isSignedIn, isTrue);
  });
}
