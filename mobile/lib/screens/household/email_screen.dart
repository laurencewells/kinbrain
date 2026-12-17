import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../net/admin_models.dart';
import '../../net/api_client.dart';
import '../../state/app_controller.dart';
import '../../theme/kinbrain_theme.dart';
import 'admin_load.dart';

class EmailScreen extends StatefulWidget {
  const EmailScreen({super.key, required this.controller});

  final AppController controller;

  @override
  State<EmailScreen> createState() => _EmailScreenState();
}

class _EmailScreenState extends State<EmailScreen> {
  late Future<EmailSettings> _future;
  final _sender = TextEditingController();

  String get _token => widget.controller.session!.token;

  @override
  void initState() {
    super.initState();
    _future = widget.controller.adminApi!.getEmailSettings(_token);
  }

  @override
  void dispose() {
    _sender.dispose();
    super.dispose();
  }

  void _reload() {
    setState(() {
      _future = widget.controller.adminApi!.getEmailSettings(_token);
    });
  }

  void _toast(String text) {
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
  }

  Future<void> _act(Future<void> Function() call) async {
    try {
      await call();
    } catch (error) {
      if (mounted) _toast(friendlyApiMessage(error));
    }
    if (mounted) _reload();
  }

  Future<void> _add() async {
    final pattern = _sender.text.trim();
    if (pattern.isEmpty) return;
    try {
      await widget.controller.adminApi!.addAllowedSender(_token, pattern, null);
      _sender.clear();
    } catch (error) {
      if (mounted) _toast(friendlyApiMessage(error));
    }
    if (mounted) _reload();
  }

  Widget _heading(String text) => Padding(
    padding: const EdgeInsets.fromLTRB(4, 16, 4, 4),
    child: Text(
      text,
      style: TextStyle(
        fontSize: 12,
        fontWeight: FontWeight.w600,
        color: KinbrainColors.inkMuted,
      ),
    ),
  );

  Widget _body(EmailSettings data) {
    final api = widget.controller.adminApi!;
    return ListView(
      padding: EdgeInsets.fromLTRB(
        16,
        16,
        16,
        16 + MediaQuery.paddingOf(context).bottom,
      ),
      children: [
        _heading('Inbox addresses'),
        if (data.inboxAddresses.isEmpty)
          const ListTile(title: Text('No inbox address yet.')),
        for (final a in data.inboxAddresses)
          Card(
            child: ListTile(
              title: Semantics(
                label: a,
                excludeSemantics: true,
                child: SelectableText(a),
              ),
              trailing: IconButton(
                tooltip: 'Copy',
                icon: const Icon(Icons.copy),
                onPressed: () async {
                  await Clipboard.setData(ClipboardData(text: a));
                  if (mounted) _toast('Copied.');
                },
              ),
            ),
          ),
        _heading('Allowed senders'),
        if (data.allowlist.isEmpty)
          const ListTile(title: Text('No allowed senders yet.')),
        for (final s in data.allowlist)
          Card(
            child: ListTile(
              title: Text(s.pattern),
              subtitle: s.label == null ? null : Text(s.label!),
              trailing: IconButton(
                key: Key('email_remove_${s.pattern}'),
                tooltip: 'Remove',
                icon: const Icon(Icons.delete_outline),
                onPressed: () =>
                    _act(() => api.removeAllowedSender(_token, s.pattern)),
              ),
            ),
          ),
        const SizedBox(height: 12),
        Row(
          children: [
            Expanded(
              child: TextField(
                key: const Key('email_sender_field'),
                controller: _sender,
                keyboardType: TextInputType.emailAddress,
                decoration: const InputDecoration(
                  labelText: 'Allow a sender',
                  hintText: 'e.g. @school.org.uk',
                ),
                onSubmitted: (_) => _add(),
              ),
            ),
            const SizedBox(width: 12),
            FilledButton(
              key: const Key('email_add_button'),
              onPressed: _add,
              child: const Text('Add'),
            ),
          ],
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Email')),
      body: AdminLoad<EmailSettings>(
        future: _future,
        builder: _body,
        onRetry: _reload,
      ),
    );
  }
}
