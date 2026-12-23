import 'package:flutter/material.dart';

import '../../net/admin_models.dart';
import '../../net/api_client.dart';
import '../../net/models.dart';
import '../../state/app_controller.dart';
import 'admin_load.dart';

class _Upkeep {
  const _Upkeep(this.nodes, this.hygiene);
  final List<BrainNode> nodes;
  final HygieneSummary hygiene;
}

class RecordsUpkeepScreen extends StatefulWidget {
  const RecordsUpkeepScreen({super.key, required this.controller});

  final AppController controller;

  @override
  State<RecordsUpkeepScreen> createState() => _RecordsUpkeepScreenState();
}

class _RecordsUpkeepScreenState extends State<RecordsUpkeepScreen> {
  late Future<_Upkeep> _future;
  BrainNode? _duplicate;
  BrainNode? _keep;
  String? _runResult;
  bool _busy = false;

  String get _token => widget.controller.session!.token;

  @override
  void initState() {
    super.initState();
    _future = _load();
  }

  Future<_Upkeep> _load() async {
    final snapshot = await widget.controller.api.getBrainSnapshot(_token);
    final hygiene = await widget.controller.adminApi!.getHygiene(_token);
    return _Upkeep(snapshot.nodes, hygiene);
  }

  void _reload() {
    setState(() {
      _future = _load();
    });
  }

  void _toast(String text) =>
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));

  Future<void> _merge() async {
    final dup = _duplicate;
    final keep = _keep;
    if (dup == null || keep == null) return;
    if (dup.id == keep.id) {
      _toast('Pick two different records.');
      return;
    }
    final ok = await confirmAdminAction(
      context,
      title: 'Merge records?',
      body:
          'Merge "${dup.label}" into "${keep.label}"? '
          '"${dup.label}" will be removed.',
      action: 'Merge',
    );
    if (!ok || !mounted) return;
    setState(() => _busy = true);
    try {
      await widget.controller.adminApi!.mergeRecords(_token, dup.id, keep.id);
      _duplicate = null;
      _keep = null;
      if (mounted) _toast('Merged.');
      if (mounted) _reload();
    } catch (error) {
      if (mounted) _toast(friendlyApiMessage(error));
    }
    if (mounted) setState(() => _busy = false);
  }

  Future<void> _run() async {
    setState(() => _busy = true);
    try {
      final run = await widget.controller.adminApi!.runHygiene(_token);
      final n = run.stagedCount;
      if (mounted) {
        setState(
          () => _runResult = n == 0
              ? 'Nothing needed tidying.'
              : '$n suggestion${n == 1 ? '' : 's'} sent to chat for you to confirm',
        );
        _reload();
      }
    } catch (error) {
      if (mounted) _toast(friendlyApiMessage(error));
    }
    if (mounted) setState(() => _busy = false);
  }

  Widget _picker(
    String key,
    String label,
    BrainNode? value,
    List<BrainNode> nodes,
    ValueChanged<BrainNode?> onChanged,
  ) {
    final selected = nodes
        .where((n) => n.id == value?.id)
        .cast<BrainNode?>()
        .firstOrNull;
    return DropdownButtonFormField<BrainNode>(
      key: Key(key),
      isExpanded: true,
      initialValue: selected,
      decoration: InputDecoration(labelText: label),
      items: [
        for (final n in nodes)
          DropdownMenuItem(value: n, child: Text('${n.label} (${n.type})')),
      ],
      onChanged: onChanged,
    );
  }

  Widget _body(_Upkeep data) {
    final h = data.hygiene;
    final rows = <(String, int)>[
      ('Possible duplicate records', h.duplicateMerges),
      ('Duplicate calendar events', h.duplicateCalendarEvents),
      ('Duplicate to-dos', h.duplicateTodos),
      ('Past events', h.expiredEvents),
      ('Overdue tasks', h.overdueTasks),
      ('Warranties expiring', h.expiringWarranties),
    ];
    return ListView(
      padding: EdgeInsets.fromLTRB(
        16,
        16,
        16,
        16 + MediaQuery.paddingOf(context).bottom,
      ),
      children: [
        const Text(
          'Merge duplicate records',
          style: TextStyle(fontWeight: FontWeight.w600),
        ),
        const SizedBox(height: 8),
        _picker(
          'merge_duplicate',
          'Duplicate (will be removed)',
          _duplicate,
          data.nodes,
          (n) => setState(() => _duplicate = n),
        ),
        const SizedBox(height: 8),
        _picker(
          'merge_keep',
          'Keep',
          _keep,
          data.nodes,
          (n) => setState(() => _keep = n),
        ),
        const SizedBox(height: 12),
        Align(
          alignment: Alignment.centerLeft,
          child: FilledButton(
            key: const Key('merge_button'),
            onPressed: _busy || _duplicate == null || _keep == null
                ? null
                : _merge,
            child: const Text('Merge'),
          ),
        ),
        const Divider(height: 32),
        const Text('Tidy-up', style: TextStyle(fontWeight: FontWeight.w600)),
        for (final r in rows)
          ListTile(dense: true, title: Text(r.$1), trailing: Text('${r.$2}')),
        const SizedBox(height: 8),
        Align(
          alignment: Alignment.centerLeft,
          child: OutlinedButton(
            key: const Key('hygiene_run'),
            onPressed: _busy ? null : _run,
            child: const Text('Run tidy-up'),
          ),
        ),
        if (_runResult != null)
          Padding(
            padding: const EdgeInsets.only(top: 12),
            child: Text(_runResult!, key: const Key('hygiene_result')),
          ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Records upkeep')),
      body: AdminLoad<_Upkeep>(
        future: _future,
        builder: _body,
        onRetry: _reload,
      ),
    );
  }
}
