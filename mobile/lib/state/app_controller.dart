import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/foundation.dart';

import '../net/admin_api.dart';
import '../net/api_client.dart';
import '../net/models.dart';
import '../net/push_bridge.dart';
import '../net/session_storage.dart';
import '../theme/kinbrain_theme.dart';

/// Holds the active authenticated session and household
/// overview for the app.
class AppController extends ChangeNotifier {
  AppController({
    required this.api,
    required this.storage,
    this.adminApi,
    PushBridge? pushBridge,
  }) : pushBridge = pushBridge ?? createPushBridge();

  final KinbrainApi api;

  /// Household administration; null in demo mode (no admin area).
  final HouseholdAdminApi? adminApi;
  final SessionStorage storage;
  final PushBridge pushBridge;

  KinbrainSession? _session;
  HouseholdOverview? _overview;
  Future<AssignableMembers>? _members;

  bool _initialized = false;
  KinbrainThemePreset _themePreset = KinbrainThemePreset.ice;
  Uint8List? _customIconBytes;
  String? _loadedIconVersion;

  KinbrainThemePreset get themePreset => _themePreset;
  Uint8List? get customIconBytes => _customIconBytes;
  bool get hasCustomIcon => _customIconBytes != null && _customIconBytes!.isNotEmpty;

  /// Members with a Kinbrain account (who can be given to-dos and events),
  /// fetched once per session. A failed fetch is retried next time.
  Future<AssignableMembers> assignableMembers({bool refresh = false}) {
    final active = _session;
    if (active == null) {
      return Future.value(const AssignableMembers(members: []));
    }
    if (refresh || _members == null) {
      final pending = api.listAssignableMembers(active.token);
      _members = pending;
      pending.catchError((Object _) {
        if (identical(_members, pending)) _members = null;
        return const AssignableMembers(members: []);
      });
    }
    return _members!;
  }

  KinbrainSession? get session => _session;
  HouseholdOverview? get overview => _overview;
  bool get isInitialized => _initialized;
  bool get isSignedIn => _session != null;
  bool get isAdmin => (_overview?.role ?? _session?.role) == 'admin';

  Future<void> init() async {
    if (_initialized) return;
    final raw = await storage.read();
    _session = KinbrainSession.fromJsonString(raw);
    _initialized = true;
    notifyListeners();
    if (_session != null) {
      await refreshOverview();
    }
  }

  Future<void> requestLoginCode(String email) async {
    await api.requestCode(email);
  }

  Future<void> verifyLoginCode(String email, String code) async {
    final session = await api.verifyCode(email, code);
    _session = session;
    await storage.write(jsonEncode(session.toJson()));
    notifyListeners();
    await refreshOverview();
  }

  Future<void> refreshOverview() async {
    final active = _session;
    if (active == null) return;
    try {
      _overview = await api.getOverview(active.token);
      final nextTheme = KinbrainThemePreset.fromId(_overview?.theme);
      _themePreset = nextTheme;
      KinbrainColors.preset = nextTheme;
      final iconVer = _overview?.customIconUpdatedAt;
      if (iconVer == null) {
        _customIconBytes = null;
        _loadedIconVersion = null;
        KinbrainBranding.customIconBytes = null;
      } else if (iconVer != _loadedIconVersion) {
        try {
          final bytes = await api.getCustomIcon(active.token);
          _customIconBytes = bytes;
          _loadedIconVersion = iconVer;
          KinbrainBranding.customIconBytes = bytes;
        } catch (_) {}
      }
      notifyListeners();
    } on ApiException catch (error) {
      if (error.statusCode == 401 || error.statusCode == 403) {
        await clearLocalSession();
      }
    } catch (_) {}
  }

  Future<void> setTheme(KinbrainThemePreset preset) async {
    final active = _session;
    if (active == null) return;
    final previous = _themePreset;
    _themePreset = preset;
    KinbrainColors.preset = preset;
    notifyListeners();
    try {
      await api.setTheme(active.token, preset.id);
    } catch (_) {
      _themePreset = previous;
      KinbrainColors.preset = previous;
      notifyListeners();
      rethrow;
    }
  }

  Future<void> uploadCustomIcon(Uint8List bytes) async {
    final active = _session;
    if (active == null) return;
    final updatedAt = await api.uploadCustomIcon(active.token, bytes);
    _customIconBytes = bytes;
    _loadedIconVersion = updatedAt;
    KinbrainBranding.customIconBytes = bytes;
    notifyListeners();
  }

  Future<void> resetCustomIcon() async {
    final active = _session;
    if (active == null) return;
    await api.resetCustomIcon(active.token);
    _customIconBytes = null;
    _loadedIconVersion = null;
    KinbrainBranding.customIconBytes = null;
    notifyListeners();
  }

  Future<void> updateApprovalMode(String mode) async {
    final active = _session;
    if (active == null) return;
    await api.updateApprovalMode(active.token, mode);
    await refreshOverview();
  }

  Future<void> signOut() async {
    final active = _session;
    String? pushEndpoint;
    try {
      final unsub = await pushBridge.unsubscribe();
      pushEndpoint = unsub.endpoint;
    } catch (_) {}
    await clearLocalSession();
    if (active != null) {
      try {
        await api.logout(active.token, pushEndpoint: pushEndpoint);
      } catch (_) {}
    }
  }

  Future<void> clearLocalSession() async {
    _session = null;
    _overview = null;
    _members = null;
    _themePreset = KinbrainThemePreset.ice;
    KinbrainColors.preset = KinbrainThemePreset.ice;
    _customIconBytes = null;
    _loadedIconVersion = null;
    KinbrainBranding.customIconBytes = null;
    await storage.write(null);
    notifyListeners();
  }
}
