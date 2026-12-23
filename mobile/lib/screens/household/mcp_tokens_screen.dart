import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../net/admin_models.dart';
import '../../net/api_client.dart';
import '../../state/app_controller.dart';
import '../../theme/kinbrain_theme.dart';
import 'admin_load.dart';

class McpTokensScreen extends StatefulWidget {
  const McpTokensScreen({super.key, required this.controller});

  final AppController controller;

  @override
  State<McpTokensScreen> createState() => _McpTokensScreenState();
}

class _McpTokensScreenState extends State<McpTokensScreen> {
  late Future<McpTokenList> _future;

  String get _token => widget.controller.session!.token;

  @override
  void initState() {
    super.initState();
    _future = widget.controller.adminApi!.listMcpTokens(_token);
  }

  void _reload() {
    setState(() {
      _future = widget.controller.adminApi!.listMcpTokens(_token);
    });
  }

  void _toast(String text) {
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
  }

  Future<void> _copy(String text) async {
    await Clipboard.setData(ClipboardData(text: text));
    if (mounted) _toast('Copied.');
  }

  Future<void> _newToken() async {
    final input = await showDialog<({String label, String scope})>(
      context: context,
      builder: (context) => const _NewTokenDialog(),
    );
    if (input == null) return;
    try {
      final minted = await widget.controller.adminApi!.mintMcpToken(
        _token,
        input.label,
        input.scope,
      );
      if (!mounted) return;
      await showDialog<void>(
        context: context,
        barrierDismissible: false,
        builder: (context) => AlertDialog(
          key: const Key('mcp_new_token_dialog'),
          title: const Text('New connection key'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Semantics(
                label: minted.token,
                excludeSemantics: true,
                child: SelectableText(minted.token),
              ),
              const SizedBox(height: 12),
              const Text("You won't see this again."),
            ],
          ),
          actions: [
            TextButton(
              key: const Key('mcp_token_copy'),
              onPressed: () => _copy(minted.token),
              child: const Text('Copy'),
            ),
            FilledButton(
              key: const Key('mcp_token_done'),
              onPressed: () => Navigator.of(context).pop(),
              child: const Text('Done'),
            ),
          ],
        ),
      );
    } catch (error) {
      if (mounted) _toast(friendlyApiMessage(error));
    }
    if (mounted) _reload();
  }

  Future<void> _revoke(McpToken t) async {
    final ok = await confirmAdminAction(
      context,
      title: 'Revoke ${t.label}?',
      body: 'Anything using this token will stop working.',
      action: 'Revoke',
    );
    if (!ok) return;
    try {
      await widget.controller.adminApi!.revokeMcpToken(_token, t.tokenHash);
    } catch (error) {
      if (mounted) _toast(friendlyApiMessage(error));
    }
    if (mounted) _reload();
  }

  Widget _body(McpTokenList data) {
    return ListView(
      padding: EdgeInsets.fromLTRB(
        16,
        16,
        16,
        16 + MediaQuery.paddingOf(context).bottom,
      ),
      children: [
        Card(
          child: ListTile(
            title: const Text('Endpoint URL'),
            subtitle: SelectableText(data.endpointUrl),
            trailing: IconButton(
              key: const Key('mcp_endpoint_copy'),
              tooltip: 'Copy',
              icon: const Icon(Icons.copy),
              onPressed: () => _copy(data.endpointUrl),
            ),
          ),
        ),
        const SizedBox(height: 12),
        FilledButton(
          key: const Key('mcp_new_button'),
          onPressed: _newToken,
          child: const Text('New token'),
        ),
        const SizedBox(height: 12),
        if (data.tokens.isEmpty) const ListTile(title: Text('No tokens yet.')),
        for (final t in data.tokens)
          Card(
            child: ListTile(
              title: Text(t.label),
              subtitle: Text(
                '${t.tokenPrefix}… • ${t.scope == 'read-write' ? 'can view and edit' : 'can view'}${t.revoked ? ' • revoked' : ''}',
                style: TextStyle(color: KinbrainColors.inkMuted),
              ),
              trailing: t.revoked
                  ? null
                  : TextButton(
                      key: Key('mcp_revoke_${t.tokenHash}'),
                      onPressed: () => _revoke(t),
                      child: const Text('Revoke'),
                    ),
            ),
          ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Connect other apps')),
      body: AdminLoad<McpTokenList>(
        future: _future,
        builder: _body,
        onRetry: _reload,
      ),
    );
  }
}

class _NewTokenDialog extends StatefulWidget {
  const _NewTokenDialog();

  @override
  State<_NewTokenDialog> createState() => _NewTokenDialogState();
}

class _NewTokenDialogState extends State<_NewTokenDialog> {
  final _label = TextEditingController();
  String _scope = 'read';
  String? _error;

  @override
  void dispose() {
    _label.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('New token'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          TextField(
            key: const Key('mcp_label_field'),
            controller: _label,
            decoration: InputDecoration(labelText: 'Label', errorText: _error),
          ),
          const SizedBox(height: 8),
          DropdownButtonFormField<String>(
            key: const Key('mcp_scope_dropdown'),
            initialValue: _scope,
            decoration: const InputDecoration(labelText: 'Access'),
            items: const [
              DropdownMenuItem(value: 'read', child: Text('Can view')),
              DropdownMenuItem(
                value: 'read-write',
                child: Text('Can view and edit'),
              ),
            ],
            onChanged: (v) => setState(() => _scope = v ?? _scope),
          ),
        ],
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('Cancel'),
        ),
        FilledButton(
          key: const Key('mcp_create_button'),
          onPressed: () {
            final label = _label.text.trim();
            if (label.isEmpty) {
              setState(() => _error = 'Enter a label');
              return;
            }
            Navigator.of(context).pop((label: label, scope: _scope));
          },
          child: const Text('Create'),
        ),
      ],
    );
  }
}
