import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../../net/api_client.dart';
import '../../net/models.dart';
import '../../state/app_controller.dart';
import '../load_error_view.dart';
import '../../theme/kinbrain_theme.dart';
import 'event_sheet.dart';

class CalendarScreen extends StatefulWidget {
  const CalendarScreen({super.key, required this.controller});

  final AppController controller;

  @override
  State<CalendarScreen> createState() => _CalendarScreenState();
}

class _CalendarScreenState extends State<CalendarScreen> {
  DateTime _focusedMonth = DateTime(DateTime.now().year, DateTime.now().month);
  DateTime _selectedDate = DateTime.now();
  List<CalendarEntry> _entries = const [];
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _loadMonth();
  }

  String _isoDate(DateTime d) => DateFormat('yyyy-MM-dd').format(d);

  Future<void> _loadMonth() async {
    final session = widget.controller.session;
    if (session == null) return;
    setState(() {
      _loading = true;
      _error = null;
    });
    final start = DateTime(_focusedMonth.year, _focusedMonth.month, 1);
    final end = DateTime(
      _focusedMonth.year,
      _focusedMonth.month + 1,
      0,
      23,
      59,
    );
    try {
      final items = await widget.controller.api.listCalendar(
        session.token,
        fromIso: start.toUtc().toIso8601String(),
        toIso: end.toUtc().toIso8601String(),
      );
      if (!mounted) return;
      setState(() {
        _entries = items;
        _loading = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = friendlyApiMessage(error);
      });
    }
  }

  Future<void> _openCreateSheet() async {
    final saved = await showEventSheet(
      context,
      controller: widget.controller,
      initialDate: _selectedDate,
    );
    if (saved) await _loadMonth();
  }

  Future<void> _openEditSheet(CalendarEntry entry) async {
    final saved = await showEventSheet(
      context,
      controller: widget.controller,
      existing: entry,
      initialDate: _selectedDate,
    );
    if (saved) await _loadMonth();
  }

  Future<void> _deleteEntry(CalendarEntry entry) async {
    final session = widget.controller.session;
    if (session == null) return;
    String? instanceDate;
    if (entry.isRecurring) {
      final scope = await askRepeatScope(context, 'Delete');
      if (scope == null) return;
      if (scope == 'one') instanceDate = entry.instanceDate ?? entry.dateKey;
    } else {
      final ok = await confirmDestructive(
        context,
        title: 'Delete "${entry.title}"?',
        message: 'It comes off the calendar for everyone.',
        action: 'Delete',
      );
      if (!ok) return;
    }
    try {
      await widget.controller.api.deleteCalendarEntry(
        session.token,
        entry.id,
        instanceDate: instanceDate,
      );
      await _loadMonth();
    } catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(friendlyApiMessage(error))));
    }
  }

  String _entryMeta(CalendarEntry entry) {
    final start = entry.localStart;
    final end = entry.allDay || entry.endAt == null
        ? null
        : DateTime.tryParse(entry.endAt!)?.toLocal();
    String t(DateTime d) => TimeOfDay.fromDateTime(d).format(context);
    final parts = <String>[
      if (entry.allDay)
        'All day'
      else if (start != null)
        end != null && end.isAfter(start) ? '${t(start)}–${t(end)}' : t(start),
      if (entry.kind != 'event')
        entry.kind[0].toUpperCase() + entry.kind.substring(1),
      if (entry.isRecurring) repeatSummary(entry),
      if (entry.location != null && entry.location!.isNotEmpty) entry.location!,
    ];
    return parts.join(' • ');
  }

  IconData _kindIcon(String kind) => switch (kind) {
    'deadline' => Icons.flag_outlined,
    'routine' => Icons.repeat,
    _ => Icons.event_outlined,
  };

  void _goToToday() {
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final monthChanged =
        _focusedMonth.year != today.year || _focusedMonth.month != today.month;
    setState(() {
      _selectedDate = today;
      _focusedMonth = DateTime(today.year, today.month);
    });
    if (monthChanged) _loadMonth();
  }

  Color _kindColor(String kind) {
    return switch (kind) {
      'deadline' => KinbrainColors.warning,
      'routine' => KinbrainColors.info,
      _ => KinbrainColors.primary,
    };
  }

  @override
  Widget build(BuildContext context) {
    final selectedKey = _isoDate(_selectedDate);
    final todayKey = _isoDate(DateTime.now());
    final entriesByDay = <String, List<CalendarEntry>>{};
    for (final e in _entries) {
      entriesByDay.putIfAbsent(e.dateKey, () => []).add(e);
    }
    final dayEntries = entriesByDay[selectedKey] ?? const [];
    final daysInMonth = DateUtils.getDaysInMonth(
      _focusedMonth.year,
      _focusedMonth.month,
    );
    final firstWeekday = DateTime(
      _focusedMonth.year,
      _focusedMonth.month,
      1,
    ).weekday; // 1=Mon

    return Scaffold(
      backgroundColor: Colors.transparent,
      floatingActionButton: FloatingActionButton.extended(
        key: const Key('calendar_add_fab'),
        heroTag: 'calendar_add_fab',
        backgroundColor: KinbrainColors.primary,
        foregroundColor: Colors.white,
        onPressed: _openCreateSheet,
        icon: const Icon(Icons.add),
        label: const Text('Add'),
      ),
      body: RefreshIndicator(
        onRefresh: _loadMonth,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(14, 10, 14, 88),
          children: [
            Row(
              children: [
                IconButton(
                  tooltip: 'Previous month',
                  onPressed: () {
                    setState(() {
                      _focusedMonth = DateTime(
                        _focusedMonth.year,
                        _focusedMonth.month - 1,
                      );
                    });
                    _loadMonth();
                  },
                  icon: const Icon(Icons.chevron_left),
                ),
                Expanded(
                  child: Text(
                    DateFormat('MMMM yyyy').format(_focusedMonth),
                    textAlign: TextAlign.center,
                    style: const TextStyle(
                      fontSize: 16,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
                IconButton(
                  tooltip: 'Next month',
                  onPressed: () {
                    setState(() {
                      _focusedMonth = DateTime(
                        _focusedMonth.year,
                        _focusedMonth.month + 1,
                      );
                    });
                    _loadMonth();
                  },
                  icon: const Icon(Icons.chevron_right),
                ),
                TextButton(
                  key: const Key('calendar_today_button'),
                  onPressed: selectedKey == todayKey ? null : _goToToday,
                  child: const Text('Today'),
                ),
              ],
            ),
            const SizedBox(height: 6),
            Card(
              child: Padding(
                padding: const EdgeInsets.all(10),
                child: Column(
                  children: [
                    Row(
                      children: const ['M', 'T', 'W', 'T', 'F', 'S', 'S']
                          .map(
                            (d) => Expanded(
                              child: Text(
                                d,
                                textAlign: TextAlign.center,
                                style: TextStyle(
                                  fontSize: 12,
                                  fontWeight: FontWeight.w600,
                                  color: KinbrainColors.inkMuted,
                                ),
                              ),
                            ),
                          )
                          .toList(),
                    ),
                    const SizedBox(height: 6),
                    GridView.builder(
                      shrinkWrap: true,
                      physics: const NeverScrollableScrollPhysics(),
                      gridDelegate:
                          const SliverGridDelegateWithFixedCrossAxisCount(
                            crossAxisCount: 7,
                            mainAxisExtent: 48,
                          ),
                      itemCount: (firstWeekday - 1) + daysInMonth,
                      itemBuilder: (context, index) {
                        if (index < firstWeekday - 1) {
                          return const SizedBox.shrink();
                        }
                        final day = index - (firstWeekday - 1) + 1;
                        final date = DateTime(
                          _focusedMonth.year,
                          _focusedMonth.month,
                          day,
                        );
                        final key = _isoDate(date);
                        final isSelected = key == selectedKey;
                        final isToday = key == todayKey;
                        final dayItems = entriesByDay[key] ?? const [];
                        final count = dayItems.length;

                        return Semantics(
                          button: true,
                          selected: isSelected,
                          label:
                              '${DateFormat('EEEE d MMMM').format(date)}'
                              '${isToday ? ', today' : ''}'
                              ', ${count == 0
                                  ? 'nothing on'
                                  : count == 1
                                  ? '1 thing on'
                                  : '$count things on'}',
                          excludeSemantics: true,
                          child: InkWell(
                            borderRadius: BorderRadius.circular(10),
                            onTap: () => setState(() => _selectedDate = date),
                            child: Container(
                              margin: const EdgeInsets.all(2),
                              decoration: BoxDecoration(
                                color: isSelected
                                    ? KinbrainColors.primary
                                    : Colors.transparent,
                                border: isToday && !isSelected
                                    ? Border.all(
                                        color: KinbrainColors.accent,
                                        width: 1.5,
                                      )
                                    : null,
                                borderRadius: BorderRadius.circular(10),
                              ),
                              child: Column(
                                mainAxisAlignment: MainAxisAlignment.center,
                                children: [
                                  Text(
                                    '$day',
                                    style: TextStyle(
                                      fontSize: 13,
                                      fontWeight: isSelected
                                          ? FontWeight.w700
                                          : FontWeight.w500,
                                      color: isSelected
                                          ? Colors.white
                                          : KinbrainColors.ink,
                                    ),
                                  ),
                                  if (dayItems.isNotEmpty)
                                    Row(
                                      mainAxisAlignment:
                                          MainAxisAlignment.center,
                                      children: dayItems
                                          .take(3)
                                          .map(
                                            (e) => Container(
                                              width: 5,
                                              height: 5,
                                              margin:
                                                  const EdgeInsets.symmetric(
                                                    horizontal: 1,
                                                    vertical: 2,
                                                  ),
                                              decoration: BoxDecoration(
                                                // Deadlines are squares, so the
                                                // kind isn't told by colour alone.
                                                shape: e.kind == 'deadline'
                                                    ? BoxShape.rectangle
                                                    : BoxShape.circle,
                                                color: isSelected
                                                    ? Colors.white
                                                    : _kindColor(e.kind),
                                              ),
                                            ),
                                          )
                                          .toList(),
                                    ),
                                ],
                              ),
                            ),
                          ),
                        );
                      },
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 16),
            Text(
              DateFormat('EEEE, d MMMM').format(_selectedDate),
              style: TextStyle(
                fontSize: 15,
                fontWeight: FontWeight.w700,
                color: KinbrainColors.ink,
              ),
            ),
            const SizedBox(height: 8),
            if (_loading)
              const Padding(
                padding: EdgeInsets.all(24),
                child: Center(child: CircularProgressIndicator()),
              )
            else if (_error != null)
              LoadErrorView(
                message: _error!,
                onRetry: _loadMonth,
                pullHandledByParent: true,
              )
            else if (dayEntries.isEmpty)
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Text(
                    'Nothing scheduled for ${DateFormat('d MMM').format(_selectedDate)}.',
                    style: TextStyle(color: KinbrainColors.inkMuted),
                  ),
                ),
              )
            else
              ...dayEntries.map(
                (entry) => Padding(
                  padding: const EdgeInsets.only(bottom: 10),
                  child: Card(
                    child: ListTile(
                      onTap: () => _openEditSheet(entry),
                      // The kind is also in the text below, so the icon
                      // stays out of what screen readers announce.
                      leading: ExcludeSemantics(
                        child: Icon(
                          _kindIcon(entry.kind),
                          color: _kindColor(entry.kind),
                        ),
                      ),
                      title: Text(
                        entry.title,
                        style: const TextStyle(fontWeight: FontWeight.w600),
                      ),
                      subtitle: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            _entryMeta(entry),
                            style: TextStyle(
                              fontSize: 13,
                              color: KinbrainColors.inkMuted,
                            ),
                          ),
                          if (entry.kind != 'deadline' ||
                              entry.links.isNotEmpty)
                            Padding(
                              padding: const EdgeInsets.only(top: 4),
                              child: Wrap(
                                spacing: 6,
                                runSpacing: 4,
                                children: linkChipTexts(entry)
                                    .map(
                                      (text) => Container(
                                        padding: const EdgeInsets.symmetric(
                                          horizontal: 6,
                                          vertical: 2,
                                        ),
                                        decoration: BoxDecoration(
                                          color: KinbrainColors.surfaceAlt,
                                          borderRadius: BorderRadius.circular(
                                            6,
                                          ),
                                        ),
                                        child: Text(
                                          text,
                                          style: const TextStyle(fontSize: 12),
                                        ),
                                      ),
                                    )
                                    .toList(),
                              ),
                            ),
                        ],
                      ),
                      trailing: IconButton(
                        tooltip: 'Delete ${entry.title}',
                        icon: Icon(
                          Icons.delete_outline,
                          size: 20,
                          color: KinbrainColors.inkMuted,
                        ),
                        onPressed: () => _deleteEntry(entry),
                      ),
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

/// Chip texts for an entry's links: people by name ("Whole household" when an
/// event or routine is for nobody in particular), other links as
/// "Needs: Goggles" or "With: Grandma Jean".
List<String> linkChipTexts(CalendarEntry entry) {
  final out = <String>[];
  final people = entry.links.where(
    (l) => l.isPerson && attendanceRelations.contains(l.relation),
  );
  if (people.isEmpty && entry.kind != 'deadline') out.add('Whole household');
  for (final l in people) {
    final name = l.label ?? l.nodeId;
    out.add(l.relation == 'DRIVES_TO' ? '$name driving' : name);
  }
  for (final l in entry.links) {
    if (l.isPerson && attendanceRelations.contains(l.relation)) continue;
    out.add('${_relationWord(l.relation)}: ${l.label ?? l.nodeId}');
  }
  return out;
}

String _relationWord(String relation) => switch (relation) {
  'REQUIRES' => 'Needs',
  'LOCATED_AT' => 'At',
  'ABOUT' => 'With',
  'PROVES' => 'Source',
  _ =>
    relation.isEmpty
        ? ''
        : relation[0].toUpperCase() +
              relation.substring(1).toLowerCase().replaceAll('_', ' '),
};
