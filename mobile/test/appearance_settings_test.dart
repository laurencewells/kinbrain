import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kinbrain_mobile/net/session_storage.dart';
import 'package:kinbrain_mobile/screens/settings/settings_screen.dart';
import 'package:kinbrain_mobile/state/app_controller.dart';
import 'package:kinbrain_mobile/theme/kinbrain_theme.dart';

import 'fake_kinbrain_api.dart';

// Valid 1x1 transparent PNG
final Uint8List _tinyPng = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
);

Future<AppController> _signedInController(FakeKinbrainApi api) async {
  final controller = AppController(
    api: api,
    storage: MemorySessionStorage(),
  );
  await controller.verifyLoginCode('admin@example.com', '123456');
  return controller;
}

void main() {
  tearDown(() {
    KinbrainColors.preset = KinbrainThemePreset.ice;
    KinbrainBranding.customIconBytes = null;
  });

  testWidgets('admin can switch theme presets and upload/reset a custom icon', (
    tester,
  ) async {
    final api = FakeKinbrainApi()..role = 'admin';
    final controller = await _signedInController(api);

    await tester.pumpWidget(
      MaterialApp(
        theme: buildKinbrainTheme(),
        home: SettingsScreen(
          controller: controller,
          pickIconBytes: () async => _tinyPng,
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('settings_appearance_card')), findsOneWidget);
    for (final preset in KinbrainThemePreset.values) {
      expect(find.byKey(Key('theme_chip_${preset.id}')), findsOneWidget);
    }

    // Switch theme to Sage
    await tester.scrollUntilVisible(
      find.byKey(const Key('theme_chip_sage')),
      200,
    );
    await tester.tap(find.byKey(const Key('theme_chip_sage')));
    await tester.pumpAndSettle();

    expect(controller.themePreset, KinbrainThemePreset.sage);
    expect(KinbrainColors.preset, KinbrainThemePreset.sage);
    expect(api.themeUpdates, ['sage']);

    // Upload custom icon
    await tester.scrollUntilVisible(
      find.byKey(const Key('appearance_upload_icon')),
      200,
    );
    await tester.tap(find.byKey(const Key('appearance_upload_icon')));
    await tester.pumpAndSettle();

    expect(api.iconUploads, 1);
    expect(controller.hasCustomIcon, isTrue);
    expect(KinbrainBranding.customIconBytes, _tinyPng);
    expect(find.byKey(const Key('appearance_reset_icon')), findsOneWidget);

    // Reset custom icon
    await tester.tap(find.byKey(const Key('appearance_reset_icon')));
    await tester.pumpAndSettle();

    expect(api.iconResets, 1);
    expect(controller.hasCustomIcon, isFalse);
    expect(KinbrainBranding.customIconBytes, isNull);
  });

  testWidgets('non-admin member does not see admin Appearance controls', (
    tester,
  ) async {
    final api = FakeKinbrainApi()..role = 'member';
    final controller = await _signedInController(api);

    await tester.pumpWidget(
      MaterialApp(
        theme: buildKinbrainTheme(),
        home: SettingsScreen(controller: controller),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('settings_appearance_card')), findsNothing);
  });

  test('signOut resets theme preset and custom icon branding', () async {
    final api = FakeKinbrainApi()
      ..role = 'admin'
      ..theme = 'plum'
      ..customIconBytes = _tinyPng
      ..customIconUpdatedAt = '2026-12-15T21:00:00Z';
    final controller = await _signedInController(api);

    expect(controller.themePreset, KinbrainThemePreset.plum);
    expect(KinbrainColors.preset, KinbrainThemePreset.plum);
    expect(controller.hasCustomIcon, isTrue);

    await controller.signOut();

    expect(controller.themePreset, KinbrainThemePreset.ice);
    expect(KinbrainColors.preset, KinbrainThemePreset.ice);
    expect(controller.hasCustomIcon, isFalse);
    expect(KinbrainBranding.customIconBytes, isNull);
  });
}
