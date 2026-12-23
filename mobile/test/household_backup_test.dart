import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kinbrain_mobile/net/admin_models.dart';
import 'package:kinbrain_mobile/net/api_client.dart';
import 'package:kinbrain_mobile/net/session_storage.dart';
import 'package:kinbrain_mobile/screens/household/backup_screen.dart';
import 'package:kinbrain_mobile/screens/household/household_screen.dart';
import 'package:kinbrain_mobile/state/app_controller.dart';

import 'fake_admin_api.dart';
import 'fake_kinbrain_api.dart';

const _passphrase = 'correct horse battery';

Future<AppController> _controller(
  FakeHouseholdAdminApi admin, {
  String role = 'admin',
}) async {
  final controller = AppController(
    api: FakeKinbrainApi()..role = role,
    storage: MemorySessionStorage(),
    adminApi: admin,
  );
  await controller.init();
  await controller.verifyLoginCode('robin@example.com', '123456');
  return controller;
}

PickedBackup _file(int size) => PickedBackup(
  name: 'household.kbk',
  size: size,
  open: () => Stream.value(Uint8List(size)),
);

class _Saved {
  String? name;
  Uint8List? bytes;
}

Future<_Saved> _pump(
  WidgetTester tester,
  FakeHouseholdAdminApi admin, {
  PickedBackup? file,
  bool settle = true,
}) async {
  tester.view.physicalSize = const Size(800, 3200);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final controller = await _controller(admin);
  final saved = _Saved();
  await tester.pumpWidget(
    MaterialApp(
      home: BackupScreen(
        controller: controller,
        pickFile: () async => file,
        saveFile: (name, bytes) async {
          saved.name = name;
          saved.bytes = bytes;
        },
        pollInterval: const Duration(milliseconds: 50),
      ),
    ),
  );
  if (settle) {
    await tester.pumpAndSettle();
  } else {
    await tester.pump();
    await tester.pump();
  }
  return saved;
}

Future<void> _tap(WidgetTester tester, String key) async {
  await tester.ensureVisible(find.byKey(Key(key)));
  await tester.tap(find.byKey(Key(key)));
  await tester.pumpAndSettle();
}

Future<void> _type(WidgetTester tester, String key, String text) async {
  await tester.ensureVisible(find.byKey(Key(key)));
  await tester.enterText(find.byKey(Key(key)), text);
  await tester.pumpAndSettle();
}

bool _enabled(WidgetTester tester, String key) {
  final w = tester.widget<ButtonStyleButton>(find.byKey(Key(key)));
  return w.onPressed != null;
}

/// Picks a file and uploads it, ready for the passphrase.
Future<void> _upload(WidgetTester tester) async {
  await _tap(tester, 'restore_pick');
}

