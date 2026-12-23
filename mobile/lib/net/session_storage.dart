import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'tidy_models.dart';

/// Persistence port for the serialized Kinbrain auth session JSON.
///
/// This is the only file in the app that imports `flutter_secure_storage`.
abstract class SessionStorage {
  Future<String?> read();
  Future<void> write(String? value);
  Future<TidyDismissal?> readTidyDismissal();
  Future<void> writeTidyDismissal(TidyDismissal value);
}

/// Pure in-memory implementation for unit and widget tests.
class MemorySessionStorage implements SessionStorage {
  MemorySessionStorage([this._value]);

  String? _value;

  @override
  Future<String?> read() async => _value;

  @override
  Future<void> write(String? value) async {
    _value = value;
  }

  TidyDismissal? _tidy;

  @override
  Future<TidyDismissal?> readTidyDismissal() async => _tidy;

  @override
  Future<void> writeTidyDismissal(TidyDismissal value) async {
    _tidy = value;
  }

}

/// Hardware-backed Keystore (Android) and device-only Keychain (iOS) storage.
class SecureSessionStorage implements SessionStorage {
  SecureSessionStorage({FlutterSecureStorage? storage})
    : _storage =
          storage ??
          const FlutterSecureStorage(
            aOptions: AndroidOptions(resetOnError: true),
            webOptions: WebOptions(
              dbName: 'kinbrain',
              publicKey: 'kinbrain_session',
            ),
            iOptions: IOSOptions(
              accessibility: KeychainAccessibility.unlocked_this_device,
              synchronizable: false,
            ),
          );

  static const _key = 'kinbrain_auth_session';

  final FlutterSecureStorage _storage;

  @override
  Future<String?> read() async {
    try {
      return await _storage.read(key: _key);
    } catch (error) {
      debugPrint(
        'Could not read secure session; clearing corrupt entry: $error',
      );
      try {
        await _storage.delete(key: _key);
      } catch (_) {}
      return null;
    }
  }

  @override
  Future<void> write(String? value) async {
    if (value == null) {
      await _storage.delete(key: _key);
    } else {
      await _storage.write(key: _key, value: value);
    }
  }

  static const _tidyKey = 'kinbrain_tidy_dismissal';

  @override
  Future<TidyDismissal?> readTidyDismissal() async {
    try {
      final raw = await _storage.read(key: _tidyKey);
      if (raw == null) return null;
      return TidyDismissal.fromJson(jsonDecode(raw));
    } catch (_) {
      return null;
    }
  }

  @override
  Future<void> writeTidyDismissal(TidyDismissal value) async {
    try {
      await _storage.write(key: _tidyKey, value: jsonEncode(value.toJson()));
    } catch (error) {
      debugPrint('Could not save tidy dismissal: $error');
    }
  }

}
