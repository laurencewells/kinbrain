import 'package:flutter/material.dart';

import '../../net/admin_models.dart';
import '../../net/api_client.dart';
import '../../state/app_controller.dart';
import 'admin_load.dart';

class BriefingSettingsScreen extends StatefulWidget {
  const BriefingSettingsScreen({super.key, required this.controller});

  final AppController controller;

  @override
  State<BriefingSettingsScreen> createState() => _BriefingSettingsScreenState();
}

class _BriefingSettingsScreenState extends State<BriefingSettingsScreen> {
  late Future<BriefingSettings> _future;
  final _timezone = TextEditingController();
  BriefingSettings? _form;
  String? _preview;
  bool _busy = false;

  String get _token => widget.controller.session!.token;

  @override
  void initState() {
    super.initState();
    _future = _load();
  }

  @override
  void dispose() {
    _timezone.dispose();
    super.dispose();
  }

  /// Seeds the editable form from the fresh server values.
  Future<BriefingSettings> _load() async {
    final s = await widget.controller.adminApi!.getBriefingSettings(_token);
    _form = s;
    _timezone.text = s.timezone;
    return s;
  }

  void _reload() {
    setState(() {
      _future = _load();
    });
  }

  void _toast(String text) =>
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));

  void _edit(BriefingSettings Function(BriefingSettings) f) =>
      setState(() => _form = f(_form!));

  Future<void> _pickTime() async {
    final f = _form!;
    final t = await showTimePicker(
      context: context,
      initialTime: TimeOfDay(hour: f.hour, minute: f.minute),
    );
    if (t != null && mounted) {
      _edit((s) => s.copyWith(hour: t.hour, minute: t.minute));
    }
  }

  Future<void> _save() async {
    final tz = _timezone.text.trim();
    if (tz.isEmpty) {
      _toast('Enter a timezone, e.g. Europe/London.');
      return;
    }
    setState(() => _busy = true);
    try {
      await widget.controller.adminApi!.saveBriefingSettings(
        _token,
        _form!.copyWith(timezone: tz),
      );
      await widget.controller.refreshOverview();
      if (mounted) _toast('Saved.');
    } catch (error) {
      if (mounted) _toast(friendlyApiMessage(error));
    }
    if (mounted) setState(() => _busy = false);
  }

  Future<void> _showPreview() async {
    try {
      final text = await widget.controller.api.getBriefingPreview(_token);
      if (mounted) setState(() => _preview = text);
    } catch (error) {
      if (mounted) _toast(friendlyApiMessage(error));
    }
  }

  Widget _switch(
    String key,
    String title,
    bool value,
    BriefingSettings Function(BriefingSettings, bool) apply,
  ) => SwitchListTile(
    key: Key(key),
    title: Text(title),
    value: value,
    onChanged: (v) => _edit((s) => apply(s, v)),
  );

  Widget _body(BriefingSettings _) {
    final f = _form!;
    final time =
        '${f.hour.toString().padLeft(2, '0')}:'
        '${f.minute.toString().padLeft(2, '0')}';
    return ListView(
      padding: EdgeInsets.fromLTRB(
        16,
        16,
        16,
        16 + MediaQuery.paddingOf(context).bottom,
      ),
      children: [
        _switch(
          'briefing_enabled',
          'Send a daily briefing',
          f.enabled,
          (s, v) => s.copyWith(enabled: v),
        ),
        ListTile(
          key: const Key('briefing_time'),
          title: const Text('Time'),
          subtitle: Text(time),
          trailing: const Icon(Icons.schedule),
          onTap: _pickTime,
        ),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
          child: TextField(
            key: const Key('briefing_timezone'),
            controller: _timezone,
            decoration: const InputDecoration(labelText: 'Timezone'),
          ),
        ),
        _switch(
          'briefing_include_calendar',
          'Calendar',
          f.includeCalendar,
          (s, v) => s.copyWith(includeCalendar: v),
        ),
        _switch(
          'briefing_include_todos',
          'To-dos',
          f.includeTodos,
          (s, v) => s.copyWith(includeTodos: v),
        ),
        _switch(
          'briefing_include_deadlines',
          'Deadlines',
          f.includeDeadlines,
          (s, v) => s.copyWith(includeDeadlines: v),
        ),
        _switch(
          'briefing_include_warranties',
          'Warranties',
          f.includeWarranties,
          (s, v) => s.copyWith(includeWarranties: v),
        ),
        _switch(
          'briefing_include_overdue',
          'Overdue tasks',
          f.includeOverdueTasks,
          (s, v) => s.copyWith(includeOverdueTasks: v),
        ),
        const SizedBox(height: 12),
        Row(
          children: [
            FilledButton(
              key: const Key('briefing_save'),
              onPressed: _busy ? null : _save,
              child: const Text('Save'),
            ),
            const SizedBox(width: 12),
            OutlinedButton(
              key: const Key('briefing_preview'),
              onPressed: _showPreview,
              child: const Text('Preview'),
            ),
          ],
        ),
        if (_preview != null) ...[
          const SizedBox(height: 12),
          SelectableText(_preview!),
        ],
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Daily briefing')),
      body: AdminLoad<BriefingSettings>(
        future: _future,
        builder: _body,
        onRetry: _reload,
      ),
    );
  }
}
