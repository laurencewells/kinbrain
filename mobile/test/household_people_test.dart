import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kinbrain_mobile/main.dart';
import 'package:kinbrain_mobile/net/admin_models.dart';
import 'package:kinbrain_mobile/net/api_client.dart';
import 'package:kinbrain_mobile/net/session_storage.dart';
import 'package:kinbrain_mobile/state/app_controller.dart';

import 'fake_admin_api.dart';
import 'fake_kinbrain_api.dart';

Future<AppController> _pump(
  WidgetTester tester,
  FakeKinbrainApi api,
  FakeHouseholdAdminApi admin,
) async {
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
  return controller;
}

Future<void> _openPeople(WidgetTester tester) async {
  await tester.tap(find.byKey(const Key('settings_household')));
  await tester.pumpAndSettle();
  await tester.tap(find.byKey(const Key('household_people')));
  await tester.pumpAndSettle();
}

PeopleDirectory _seed() => const PeopleDirectory(
  members: [
    Member(
      key: 'telegram:90001',
      role: 'member',
      status: 'active',
      label: 'Nadia',
    ),
  ],
  invites: [Invite(code: 'ABCD1234', role: 'child', createdAt: '2037-12-07')],
  portalUsers: [
    PortalUser(email: 'portal@example.com', role: 'admin', status: 'active'),
  ],
);

PeopleDirectory _becca() => const PeopleDirectory(
  members: [
    Member(
      key: 'telegram:9082',
      role: 'member',
      status: 'active',
      label: 'Becca',
      personId: 'person:becca',
      email: 'becca@example.com',
    ),
    Member(
      key: 'telegram:9083',
      role: 'member',
      status: 'active',
      label: 'Rebecca',
      personId: 'person:becca',
      email: 'becca@example.com',
    ),
  ],
  invites: [],
  portalUsers: [
    PortalUser(
      email: 'becca@example.com',
      role: 'member',
      status: 'active',
      personId: 'person:becca',
    ),
  ],
  peopleNodes: [PersonOption(id: 'person:becca', label: 'Becca Harper')],
);

