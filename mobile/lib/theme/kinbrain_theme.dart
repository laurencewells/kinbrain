import 'dart:typed_data';

import 'package:flutter/material.dart';

/// Supported household colour theme presets. `ice` is the original default.
enum KinbrainThemePreset {
  ice('ice', 'Ice Blue', Color(0xFF1D6CA3), [Color(0xFF4AA8E0), Color(0xFF1D6FA8)]),
  sage('sage', 'Sage', Color(0xFF2B6E52), [Color(0xFF4BA37D), Color(0xFF2B6E52)]),
  terracotta(
    'terracotta',
    'Terracotta',
    Color(0xFFAD4D2E),
    [Color(0xFFD47555), Color(0xFFAD4D2E)],
  ),
  slate('slate', 'Slate', Color(0xFF3D5499), [Color(0xFF647EC7), Color(0xFF3D5499)]),
  plum('plum', 'Plum', Color(0xFF7B3E7A), [Color(0xFFA862A7), Color(0xFF7B3E7A)]);

  const KinbrainThemePreset(
    this.id,
    this.label,
    this.swatch,
    this.logoGradient,
  );

  final String id;
  final String label;
  final Color swatch;
  final List<Color> logoGradient;

  static KinbrainThemePreset fromId(String? raw) {
    final norm = (raw ?? '').trim().toLowerCase();
    for (final preset in values) {
      if (preset.id == norm) return preset;
    }
    return KinbrainThemePreset.ice;
  }
}

/// Shared active branding state (custom uploaded icon bytes) read by [KinbrainLogo].
class KinbrainBranding {
  static Uint8List? customIconBytes;
}

/// One set of Kinbrain colours (light or dark) for a given [KinbrainThemePreset].
class KinbrainPalette {
  const KinbrainPalette({
    required this.canvas,
    required this.surface,
    required this.surfaceAlt,
    required this.border,
    required this.primary,
    required this.primarySoft,
    required this.accent,
    required this.ink,
    required this.inkMuted,
    required this.warning,
    required this.warningSoft,
    required this.fieldBorder,
    required this.destructive,
    required this.info,
    required this.infoSoft,
  });

  final Color canvas;
  final Color surface;
  final Color surfaceAlt;
  final Color border;
  /// Buttons, your chat bubbles, selected states.
  final Color primary;
  final Color primarySoft;
  /// Links and highlighted text (readable on [surface]).
  final Color accent;
  final Color ink;
  final Color inkMuted;
  final Color warning;
  final Color warningSoft;
  /// Edges of text fields and other controls (at least 3:1 on [surface]).
  final Color fieldBorder;
  /// Delete, forget, revoke: buttons that can't be taken back.
  final Color destructive;
  final Color info;
  final Color infoSoft;

  static const light = KinbrainPalette(
    canvas: Color(0xFFF5FAFE),
    surface: Color(0xFFFFFFFF),
    surfaceAlt: Color(0xFFEAF5FC),
    border: Color(0xFFDCEAF4),
    primary: Color(0xFF1D6CA3),
    primarySoft: Color(0xFFE3F2FB),
    accent: Color(0xFF1D6CA3),
    ink: Color(0xFF12324A),
    inkMuted: Color(0xFF4F6F85),
    warning: Color(0xFFA8492C),
    warningSoft: Color(0xFFFBECE7),
    fieldBorder: Color(0xFF7A9AB2),
    destructive: Color(0xFFB3261E),
    info: Color(0xFF2B6CB0),
    infoSoft: Color(0xFFEBF3FA),
  );

  static const dark = KinbrainPalette(
    canvas: Color(0xFF0F1B26),
    surface: Color(0xFF132331),
    surfaceAlt: Color(0xFF172A3A),
    border: Color(0xFF22394D),
    primary: Color(0xFF2676AD),
    primarySoft: Color(0xFF13324A),
    accent: Color(0xFF8FD0F7),
    ink: Color(0xFFE6F3FB),
    inkMuted: Color(0xFF8AA4B6),
    warning: Color(0xFFE08A6E),
    warningSoft: Color(0xFF3A2620),
    fieldBorder: Color(0xFF5A7892),
    destructive: Color(0xFFF2B8B5),
    info: Color(0xFF8FD0F7),
    infoSoft: Color(0xFF16304A),
  );

