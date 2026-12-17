import 'package:flutter/material.dart';

import '../net/api_client.dart';
import '../../net/tidy_models.dart';
import '../../state/app_controller.dart';
import '../../theme/kinbrain_logo.dart';
import '../../theme/kinbrain_theme.dart';
import '../../theme/layout.dart';
import 'brain/brain_screen.dart';
import 'calendar/calendar_screen.dart';
import 'chat/chat_screen.dart';
import 'settings/settings_screen.dart';
import 'settings/tidy_queue_screen.dart';
import 'todos/todos_screen.dart';

class HomeShell extends StatefulWidget {
  const HomeShell({super.key, required this.controller});

  final AppController controller;

  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> {
  int _tabIndex = 0;
  final _chatKey = GlobalKey<ChatScreenState>();
  // Keeps Calendar/To-dos/Brain state when the layout switches wide/narrow.
  final _stackKey = GlobalKey();
  int _tidyWaiting = 0;
  bool _showTidyBanner = false;

  @override
  void initState() {
    super.initState();
    _refreshTidy();
  }

  /// Quietly asks how many tidy-up cards are waiting. Any failure means no banner.
  Future<void> _refreshTidy() async {
    final session = widget.controller.session;
    if (session == null) return;
    try {
      final waiting = await widget.controller.api.tidySummary(session.token);
      final dismissed = await widget.controller.storage.readTidyDismissal();
      if (!mounted) return;
      setState(() {
        _tidyWaiting = waiting;
        _showTidyBanner = shouldShowTidyBanner(
          waiting: waiting,
          dismissed: dismissed,
          now: DateTime.now(),
        );
      });
    } catch (_) {
      if (!mounted) return;
      setState(() => _showTidyBanner = false);
    }
  }

  Future<void> _openTidy() async {
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => TidyQueueScreen(controller: widget.controller),
      ),
    );
    if (mounted) _refreshTidy();
  }

  Future<void> _closeTidyBanner() async {
    final count = _tidyWaiting;
    setState(() => _showTidyBanner = false);
    await widget.controller.storage.writeTidyDismissal(
      TidyDismissal(count: count, at: DateTime.now()),
    );
  }

  Widget _tidyBanner() => Material(
    key: const Key('tidy_banner'),
    color: KinbrainColors.primarySoft,
    child: Padding(
      padding: const EdgeInsets.only(left: 16, right: 4),
      child: Row(
        children: [
          Expanded(
            child: Text(
              '$_tidyWaiting quick things to tidy up',
              style: const TextStyle(fontWeight: FontWeight.w600),
            ),
          ),
          TextButton(onPressed: _openTidy, child: const Text('Start')),
          IconButton(
            key: const Key('tidy_banner_close'),
            tooltip: 'Not now',
            icon: const Icon(Icons.close, size: 20),
            onPressed: _closeTidyBanner,
          ),
        ],
      ),
    ),
  );

  @override
  Widget build(BuildContext context) {
    final pages = [
      ChatScreen(key: _chatKey, controller: widget.controller),
      CalendarScreen(controller: widget.controller),
      TodosScreen(controller: widget.controller),
      BrainScreen(controller: widget.controller),
    ];

    return LayoutBuilder(
      builder: (context, constraints) {
        final wide = constraints.maxWidth >= kRailBreakpoint;
        final stack = IndexedStack(
          key: _stackKey,
          index: _tabIndex,
          children: pages,
        );
        return Scaffold(
          appBar: AppBar(
            titleSpacing: 16,
            title: const Row(
              children: [
                KinbrainLogo(size: 30),
                SizedBox(width: 10),
                Flexible(
                  child: Text(
                    kAppName,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontWeight: FontWeight.w800),
                  ),
                ),
              ],
            ),
            actions: [
              if (_tabIndex == 0)
                TextButton(
                  key: const Key('chat_clear_button'),
                  onPressed: () => _chatKey.currentState?.clearChat(),
                  child: const Text('Clear'),
                ),
              IconButton(
                key: const Key('home_settings_button'),
                tooltip: 'Household & Account',
                icon: CircleAvatar(
                  radius: 16,
                  backgroundColor: KinbrainColors.primarySoft,
                  child: Text(
                    _initial(widget.controller.session?.email),
                    style: TextStyle(
                      color: KinbrainColors.accent,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
                onPressed: () {
                  Navigator.of(context).push(
                    MaterialPageRoute<void>(
                      builder: (_) =>
                          SettingsScreen(controller: widget.controller),
                    ),
                  );
                },
              ),
            ],
          ),
          body: Column(
            children: [
              if (_showTidyBanner) _tidyBanner(),
              Expanded(
                child: wide
                    ? Row(
                        children: [
                          NavigationRail(
                            selectedIndex: _tabIndex,
                            onDestinationSelected: (i) =>
                                setState(() => _tabIndex = i),
                            labelType: NavigationRailLabelType.all,
                            destinations: [
                              for (final d in _destinations)
                                NavigationRailDestination(
                                  icon: d.icon,
                                  selectedIcon: d.selectedIcon,
                                  label: Text(d.label),
                                ),
                            ],
                          ),
                          const VerticalDivider(width: 1),
                          Expanded(
                            child: Center(
                              child: ConstrainedBox(
                                constraints: const BoxConstraints(
                                  maxWidth: kContentMaxWidth,
                                ),
                                child: stack,
                              ),
                            ),
                          ),
                        ],
                      )
                    : stack,
              ),
            ],
          ),
          bottomNavigationBar: wide
              ? null
              : NavigationBar(
                  selectedIndex: _tabIndex,
                  onDestinationSelected: (i) => setState(() => _tabIndex = i),
                  destinations: _destinations,
                ),
        );
      },
    );
  }
}

const _destinations = <NavigationDestination>[
  NavigationDestination(
    icon: Icon(Icons.chat_bubble_outline),
    selectedIcon: Icon(Icons.chat_bubble),
    label: 'Chat',
  ),
  NavigationDestination(
    icon: Icon(Icons.calendar_month_outlined),
    selectedIcon: Icon(Icons.calendar_month),
    label: 'Calendar',
  ),
  NavigationDestination(
    icon: Icon(Icons.checklist_outlined),
    selectedIcon: Icon(Icons.checklist),
    label: 'To-dos',
  ),
  NavigationDestination(
    icon: Icon(Icons.hub_outlined),
    selectedIcon: Icon(Icons.hub),
    label: 'Brain',
  ),
];

String _initial(String? email) {
  final e = (email ?? '').trim();
  return e.isEmpty ? '?' : e[0].toUpperCase();
}