void main() {
  testWidgets('a sign-out from elsewhere closes admin screens', (tester) async {
    final admin = FakeHouseholdAdminApi()..people = _seed();
    final controller = await _pump(tester, FakeKinbrainApi(), admin);
    await _openPeople(tester);
    expect(find.byKey(const Key('household_people')), findsNothing);
    await controller.clearLocalSession();
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('login_email_field')), findsOneWidget);
    expect(find.text('Nadia'), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('non-admin does not see the Household entry', (tester) async {
    final api = FakeKinbrainApi()..role = 'member';
    await _pump(tester, api, FakeHouseholdAdminApi());
    expect(find.byKey(const Key('settings_household')), findsNothing);
  });

  testWidgets('admin lists people and toggles a member off', (tester) async {
    final admin = FakeHouseholdAdminApi()..people = _seed();
    await _pump(tester, FakeKinbrainApi(), admin);
    await _openPeople(tester);

    expect(find.text('Nadia'), findsOneWidget);
    expect(find.text('ABCD1234'), findsOneWidget);
    expect(find.text('portal@example.com'), findsOneWidget);

    await tester.tap(find.byKey(const Key('member_active_telegram:90001')));
    await tester.pumpAndSettle();
    expect(admin.calls, isNot(contains('active:telegram:90001:false')));
    await tester.tap(find.byKey(const Key('confirm_yes')));
    await tester.pumpAndSettle();
    expect(admin.calls, contains('active:telegram:90001:false'));
    expect(
      tester
          .widget<Switch>(find.byKey(const Key('member_active_telegram:90001')))
          .value,
      isFalse,
    );
  });

  testWidgets('add someone sends the name and shows the invite code', (
    tester,
  ) async {
    final admin = FakeHouseholdAdminApi()..people = _seed();
    await _pump(tester, FakeKinbrainApi(), admin);
    await _openPeople(tester);

    await tester.tap(find.byKey(const Key('people_add_button')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('add_name_field')), 'Viv');
    await tester.enterText(
      find.byKey(const Key('add_email_field')),
      'viv@example.com',
    );
    await tester.tap(find.byKey(const Key('add_invite_checkbox')));
    await tester.tap(find.byKey(const Key('add_submit_button')));
    await tester.pumpAndSettle();

    expect(admin.calls, contains('add:Viv'));
    expect(find.text('CODE1234'), findsOneWidget);
    expect(find.text('Copy'), findsOneWidget);
  });

  testWidgets('name is required when adding someone', (tester) async {
    final admin = FakeHouseholdAdminApi()..people = _seed();
    await _pump(tester, FakeKinbrainApi(), admin);
    await _openPeople(tester);

    await tester.tap(find.byKey(const Key('people_add_button')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('add_submit_button')));
    await tester.pumpAndSettle();
    expect(admin.calls.where((c) => c.startsWith('add:')), isEmpty);
  });

  testWidgets('new invite code shows the code', (tester) async {
    final admin = FakeHouseholdAdminApi()..people = _seed();
    await _pump(tester, FakeKinbrainApi(), admin);
    await _openPeople(tester);

    await tester.tap(find.byKey(const Key('people_invite_button')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('invite_create_button')));
    await tester.pumpAndSettle();
    expect(admin.calls, contains('invite:member'));
    expect(find.text('CODE1234'), findsOneWidget);
  });

  testWidgets('cancel invite asks to confirm', (tester) async {
    final admin = FakeHouseholdAdminApi()..people = _seed();
    await _pump(tester, FakeKinbrainApi(), admin);
    await _openPeople(tester);

    await tester.tap(find.byKey(const Key('invite_cancel_ABCD1234')));
    await tester.pumpAndSettle();
    expect(admin.calls, isNot(contains('invite-cancel:ABCD1234')));
    await tester.tap(find.byKey(const Key('confirm_yes')));
    await tester.pumpAndSettle();
    expect(admin.calls, contains('invite-cancel:ABCD1234'));
    expect(find.text('ABCD1234'), findsNothing);
  });

  testWidgets('remove member confirms first; change role updates', (
    tester,
  ) async {
    final admin = FakeHouseholdAdminApi()..people = _seed();
    await _pump(tester, FakeKinbrainApi(), admin);
    await _openPeople(tester);

    await tester.tap(find.byKey(const Key('member_menu_telegram:90001')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('member_role_child_telegram:90001')));
    await tester.pumpAndSettle();
    expect(admin.calls, contains('member-update:telegram:90001'));
    expect(admin.people.members.first.role, 'child');

    await tester.tap(find.byKey(const Key('member_menu_telegram:90001')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('member_remove_telegram:90001')));
    await tester.pumpAndSettle();
    expect(admin.calls, isNot(contains('remove:telegram:90001')));
    await tester.tap(find.byKey(const Key('confirm_yes')));
    await tester.pumpAndSettle();
    expect(admin.calls, contains('remove:telegram:90001'));
    expect(find.text('Nadia'), findsNothing);
  });

  testWidgets('shows one card for a person with multiple chats', (
    tester,
  ) async {
    final admin = FakeHouseholdAdminApi()..people = _becca();
    await _pump(tester, FakeKinbrainApi(), admin);
    await _openPeople(tester);

    expect(find.byKey(const Key('person_card_person:becca')), findsOneWidget);
    expect(find.text('Becca Harper'), findsOneWidget);
    expect(
      find.byKey(const Key('member_active_telegram:9082')),
      findsOneWidget,
    );
    expect(
      find.byKey(const Key('member_active_telegram:9083')),
      findsOneWidget,
    );
    expect(find.text('Linked'), findsOneWidget);
  });

  testWidgets('edit links a chat to a person and sets email', (tester) async {
    final admin = FakeHouseholdAdminApi()
      ..people = PeopleDirectory(
        members: _seed().members,
        invites: const [],
        portalUsers: const [],
        peopleNodes: const [PersonOption(id: 'person:nadia', label: 'Nadia')],
      );
    await _pump(tester, FakeKinbrainApi(), admin);
    await _openPeople(tester);
    expect(find.text('Not linked'), findsOneWidget);

    await tester.tap(find.byKey(const Key('member_menu_telegram:90001')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('member_edit_telegram:90001')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('member_edit_person')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Nadia').last);
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byKey(const Key('member_edit_email')),
      'n@x.example',
    );
    await tester.tap(find.byKey(const Key('member_edit_save')));
    await tester.pumpAndSettle();

    expect(admin.lastMemberUpdate, {
      'label': 'Nadia',
      'role': 'member',
      'personId': 'person:nadia',
      'email': 'n@x.example',
    });
    expect(find.byKey(const Key('person_card_person:nadia')), findsOneWidget);
  });

  testWidgets('edit clearing person and email sends empty strings', (
    tester,
  ) async {
    final admin = FakeHouseholdAdminApi()..people = _becca();
    await _pump(tester, FakeKinbrainApi(), admin);
    await _openPeople(tester);

    await tester.tap(find.byKey(const Key('member_menu_telegram:9083')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('member_edit_telegram:9083')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('member_edit_person')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('None').last);
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('member_edit_email')), '');
    await tester.tap(find.byKey(const Key('member_edit_save')));
    await tester.pumpAndSettle();

    expect(admin.lastMemberUpdate['personId'], '');
    expect(admin.lastMemberUpdate['email'], '');
  });

  testWidgets('save is disabled while the name is empty', (tester) async {
    final admin = FakeHouseholdAdminApi()..people = _seed();
    await _pump(tester, FakeKinbrainApi(), admin);
    await _openPeople(tester);

    await tester.tap(find.byKey(const Key('member_menu_telegram:90001')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('member_edit_telegram:90001')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('member_edit_name')), '  ');
    await tester.pump();
    await tester.tap(find.byKey(const Key('member_edit_save')));
    await tester.pumpAndSettle();
    expect(admin.calls, isNot(contains('member-update:telegram:90001')));
  });

  testWidgets('unlinked sign-in is flagged', (tester) async {
    final admin = FakeHouseholdAdminApi()..people = _seed();
    await _pump(tester, FakeKinbrainApi(), admin);
    await _openPeople(tester);
    expect(
      find.byKey(const Key('signin_unlinked_portal@example.com')),
      findsOneWidget,
    );
  });

  testWidgets(
    'sign-in linked to a person with no chats is listed without warning',
    (tester) async {
      final admin = FakeHouseholdAdminApi()
        ..people = const PeopleDirectory(
          members: [],
          invites: [],
          portalUsers: [
            PortalUser(
              email: 'x@example.com',
              role: 'member',
              status: 'active',
              personId: 'person:x',
            ),
          ],
        );
      await _pump(tester, FakeKinbrainApi(), admin);
      await _openPeople(tester);
      expect(find.text('x@example.com'), findsOneWidget);
      expect(
        find.byKey(const Key('signin_unlinked_x@example.com')),
        findsNothing,
      );
    },
  );

  testWidgets("a person's sign-in shows inside their card", (tester) async {
    final admin = FakeHouseholdAdminApi()..people = _becca();
    await _pump(tester, FakeKinbrainApi(), admin);
    await _openPeople(tester);
    expect(
      find.descendant(
        of: find.byKey(const Key('person_card_person:becca')),
        matching: find.text('becca@example.com'),
      ),
      findsOneWidget,
    );
  });

  testWidgets('two unlabelled chats do not clash', (tester) async {
    final admin = FakeHouseholdAdminApi()
      ..people = const PeopleDirectory(
        members: [
          Member(key: 'telegram:1', role: 'member', status: 'active'),
          Member(key: 'telegram:2', role: 'member', status: 'active'),
        ],
        invites: [],
        portalUsers: [],
      );
    await _pump(tester, FakeKinbrainApi(), admin);
    await _openPeople(tester);
    expect(tester.takeException(), isNull);
    expect(find.byKey(const Key('member_active_telegram:1')), findsOneWidget);
    expect(find.byKey(const Key('member_active_telegram:2')), findsOneWidget);
    expect(find.byKey(const Key('person_card_key:telegram:1')), findsOneWidget);
    expect(find.byKey(const Key('person_card_key:telegram:2')), findsOneWidget);
  });

  testWidgets('people with the same name can be told apart when linking', (
    tester,
  ) async {
    final admin = FakeHouseholdAdminApi()
      ..people = PeopleDirectory(
        members: _seed().members,
        invites: const [],
        portalUsers: const [],
        peopleNodes: const [
          PersonOption(id: 'person:becca', label: 'Becca'),
          PersonOption(id: 'person:becca-2', label: 'Becca'),
        ],
      );
    await _pump(tester, FakeKinbrainApi(), admin);
    await _openPeople(tester);
    await tester.tap(find.byKey(const Key('member_menu_telegram:90001')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('member_edit_telegram:90001')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('member_edit_person')));
    await tester.pumpAndSettle();
    expect(find.text('Becca (person:becca)'), findsWidgets);
    expect(find.text('Becca (person:becca-2)'), findsWidgets);
  });

  testWidgets('403 shows the server message with Retry', (tester) async {
    final admin = FakeHouseholdAdminApi()
      ..failWith = const ApiException(
        403,
        'Only a household admin can do that.',
      );
    await _pump(tester, FakeKinbrainApi(), admin);
    await _openPeople(tester);

    expect(find.byKey(const Key('admin_error')), findsOneWidget);
    expect(find.text('Only a household admin can do that.'), findsOneWidget);
    expect(find.text('Retry'), findsOneWidget);

    admin.failWith = null;
    await tester.tap(find.text('Retry'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('admin_error')), findsNothing);
  });

  testWidgets('admin can add and remove an app sign-in email from People', (
    tester,
  ) async {
    final admin = FakeHouseholdAdminApi()..people = _seed();
    await _pump(tester, FakeKinbrainApi(), admin);
    await _openPeople(tester);

    await tester.scrollUntilVisible(
      find.byKey(const Key('people_add_signin_button')),
      200,
    );
    await tester.tap(find.byKey(const Key('people_add_signin_button')));
    await tester.pumpAndSettle();

    await tester.enterText(
      find.byKey(const Key('signin_add_email')),
      'tilly@example.com',
    );
    await tester.enterText(find.byKey(const Key('signin_add_label')), 'Tilly');
    await tester.tap(find.byKey(const Key('signin_add_submit')));
    await tester.pumpAndSettle();

    expect(admin.calls, contains('portal-upsert:tilly@example.com:member'));

    await tester.scrollUntilVisible(
      find.byKey(const Key('signin_remove_tilly@example.com')),
      200,
    );
    expect(find.text('tilly@example.com'), findsOneWidget);
    await tester.tap(find.byKey(const Key('signin_remove_tilly@example.com')));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Remove'));
    await tester.pumpAndSettle();

    expect(admin.calls, contains('portal-delete:tilly@example.com'));
    expect(find.text('tilly@example.com'), findsNothing);
  });
}
