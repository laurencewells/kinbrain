import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../net/admin_models.dart';
import '../../net/api_client.dart';
import '../../state/app_controller.dart';
import 'admin_load.dart';

class CalendarLinksScreen extends StatefulWidget {
  const CalendarLinksScreen({super.key, required this.controller});

  final AppController controller;

  @override
  State<CalendarLinksScreen> createState() => _CalendarLinksScreenState();
}

class _CalendarLinksScreenState extends State<CalendarLinksScreen> {
  late Future<List<CalendarFeed>> _future;
  final _label = TextEditingController();

  String get _token => widget.controller.session!.token;

  @override
  void initState() {
    super.initState();
    _future = widget.controller.adminApi!.listCalendarFeeds(_token);
  }

  @override
  void dispose() {
    _label.dispose();
    super.dispose();
  }

  void _reload() {
    setState(() {
      _future = widget.controller.adminApi!.listCalendarFeeds(_token);
    });
  }

  void _toast(String text) =>
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));

  Future<void> _create() async {
    final label = _label.text.trim();
    if (label.isEmpty) return;
    try {
      await widget.controller.adminApi!.createCalendarFeed(_token, label);
      _label.clear();
    } catch (error) {
      if (mounted) _toast(friendlyApiMessage(error));
    }
    if (mounted) _reload();
  }

  Future<void> _revoke(CalendarFeed feed) async {
    final ok = await confirmAdminAction(
      context,
      title: 'Revoke "${feed.label}"?',
      body: 'Calendars subscribed with this link will stop updating.',
      action: 'Revoke',
    );
    if (!ok || !mounted) return;
    try {
      await widget.controller.adminApi!.revokeCalendarFeed(_token, feed.token);
    } catch (error) {
      if (mounted) _toast(friendlyApiMessage(error));
    }
    if (mounted) _reload();
  }

  Future<void> _rotate(CalendarFeed feed) async {
    final ok = await confirmAdminAction(
      context,
      title: 'Rotate "${feed.label}"?',
      body: 'A new link replaces this one. Calendars using the old link will stop updating until you add the new one.',
      action: 'Rotate',
    );
    if (!ok || !mounted) return;
    try {
      final api = widget.controller.adminApi!;
      await api.createCalendarFeed(_token, feed.label);
      await api.revokeCalendarFeed(_token, feed.token);
      if (mounted) _toast('New link ready. Copy it into your calendar app.');
    } catch (error) {
      if (mounted) _toast(friendlyApiMessage(error));
    }
    if (mounted) _reload();
  }

  Widget _body(List<CalendarFeed> feeds) {
    return ListView(
      padding: EdgeInsets.fromLTRB(
        16,
        16,
        16,
        16 + MediaQuery.paddingOf(context).bottom,
      ),
      children: [
        if (feeds.isEmpty)
          const ListTile(title: Text('No calendar links yet.')),
        for (final f in feeds)
          Card(
            child: ListTile(
              title: Text(f.label),
              subtitle: Semantics(
                label: f.subscribeUrl,
                excludeSemantics: true,
                child: SelectableText(f.subscribeUrl),
              ),
              trailing: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  IconButton(
                    key: Key('feed_copy_${f.token}'),
                    tooltip: 'Copy',
                    icon: const Icon(Icons.copy),
                    onPressed: () async {
                      await Clipboard.setData(
                        ClipboardData(text: f.subscribeUrl),
                      );
                      if (mounted) _toast('Copied.');
                    },
                  ),
                  IconButton(
                    key: Key('feed_rotate_${f.token}'),
                    tooltip: 'Rotate',
                    icon: const Icon(Icons.autorenew),
                    onPressed: () => _rotate(f),
                  ),
                  IconButton(
                    key: Key('feed_revoke_${f.token}'),
                    tooltip: 'Revoke',
                    icon: const Icon(Icons.delete_outline),
                    onPressed: () => _revoke(f),
                  ),
                ],
              ),
            ),
          ),
        const SizedBox(height: 12),
        Row(
          children: [
            Expanded(
              child: TextField(
                key: const Key('feed_label_field'),
                controller: _label,
                decoration: const InputDecoration(
                  labelText: 'New link',
                  hintText: 'e.g. Robin\'s phone',
                ),
                onSubmitted: (_) => _create(),
              ),
            ),
            const SizedBox(width: 12),
            FilledButton(
              key: const Key('feed_create_button'),
              onPressed: _create,
              child: const Text('Create'),
            ),
          ],
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Calendar links')),
      body: AdminLoad<List<CalendarFeed>>(
        future: _future,
        builder: _body,
        onRetry: _reload,
      ),
    );
  }
}
