import 'package:flutter/material.dart';

import '../../state/app_controller.dart';
import '../../theme/kinbrain_theme.dart';
import 'ai_key_screen.dart';
import 'backup_screen.dart';
import 'approval_mode_screen.dart';
import 'briefing_settings_screen.dart';
import 'calendar_links_screen.dart';
import 'email_screen.dart';
import 'mcp_tokens_screen.dart';
import 'people_screen.dart';
import 'profile_screen.dart';
import 'records_upkeep_screen.dart';
import 'security_screen.dart';
import '../../net/api_client.dart';

/// Hub for household admin screens. To add one, append a [_Entry] to
/// [_entries] using its brief key (e.g. `household_mcp`).
class HouseholdScreen extends StatelessWidget {
  const HouseholdScreen({super.key, required this.controller});

  final AppController controller;

  /// Grouped by what a parent reaches for: the family first, then what
  /// Kinbrain connects to, then settings most households never touch.
  List<(String, List<_Entry>)> get _groups => [
    (
      'Family',
      [
        _Entry(
          key: 'household_people',
          title: 'People',
          subtitle: 'Members, invites and web sign-ins',
          icon: Icons.group_outlined,
          builder: (_) => PeopleScreen(controller: controller),
        ),
        _Entry(
          key: 'household_profile',
          title: 'Household profile',
          subtitle: 'What $kAppName should know about you',
          icon: Icons.home_outlined,
          builder: (_) => ProfileScreen(controller: controller),
        ),
        _Entry(
          key: 'household_briefing',
          title: 'Daily briefing',
          subtitle: 'When it arrives and what it includes',
          icon: Icons.wb_sunny_outlined,
          builder: (_) => BriefingSettingsScreen(controller: controller),
        ),
        _Entry(
          key: 'household_approval',
          title: 'Approval mode',
          subtitle: 'When $kAppName asks before saving',
          icon: Icons.verified_user_outlined,
          builder: (_) => ApprovalModeScreen(controller: controller),
        ),
      ],
    ),
    (
      'Connections',
      [
        _Entry(
          key: 'household_calendar_links',
          title: 'Calendar links',
          subtitle: 'See $kAppName in Google or Apple Calendar',
          icon: Icons.event_outlined,
          builder: (_) => CalendarLinksScreen(controller: controller),
        ),
        _Entry(
          key: 'household_email',
          title: 'Email',
          subtitle: 'Forward school letters and bills to $kAppName',
          icon: Icons.mail_outline,
          builder: (_) => EmailScreen(controller: controller),
        ),
      ],
    ),
    (
      'Advanced',
      [
        _Entry(
          key: 'household_ai',
          title: 'AI key',
          subtitle: 'Use your own AI provider',
          icon: Icons.auto_awesome_outlined,
          builder: (_) => AiKeyScreen(controller: controller),
        ),
        _Entry(
          key: 'household_mcp',
          title: 'Connect other apps',
          subtitle: 'Let AI apps like Claude Desktop read $kAppName (MCP)',
          icon: Icons.key_outlined,
          builder: (_) => McpTokensScreen(controller: controller),
        ),
        _Entry(
          key: 'household_records',
          title: 'Records upkeep',
          subtitle: 'Merge duplicates and tidy up',
          icon: Icons.cleaning_services_outlined,
          builder: (_) => RecordsUpkeepScreen(controller: controller),
        ),
        _Entry(
          key: 'household_security',
          title: 'Security',
          subtitle: 'Vault, shred files, wipe household',
          icon: Icons.shield_outlined,
          builder: (_) => SecurityScreen(controller: controller),
        ),
        if (controller.isAdmin)
          _Entry(
            key: 'household_backup',
            title: 'Backup',
            subtitle: 'Download everything, or restore a backup',
            icon: Icons.backup_outlined,
            builder: (_) => BackupScreen(controller: controller),
          ),
      ],
    ),
  ];

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Household')),
      body: ListView(
        padding: EdgeInsets.fromLTRB(
          16,
          16,
          16,
          16 + MediaQuery.paddingOf(context).bottom,
        ),
        children: [
          for (final (heading, entries) in _groups) ...[
            Padding(
              padding: const EdgeInsets.fromLTRB(4, 12, 4, 8),
              child: Semantics(
                header: true,
                child: Text(
                  heading,
                  style: TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w700,
                    color: KinbrainColors.inkMuted,
                  ),
                ),
              ),
            ),
            Card(
              child: Column(
                children: [
                  for (var i = 0; i < entries.length; i++) ...[
                    if (i > 0) const Divider(height: 1, indent: 56),
                    ListTile(
                      key: Key(entries[i].key),
                      leading: Icon(entries[i].icon),
                      title: Text(entries[i].title),
                      subtitle: Text(entries[i].subtitle),
                      trailing: const Icon(Icons.chevron_right),
                      onTap: () async {
                        final entry = entries[i];
                        if (!context.mounted) return;
                        Navigator.of(
                          context,
                        ).push(MaterialPageRoute<void>(builder: entry.builder));
                      },
                    ),
                  ],
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _Entry {
  const _Entry({
    required this.key,
    required this.title,
    required this.subtitle,
    required this.icon,
    required this.builder,
  });

  final String key;
  final String title;
  final String subtitle;
  final IconData icon;
  final WidgetBuilder builder;
}
