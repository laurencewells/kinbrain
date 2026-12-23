import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter/material.dart';

import '../../net/api_client.dart';
import '../../net/models.dart';
import '../../net/push_bridge.dart';
import '../../state/app_controller.dart';
import '../../theme/kinbrain_logo.dart';
import '../../theme/kinbrain_theme.dart';
import '../household/household_screen.dart';
import 'calendar_sync_card.dart';
import 'reported_mistakes_screen.dart';
import 'tidy_queue_screen.dart';

class SettingsScreen extends StatefulWidget {
  const SettingsScreen({
    super.key,
    required this.controller,
    this.showPushCardForTest = false,
    this.pickIconBytes,
  });

  final AppController controller;
  final bool showPushCardForTest;
  final Future<Uint8List?> Function()? pickIconBytes;

  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen> {
  String? _briefingPreview;
  bool _loadingBriefing = false;
  int? _tidyWaiting;
  bool _savingChannel = false;
  bool _savingTheme = false;
  bool _savingIcon = false;

  PushConfig? _pushConfig;
  PushBrowserStatus? _pushStatus;
  bool _pushBusy = false;
  bool _testingPush = false;

  @override
  void initState() {
    super.initState();
    _loadTidyCount();
    _loadPushState();
  }

  Future<void> _loadPushState() async {
    final session = widget.controller.session;
    if (session == null) return;
    try {
      final results = await Future.wait<Object?>([
        widget.controller.api.getPushConfig(session.token),
        widget.controller.pushBridge.status(),
      ]);
      if (!mounted) return;
      setState(() {
        _pushConfig = results[0] as PushConfig;
        _pushStatus = results[1] as PushBrowserStatus;
      });
    } catch (_) {
      // Leave push card hidden if server doesn't expose push config.
    }
  }

  /// Must invoke `pushBridge.subscribe` BEFORE any network await so Safari and
  /// Firefox keep the browser notification prompt inside the user gesture.
  Future<void> _togglePush(bool enable) async {
    final session = widget.controller.session;
    final config = _pushConfig;
    if (session == null || config == null || _pushBusy) return;
    if (enable) {
      final vapidKey = config.vapidPublicKey;
      if (vapidKey == null || vapidKey.isEmpty) return;
      // Trigger browser permission + subscribe synchronously inside the tap gesture.
      final subFuture = widget.controller.pushBridge.subscribe(vapidKey);
      setState(() => _pushBusy = true);
      try {
        final outcome = await subFuture;
        if (!outcome.ok ||
            outcome.endpoint == null ||
            outcome.p256dh == null ||
            outcome.auth == null) {
          final refreshed = await widget.controller.pushBridge.status();
          if (!mounted) return;
          setState(() => _pushStatus = refreshed);
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text(
                outcome.error ?? 'Could not enable push notifications.',
              ),
            ),
          );
          return;
        }
        final count = await widget.controller.api.subscribePush(
          session.token,
          endpoint: outcome.endpoint!,
          p256dh: outcome.p256dh!,
          auth: outcome.auth!,
        );
        final refreshed = await widget.controller.pushBridge.status();
        if (!mounted) return;
        setState(() {
          _pushStatus = refreshed;
          _pushConfig = PushConfig(
            enabled: config.enabled,
            vapidPublicKey: config.vapidPublicKey,
            subscribedCount: count,
          );
        });
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Push notifications enabled on this device.')),
        );
      } catch (error) {
        if (!mounted) return;
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(friendlyApiMessage(error))));
      } finally {
        if (mounted) setState(() => _pushBusy = false);
      }
    } else {
      setState(() => _pushBusy = true);
      try {
        final prevEndpoint = _pushStatus?.endpoint;
        final outcome = await widget.controller.pushBridge.unsubscribe();
        final endpoint = outcome.endpoint ?? prevEndpoint;
        int nextCount = config.subscribedCount;
        if (endpoint != null && endpoint.isNotEmpty) {
          nextCount = await widget.controller.api.unsubscribePush(
            session.token,
            endpoint,
          );
        }
        final refreshed = await widget.controller.pushBridge.status();
        if (!mounted) return;
        setState(() {
          _pushStatus = refreshed;
          _pushConfig = PushConfig(
            enabled: config.enabled,
            vapidPublicKey: config.vapidPublicKey,
            subscribedCount: nextCount,
          );
        });
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Push notifications turned off on this device.')),
        );
      } catch (error) {
        if (!mounted) return;
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(friendlyApiMessage(error))));
      } finally {
        if (mounted) setState(() => _pushBusy = false);
      }
    }
  }

  Future<void> _sendTestPush() async {
    final session = widget.controller.session;
    if (session == null || _testingPush) return;
    setState(() => _testingPush = true);
    try {
      final res = await widget.controller.api.sendTestPush(session.token);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            res.delivered > 0
                ? 'Test notification sent.'
                : 'Could not deliver the test notification. Try turning push off and on again.',
          ),
        ),
      );
    } catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(friendlyApiMessage(error))));
    } finally {
      if (mounted) setState(() => _testingPush = false);
    }
  }

  Future<void> _selectTheme(KinbrainThemePreset preset) async {
    if (_savingTheme || widget.controller.themePreset == preset) return;
    setState(() => _savingTheme = true);
    try {
      await widget.controller.setTheme(preset);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Theme set to ${preset.label}.')),
      );
    } catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(friendlyApiMessage(error))));
    } finally {
      if (mounted) setState(() => _savingTheme = false);
    }
  }

  Future<void> _uploadIcon() async {
    if (_savingIcon) return;
    Uint8List? bytes;
    if (widget.pickIconBytes != null) {
      bytes = await widget.pickIconBytes!();
    } else {
      final files = await FilePicker.pickFiles(
        type: FileType.custom,
        allowedExtensions: const ['png', 'jpg', 'jpeg', 'webp'],
      );
      if (files.isEmpty) return;
      bytes = await files.first.readAsBytes();
    }
    if (bytes == null || bytes.isEmpty) return;
    if (bytes.lengthInBytes > 256 * 1024) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Please choose an icon image of 256 KB or smaller.'),
        ),
      );
      return;
    }
    setState(() => _savingIcon = true);
    try {
      await widget.controller.uploadCustomIcon(bytes);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Custom household icon updated.')),
      );
    } catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(friendlyApiMessage(error))));
    } finally {
      if (mounted) setState(() => _savingIcon = false);
    }
  }

  Future<void> _resetIcon() async {
    if (_savingIcon) return;
    setState(() => _savingIcon = true);
    try {
      await widget.controller.resetCustomIcon();
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Icon reset to default.')),
      );
    } catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(friendlyApiMessage(error))));
    } finally {
      if (mounted) setState(() => _savingIcon = false);
    }
  }

  Widget _buildAppearanceCard() {
    final activePreset = widget.controller.themePreset;
    final hasCustomIcon = widget.controller.hasCustomIcon;
    return Card(
      key: const Key('settings_appearance_card'),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              'Appearance',
              style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600),
            ),
            const SizedBox(height: 4),
            Text(
              'Choose a colour theme and optional icon for your household.',
              style: TextStyle(fontSize: 13, color: KinbrainColors.inkMuted),
            ),
            const SizedBox(height: 12),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                for (final preset in KinbrainThemePreset.values)
                  ChoiceChip(
                    key: Key('theme_chip_${preset.id}'),
                    selected: activePreset == preset,
                    onSelected: _savingTheme ? null : (_) => _selectTheme(preset),
                    avatar: Container(
                      width: 14,
                      height: 14,
                      decoration: BoxDecoration(
                        color: preset.swatch,
                        shape: BoxShape.circle,
                      ),
                    ),
                    label: Text(preset.label),
                  ),
              ],
            ),
            const SizedBox(height: 16),
            Row(
              children: [
                KinbrainLogo(
                  size: 48,
                  customBytes: widget.controller.customIconBytes,
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      OutlinedButton.icon(
                        key: const Key('appearance_upload_icon'),
                        onPressed: _savingIcon ? null : _uploadIcon,
                        icon: const Icon(Icons.upload_outlined, size: 18),
                        label: Text(
                          _savingIcon ? 'Saving…' : 'Upload icon',
                        ),
                      ),
                      if (hasCustomIcon)
                        TextButton(
                          key: const Key('appearance_reset_icon'),
                          onPressed: _savingIcon ? null : _resetIcon,
                          child: const Text('Reset'),
                        ),
                    ],
                  ),
                ),
              ],
            ),
            const SizedBox(height: 6),
            Text(
              'PNG, JPEG, or WebP (square image, up to 256 KB).',
              style: TextStyle(fontSize: 12, color: KinbrainColors.inkMuted),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildPushCard() {
    final status = _pushStatus!;
    final config = _pushConfig!;
    return Card(
      key: const Key('settings_push_card'),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              'Push notifications',
              style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600),
            ),
            const SizedBox(height: 4),
            Text(
              'Get pinged for your daily briefing and reminders on this device. Lock-screen previews stay generic for privacy.',
              style: TextStyle(fontSize: 13, color: KinbrainColors.inkMuted),
            ),
            const SizedBox(height: 12),
            if (status.needsHomeScreen)
              Text(
                'On iPhone or iPad, tap Share → Add to Home Screen, then open the installed app to turn on notifications.',
                key: const Key('push_homescreen_hint'),
                style: TextStyle(fontSize: 13, color: KinbrainColors.inkMuted),
              )
            else if (!status.supported)
              Text(
                'This browser does not support Web Push notifications.',
                key: const Key('push_unsupported_hint'),
                style: TextStyle(fontSize: 13, color: KinbrainColors.inkMuted),
              )
            else if (status.permission == 'denied')
              Text(
                'Notifications are blocked in your browser settings for this site.',
                key: const Key('push_denied_hint'),
                style: TextStyle(fontSize: 13, color: KinbrainColors.warning),
              )
            else ...[
              SwitchListTile(
                key: const Key('push_enable_switch'),
                contentPadding: EdgeInsets.zero,
                title: const Text('Enable on this device'),
                subtitle: Text(
                  status.subscribed
                      ? 'Enabled on this browser${config.subscribedCount > 1 ? ' (${config.subscribedCount} devices active)' : ''}'
                      : 'Off on this browser',
                ),
                value: status.subscribed,
                onChanged: _pushBusy ? null : _togglePush,
              ),
              if (status.subscribed) ...[
                const SizedBox(height: 4),
                OutlinedButton.icon(
                  key: const Key('push_test_button'),
                  onPressed: _testingPush || _pushBusy ? null : _sendTestPush,
                  icon: const Icon(Icons.notifications_active_outlined, size: 18),
                  label: Text(
                    _testingPush ? 'Sending…' : 'Send test notification',
                  ),
                ),
              ],
            ],
          ],
        ),
      ),
    );
  }

  Future<void> _loadTidyCount() async {
    final session = widget.controller.session;
    if (session == null) return;
    try {
      final n = await widget.controller.api.tidySummary(session.token);
      if (!mounted) return;
      setState(() => _tidyWaiting = n);
    } catch (_) {
      // The tile just shows its plain subtitle.
    }
  }

  String _channelLabel(String channel) => switch (channel) {
    'app' => 'In the app (Chat)',
    'telegram' => 'Telegram (not E2E encrypted)',
    'none' => 'Off (preview only)',
    _ => channel,
  };

  Future<void> _setPrimaryChannel(String? channel) async {
    final session = widget.controller.session;
    if (session == null || _savingChannel) return;
    setState(() => _savingChannel = true);
    try {
      await widget.controller.api.setPrimaryChannel(session.token, channel);
      await widget.controller.refreshOverview();
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            channel == 'none'
                ? 'Daily briefings muted for you.'
                : 'Primary channel set to ${_channelLabel(channel ?? '')}.',
          ),
        ),
      );
    } catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(friendlyApiMessage(error))));
    } finally {
      if (mounted) setState(() => _savingChannel = false);
    }
  }

  Future<void> _loadBriefing() async {
    final session = widget.controller.session;
    if (session == null) return;
    setState(() => _loadingBriefing = true);
    try {
      final text = await widget.controller.api.getBriefingPreview(
        session.token,
      );
      if (!mounted) return;
      setState(() {
        _briefingPreview = text;
        _loadingBriefing = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _loadingBriefing = false);
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(friendlyApiMessage(error))));
    }
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: widget.controller,
      builder: (context, _) {
        final session = widget.controller.session;
        final overview = widget.controller.overview;

        return Scaffold(
          appBar: AppBar(title: const Text('Household & Account')),
          body: ListView(
            padding: EdgeInsets.fromLTRB(
              16,
              16,
              16,
              16 + MediaQuery.paddingOf(context).bottom,
            ),
            children: [
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Signed in as',
                        style: TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.w600,
                          color: KinbrainColors.inkMuted,
                        ),
                      ),
                      const SizedBox(height: 6),
                      Text(
                        session?.email ?? '',
                        style: const TextStyle(
                          fontSize: 16,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        '${(overview?.role ?? session?.role) == 'admin' ? "You run" : "You're a member of"} '
                        'the ${householdName(session?.familyId ?? '')} household.',
                        style: TextStyle(
                          fontSize: 14,
                          color: KinbrainColors.inkMuted,
                        ),
                      ),
                      if (overview != null) ...[
                        const SizedBox(height: 4),
                        Text(
                          'Daily briefing at '
                          '${TimeOfDay(hour: overview.briefingHour, minute: overview.briefingMinute).format(context)}'
                          ' (${timezoneCity(overview.timezone)} time)',
                          style: TextStyle(
                            fontSize: 14,
                            color: KinbrainColors.inkMuted,
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
              ),
              if (widget.controller.isAdmin &&
                  widget.controller.adminApi != null) ...[
                const SizedBox(height: 16),
                Card(
                  child: ListTile(
                    key: const Key('settings_household'),
                    title: const Text('Household'),
                    subtitle: const Text('People, invites and settings'),
                    trailing: const Icon(Icons.chevron_right),
                    onTap: () => Navigator.of(context).push(
                      MaterialPageRoute<void>(
                        builder: (_) =>
                            HouseholdScreen(controller: widget.controller),
                      ),
                    ),
                  ),
                ),
              ],
              const SizedBox(height: 16),
              Card(
                child: ListTile(
                  key: const Key('settings_tidy_up'),
                  leading: const Icon(Icons.auto_fix_high_outlined),
                  title: const Text('Tidy up'),
                  subtitle: Text(
                    _tidyWaiting == null
                        ? 'Quick fixes for your household'
                        : _tidyWaiting == 0
                        ? 'All tidy'
                        : '$_tidyWaiting waiting',
                  ),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () async {
                    await Navigator.of(context).push(
                      MaterialPageRoute<void>(
                        builder: (_) =>
                            TidyQueueScreen(controller: widget.controller),
                      ),
                    );
                    _loadTidyCount();
                  },
                ),
              ),
              if (widget.controller.isAdmin) ...[
                const SizedBox(height: 16),
                Card(
                  child: ListTile(
                    key: const Key('settings_reported_mistakes'),
                    leading: const Icon(Icons.thumb_down_outlined),
                    title: const Text('Reported mistakes'),
                    subtitle: const Text(
                      'What people flagged that $kAppName got wrong',
                    ),
                    trailing: const Icon(Icons.chevron_right),
                    onTap: () => Navigator.of(context).push(
                      MaterialPageRoute<void>(
                        builder: (_) => ReportedMistakesScreen(
                          controller: widget.controller,
                        ),
                      ),
                    ),
                  ),
                ),
              ],
              if (overview != null && overview.linkedChannels.isNotEmpty) ...[
                const SizedBox(height: 16),
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text(
                          'Briefing & notifications channel',
                          style: TextStyle(
                            fontSize: 15,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                        const SizedBox(height: 4),
                        Text(
                          'Choose where $kAppName sends your daily briefing and personal reminders.',
                          style: TextStyle(
                            fontSize: 13,
                            color: KinbrainColors.inkMuted,
                          ),
                        ),
                        const SizedBox(height: 12),
                        DropdownButtonFormField<String>(
                          key: const Key('primary_channel_dropdown'),
                          initialValue:
                              overview.primaryChannel ??
                              overview.linkedChannels.first,
                          decoration: const InputDecoration(
                            labelText: 'Primary channel',
                          ),
                          items: [
                            for (final ch in overview.linkedChannels)
                              DropdownMenuItem(
                                value: ch,
                                child: Text(_channelLabel(ch)),
                              ),
                            const DropdownMenuItem(
                              value: 'none',
                              child: Text('Off (preview only)'),
                            ),
                          ],
                          onChanged: _savingChannel
                              ? null
                              : (v) {
                                  if (v != null) _setPrimaryChannel(v);
                                },
                        ),
                        if (overview.linkedChannels.contains('telegram')) ...[
                          const SizedBox(height: 8),
                          Text(
                            'Note: Telegram bots are cloud-encrypted, not end-to-end encrypted — Telegram servers can read bot messages. Keep briefings in the app if you prefer not to send household summaries through Telegram.',
                            style: TextStyle(
                              fontSize: 12,
                              color: KinbrainColors.inkMuted,
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                ),
              ],
              if (_pushConfig != null &&
                  _pushConfig!.enabled &&
                  _pushStatus != null &&
                  (kIsWeb ||
                      widget.showPushCardForTest ||
                      _pushStatus!.supported ||
                      _pushStatus!.needsHomeScreen ||
                      _pushStatus!.permission == 'denied')) ...[
                const SizedBox(height: 16),
                _buildPushCard(),
              ],
              if (widget.controller.isAdmin) ...[
                const SizedBox(height: 16),
                _buildAppearanceCard(),
              ],
              const SizedBox(height: 16),
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          const Expanded(
                            child: Text(
                              'Daily briefing preview',
                              style: TextStyle(
                                fontSize: 15,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                          ),
                          OutlinedButton(
                            onPressed: _loadingBriefing ? null : _loadBriefing,
                            child: Text(
                              _loadingBriefing ? 'Loading...' : 'Preview',
                            ),
                          ),
                        ],
                      ),
                      if (_briefingPreview != null) ...[
                        const SizedBox(height: 12),
                        Container(
                          width: double.infinity,
                          padding: const EdgeInsets.all(12),
                          decoration: BoxDecoration(
                            color: KinbrainColors.canvas,
                            borderRadius: BorderRadius.circular(10),
                            border: Border.all(color: KinbrainColors.border),
                          ),
                          // SelectableText reaches screen readers as an empty
                          // text box, so label it with the text itself.
                          child: Semantics(
                            label: _briefingPreview!,
                            excludeSemantics: true,
                            child: SelectableText(
                              _briefingPreview!,
                              style: const TextStyle(
                                fontSize: 13.5,
                                height: 1.45,
                              ),
                            ),
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 16),
              CalendarSyncCard(controller: widget.controller),
              const SizedBox(height: 24),
              OutlinedButton.icon(
                key: const Key('settings_sign_out_button'),
                onPressed: () async {
                  // KinbrainApp drops this route when the session ends.
                  await widget.controller.signOut();
                },
                icon: Icon(Icons.logout, color: KinbrainColors.warning),
                label: Text(
                  'Sign out',
                  style: TextStyle(color: KinbrainColors.warning),
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}

/// "hartley" -> "Hartley", "the-smiths" -> "The Smiths".
String householdName(String familyId) {
  final words = familyId
      .split(RegExp(r'[-_\s]+'))
      .where((w) => w.isNotEmpty)
      .map((w) => w[0].toUpperCase() + w.substring(1))
      .toList();
  return words.isEmpty ? 'your' : words.join(' ');
}

/// "Europe/London" -> "London", "America/New_York" -> "New York".
String timezoneCity(String tz) => tz.split('/').last.replaceAll('_', ' ');
