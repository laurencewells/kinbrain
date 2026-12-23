import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kinbrain_mobile/net/models.dart';
import 'package:kinbrain_mobile/net/push_bridge.dart';
import 'package:kinbrain_mobile/net/session_storage.dart';
import 'package:kinbrain_mobile/screens/chat/chat_screen.dart';
import 'package:kinbrain_mobile/screens/settings/settings_screen.dart';
import 'package:kinbrain_mobile/state/app_controller.dart';
import 'package:kinbrain_mobile/theme/kinbrain_theme.dart';

import 'fake_kinbrain_api.dart';

class _FakePushBridge implements PushBridge {
  _FakePushBridge(this.currentStatus);

  PushBrowserStatus currentStatus;
  String? lastSubscribedVapidKey;
  int subscribeCalls = 0;
  int unsubscribeCalls = 0;
  String nextEndpoint = 'https://web.push.apple.com/QBS-test-1';
  String nextP256dh = 'BTestKey1234567890';
  String nextAuth = 'AuthSecret123456';

  @override
  Future<PushBrowserStatus> status() async => currentStatus;

  @override
  Future<PushSubscribeOutcome> subscribe(String vapidPublicKey) async {
    subscribeCalls++;
    lastSubscribedVapidKey = vapidPublicKey;
    currentStatus = PushBrowserStatus(
      supported: true,
      permission: 'granted',
      subscribed: true,
      endpoint: nextEndpoint,
    );
    return PushSubscribeOutcome(
      ok: true,
      endpoint: nextEndpoint,
      p256dh: nextP256dh,
      auth: nextAuth,
    );
  }

  @override
  Future<PushUnsubscribeOutcome> unsubscribe() async {
    unsubscribeCalls++;
    final prev = currentStatus.endpoint;
    currentStatus = const PushBrowserStatus(
      supported: true,
      permission: 'granted',
      subscribed: false,
    );
    return PushUnsubscribeOutcome(ok: true, endpoint: prev);
  }
}

Future<AppController> _signedInController(
  FakeKinbrainApi api,
  PushBridge pushBridge,
) async {
  final storage = MemorySessionStorage();
  final controller = AppController(
    api: api,
    storage: storage,
    pushBridge: pushBridge,
  );
  await controller.verifyLoginCode('alice@example.com', '123456');
  return controller;
}

