import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../net/api_client.dart';
import '../../state/app_controller.dart';
import '../../theme/kinbrain_theme.dart';

/// Lets someone subscribe their phone's calendar to the household calendar.
/// Uses a private read-only `.ics` link; other calendars refresh it themselves.
class CalendarSyncCard extends StatefulWidget {
  const CalendarSyncCard({super.key, required this.controller});

  final AppController controller;

  @override
  State<CalendarSyncCard> createState() => _CalendarSyncCardState();
}

class _CalendarSyncCardState extends State<CalendarSyncCard> {
  String? _url;
  bool _busy = false;
  String? _error;

  Future<String?> _link() async {
    if (_url != null) return _url;
    final session = widget.controller.session;
    if (session == null) return null;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final url = await widget.controller.api.getCalendarSubscribeUrl(session.token);
      if (!mounted) return null;
      setState(() {
        _url = url.isEmpty ? null : url;
        _busy = false;
      });
      return _url;
    } catch (e) {
      if (!mounted) return null;
      setState(() {
        _busy = false;
        _error = friendlyApiMessage(e);
      });
      return null;
    }
  }

  String _webcal(String https) => https.replaceFirst(RegExp(r'^https?://'), 'webcal://');

  Future<void> _open(Uri uri) async {
    final ok = await launchUrl(uri, mode: LaunchMode.externalApplication);
    if (!ok && mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text("Couldn't open that. Copy the link instead.")),
      );
    }
  }

  Future<void> _google() async {
    final url = await _link();
    if (url == null) return;
    await _open(Uri.https('calendar.google.com', '/calendar/r', {'cid': _webcal(url)}));
  }

  Future<void> _apple() async {
    final url = await _link();
    if (url == null) return;
    await _open(Uri.parse(_webcal(url)));
  }

  Future<void> _copy() async {
    final url = await _link();
    if (url == null) return;
    await Clipboard.setData(ClipboardData(text: url));
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text('Calendar link copied')),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              'Sync to your calendar',
              style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600),
            ),
            const SizedBox(height: 6),
            Text(
              'See the family calendar in Google or Apple Calendar. It updates '
              'by itself; changes are made here or by messaging $kAppName.',
              style: TextStyle(fontSize: 13, color: KinbrainColors.inkMuted),
            ),
            const SizedBox(height: 12),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                FilledButton.icon(
                  key: const Key('calendar_sync_google'),
                  onPressed: _busy ? null : _google,
                  icon: const Icon(Icons.event_available, size: 18),
                  label: const Text('Google Calendar'),
                ),
                OutlinedButton.icon(
                  key: const Key('calendar_sync_apple'),
                  onPressed: _busy ? null : _apple,
                  icon: const Icon(Icons.phone_iphone, size: 18),
                  label: const Text('Apple Calendar'),
                ),
                TextButton.icon(
                  key: const Key('calendar_sync_copy'),
                  onPressed: _busy ? null : _copy,
                  icon: const Icon(Icons.link, size: 18),
                  label: const Text('Copy link'),
                ),
              ],
            ),
            if (_error != null) ...[
              const SizedBox(height: 8),
              Text(_error!, style: TextStyle(color: KinbrainColors.warning)),
            ],
            const SizedBox(height: 6),
            Text(
              'Keep this link private: anyone with it can see the calendar.',
              style: TextStyle(fontSize: 11.5, color: KinbrainColors.inkMuted),
            ),
          ],
        ),
      ),
    );
  }
}
