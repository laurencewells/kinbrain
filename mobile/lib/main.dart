import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import 'net/admin_api.dart';
import 'net/api_client.dart';
import 'net/demo_api.dart';
import 'net/session_storage.dart';
import 'net/transport.dart';
import 'screens/auth/login_screen.dart';
import 'screens/home_shell.dart';
import 'state/app_controller.dart';
import 'theme/kinbrain_theme.dart';

/// Demo mode: a made-up household on the phone, no server needed.
const bool kKinbrainDemo = bool.fromEnvironment('KINBRAIN_DEMO');

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  if (kKinbrainDemo) {
    final controller = AppController(
      api: DemoKinbrainApi(),
      storage: MemorySessionStorage(),
    );
    await controller.init();
    await controller.verifyLoginCode('sarah@example.com', '000000');
    runApp(KinbrainApp(controller: controller));
    return;
  }
  final transport = ApiTransport(
    baseUrl: resolveApiBaseUrl(
      isWeb: kIsWeb,
      webOrigin: kIsWeb ? Uri.base.origin : '',
    ),
  );
  final controller = AppController(
    api: HttpKinbrainApi(transport: transport),
    adminApi: HttpHouseholdAdminApi(transport),
    storage: SecureSessionStorage(),
  );
  await controller.init();
  runApp(KinbrainApp(controller: controller));
}

class KinbrainApp extends StatefulWidget {
  const KinbrainApp({super.key, required this.controller});

  final AppController controller;

  @override
  State<KinbrainApp> createState() => _KinbrainAppState();
}

class _KinbrainAppState extends State<KinbrainApp> {
  final _navigatorKey = GlobalKey<NavigatorState>();
  late bool _wasSignedIn;

  AppController get controller => widget.controller;

  @override
  void initState() {
    super.initState();
    _wasSignedIn = controller.isSignedIn;
    controller.addListener(_onController);
  }

  @override
  void didUpdateWidget(KinbrainApp old) {
    super.didUpdateWidget(old);
    if (old.controller != controller) {
      old.controller.removeListener(_onController);
      controller.addListener(_onController);
      _wasSignedIn = controller.isSignedIn;
    }
  }

  @override
  void dispose() {
    controller.removeListener(_onController);
    super.dispose();
  }

  /// Signing out (wipe, expiry, revoked access) must not leave pushed
  /// Settings or admin screens above the login screen.
  void _onController() {
    final signedIn = controller.isSignedIn;
    if (_wasSignedIn && !signedIn) {
      _navigatorKey.currentState?.popUntil((r) => r.isFirst);
    }
    _wasSignedIn = signedIn;
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: controller,
      builder: (context, _) {
        final preset = controller.themePreset;
        KinbrainColors.preset = preset;
        return MaterialApp(
          navigatorKey: _navigatorKey,
          title: kAppName,
          debugShowCheckedModeBanner: false,
          theme: buildKinbrainTheme(Brightness.light, preset),
          darkTheme: buildKinbrainTheme(Brightness.dark, preset),
          themeMode: ThemeMode.system,
          // Screens read KinbrainColors directly, so set the palette here and
          // rebuild everything when brightness or theme preset changes.
          builder: (context, child) {
            final brightness = Theme.of(context).brightness;
            KinbrainColors.brightness = brightness;
            KinbrainColors.preset = preset;
            return KeyedSubtree(
              key: ValueKey((brightness, preset)),
              child: child!,
            );
          },
          home: !controller.isInitialized
              ? const Scaffold(
                  body: Center(child: CircularProgressIndicator()),
                )
              : controller.isSignedIn
              ? HomeShell(controller: controller)
              : LoginScreen(controller: controller),
        );
      },
    );
  }
}
