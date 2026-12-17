import 'package:flutter/material.dart';

import '../../net/api_client.dart';
import '../../net/mistake_models.dart';
import '../../state/app_controller.dart';
import '../../theme/kinbrain_theme.dart';
import '../../theme/layout.dart';

/// The thumbs-down affordance used next to anything Kinbrain made.
class ReportMistakeButton extends StatelessWidget {
  const ReportMistakeButton({
    super.key,
    required this.onPressed,
    this.size = 18,
  });

  final VoidCallback onPressed;
  final double size;

  @override
  Widget build(BuildContext context) {
    return IconButton(
      tooltip: 'Report a mistake',
      onPressed: onPressed,
      iconSize: size,
      color: KinbrainColors.inkMuted,
      icon: const Icon(Icons.thumb_down_outlined),
    );
  }
}

/// Asks what's wrong with something Kinbrain made and sends a mistake report.
/// Nothing changes in the calendar or to-dos; admins review reports later.
/// Returns true when a report was sent.
Future<bool> showReportMistakeSheet(
  BuildContext context, {
  required AppController controller,
  required String source,
  String? targetKind,
  String? targetId,
  String? subjectLabel,
}) async {
  final sent = await showKinbrainSheet<bool>(
    context,
    builder: (ctx) => _ReportMistakeForm(
      controller: controller,
      source: source,
      targetKind: targetKind,
      targetId: targetId,
      subjectLabel: subjectLabel,
    ),
  );
  return sent == true;
}

class _ReportMistakeForm extends StatefulWidget {
  const _ReportMistakeForm({
    required this.controller,
    required this.source,
    this.targetKind,
    this.targetId,
    this.subjectLabel,
  });

  final AppController controller;
  final String source;
  final String? targetKind;
  final String? targetId;
  final String? subjectLabel;

  @override
  State<_ReportMistakeForm> createState() => _ReportMistakeFormState();
}

class _ReportMistakeFormState extends State<_ReportMistakeForm> {
  final _comment = TextEditingController();
  String? _reason;
  bool _sending = false;
  bool _sent = false;
  String? _error;

  @override
  void dispose() {
    _comment.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    final session = widget.controller.session;
    if (session == null) return;
    setState(() {
      _sending = true;
      _error = null;
    });
    try {
      await widget.controller.api.reportMistake(
        session.token,
        source: widget.source,
        targetKind: widget.targetKind,
        targetId: widget.targetId,
        reason: _reason,
        comment: _comment.text,
      );
      // Confirm here, not in a snackbar: this sheet can sit on top of
      // another one (an event or to-do), which would hide a snackbar.
      if (mounted) {
        setState(() {
          _sending = false;
          _sent = true;
        });
      }
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _sending = false;
        _error = friendlyApiMessage(e);
      });
    }
  }

  Widget _confirmation() {
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 12, 20, 24),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const SizedBox(height: 8),
          Icon(
            Icons.check_circle_outline,
            size: 36,
            color: KinbrainColors.primary,
          ),
          const SizedBox(height: 12),
          Semantics(
            liveRegion: true,
            child: const Text(
              'Thanks — noted for review.',
              key: Key('mistake_sent'),
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700),
            ),
          ),
          const SizedBox(height: 6),
          Text(
            "Nothing has been changed. Your household's admins will take a look.",
            textAlign: TextAlign.center,
            style: TextStyle(color: KinbrainColors.inkMuted, height: 1.4),
          ),
          const SizedBox(height: 20),
          FilledButton(
            key: const Key('mistake_done_button'),
            onPressed: () => Navigator.of(context).pop(true),
            child: const Text('Done'),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (_sent) return _confirmation();
    final label = TextStyle(
      fontSize: 13,
      fontWeight: FontWeight.w600,
      color: KinbrainColors.inkMuted,
    );
    return Padding(
      padding: EdgeInsets.fromLTRB(
        20,
        12,
        12,
        MediaQuery.of(context).viewInsets.bottom + 20,
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const KinbrainSheetHeader(title: 'Report a mistake'),
          Padding(
            padding: const EdgeInsets.only(right: 8),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (widget.subjectLabel != null) ...[
                  Text(
                    widget.subjectLabel!,
                    key: const Key('report_mistake_subject'),
                    style: TextStyle(fontSize: 15, color: KinbrainColors.ink),
                  ),
                  const SizedBox(height: 16),
                ],
                Text("What's wrong?", style: label),
                const SizedBox(height: 8),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    for (final entry in mistakeReasons.entries)
                      ChoiceChip(
                        key: Key('mistake_reason_${entry.key}'),
                        label: Text(entry.value),
                        selected: _reason == entry.key,
                        onSelected: _sending
                            ? null
                            : (on) => setState(
                                () => _reason = on ? entry.key : null,
                              ),
                      ),
                  ],
                ),
                const SizedBox(height: 16),
                TextField(
                  key: const Key('mistake_comment_field'),
                  controller: _comment,
                  enabled: !_sending,
                  minLines: 2,
                  maxLines: 5,
                  maxLength: 2000,
                  textCapitalization: TextCapitalization.sentences,
                  decoration: const InputDecoration(
                    labelText: 'Anything else? (optional)',
                    hintText: 'e.g. It was Tuesday, not Wednesday',
                    counterText: '',
                  ),
                ),
                const SizedBox(height: 8),
                Text(
                  "$kAppName won't change anything. Your household's admins "
                  'see this so it can be put right.',
                  style: TextStyle(fontSize: 13, color: KinbrainColors.inkMuted),
                ),
                if (_error != null) ...[
                  const SizedBox(height: 10),
                  Text(
                    _error!,
                    key: const Key('mistake_error'),
                    style: TextStyle(color: KinbrainColors.warning),
                  ),
                ],
                const SizedBox(height: 16),
                FilledButton(
                  key: const Key('mistake_send_button'),
                  onPressed: _sending ? null : _send,
                  child: Text(_sending ? 'Sending…' : 'Send report'),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