  static const _sageLight = KinbrainPalette(
    canvas: Color(0xFFF4FAF7),
    surface: Color(0xFFFFFFFF),
    surfaceAlt: Color(0xFFE8F4EE),
    border: Color(0xFFD6E8DF),
    primary: Color(0xFF2B6E52),
    primarySoft: Color(0xFFE0F2EA),
    accent: Color(0xFF2B6E52),
    ink: Color(0xFF143326),
    inkMuted: Color(0xFF4D6F60),
    warning: Color(0xFFA8492C),
    warningSoft: Color(0xFFFBECE7),
    fieldBorder: Color(0xFF759989),
    destructive: Color(0xFFB3261E),
    info: Color(0xFF2B6E52),
    infoSoft: Color(0xFFE6F4ED),
  );

  static const _sageDark = KinbrainPalette(
    canvas: Color(0xFF0F1C16),
    surface: Color(0xFF14251D),
    surfaceAlt: Color(0xFF192E24),
    border: Color(0xFF254033),
    primary: Color(0xFF368464),
    primarySoft: Color(0xFF163729),
    accent: Color(0xFF89D9B7),
    ink: Color(0xFFE6F5EE),
    inkMuted: Color(0xFF8BA89B),
    warning: Color(0xFFE08A6E),
    warningSoft: Color(0xFF3A2620),
    fieldBorder: Color(0xFF567B6B),
    destructive: Color(0xFFF2B8B5),
    info: Color(0xFF89D9B7),
    infoSoft: Color(0xFF173629),
  );

  static const _terracottaLight = KinbrainPalette(
    canvas: Color(0xFFFCF8F5),
    surface: Color(0xFFFFFFFF),
    surfaceAlt: Color(0xFFF7EDE6),
    border: Color(0xFFEBDAD0),
    primary: Color(0xFFAD4D2E),
    primarySoft: Color(0xFFFAEAE3),
    accent: Color(0xFFAD4D2E),
    ink: Color(0xFF3A1F16),
    inkMuted: Color(0xFF78594E),
    warning: Color(0xFFB34122),
    warningSoft: Color(0xFFFBECE7),
    fieldBorder: Color(0xFFA68477),
    destructive: Color(0xFFB3261E),
    info: Color(0xFF2B6CB0),
    infoSoft: Color(0xFFEBF3FA),
  );

  static const _terracottaDark = KinbrainPalette(
    canvas: Color(0xFF1C1411),
    surface: Color(0xFF261B17),
    surfaceAlt: Color(0xFF30221D),
    border: Color(0xFF423029),
    primary: Color(0xFFC45E3D),
    primarySoft: Color(0xFF3B2017),
    accent: Color(0xFFF2A88E),
    ink: Color(0xFFFAF0EC),
    inkMuted: Color(0xFFB3968B),
    warning: Color(0xFFF09A7E),
    warningSoft: Color(0xFF3D241C),
    fieldBorder: Color(0xFF85685E),
    destructive: Color(0xFFF2B8B5),
    info: Color(0xFF8FD0F7),
    infoSoft: Color(0xFF1C2C3B),
  );

  static const _slateLight = KinbrainPalette(
    canvas: Color(0xFFF6F7FB),
    surface: Color(0xFFFFFFFF),
    surfaceAlt: Color(0xFFEBEEF7),
    border: Color(0xFFDBDFF0),
    primary: Color(0xFF3D5499),
    primarySoft: Color(0xFFE5E9F8),
    accent: Color(0xFF3D5499),
    ink: Color(0xFF1B2440),
    inkMuted: Color(0xFF576282),
    warning: Color(0xFFA8492C),
    warningSoft: Color(0xFFFBECE7),
    fieldBorder: Color(0xFF808CAD),
    destructive: Color(0xFFB3261E),
    info: Color(0xFF3D5499),
    infoSoft: Color(0xFFE9ECF8),
  );

