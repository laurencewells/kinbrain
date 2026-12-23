import 'dart:convert';
import 'dart:js_interop';

import 'push_bridge.dart';

@JS('kinbrainPush')
external _JsKinbrainPush? get _kinbrainPush;

@JS()
extension type _JsKinbrainPush(JSObject _) implements JSObject {
  external JSPromise<JSString> status();
  external JSPromise<JSString> subscribe(JSString vapidPublicKey);
  external JSPromise<JSString> unsubscribe();
}

class _WebPushBridge implements PushBridge {
  const _WebPushBridge();

  Map<String, dynamic> _decode(String raw) {
    try {
      final parsed = jsonDecode(raw);
      return parsed is Map<String, dynamic> ? parsed : const {};
    } catch (_) {
      return const {};
    }
  }

  @override
  Future<PushBrowserStatus> status() async {
    final bridge = _kinbrainPush;
    if (bridge == null) return PushBrowserStatus.unsupported;
    try {
      final raw = (await bridge.status().toDart).toDart;
      final data = _decode(raw);
      return PushBrowserStatus(
        supported: data['supported'] == true,
        permission: data['permission'] as String? ?? 'unsupported',
        subscribed: data['subscribed'] == true,
        endpoint: data['endpoint'] as String?,
        isIos: data['isIos'] == true,
        isStandalone: data['isStandalone'] == true,
        needsHomeScreen: data['needsHomeScreen'] == true,
      );
    } catch (_) {
      return PushBrowserStatus.unsupported;
    }
  }

  @override
  Future<PushSubscribeOutcome> subscribe(String vapidPublicKey) async {
    final bridge = _kinbrainPush;
    if (bridge == null) {
      return const PushSubscribeOutcome(
        ok: false,
        error: 'This browser does not support Web Push notifications.',
      );
    }
    try {
      final raw =
          (await bridge.subscribe(vapidPublicKey.toJS).toDart).toDart;
      final data = _decode(raw);
      return PushSubscribeOutcome(
        ok: data['ok'] == true,
        endpoint: data['endpoint'] as String?,
        p256dh: data['p256dh'] as String?,
        auth: data['auth'] as String?,
        error: data['error'] as String?,
      );
    } catch (e) {
      return PushSubscribeOutcome(ok: false, error: '$e');
    }
  }

  @override
  Future<PushUnsubscribeOutcome> unsubscribe() async {
    final bridge = _kinbrainPush;
    if (bridge == null) {
      return const PushUnsubscribeOutcome(ok: true);
    }
    try {
      final raw = (await bridge.unsubscribe().toDart).toDart;
      final data = _decode(raw);
      return PushUnsubscribeOutcome(
        ok: data['ok'] == true,
        endpoint: data['endpoint'] as String?,
        error: data['error'] as String?,
      );
    } catch (e) {
      return PushUnsubscribeOutcome(ok: false, error: '$e');
    }
  }
}

PushBridge createPlatformPushBridge() => const _WebPushBridge();
