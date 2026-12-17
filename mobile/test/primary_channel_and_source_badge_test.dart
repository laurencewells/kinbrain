import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:kinbrain_mobile/net/models.dart';
import 'package:kinbrain_mobile/net/session_storage.dart';
import 'package:kinbrain_mobile/screens/chat/chat_screen.dart';
import 'package:kinbrain_mobile/screens/settings/settings_screen.dart';
import 'package:kinbrain_mobile/state/app_controller.dart';
import 'package:kinbrain_mobile/theme/kinbrain_theme.dart';
import 'fake_kinbrain_api.dart';

void main() {
  testWidgets('ChatScreen renders source channel pill on staged action card', (
    tester,
  ) async {
    final api = _TestApi();
    final controller = AppController(api: api, storage: MemorySessionStorage());
    await controller.init();
    await controller.verifyLoginCode('matthew@example.com', '123456');

    await tester.pumpWidget(
      MaterialApp(
        theme: buildKinbrainTheme(),
        home: Scaffold(body: ChatScreen(controller: controller)),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('staged_source_act-tg')), findsOneWidget);
    expect(find.text('From Telegram'), findsOneWidget);
  });

  testWidgets('SettingsScreen lets a member pick their primary channel', (
    tester,
  ) async {
    final api = _TestApi();
    final controller = AppController(api: api, storage: MemorySessionStorage());
    await controller.init();
    await controller.verifyLoginCode('matthew@example.com', '123456');

    await tester.pumpWidget(
      MaterialApp(
        theme: buildKinbrainTheme(),
        home: SettingsScreen(controller: controller),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Briefing & notifications channel'), findsOneWidget);
    expect(find.byKey(const Key('primary_channel_dropdown')), findsOneWidget);

    await tester.tap(find.byKey(const Key('primary_channel_dropdown')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Off (preview only)').last);
    await tester.pumpAndSettle();

    expect(api.primaryChannelUpdated, isTrue);
    expect(api.lastPrimaryChannel, 'none');
  });
}

class _TestApi extends FakeKinbrainApi {
  @override
  Future<ChatHistoryResponse> getChatHistory(
    String token, {
    int limit = 50,
    String? before,
  }) async => const ChatHistoryResponse(
    messages: [],
    hasMore: false,
    stagedActions: [
      StagedActionItem(
        id: 'act-tg',
        proposedBy: 'Matthew',
        summary: 'Add dentist on Friday at 10:00?',
        status: 'pending',
        createdAt: '2026-12-09T10:00:00Z',
        sourceChannel: 'telegram',
      ),
    ],
  );

  @override
  Future<HouseholdOverview> getOverview(String token) async =>
      HouseholdOverview(
        email: 'matthew@example.com',
        familyId: 'kendall',
        role: 'admin',
        timezone: 'Europe/London',
        approvalMode: 'smart',
        briefingHour: 7,
        briefingMinute: 30,
        linkedChannels: const ['app', 'telegram'],
        primaryChannel: lastPrimaryChannel ?? 'app',
      );
}
