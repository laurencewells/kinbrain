import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kinbrain_mobile/main.dart';
import 'package:kinbrain_mobile/net/admin_models.dart';
import 'package:kinbrain_mobile/net/session_storage.dart';
import 'package:kinbrain_mobile/screens/household/admin_load.dart';
import 'package:kinbrain_mobile/state/app_controller.dart';

import 'fake_admin_api.dart';
import 'fake_kinbrain_api.dart';

Future<void> _open(
  WidgetTester tester,
  FakeHouseholdAdminApi admin,
  String entryKey,
) async {
  final controller = AppController(
    api: FakeKinbrainApi(),
    storage: MemorySessionStorage(),
    adminApi: admin,
  );
  await controller.init();
  await controller.verifyLoginCode('robin@example.com', '123456');
  await tester.pumpWidget(KinbrainApp(controller: controller));
  await tester.pumpAndSettle();
  await tester.tap(find.byKey(const Key('home_settings_button')));
  await tester.pumpAndSettle();
  await tester.tap(find.byKey(const Key('settings_household')));
  await tester.pumpAndSettle();
  await tester.scrollUntilVisible(
    find.byKey(Key(entryKey)),
    200,
    scrollable: find.byType(Scrollable).last,
  );
  await tester.tap(find.byKey(Key(entryKey)));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('AdminLoad keeps previous data while reloading', (tester) async {
    final first = Future.value('one');
    final second = Completer<String>();
    Widget app(Future<String> f) => MaterialApp(
      home: AdminLoad<String>(
        future: f,
        builder: (d) => Text('data:$d'),
        onRetry: () {},
      ),
    );
    await tester.pumpWidget(app(first));
    await tester.pumpAndSettle();
    expect(find.text('data:one'), findsOneWidget);
    await tester.pumpWidget(app(second.future));
    await tester.pump();
    expect(find.text('data:one'), findsOneWidget);
    expect(find.byType(CircularProgressIndicator), findsNothing);
    second.complete('two');
    await tester.pumpAndSettle();
    expect(find.text('data:two'), findsOneWidget);
  });

  testWidgets('minted MCP token is shown once, then only the prefix', (
    tester,
  ) async {
    final admin = FakeHouseholdAdminApi()
      ..mintedToken = 'kinbrain_mcp_abc123secret'
      ..mcpTokens = const McpTokenList(
        endpointUrl: 'https://f.test/mcp',
        tokens: [
          McpToken(
            tokenHash: 'h0',
            tokenPrefix: 'kinbrain_mcp_old1',
            label: 'Laptop',
            scope: 'read',
            createdAt: '2037-12-01',
            revoked: false,
          ),
        ],
      );
    await _open(tester, admin, 'household_mcp');
    expect(find.text('https://f.test/mcp'), findsOneWidget);
    expect(find.textContaining('kinbrain_mcp_old1'), findsOneWidget);

    await tester.tap(find.byKey(const Key('mcp_new_button')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('mcp_label_field')), 'Claude');
    await tester.tap(find.byKey(const Key('mcp_create_button')));
    await tester.pumpAndSettle();

    expect(admin.calls, contains('mcp-mint:Claude:read'));
    expect(find.byKey(const Key('mcp_new_token_dialog')), findsOneWidget);
    expect(find.text('kinbrain_mcp_abc123secret'), findsOneWidget);
    expect(find.text("You won't see this again."), findsOneWidget);

    await tester.tap(find.byKey(const Key('mcp_token_done')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('mcp_new_token_dialog')), findsNothing);
    expect(find.text('kinbrain_mcp_abc123secret'), findsNothing);
    expect(admin.calls.where((c) => c == 'mcp-list').length, 2);
  });

  testWidgets('revoking an MCP token asks first', (tester) async {
    final admin = FakeHouseholdAdminApi()
      ..mcpTokens = const McpTokenList(
        endpointUrl: 'https://f.test/mcp',
        tokens: [
          McpToken(
            tokenHash: 'h0',
            tokenPrefix: 'kinbrain_mcp_old1',
            label: 'Laptop',
            scope: 'read',
            createdAt: '2037-12-01',
            revoked: false,
          ),
        ],
      );
    await _open(tester, admin, 'household_mcp');
    await tester.tap(find.byKey(const Key('mcp_revoke_h0')));
    await tester.pumpAndSettle();
    expect(admin.calls, isNot(contains('mcp-revoke:h0')));
    await tester.tap(find.byKey(const Key('confirm_yes')));
    await tester.pumpAndSettle();
    expect(admin.calls, contains('mcp-revoke:h0'));
  });

  testWidgets('AI screen shows only the key hint, never a key', (tester) async {
    final admin = FakeHouseholdAdminApi()
      ..aiConfig = const AiConfig(
        provider: 'anthropic',
        model: 'claude',
        hasCustomKey: true,
        keyHint: '…9f2a',
      );
    await _open(tester, admin, 'household_ai');
    expect(find.textContaining('…9f2a'), findsOneWidget);
    final field = tester.widget<TextField>(
      find.byKey(const Key('ai_key_field')),
    );
    expect(field.controller!.text, isEmpty);
    expect(field.obscureText, isTrue);
  });

  testWidgets('saving an AI key sends provider and clears the field', (
    tester,
  ) async {
    final admin = FakeHouseholdAdminApi();
    await _open(tester, admin, 'household_ai');
    await tester.enterText(
      find.byKey(const Key('ai_key_field')),
      'sk-secret-1234',
    );
    await tester.tap(find.byKey(const Key('ai_save_button')));
    await tester.pumpAndSettle();
    expect(admin.calls, contains('ai-key-save:google'));
    expect(find.text('sk-secret-1234'), findsNothing);
    expect(find.textContaining('1234'), findsOneWidget); // hint only
  });

  testWidgets('removing the AI key confirms first', (tester) async {
    final admin = FakeHouseholdAdminApi()
      ..aiConfig = const AiConfig(
        provider: 'openai',
        model: 'gpt',
        hasCustomKey: true,
        keyHint: '…1111',
      );
    await _open(tester, admin, 'household_ai');
    await tester.tap(find.byKey(const Key('ai_remove_button')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('confirm_yes')));
    await tester.pumpAndSettle();
    expect(admin.calls, contains('ai-key-remove'));
    // The form follows the server's post-removal config, not stale values.
    expect(
      tester
          .widget<DropdownButtonFormField<String>>(
            find.byKey(const Key('ai_provider_dropdown')),
          )
          .initialValue,
      'google',
    );
  });

  testWidgets('email screen adds and removes allowed senders', (tester) async {
    final admin = FakeHouseholdAdminApi()
      ..email = const EmailSettings(
        inboxAddresses: ['home@in.f.test'],
        allowlist: [AllowedSender(pattern: 'a@b.example')],
      );
    await _open(tester, admin, 'household_email');
    expect(find.text('home@in.f.test'), findsOneWidget);
    expect(find.text('a@b.example'), findsOneWidget);

    await tester.enterText(
      find.byKey(const Key('email_sender_field')),
      '@school.example',
    );
    await tester.tap(find.byKey(const Key('email_add_button')));
    await tester.pumpAndSettle();
    expect(admin.calls, contains('allow:@school.example'));
    expect(find.text('@school.example'), findsOneWidget);

    await tester.tap(find.byKey(const Key('email_remove_a@b.example')));
    await tester.pumpAndSettle();
    expect(admin.calls, contains('disallow:a@b.example'));
    expect(find.text('a@b.example'), findsNothing);
  });

  group('AI extra headers', () {
    Finder field(String key) => find.byKey(Key(key));

    Future<void> tapSave(WidgetTester tester) async {
      // A snackbar from an earlier save can cover the button.
      tester
          .state<ScaffoldMessengerState>(find.byType(ScaffoldMessenger))
          .clearSnackBars();
      await tester.pumpAndSettle();
      await tester.scrollUntilVisible(
        field('ai_save_button'),
        200,
        scrollable: find
            .ancestor(
              of: field('ai_model_field'),
              matching: find.byType(Scrollable),
            )
            .first,
      );
      await tester.tap(field('ai_save_button'));
      await tester.pumpAndSettle();
    }

    Future<void> chooseOpenAi(WidgetTester tester) async {
      await tester.tap(field('ai_provider_dropdown'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('openai').last);
      await tester.pumpAndSettle();
    }

    testWidgets('OpenAI shows a base URL; headers appear once one is typed', (
      tester,
    ) async {
      final admin = FakeHouseholdAdminApi();
      await _open(tester, admin, 'household_ai');
      expect(field('ai_base_url_field'), findsNothing);
      await chooseOpenAi(tester);
      expect(field('ai_base_url_field'), findsOneWidget);
      expect(field('ai_header_name_field'), findsNothing);
      await tester.enterText(field('ai_base_url_field'), 'https://x/v1');
      await tester.pumpAndSettle();
      expect(field('ai_header_name_field'), findsOneWidget);
    });

    testWidgets('adds a header and saves it without retyping the key', (
      tester,
    ) async {
      final admin = FakeHouseholdAdminApi()
        ..aiConfig = const AiConfig(
          provider: 'openai',
          model: 'custom-ai-qwen35-122b-a10b',
          hasCustomKey: true,
          keyHint: '…1824',
          baseUrl: 'https://dbc.example.com/ai-gateway/mlflow/v1',
        );
      await _open(tester, admin, 'household_ai');
      await tester.enterText(
        field('ai_header_name_field'),
        'X-Databricks-Org-Id',
      );
      await tester.enterText(field('ai_header_value_field'), '1234');
      await tester.tap(field('ai_header_add_button'));
      await tester.pumpAndSettle();
      expect(
        find.text(
          'Saving replaces all extra headers — re-add any you still need.',
        ),
        findsOneWidget,
      );
      await tapSave(tester);
      expect(admin.lastAiSave!.apiKey, isNull);
      expect(admin.lastAiSave!.headers, {'X-Databricks-Org-Id': '1234'});
      expect(admin.aiConfig.keyHint, '…1824');
      expect(find.text('X-Databricks-Org-Id'), findsOneWidget);
      expect(find.textContaining('1234'), findsNothing);
    });

    testWidgets('a model-only edit sends no headers; removing all sends {}', (
      tester,
    ) async {
      final admin = FakeHouseholdAdminApi()
        ..aiConfig = const AiConfig(
          provider: 'openai',
          model: 'm1',
          hasCustomKey: true,
          keyHint: '…1824',
          baseUrl: 'https://x/v1',
          headerNames: ['X-A'],
        );
      await _open(tester, admin, 'household_ai');
      expect(find.text('X-A'), findsOneWidget);
      await tester.enterText(field('ai_model_field'), 'm2');
      await tapSave(tester);
      expect(admin.lastAiSave!.model, 'm2');
      expect(admin.lastAiSave!.headers, isNull);
      expect(find.text('X-A'), findsOneWidget);

      await tester.tap(field('ai_header_remove_X-A'));
      await tester.pumpAndSettle();
      await tapSave(tester);
      expect(admin.lastAiSave!.headers, <String, String>{});
      expect(find.text('X-A'), findsNothing);
    });

    testWidgets('a value with a smart quote is refused', (tester) async {
      final admin = FakeHouseholdAdminApi()
        ..aiConfig = const AiConfig(
          provider: 'openrouter',
          model: 'm',
          hasCustomKey: true,
          keyHint: '…1824',
        );
      await _open(tester, admin, 'household_ai');
      await tester.enterText(field('ai_header_name_field'), 'X-A');
      await tester.enterText(field('ai_header_value_field'), '“1234”');
      await tester.tap(field('ai_header_add_button'));
      await tester.pumpAndSettle();
      expect(field('ai_header_remove_X-A'), findsNothing);
    });

    testWidgets('switching provider stops listing the saved headers', (
      tester,
    ) async {
      final admin = FakeHouseholdAdminApi()
        ..aiConfig = const AiConfig(
          provider: 'openrouter',
          model: 'm',
          hasCustomKey: true,
          keyHint: '…1824',
          headerNames: ['X-A'],
        );
      await _open(tester, admin, 'household_ai');
      expect(find.text('X-A'), findsOneWidget);
      await tester.tap(field('ai_provider_dropdown'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('ollama').last);
      await tester.pumpAndSettle();
      expect(field('ai_header_name_field'), findsOneWidget);
      expect(find.text('X-A'), findsNothing);
    });

    testWidgets('without a saved key, an empty key is refused', (tester) async {
      final admin = FakeHouseholdAdminApi();
      await _open(tester, admin, 'household_ai');
      await tester.tap(field('ai_save_button'));
      await tester.pumpAndSettle();
      expect(admin.lastAiSave, isNull);
      expect(find.text('Enter an API key.'), findsOneWidget);
    });
  });
}