void main() {
  testWidgets('shows iOS Add to Home Screen guidance when needsHomeScreen is true', (
    tester,
  ) async {
    final api = FakeKinbrainApi()
      ..pushConfig = const PushConfig(
        enabled: true,
        vapidPublicKey: 'BVapidPublicKeyExample',
        subscribedCount: 0,
      );
    final bridge = _FakePushBridge(
      const PushBrowserStatus(
        supported: false,
        permission: 'unsupported',
        subscribed: false,
        isIos: true,
        isStandalone: false,
        needsHomeScreen: true,
      ),
    );
    final controller = await _signedInController(api, bridge);

    await tester.pumpWidget(
      MaterialApp(
        theme: buildKinbrainTheme(),
        home: SettingsScreen(
          controller: controller,
          showPushCardForTest: true,
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('push_homescreen_hint')), findsOneWidget);
    expect(find.textContaining('Add to Home Screen'), findsOneWidget);
  });

  testWidgets('shows blocked hint when browser notification permission is denied', (
    tester,
  ) async {
    final api = FakeKinbrainApi()
      ..pushConfig = const PushConfig(
        enabled: true,
        vapidPublicKey: 'BVapidPublicKeyExample',
        subscribedCount: 0,
      );
    final bridge = _FakePushBridge(
      const PushBrowserStatus(
        supported: true,
        permission: 'denied',
        subscribed: false,
      ),
    );
    final controller = await _signedInController(api, bridge);

    await tester.pumpWidget(
      MaterialApp(
        theme: buildKinbrainTheme(),
        home: SettingsScreen(
          controller: controller,
          showPushCardForTest: true,
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('push_denied_hint')), findsOneWidget);
  });

  testWidgets(
    'subscribes on tap using preloaded VAPID key, sends test push, and unsubscribes on toggle off',
    (tester) async {
      final api = FakeKinbrainApi()
        ..pushConfig = const PushConfig(
          enabled: true,
          vapidPublicKey: 'BVapidPublicKeyExample',
          subscribedCount: 0,
        );
      final bridge = _FakePushBridge(
        const PushBrowserStatus(
          supported: true,
          permission: 'default',
          subscribed: false,
        ),
      );
      final controller = await _signedInController(api, bridge);

      await tester.pumpWidget(
        MaterialApp(
          theme: buildKinbrainTheme(),
          home: SettingsScreen(
            controller: controller,
            showPushCardForTest: true,
          ),
        ),
      );
      await tester.pumpAndSettle();

      await tester.scrollUntilVisible(
        find.byKey(const Key('push_enable_switch')),
        200,
      );
      await tester.tap(find.byKey(const Key('push_enable_switch')));
      await tester.pumpAndSettle();

      expect(bridge.subscribeCalls, 1);
      expect(bridge.lastSubscribedVapidKey, 'BVapidPublicKeyExample');
      expect(api.pushSubscriptions, hasLength(1));
      expect(
        api.pushSubscriptions.first['endpoint'],
        'https://web.push.apple.com/QBS-test-1',
      );

      // Test push button appears once enabled
      await tester.scrollUntilVisible(
        find.byKey(const Key('push_test_button')),
        200,
      );
      await tester.tap(find.byKey(const Key('push_test_button')));
      await tester.pumpAndSettle();
      expect(api.testPushCalls, 1);

      // Toggle off -> unsubscribes both browser and server
      await tester.ensureVisible(find.byKey(const Key('push_enable_switch')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('push_enable_switch')));
      await tester.pumpAndSettle();
      expect(bridge.unsubscribeCalls, 1);
      expect(api.pushUnsubscriptions, [
        'https://web.push.apple.com/QBS-test-1',
      ]);
    },
  );

  test('signOut unsubscribes browser push and forwards endpoint to logout', () async {
    final api = FakeKinbrainApi();
    final bridge = _FakePushBridge(
      const PushBrowserStatus(
        supported: true,
        permission: 'granted',
        subscribed: true,
        endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/shared',
      ),
    );
    final controller = await _signedInController(api, bridge);

    await controller.signOut();

    expect(bridge.unsubscribeCalls, 1);
    expect(api.loggedOut, isTrue);
    expect(
      api.lastLogoutPushEndpoint,
      'https://updates.push.services.mozilla.com/wpush/v2/shared',
    );
  });

  testWidgets('ChatScreen shows Done and Snooze buttons on in-app reminder messages', (
    tester,
  ) async {
    final api = FakeKinbrainApi()
      ..reminders = [
        const ReminderItem(
          id: 'rem:bottles',
          title: 'Take bottles out',
          status: 'fired',
          fireAt: '2037-12-15T19:00:00Z',
          fireAtMs: 2144516400000,
          localTime: '19:00',
          timezone: 'Europe/London',
        ),
      ]
      ..messages = [
        const ChatMessage(
          id: 'reminder:rem:bottles:2144516400000:mobile:alice@example.com',
          role: 'assistant',
          senderName: 'Kinbrain',
          text: 'Reminder: Take bottles out',
          createdAt: '2037-12-15T19:00:00Z',
        ),
      ];
    final bridge = _FakePushBridge(PushBrowserStatus.unsupported);
    final controller = await _signedInController(api, bridge);

    await tester.pumpWidget(
      MaterialApp(
        theme: buildKinbrainTheme(),
        home: Scaffold(body: ChatScreen(controller: controller)),
      ),
    );
    await tester.pumpAndSettle();

    final doneBtn = find.byKey(
      const Key(
        'chat_reminder_done_reminder:rem:bottles:2144516400000:mobile:alice@example.com',
      ),
    );
    expect(doneBtn, findsOneWidget);
    expect(find.text('Snooze 1h'), findsOneWidget);
    expect(find.text('Tomorrow 9am'), findsOneWidget);

    await tester.tap(doneBtn);
    await tester.pumpAndSettle();

    expect(api.completedReminders, ['rem:bottles']);
    expect(find.text('Done'), findsOneWidget);
  });

  testWidgets('ChatScreen snoozes an in-app reminder by its full id', (
    tester,
  ) async {
    final api = FakeKinbrainApi()
      ..reminders = [
        const ReminderItem(
          id: 'rem:bottles',
          title: 'Take bottles out',
          status: 'fired',
          fireAt: '2037-12-15T19:00:00Z',
          fireAtMs: 2144516400000,
          localTime: '19:00',
          timezone: 'Europe/London',
        ),
      ]
      ..messages = [
        const ChatMessage(
          id: 'reminder:rem:bottles:2144516400000:mobile:alice@example.com',
          role: 'assistant',
          senderName: 'Kinbrain',
          text: 'Reminder: Take bottles out',
          createdAt: '2037-12-15T19:00:00Z',
        ),
      ];
    final bridge = _FakePushBridge(PushBrowserStatus.unsupported);
    final controller = await _signedInController(api, bridge);

    await tester.pumpWidget(
      MaterialApp(
        theme: buildKinbrainTheme(),
        home: Scaffold(body: ChatScreen(controller: controller)),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('Snooze 1h'));
    await tester.pumpAndSettle();

    expect(api.snoozedReminders.single['id'], 'rem:bottles');
  });
}