  static const _slateDark = KinbrainPalette(
    canvas: Color(0xFF111420),
    surface: Color(0xFF171C2B),
    surfaceAlt: Color(0xFF1E2438),
    border: Color(0xFF2B334D),
    primary: Color(0xFF4D68B5),
    primarySoft: Color(0xFF1D2847),
    accent: Color(0xFFA3B8F5),
    ink: Color(0xFFECEFFA),
    inkMuted: Color(0xFF949EB8),
    warning: Color(0xFFE08A6E),
    warningSoft: Color(0xFF3A2620),
    fieldBorder: Color(0xFF616D8F),
    destructive: Color(0xFFF2B8B5),
    info: Color(0xFFA3B8F5),
    infoSoft: Color(0xFF1D2847),
  );

  static const _plumLight = KinbrainPalette(
    canvas: Color(0xFFFAF6FA),
    surface: Color(0xFFFFFFFF),
    surfaceAlt: Color(0xFFF3E9F3),
    border: Color(0xFFE6D5E6),
    primary: Color(0xFF7B3E7A),
    primarySoft: Color(0xFFF2E3F2),
    accent: Color(0xFF7B3E7A),
    ink: Color(0xFF331933),
    inkMuted: Color(0xFF6E526E),
    warning: Color(0xFFA8492C),
    warningSoft: Color(0xFFFBECE7),
    fieldBorder: Color(0xFF9C7C9C),
    destructive: Color(0xFFB3261E),
    info: Color(0xFF7B3E7A),
    infoSoft: Color(0xFFF3E8F3),
  );

  static const _plumDark = KinbrainPalette(
    canvas: Color(0xFF1B121B),
    surface: Color(0xFF241824),
    surfaceAlt: Color(0xFF2E1F2E),
    border: Color(0xFF402C40),
    primary: Color(0xFF965295),
    primarySoft: Color(0xFF381F38),
    accent: Color(0xFFE0A6DF),
    ink: Color(0xFFF7ECF7),
    inkMuted: Color(0xFFAD93AD),
    warning: Color(0xFFE08A6E),
    warningSoft: Color(0xFF3A2620),
    fieldBorder: Color(0xFF7D627D),
    destructive: Color(0xFFF2B8B5),
    info: Color(0xFFE0A6DF),
    infoSoft: Color(0xFF361E36),
  );

  static KinbrainPalette forPreset(KinbrainThemePreset preset, Brightness brightness) {
    final isDark = brightness == Brightness.dark;
    return switch (preset) {
      KinbrainThemePreset.ice => isDark ? dark : light,
      KinbrainThemePreset.sage => isDark ? _sageDark : _sageLight,
      KinbrainThemePreset.terracotta => isDark ? _terracottaDark : _terracottaLight,
      KinbrainThemePreset.slate => isDark ? _slateDark : _slateLight,
      KinbrainThemePreset.plum => isDark ? _plumDark : _plumLight,
    };
  }
}

/// The colours in use right now. The app root sets [brightness] and [preset]
/// and rebuilds the screens when either changes.
class KinbrainColors {
  static Brightness brightness = Brightness.light;
  static KinbrainThemePreset preset = KinbrainThemePreset.ice;
  static KinbrainPalette get _p => KinbrainPalette.forPreset(preset, brightness);

  static List<Color> get logoGradient => preset.logoGradient;

  static Color get canvas => _p.canvas;
  static Color get surface => _p.surface;
  static Color get surfaceAlt => _p.surfaceAlt;
  static Color get border => _p.border;
  static Color get primary => _p.primary;
  static Color get primarySoft => _p.primarySoft;
  static Color get accent => _p.accent;
  static Color get ink => _p.ink;
  static Color get inkMuted => _p.inkMuted;
  static Color get warning => _p.warning;
  static Color get warningSoft => _p.warningSoft;
  static Color get fieldBorder => _p.fieldBorder;
  static Color get destructive => _p.destructive;
  static Color get info => _p.info;
  static Color get infoSoft => _p.infoSoft;
}