void main() {
  testWidgets(
    'download needs the warning ticked and matching 16+ character passphrases',
    (tester) async {
      final admin = FakeHouseholdAdminApi();
      await _pump(tester, admin);

      expect(
        find.text(
          'This backup contains everything in the household, including every '
          "member's private chats and personal items. Keep it somewhere safe.",
        ),
        findsOneWidget,
      );
      expect(
        find.text(
          'If you forget this passphrase, the backup cannot be opened.',
        ),
        findsOneWidget,
      );

      await _type(tester, 'backup_pass', _passphrase);
      await _type(tester, 'backup_pass2', _passphrase);
      expect(_enabled(tester, 'backup_send_code'), isFalse, reason: 'unticked');

      await _tap(tester, 'backup_ack');
      expect(_enabled(tester, 'backup_send_code'), isTrue);

      await _type(tester, 'backup_pass', 'too short');
      await _type(tester, 'backup_pass2', 'too short');
      expect(_enabled(tester, 'backup_send_code'), isFalse, reason: 'short');

      await _type(tester, 'backup_pass', _passphrase);
      await _type(tester, 'backup_pass2', '$_passphrase!');
      expect(_enabled(tester, 'backup_send_code'), isFalse, reason: 'mismatch');
      expect(find.text("The passphrases don't match."), findsOneWidget);

      await _type(tester, 'backup_pass2', _passphrase);
      await _tap(tester, 'backup_send_code');
      expect(admin.calls, contains('backup-code'));

      await _type(tester, 'backup_code', '123456');
      await _tap(tester, 'backup_submit');
      expect(admin.calls, contains('export:123456'));
      expect(admin.lastPassphrase, _passphrase);
    },
  );

  testWidgets('shows Download when the job is ready', (tester) async {
    final admin = FakeHouseholdAdminApi()
      ..backupJobs = [
        const BackupJob(
          id: 'bk_test00000001',
          kind: 'export',
          status: 'snapshotting',
        ),
        const BackupJob(
          id: 'bk_test00000001',
          kind: 'export',
          status: 'running',
          counts: {'rows': 40, 'documents': 3},
        ),
        BackupJob(
          id: 'bk_test00000001',
          kind: 'export',
          status: 'ready',
          expiresAt: DateTime(2037, 12, 28),
        ),
      ];
    final saved = await _pump(tester, admin);
    await _tap(tester, 'backup_ack');
    await _type(tester, 'backup_pass', _passphrase);
    await _type(tester, 'backup_pass2', _passphrase);
    await _tap(tester, 'backup_send_code');
    await _type(tester, 'backup_code', '123456');
    await tester.tap(find.byKey(const Key('backup_submit')));
    await tester.pump();
    await tester.pump();
    expect(find.byKey(const Key('backup_download')), findsNothing);
    expect(find.byKey(const Key('backup_progress')), findsOneWidget);

    await tester.pump(const Duration(milliseconds: 60));
    await tester.pump(const Duration(milliseconds: 60));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('backup_download')), findsOneWidget);
    expect(find.text('Deleted on 28 Dec 2037'), findsOneWidget);

    // The passphrase fields are cleared once the job started.
    expect(find.byKey(const Key('backup_pass')), findsNothing);

    await _tap(tester, 'backup_download');
    expect(admin.calls, contains('backup-download:bk_test00000001'));
    expect(saved.bytes, [1, 2, 3]);
    expect(saved.name, endsWith('.kbk'));
  });

  testWidgets('restore is hidden in a household with data', (tester) async {
    // The app has no emptiness endpoint, so the server decides: starting the
    // upload answers 409 and the screen shows that message and goes no further.
    final admin = FakeHouseholdAdminApi()
      ..startRestoreFailure = const ApiException(
        409,
        'Restore only works into an empty household.',
      );
    await _pump(tester, admin, file: _file(10));
    await _upload(tester);
    expect(
      find.text('Restore only works into an empty household.'),
      findsOneWidget,
    );
    expect(admin.calls.where((c) => c.startsWith('restore-part')), isEmpty);
    expect(find.byKey(const Key('restore_pass')), findsNothing);
  });

  testWidgets('wrong restore passphrase can be retried without re-uploading', (
    tester,
  ) async {
    final admin = FakeHouseholdAdminApi()
      ..importFailure = const ApiException(
        400,
        "That passphrase doesn't open this backup.",
      );
    await _pump(tester, admin, file: _file(10));
    await _upload(tester);
    expect(admin.calls, contains('restore-complete'));

    await _type(tester, 'restore_pass', 'wrong wrong wrong');
    await _tap(tester, 'restore_send_code');
    await _type(tester, 'restore_code', '111111');
    await _tap(tester, 'restore_submit');
    expect(
      find.text("That passphrase doesn't open this backup."),
      findsOneWidget,
    );
    // The passphrase field was cleared after use.
    expect(
      tester
          .widget<TextField>(find.byKey(const Key('restore_pass')))
          .controller!
          .text,
      isEmpty,
    );

    await _type(tester, 'restore_pass', _passphrase);
    await _tap(tester, 'restore_send_code');
    await _type(tester, 'restore_code', '222222');
    await _tap(tester, 'restore_submit');
    expect(admin.calls, contains('import:222222'));
    expect(admin.lastPassphrase, _passphrase);

    expect(admin.calls.where((c) => c == 'restore-start').length, 1);
    expect(admin.calls.where((c) => c.startsWith('restore-part')).length, 1);
  });

  testWidgets('uploads in partBytes parts and reports the restore', (
    tester,
  ) async {
    final admin = FakeHouseholdAdminApi()
      ..restorePartBytes = 4
      ..backupJobs = [
        const BackupJob(
          id: 'bk_test00000002',
          kind: 'import',
          status: 'ready',
          counts: {
            'rows:todos': 5,
            'rows:calendar_events': 2,
            'documents_restored': 3,
            'skipped_members': ['viv@example.com'],
            'unlinked_members': ['kim@example.com'],
            'dropped_recipients': 2,
            'next_steps': 'Reconnect Telegram.',
          },
        ),
      ];
    await _pump(tester, admin, file: _file(10));
    await _upload(tester);
    expect(admin.calls.where((c) => c.startsWith('restore-part')).toList(), [
      'restore-part:1',
      'restore-part:2',
      'restore-part:3',
    ]);
    await _type(tester, 'restore_pass', _passphrase);
    await _tap(tester, 'restore_send_code');
    await _type(tester, 'restore_code', '123456');
    await _tap(tester, 'restore_submit');
    await tester.pumpAndSettle();
    expect(
      find.textContaining('7 rows and 3 documents restored'),
      findsOneWidget,
    );
    expect(find.textContaining('viv@example.com'), findsOneWidget);
    expect(find.textContaining('kim@example.com'), findsOneWidget);
    expect(
      find.textContaining('Dropped 2 notification recipients'),
      findsOneWidget,
    );
    expect(find.textContaining('Reconnect Telegram.'), findsOneWidget);
  });

  testWidgets("members don't see Backup", (tester) async {
    tester.view.physicalSize = const Size(800, 3200);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final admin = FakeHouseholdAdminApi();
    final member = await _controller(admin, role: 'member');
    await tester.pumpWidget(
      MaterialApp(home: HouseholdScreen(controller: member)),
    );
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('household_security')), findsOneWidget);
    expect(find.byKey(const Key('household_backup')), findsNothing);

    final adminController = await _controller(admin);
    await tester.pumpWidget(
      MaterialApp(home: HouseholdScreen(controller: adminController)),
    );
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('household_backup')), findsOneWidget);
  });

  testWidgets('Restore is offered only into an empty household', (
    tester,
  ) async {
    final admin = FakeHouseholdAdminApi()
      ..backupEmpty = false
      ..backupEmptyReason = 'The household already has to-dos.';
    await _pump(tester, admin);
    expect(find.byKey(const Key('restore_pick')), findsNothing);
    expect(find.text('The household already has to-dos.'), findsOneWidget);

    // Once the household is emptied, checking again offers Restore.
    admin
      ..backupEmpty = true
      ..backupEmptyReason = null;
    await _tap(tester, 'restore_recheck');
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('restore_pick')), findsOneWidget);
    expect(find.byKey(const Key('restore_unavailable')), findsNothing);
  });

  testWidgets('a failed restore being undone says to wait', (tester) async {
    final admin = FakeHouseholdAdminApi()..backupRollbackPending = true;
    await _pump(tester, admin);
    expect(find.byKey(const Key('restore_pick')), findsNothing);
    expect(
      find.text(
        'A failed restore is being undone — try again in a few minutes.',
      ),
      findsOneWidget,
    );
  });

  testWidgets('a ready backup is offered on open, without starting anything', (
    tester,
  ) async {
    final admin = FakeHouseholdAdminApi()
      ..backupJobList = [
        BackupJob(
          id: 'bk_test00000009',
          kind: 'export',
          status: 'ready',
          expiresAt: DateTime(2037, 12, 28),
        ),
      ];
    final saved = await _pump(tester, admin);
    expect(find.byKey(const Key('backup_download')), findsOneWidget);
    expect(find.text('Deleted on 28 Dec 2037'), findsOneWidget);
    expect(find.byKey(const Key('backup_pass')), findsNothing);
    expect(admin.calls.where((c) => c.startsWith('export:')), isEmpty);

    await _tap(tester, 'backup_download');
    expect(admin.calls, contains('backup-download:bk_test00000009'));
    expect(saved.bytes, isNotNull);
  });

  testWidgets('a running backup is resumed and polled on open', (tester) async {
    final admin = FakeHouseholdAdminApi()
      ..backupJobList = [
        const BackupJob(
          id: 'bk_test00000009',
          kind: 'export',
          status: 'running',
        ),
      ]
      ..backupJobs = [
        BackupJob(
          id: 'bk_test00000009',
          kind: 'export',
          status: 'ready',
          expiresAt: DateTime(2037, 12, 28),
        ),
      ];
    await _pump(tester, admin);
    await tester.pump(const Duration(milliseconds: 60));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('backup_download')), findsOneWidget);
  });

  testWidgets('the last restore report is shown on open', (tester) async {
    final admin = FakeHouseholdAdminApi()
      ..backupJobList = [
        const BackupJob(
          id: 'bk_test00000008',
          kind: 'import',
          status: 'ready',
          counts: {'rows:todos': 2, 'documents_restored': 1},
        ),
      ];
    await _pump(tester, admin);
    expect(
      find.textContaining('2 rows and 1 document restored'),
      findsOneWidget,
    );
  });

  testWidgets('an unfinished earlier upload can be cancelled', (tester) async {
    final admin = FakeHouseholdAdminApi()
      ..backupJobList = [
        const BackupJob(
          id: 'bk_test00000007',
          kind: 'import',
          status: 'uploading',
        ),
      ];
    await _pump(tester, admin, file: _file(10));
    expect(
      find.text("An earlier restore upload didn't finish."),
      findsOneWidget,
    );
    expect(find.byKey(const Key('restore_pick')), findsNothing);

    await _tap(tester, 'restore_cancel_earlier');
    expect(admin.calls, contains('backup-delete:bk_test00000007'));
    expect(find.byKey(const Key('restore_pick')), findsOneWidget);
    expect(find.text("An earlier restore upload didn't finish."), findsNothing);
  });

  testWidgets('Start over after a failed upload cancels the server job', (
    tester,
  ) async {
    final admin = FakeHouseholdAdminApi()
      ..uploadPartFailure = const ApiException(
        413,
        'This backup is too large to restore.',
      );
    await _pump(tester, admin, file: _file(10));
    await _upload(tester);
    expect(find.text('This backup is too large to restore.'), findsOneWidget);

    await _tap(tester, 'restore_cancel');
    expect(admin.calls, contains('backup-delete:bk_test00000002'));
    expect(find.byKey(const Key('restore_pick')), findsOneWidget);
  });

  testWidgets('a finished upload resumes at the passphrase step', (
    tester,
  ) async {
    final admin = FakeHouseholdAdminApi()
      ..backupJobList = [
        const BackupJob(
          id: 'bk_test00000007',
          kind: 'import',
          status: 'uploading',
          uploaded: true,
        ),
      ];
    await _pump(tester, admin, file: _file(10));
    expect(find.byKey(const Key('restore_pass')), findsOneWidget);
    expect(find.text("An earlier restore upload didn't finish."), findsNothing);

    await _type(tester, 'restore_pass', _passphrase);
    await _tap(tester, 'restore_send_code');
    await _type(tester, 'restore_code', '123456');
    await _tap(tester, 'restore_submit');
    expect(admin.calls, contains('import:123456'));
    expect(admin.calls, isNot(contains('restore-start')));
  });

  testWidgets('"Choose a different file" cancels a finished upload', (
    tester,
  ) async {
    final admin = FakeHouseholdAdminApi()
      ..backupJobList = [
        const BackupJob(
          id: 'bk_test00000007',
          kind: 'import',
          status: 'uploading',
          uploaded: true,
        ),
      ];
    await _pump(tester, admin);
    await _tap(tester, 'restore_different_file');
    expect(admin.calls, contains('backup-delete:bk_test00000007'));
    expect(find.byKey(const Key('restore_pick')), findsOneWidget);
  });

  testWidgets('a cancelled upload is not shown as the last restore', (
    tester,
  ) async {
    final admin = FakeHouseholdAdminApi()
      ..backupJobList = [
        const BackupJob(
          id: 'bk_test00000007',
          kind: 'import',
          status: 'failed',
          error: 'Upload cancelled',
        ),
      ];
    await _pump(tester, admin);
    expect(find.text('Upload cancelled'), findsNothing);
    expect(find.byKey(const Key('restore_failed')), findsNothing);
    expect(find.byKey(const Key('restore_pick')), findsOneWidget);
  });

  testWidgets('polling stops on a refusal and shows the message', (
    tester,
  ) async {
    final admin = FakeHouseholdAdminApi()
      ..jobPollFailure = const ApiException(404, 'Not found.', fromServer: true)
      ..backupJobList = [
        const BackupJob(
          id: 'bk_test00000009',
          kind: 'export',
          status: 'running',
        ),
      ];
    await _pump(tester, admin, settle: false);
    await tester.pump(const Duration(milliseconds: 60));
    await tester.pump();
    expect(find.byKey(const Key('backup_poll_error')), findsOneWidget);
    final polls = admin.calls.where((c) => c.startsWith('backup-job')).length;
    await tester.pump(const Duration(milliseconds: 300));
    expect(admin.calls.where((c) => c.startsWith('backup-job')).length, polls);
  });

  testWidgets('polling stops when the screen is left', (tester) async {
    final admin = FakeHouseholdAdminApi()
      ..backupJobList = [
        const BackupJob(
          id: 'bk_test00000009',
          kind: 'export',
          status: 'running',
        ),
      ]
      ..backupJobs = [
        const BackupJob(
          id: 'bk_test00000009',
          kind: 'export',
          status: 'running',
        ),
      ];
    await _pump(tester, admin, settle: false);
    await tester.pump(const Duration(milliseconds: 120));
    final polls = admin.calls.where((c) => c.startsWith('backup-job')).length;
    expect(polls, greaterThan(0));

    await tester.pumpWidget(const MaterialApp(home: SizedBox()));
    await tester.pump(const Duration(milliseconds: 500));
    expect(admin.calls.where((c) => c.startsWith('backup-job')).length, polls);
  });
}
