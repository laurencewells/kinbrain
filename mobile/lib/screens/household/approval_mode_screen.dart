import 'package:flutter/material.dart';

import '../../net/api_client.dart';
import '../../state/app_controller.dart';
import '../../theme/kinbrain_theme.dart';

class ApprovalModeScreen extends StatefulWidget {
  const ApprovalModeScreen({super.key, required this.controller});

  final AppController controller;

  @override
  State<ApprovalModeScreen> createState() => _ApprovalModeScreenState();
}

class _ApprovalModeScreenState extends State<ApprovalModeScreen> {
  bool _saving = false;

  static const _modes = [
    (
      'strict',
      'Strict',
      '$kAppName asks you to confirm everything before saving.',
    ),
    (
      'smart',
      'Smart',
      '$kAppName asks only when it is unsure or the change is big.',
    ),
    (
      'relaxed',
      'Relaxed',
      '$kAppName saves what it understands and tells you afterwards. You can '
          'undo anything from the chat.',
    ),
  ];

  Future<void> _set(String mode, String label) async {
    setState(() => _saving = true);
    try {
      await widget.controller.updateApprovalMode(mode);
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Saved. Approval mode is now $label.')),
        );
      }
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(friendlyApiMessage(error))));
      }
    }
    if (mounted) setState(() => _saving = false);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Approval mode')),
      body: ListenableBuilder(
        listenable: widget.controller,
        builder: (context, _) {
          final current = widget.controller.overview?.approvalMode ?? 'smart';
          final mode = _modes.any((m) => m.$1 == current) ? current : 'smart';
          return ListView(
            padding: EdgeInsets.fromLTRB(
              16,
              16,
              16,
              16 + MediaQuery.paddingOf(context).bottom,
            ),
            children: [
              Text(
                'When should $kAppName check with you before saving what it hears?',
                style: TextStyle(fontSize: 15, color: KinbrainColors.ink),
              ),
              const SizedBox(height: 12),
              Card(
                child: RadioGroup<String>(
                  key: const Key('approval_mode_buttons'),
                  groupValue: mode,
                  onChanged: (v) {
                    if (_saving || v == null || v == mode) return;
                    _set(v, _modes.firstWhere((m) => m.$1 == v).$2);
                  },
                  child: Column(
                    children: [
                      for (final m in _modes)
                        RadioListTile<String>(
                          key: Key('approval_${m.$1}'),
                          value: m.$1,
                          title: Text(m.$2),
                          subtitle: Text(m.$3),
                        ),
                    ],
                  ),
                ),
              ),
            ],
          );
        },
      ),
    );
  }
}