ThemeData buildKinbrainTheme([
  Brightness brightness = Brightness.light,
  KinbrainThemePreset preset = KinbrainThemePreset.ice,
]) {
  final p = KinbrainPalette.forPreset(preset, brightness);
  final scheme = ColorScheme.fromSeed(
    seedColor: p.primary,
    brightness: brightness,
    primary: p.primary,
    onPrimary: Colors.white,
    surface: p.surface,
    onSurface: p.ink,
    error: p.warning,
  );

  return ThemeData(
    useMaterial3: true,
    colorScheme: scheme,
    // Touch-size targets everywhere, including the web build (which would
    // otherwise get compact desktop density and 40 px buttons).
    materialTapTargetSize: MaterialTapTargetSize.padded,
    visualDensity: VisualDensity.standard,
    textSelectionTheme: TextSelectionThemeData(
      cursorColor: p.primary,
      selectionColor: p.primary.withValues(alpha: 0.25),
      selectionHandleColor: p.primary,
    ),
    scaffoldBackgroundColor: p.canvas,
    appBarTheme: AppBarTheme(
      backgroundColor: p.canvas,
      foregroundColor: p.ink,
      elevation: 0,
      scrolledUnderElevation: 0.5,
      surfaceTintColor: Colors.transparent,
      titleTextStyle: TextStyle(
        color: p.ink,
        fontSize: 19,
        fontWeight: FontWeight.w700,
        letterSpacing: -0.2,
      ),
    ),
    cardTheme: CardThemeData(
      color: p.surface,
      elevation: 0,
      margin: EdgeInsets.zero,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(14),
        side: BorderSide(color: p.border),
      ),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: p.surface,
      contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(12),
        borderSide: BorderSide(color: p.border),
      ),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(12),
        borderSide: BorderSide(color: p.fieldBorder),
      ),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(12),
        borderSide: BorderSide(color: p.primary, width: 1.5),
      ),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        backgroundColor: p.primary,
        foregroundColor: Colors.white,
        minimumSize: const Size(64, 48),
        padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 13),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
        textStyle: const TextStyle(fontWeight: FontWeight.w600, fontSize: 15),
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        foregroundColor: p.ink,
        side: BorderSide(color: p.fieldBorder),
        minimumSize: const Size(64, 48),
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      ),
    ),
    textButtonTheme: TextButtonThemeData(
      style: TextButton.styleFrom(
        foregroundColor: p.accent,
        minimumSize: const Size(48, 48),
      ),
    ),
    iconButtonTheme: IconButtonThemeData(
      style: IconButton.styleFrom(minimumSize: const Size(48, 48)),
    ),
    navigationBarTheme: NavigationBarThemeData(
      backgroundColor: p.surface,
      indicatorColor: p.primarySoft,
      surfaceTintColor: Colors.transparent,
      labelTextStyle: WidgetStateProperty.resolveWith((states) {
        final selected = states.contains(WidgetState.selected);
        return TextStyle(
          fontSize: 12,
          fontWeight: selected ? FontWeight.w600 : FontWeight.w500,
          color: selected ? p.accent : p.inkMuted,
        );
      }),
    ),
    dividerTheme: DividerThemeData(
      color: p.border,
      thickness: 1,
    ),
  );
}

/// Style for buttons that delete, forget, revoke or remove: the same shape as
/// a [FilledButton], in the destructive colour.
ButtonStyle kinbrainDestructiveStyle() {
  final dark = KinbrainColors.brightness == Brightness.dark;
  return FilledButton.styleFrom(
    backgroundColor: KinbrainColors.destructive,
    foregroundColor: dark ? const Color(0xFF601410) : Colors.white,
  );
}

/// Asks before something that can't be taken back. [action] names the
/// button ("Delete", "Forget", "Revoke"). Returns true when confirmed.
Future<bool> confirmDestructive(
  BuildContext context, {
  required String title,
  required String message,
  required String action,
  String cancel = 'Cancel',
}) async {
  final ok = await showDialog<bool>(
    context: context,
    builder: (ctx) => AlertDialog(
      title: Text(title),
      content: Text(message),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(ctx).pop(false),
          child: Text(cancel),
        ),
        FilledButton(
          style: kinbrainDestructiveStyle(),
          onPressed: () => Navigator.of(ctx).pop(true),
          child: Text(action),
        ),
      ],
    ),
  );
  return ok ?? false;
}
