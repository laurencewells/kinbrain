import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../../net/api_client.dart';
import '../../net/mistake_models.dart';
import '../../state/app_controller.dart';
import '../../theme/kinbrain_theme.dart';
import '../../theme/layout.dart';
import '../load_error_view.dart';

/// Admins only: what people in the household reported Kinbrain got wrong,
/// with what Kinbrain had at the time.
class ReportedMistakesScreen extends StatefulWidget {
  const ReportedMistakesScreen({super.key, required this.controller});

  final AppController controller;

  @override
  State<ReportedMistakesScreen> createState() => _ReportedMistakesScreenState();
}

class _ReportedMistakesScreenState extends State<ReportedMistakesScreen> {
  String _status = 'open';
  List<MistakeReport>? _reports;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final session = widget.controller.session;
    if (session == null) return;
    setState(() => _error = null);
    try {
      final reports = await widget.controller.api.listMistakes(
        session.token,
        status: _status,
      );
      if (mounted) setState(() => _reports = reports);
    } catch (e) {
      if (mounted) setState(() => _error = friendlyApiMessage(e));
    }
  }

  Future<void> _open(MistakeReport report) async {
    final changed = await showKinbrainSheet<bool>(
      context,
      builder: (ctx) =>
          _MistakeDetail(controller: widget.controller, report: report),
    );
    if (changed == true) {
      await _load();
    }
  }

  @override
  Widget build(BuildContext context) {
    final reports = _reports;
    Widget body;
    if (_error != null && reports == null) {
      body = LoadErrorView(message: _error!, onRetry: _load);
    } else if (reports == null) {
      body = const Center(child: CircularProgressIndicator());
    } else if (reports.isEmpty) {
      body = ListView(
        padding: const EdgeInsets.all(24),
        children: [
          const SizedBox(height: 32),
          Icon(
            Icons.thumb_down_outlined,
            size: 32,
            color: KinbrainColors.inkMuted,
          ),
          const SizedBox(height: 12),
          Text(
            _status == 'open' ? 'Nothing to review' : 'Nothing reviewed yet',
            textAlign: TextAlign.center,
            style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w700),
          ),
          const SizedBox(height: 6),
          Text(
            'When someone gives $kAppName a thumbs-down, in the app or by '
            'replying in chat, it shows up here with what $kAppName had at the time.',
            textAlign: TextAlign.center,
            style: TextStyle(color: KinbrainColors.inkMuted, height: 1.4),
          ),
        ],
      );
    } else {
      body = ListView.separated(
        padding: EdgeInsets.fromLTRB(
          16,
          8,
          16,
          24 + MediaQuery.paddingOf(context).bottom,
        ),
        itemCount: reports.length,
        separatorBuilder: (_, _) => const SizedBox(height: 8),
        itemBuilder: (context, i) {
          final r = reports[i];
          return Card(
            child: ListTile(
              key: Key('mistake_row_${r.id}'),
              title: Text(
                r.subject,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
              ),
              subtitle: Padding(
                padding: const EdgeInsets.only(top: 2),
                child: Text(
                  [
                    mistakeReasonLabel(r.reason),
                    if (r.comment != null) '“${r.comment}”',
                    '${r.reporterName} · ${_when(r.createdAt)}',
                  ].join('\n'),
                  maxLines: 3,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: KinbrainColors.inkMuted, height: 1.35),
                ),
              ),
              isThreeLine: true,
              trailing: const Icon(Icons.chevron_right),
              onTap: () => _open(r),
            ),
          );
        },
      );
    }

    return Scaffold(
      appBar: AppBar(title: const Text('Reported mistakes')),
      body: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: kContentMaxWidth),
          child: Column(
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
                child: SizedBox(
                  width: double.infinity,
                  child: SegmentedButton<String>(
                    segments: const [
                      ButtonSegment(value: 'open', label: Text('To review')),
                      ButtonSegment(value: 'reviewed', label: Text('Reviewed')),
                    ],
                    selected: {_status},
                    onSelectionChanged: (s) {
                      setState(() {
                        _status = s.first;
                        _reports = null;
                      });
                      _load();
                    },
                  ),
                ),
              ),
              Expanded(
                child: RefreshIndicator(onRefresh: _load, child: body),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

String _when(String iso) {
  final t = DateTime.tryParse(iso)?.toLocal();
  if (t == null) return '';
  return DateFormat('EEE d MMM, HH:mm').format(t);
}

String _eventWhen(MistakeEvent e) {
  final t = DateTime.tryParse(e.startAt);
  if (t == null) return e.startAt;
  if (e.allDay || e.startAt.length <= 10) {
    return DateFormat('EEE d MMM y').format(t);
  }
  return DateFormat('EEE d MMM y, HH:mm').format(t.toLocal());
}

const _roleLabels = {
  'target': 'Reported',
  'touched': 'Changed in this chat',
  'near_duplicate': 'Possible duplicate',
  'briefing_window': 'In the briefing',
};

class _MistakeDetail extends StatefulWidget {
  const _MistakeDetail({required this.controller, required this.report});

  final AppController controller;
  final MistakeReport report;

  @override
  State<_MistakeDetail> createState() => _MistakeDetailState();
}

class _MistakeDetailState extends State<_MistakeDetail> {
  bool _busy = false;
  String? _error;

  Future<void> _run(Future<void> Function(String token) action) async {
    final session = widget.controller.session;
    if (session == null) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await action(session.token);
      if (mounted) Navigator.of(context).pop(true);
    } catch (e) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = friendlyApiMessage(e);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final r = widget.report;
    final api = widget.controller.api;
    final section = TextStyle(
      fontSize: 13,
      fontWeight: FontWeight.w600,
      color: KinbrainColors.inkMuted,
    );
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 12, 12, 20),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          KinbrainSheetHeader(title: r.subject),
          Padding(
            padding: const EdgeInsets.only(right: 8),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  mistakeReasonLabel(r.reason),
                  style: const TextStyle(
                    fontSize: 15,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                if (r.comment != null) ...[
                  const SizedBox(height: 4),
                  Text(
                    '“${r.comment}”',
                    style: const TextStyle(fontSize: 15, height: 1.4),
                  ),
                ],
                const SizedBox(height: 4),
                Text(
                  '${r.reporterName} · ${_when(r.createdAt)}',
                  style: TextStyle(fontSize: 13, color: KinbrainColors.inkMuted),
                ),
                if (r.events.isNotEmpty) ...[
                  const SizedBox(height: 20),
                  Text('Calendar at the time', style: section),
                  const SizedBox(height: 6),
                  for (final e in r.events)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 6),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            e.title,
                            style: const TextStyle(fontWeight: FontWeight.w600),
                          ),
                          Text(
                            [
                              _eventWhen(e),
                              if (e.forPeople.isNotEmpty)
                                e.forPeople.join(', '),
                              _roleLabels[e.role] ?? e.role,
                            ].join(' · '),
                            style: TextStyle(
                              fontSize: 13,
                              color: KinbrainColors.inkMuted,
                            ),
                          ),
                        ],
                      ),
                    ),
                ],
                if (r.messages.isNotEmpty) ...[
                  const SizedBox(height: 20),
                  Text('Conversation', style: section),
                  const SizedBox(height: 6),
                  for (final m in r.messages)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 4),
                      child: Text.rich(
                        TextSpan(
                          children: [
                            TextSpan(
                              text: '${m.isKinbrain ? kAppName : m.senderName}: ',
                              style: TextStyle(
                                fontWeight: FontWeight.w700,
                                color: m.isKinbrain
                                    ? KinbrainColors.accent
                                    : KinbrainColors.ink,
                              ),
                            ),
                            TextSpan(text: m.text),
                          ],
                        ),
                        style: const TextStyle(height: 1.4),
                      ),
                    ),
                ],
                if (r.briefingText != null) ...[
                  const SizedBox(height: 12),
                  Theme(
                    data: Theme.of(context)
                        .copyWith(dividerColor: Colors.transparent),
                    child: ExpansionTile(
                      tilePadding: EdgeInsets.zero,
                      title: Text('Briefing as sent', style: section),
                      children: [
                        Align(
                          alignment: Alignment.centerLeft,
                          child: Text(
                            r.briefingText!,
                            style: const TextStyle(height: 1.4),
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
                if (_error != null) ...[
                  const SizedBox(height: 10),
                  Text(_error!, style: TextStyle(color: KinbrainColors.warning)),
                ],
                const SizedBox(height: 20),
                if (r.isOpen)
                  FilledButton(
                    key: const Key('mistake_mark_reviewed'),
                    onPressed: _busy
                        ? null
                        : () => _run((t) => api.markMistakeReviewed(t, r.id)),
                    child: const Text('Mark reviewed'),
                  ),
                const SizedBox(height: 4),
                TextButton(
                  key: const Key('mistake_delete'),
                  style: TextButton.styleFrom(
                    foregroundColor: KinbrainColors.destructive,
                  ),
                  onPressed: _busy
                      ? null
                      : () async {
                          final ok = await confirmDestructive(
                            context,
                            title: 'Delete this report?',
                            message: 'The report and its copy of the conversation and calendar will be gone.',
                            action: 'Delete',
                          );
                          if (ok) await _run((t) => api.deleteMistake(t, r.id));
                        },
                  child: const Text('Delete report'),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
