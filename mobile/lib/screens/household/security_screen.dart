import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../../net/admin_models.dart';
import '../../net/api_client.dart';
import '../../state/app_controller.dart';
import '../../theme/kinbrain_theme.dart';
import 'admin_load.dart';

/// True only when [typed] (ignoring surrounding spaces) is exactly the
/// household ID. Case sensitive on purpose: this gates irreversible actions.
bool dangerConfirmed(String typed, String familyId) =>
    familyId.isNotEmpty && typed.trim() == familyId;

class SecurityScreen extends StatefulWidget {
  const SecurityScreen({super.key, required this.controller});

  final AppController controller;

  @override
  State<SecurityScreen> createState() => _SecurityScreenState();
}

class _SecurityScreenState extends State<SecurityScreen> {
  late Future<VaultStatus> _future;
  bool _busy = false;

  String get _token => widget.controller.session!.token;
  String get _familyId => widget.controller.session!.familyId;

  @override
  void initState() {
    super.initState();
    _future = widget.controller.adminApi!.getVault(_token);
  }

  void _reload() => setState(() {
    _future = widget.controller.adminApi!.getVault(_token);
  });

  void _toast(String text) =>
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));

  Future<void> _confirmed(
    String title,
    String body,
    String action,
    Future<void> Function() run,
    String done,
  ) async {
    if (_busy) return;
    final ok = await confirmAdminAction(
      context,
      title: title,
      body: body,
      action: action,
    );
    if (!ok || !mounted) return;
    setState(() => _busy = true);
    try {
      await run();
      if (mounted) {
        _toast(done);
        _reload();
      }
    } catch (error) {
      if (mounted) _toast(friendlyApiMessage(error));
    }
    if (mounted) setState(() => _busy = false);
  }

  Future<void> _danger({
    required String title,
    required String body,
    required String goKey,
    required String goLabel,
    required Future<void> Function() run,
    required Future<void> Function() onSuccess,
  }) async {
    // Read once: a wipe signs out while the dialog is still closing, and the
    // dialog rebuilds after the session is gone.
    final familyId = _familyId;
    final ok = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (_) => _DangerDialog(
        title: title,
        body: body,
        familyId: familyId,
        goKey: goKey,
        goLabel: goLabel,
        run: run,
      ),
    );
    if (ok == true) await onSuccess();
  }

  @override
  Widget build(BuildContext context) {
    final api = widget.controller.adminApi!;
    return Scaffold(
      appBar: AppBar(title: const Text('Security')),
      body: ListView(
        padding: EdgeInsets.fromLTRB(
          16,
          16,
          16,
          16 + MediaQuery.paddingOf(context).bottom,
        ),
        children: [
          // Brings its own bottom spacing, so a hidden card leaves no gap.
          StaffAccessCard(controller: widget.controller),
          AdminLoad<VaultStatus>(
            future: _future,
            onRetry: _reload,
            builder: (v) => Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Vault',
                      style: Theme.of(context).textTheme.titleMedium,
                    ),
                    const SizedBox(height: 8),
                    Text(
                      'Active key version: ${v.activeVersion}',
                      key: const Key('vault_version'),
                    ),
                    Text('Encrypted files: ${v.encryptedDocs}'),
                    Text(
                      'Legacy unencrypted files: ${v.legacyUnencryptedDocs}',
                    ),
                    Text('Shredded files: ${v.shreddedDocs}'),
                    const SizedBox(height: 12),
                    Wrap(
                      spacing: 8,
                      children: [
                        OutlinedButton(
                          key: const Key('rotate_key'),
                          onPressed: _busy
                              ? null
                              : () => _confirmed(
                                  'Rotate key?',
                                  'New files will use a fresh encryption key, and existing files are re-encrypted with it. This may take a while.',
                                  'Rotate',
                                  () => api.rotateKey(_token),
                                  'Key rotated.',
                                ),
                          child: const Text('Rotate key'),
                        ),
                        OutlinedButton(
                          key: const Key('move_r2'),
                          onPressed: _busy
                              ? null
                              : () => _confirmed(
                                  'Encrypt older files?',
                                  'Encrypts the older, unencrypted files already stored. This may take a while.',
                                  'Encrypt',
                                  () => api.moveFilesToR2(_token),
                                  'Older files encrypted.',
                                ),
                          child: const Text('Encrypt older files'),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
          ),
          const SizedBox(height: 24),
          Container(
            key: const Key('danger_zone'),
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              border: Border.all(color: KinbrainColors.destructive, width: 2),
              borderRadius: BorderRadius.circular(12),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Danger zone',
                  style: Theme.of(context).textTheme.titleMedium
                      ?.copyWith(color: KinbrainColors.destructive),
                ),
                const SizedBox(height: 8),
                const Text('These actions cannot be undone.'),
                const SizedBox(height: 12),
                OutlinedButton(
                  key: const Key('shred_files'),
                  style: OutlinedButton.styleFrom(
                    foregroundColor: KinbrainColors.destructive,
                  ),
                  onPressed: _busy
                      ? null
                      : () => _danger(
                          title: 'Shred all files?',
                          body: 'Every stored file will be permanently unreadable.',
                          goKey: 'shred_go',
                          goLabel: 'Shred all files',
                          run: () => api.shredFiles(_token, _familyId),
                          onSuccess: () async {
                            if (!mounted) return;
                            _toast('Files shredded.');
                            _reload();
                          },
                        ),
                  child: const Text('Shred all files'),
                ),
                const SizedBox(height: 8),
                OutlinedButton(
                  key: const Key('wipe_household'),
                  style: OutlinedButton.styleFrom(
                    foregroundColor: KinbrainColors.destructive,
                  ),
                  onPressed: _busy
                      ? null
                      : () => _danger(
                          title: 'Wipe household?',
                          body: 'Deletes this household and everything in it, for everyone.',
                          goKey: 'wipe_go',
                          goLabel: 'Wipe household',
                          run: () => api.wipeHousehold(_token, _familyId),
                          onSuccess: () async {
                            // The household is gone: sign out locally
                            // (KinbrainApp then drops every pushed route).
                            await widget.controller.clearLocalSession();
                          },
                        ),
                  child: const Text('Wipe household'),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _DangerDialog extends StatefulWidget {
  const _DangerDialog({
    required this.title,
    required this.body,
    required this.familyId,
    required this.goKey,
    required this.goLabel,
    required this.run,
  });

  final String title;
  final String body;
  final String familyId;
  final String goKey;
  final String goLabel;
  final Future<void> Function() run;

  @override
  State<_DangerDialog> createState() => _DangerDialogState();
}

class _DangerDialogState extends State<_DangerDialog> {
  final _field = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _field.dispose();
    super.dispose();
  }

  Future<void> _go() async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.run();
      if (mounted) Navigator.of(context).pop(true);
    } catch (error) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = friendlyApiMessage(error);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final ready = dangerConfirmed(_field.text, widget.familyId);
    return PopScope(
      canPop: !_busy,
      child: AlertDialog(
        title: Text(widget.title),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(widget.body),
            const SizedBox(height: 12),
            const Text('Type the household ID to confirm:'),
            Semantics(
              label: widget.familyId,
              excludeSemantics: true,
              child: SelectableText(
                widget.familyId,
                style: const TextStyle(fontWeight: FontWeight.bold),
              ),
            ),
            const SizedBox(height: 8),
            TextField(
              key: const Key('danger_confirm_field'),
              controller: _field,
              enabled: !_busy,
              autocorrect: false,
              onChanged: (_) => setState(() {}),
            ),
            if (_error != null)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text(
                  _error!,
                  key: const Key('danger_error'),
                  style: TextStyle(color: KinbrainColors.warning),
                ),
              ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: _busy ? null : () => Navigator.of(context).pop(false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            key: Key(widget.goKey),
            style: kinbrainDestructiveStyle(),
            onPressed: ready && !_busy ? _go : null,
            child: Text(widget.goLabel),
          ),
        ],
      ),
    );
  }
}

/// Support access (an admin's time-limited OK for Kinbrain support to read recent
/// messages) and the log of everything Kinbrain staff did to this household.
class StaffAccessCard extends StatefulWidget {
  const StaffAccessCard({super.key, required this.controller});

  final AppController controller;

  @override
  State<StaffAccessCard> createState() => _StaffAccessCardState();
}

class _StaffAccessCardState extends State<StaffAccessCard> {
  late Future<StaffAccess> _future;
  bool _busy = false;

  String get _token => widget.controller.session!.token;

  @override
  void initState() {
    super.initState();
    _future = widget.controller.adminApi!.getStaffAccess(_token);
  }

  void _reload() => setState(() {
    _future = widget.controller.adminApi!.getStaffAccess(_token);
  });

  static String _when(DateTime t) => DateFormat('EEE d MMM, HH:mm').format(t);

  Future<void> _run(Future<void> Function() action, String done) async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      await action();
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(done)));
        _reload();
      }
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(friendlyApiMessage(error))));
      }
    }
    if (mounted) setState(() => _busy = false);
  }

  Future<void> _grant() async {
    final ok = await confirmAdminAction(
      context,
      title: 'Let $kAppName support help?',
      body: 'For the next 24 hours, $kAppName support can read recent messages from everyone in your household, to sort out a problem. Each look is listed here, and you can end it at any time.',
      action: 'Allow for 24 hours',
    );
    if (!ok || !mounted) return;
    await _run(
      () => widget.controller.adminApi!.grantSupportAccess(_token, 24),
      'Support can see recent messages for 24 hours.',
    );
  }

  @override
  Widget build(BuildContext context) {
    final text = Theme.of(context).textTheme;
    return AdminLoad<StaffAccess>(
      future: _future,
      onRetry: _reload,
      builder: (s) {
        // A self-run install has no staff or support team: nothing to show.
        if (!s.hosted) return const SizedBox.shrink();
        final grant = s.supportGrant;
        return Card(
          key: const Key('staff_access_card'),
          margin: const EdgeInsets.fromLTRB(4, 4, 4, 20),
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('$kAppName staff access', style: text.titleMedium),
                const SizedBox(height: 8),
                const Text(
                  'Nobody at $kAppName reads your household\'s messages, lists or calendar, and our staff tools don\'t show them. If you need help, you can let support see recent messages for 24 hours. Anything our staff do to your household is listed below.',
                ),
                const SizedBox(height: 12),
                if (grant == null) ...[
                  if (widget.controller.isAdmin)
                    OutlinedButton(
                      key: const Key('support_grant'),
                      onPressed: _busy ? null : _grant,
                      child: const Text('Let support help (24 hours)'),
                    )
                  else
                    Text(
                      'Only a household admin can turn on support access.',
                      key: const Key('support_admin_only'),
                      style: text.bodySmall?.copyWith(
                        color: Theme.of(context).colorScheme.onSurfaceVariant,
                      ),
                    ),
                ] else ...[
                  Container(
                    key: const Key('support_status'),
                    width: double.infinity,
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: Theme.of(context).colorScheme.secondaryContainer,
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: Text(
                      'Support can see recent messages until ${_when(grant.expiresAt)}. Allowed by ${grant.grantedBy}.',
                      style: TextStyle(
                        color: Theme.of(context)
                            .colorScheme
                            .onSecondaryContainer,
                      ),
                    ),
                  ),
                  if (widget.controller.isAdmin) ...[
                    const SizedBox(height: 8),
                    OutlinedButton(
                      key: const Key('support_end'),
                      onPressed: _busy
                          ? null
                          : () => _run(
                              () => widget.controller.adminApi!
                                  .endSupportAccess(_token),
                              'Support access ended.',
                            ),
                      child: const Text('End support access'),
                    ),
                  ],
                ],
                const SizedBox(height: 16),
                Text('Activity', style: text.titleSmall),
                const SizedBox(height: 4),
                if (s.entries.isEmpty)
                  const Text(
                    'No staff activity yet.',
                    key: Key('staff_access_empty'),
                  )
                else
                  for (final e in s.entries.take(20))
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 6),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(e.action, style: text.bodyMedium),
                          if (e.detail.isNotEmpty)
                            Text(e.detail, style: text.bodySmall),
                          Text(
                            '${_when(e.at)} · ${e.actor}',
                            style: text.bodySmall?.copyWith(
                              color: Theme.of(context)
                                  .colorScheme
                                  .onSurfaceVariant,
                            ),
                          ),
                        ],
                      ),
                    ),
              ],
            ),
          ),
        );
      },
    );
  }
}
