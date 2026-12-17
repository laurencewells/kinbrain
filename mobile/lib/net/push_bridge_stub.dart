import 'push_bridge.dart';

class _StubPushBridge implements PushBridge {
  const _StubPushBridge();

  @override
  Future<PushBrowserStatus> status() async => PushBrowserStatus.unsupported;

  @override
  Future<PushSubscribeOutcome> subscribe(String vapidPublicKey) async =>
      const PushSubscribeOutcome(
        ok: false,
        error: 'Web Push is only available in the browser app.',
      );

  @override
  Future<PushUnsubscribeOutcome> unsubscribe() async =>
      const PushUnsubscribeOutcome(ok: true);
}

PushBridge createPlatformPushBridge() => const _StubPushBridge();
