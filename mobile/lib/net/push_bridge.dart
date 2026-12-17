import 'push_bridge_stub.dart'
    if (dart.library.js_interop) 'push_bridge_web.dart' as impl;

class PushBrowserStatus {
  const PushBrowserStatus({
    required this.supported,
    required this.permission,
    required this.subscribed,
    this.endpoint,
    this.isIos = false,
    this.isStandalone = false,
    this.needsHomeScreen = false,
  });

  final bool supported;
  final String permission;
  final bool subscribed;
  final String? endpoint;
  final bool isIos;
  final bool isStandalone;
  final bool needsHomeScreen;

  static const unsupported = PushBrowserStatus(
    supported: false,
    permission: 'unsupported',
    subscribed: false,
  );
}

class PushSubscribeOutcome {
  const PushSubscribeOutcome({
    required this.ok,
    this.endpoint,
    this.p256dh,
    this.auth,
    this.error,
  });

  final bool ok;
  final String? endpoint;
  final String? p256dh;
  final String? auth;
  final String? error;
}

class PushUnsubscribeOutcome {
  const PushUnsubscribeOutcome({
    required this.ok,
    this.endpoint,
    this.error,
  });

  final bool ok;
  final String? endpoint;
  final String? error;
}

abstract class PushBridge {
  Future<PushBrowserStatus> status();
  Future<PushSubscribeOutcome> subscribe(String vapidPublicKey);
  Future<PushUnsubscribeOutcome> unsubscribe();
}

PushBridge createPushBridge() => impl.createPlatformPushBridge();
