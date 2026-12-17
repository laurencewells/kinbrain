import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:intl/intl.dart';

import '../../net/api_client.dart';
import '../../net/models.dart';
import '../../state/app_controller.dart';
import '../../theme/kinbrain_theme.dart';
import '../../theme/layout.dart';
import '../load_error_view.dart';

/// Timed and recurring household reminders view, shown inside the To-dos tab's
/// segmented switcher (`To-dos | Reminders | Shopping`).
class RemindersView extends StatefulWidget {
  const RemindersView({
    super.key,
    required this.controller,
    this.members = const AssignableMembers(members: []),
  });

  final AppController controller;
  final AssignableMembers members;

  @override
  State<RemindersView> createState() => _RemindersViewState();
}

class _RemindersViewState extends State<RemindersView> {
  String _filter = 'upcoming'; // 'upcoming' | 'done'
  List<ReminderItem> _reminders = const [];
  AssignableMembers _members = const AssignableMembers(members: []);
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _members = widget.members;
    _load();
    if (_members.members.isEmpty) {
      _loadMembers();
    }
  }

  @override
  void didUpdateWidget(covariant RemindersView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.members.members.isNotEmpty &&
        widget.members != oldWidget.members) {
      _members = widget.members;
    }
  }

  Future<void> _loadMembers() async {
    final session = widget.controller.session;
    if (session == null) return;
    try {
      final members = await widget.controller.assignableMembers();
      if (!mounted) return;
      setState(() => _members = members);
    } catch (_) {
      // Fall back to person IDs if member lookup fails.
    }
  }

  Future<void> _load({bool quiet = false}) async {
    final session = widget.controller.session;
    if (session == null) return;
    if (!quiet) {
      setState(() {
        _loading = true;
        _error = null;
      });
    }
    try {
      final items = await widget.controller.api.listReminders(
        session.token,
        status: _filter == 'done' ? 'done' : 'upcoming',
      );
      if (!mounted) return;
      setState(() {
        _reminders = items;
        _loading = false;
        _error = null;
      });
    } catch (error) {
      if (!mounted) return;
      if (quiet) {
        _snack(friendlyApiMessage(error));
        return;
      }
      setState(() {
        _loading = false;
        _error = friendlyApiMessage(error);
      });
    }
  }

  void _snack(String text) {
    final messenger = ScaffoldMessenger.of(context);
    messenger.hideCurrentSnackBar();
    messenger.showSnackBar(
      SnackBar(content: Text(text), duration: const Duration(seconds: 4)),
    );
  }

  String _recipientLabel(String? personId) {
    if (personId == null || personId.isEmpty) return 'Household';
    for (final m in _members.members) {
      if (m.personId == personId) {
        return m.label.split(' ').first;
      }
    }
    return personId.replaceFirst('person:', '');
  }

  String _repeatLabel(String? rrule) {
    if (rrule == null || rrule.isEmpty) return '';
    final upper = rrule.toUpperCase();
    if (upper.contains('FREQ=DAILY')) return 'Daily';
    if (upper.contains('BYDAY=MO,TU,WE,TH,FR')) return 'Weekdays';
    if (upper.contains('FREQ=WEEKLY')) return 'Weekly';
    if (upper.contains('FREQ=MONTHLY')) return 'Monthly';
    if (upper.contains('FREQ=YEARLY')) return 'Yearly';
    return 'Repeats';
  }

  String _formatWhen(ReminderItem r) {
    final dt = r.fireDateTime;
    if (dt == null) return r.localTime;
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final day = DateTime(dt.year, dt.month, dt.day);
    final timeStr = DateFormat('HH:mm').format(dt);
    if (day == today) return 'Today $timeStr';
    if (day == today.add(const Duration(days: 1))) return 'Tomorrow $timeStr';
    return '${DateFormat('EEE d MMM').format(dt)} · $timeStr';
  }

  bool _isToday(ReminderItem r) {
    final dt = r.fireDateTime;
    if (dt == null) return false;
    final now = DateTime.now();
    return dt.year == now.year && dt.month == now.month && dt.day == now.day;
  }

  Future<void> _markDone(ReminderItem r) async {
    final session = widget.controller.session;
    if (session == null) return;
    HapticFeedback.lightImpact();
    try {
      final updated = await widget.controller.api.completeReminder(
        session.token,
        r.id,
      );
      if (!mounted) return;
      _snack(
        updated.isRecurring && updated.isScheduled
            ? 'Done: ${r.title} (next ${_formatWhen(updated)})'
            : 'Done: ${r.title}',
      );
      await _load(quiet: true);
    } catch (error) {
      if (!mounted) return;
      _snack(friendlyApiMessage(error));
    }
  }

  Future<void> _snooze(
    ReminderItem r, {
    int? minutes,
    bool untilTomorrow = false,
  }) async {
    final session = widget.controller.session;
    if (session == null) return;
    HapticFeedback.lightImpact();
    try {
      final updated = await widget.controller.api.snoozeReminder(
        session.token,
        r.id,
        minutes: minutes,
        untilTomorrow: untilTomorrow,
      );
      if (!mounted) return;
      _snack('Snoozed "${r.title}" until ${_formatWhen(updated)}');
      await _load(quiet: true);
    } catch (error) {
      if (!mounted) return;
      _snack(friendlyApiMessage(error));
    }
  }

  Future<void> _openReminderSheet({ReminderItem? existing}) async {
    final titleCtrl = TextEditingController(text: existing?.title ?? '');
    final notesCtrl = TextEditingController(text: existing?.notes ?? '');
    final defaultDt =
        existing?.fireDateTime ?? DateTime.now().add(const Duration(hours: 1));
    DateTime pickedDate = DateTime(
      defaultDt.year,
      defaultDt.month,
      defaultDt.day,
    );
    TimeOfDay pickedTime = TimeOfDay(
      hour: defaultDt.hour,
      minute: existing != null
          ? defaultDt.minute
          : (defaultDt.minute >= 30 ? 30 : 0),
    );
    String repeatValue = _rruleToPreset(existing?.rrule);
    String recipient = existing != null
        ? (existing.recipientPersonId ?? '')
        : (_members.me ?? '');
    String? error;
    bool saving = false;

    final result = await showKinbrainSheet<String>(
      context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheetState) {
          Future<void> save() async {
            if (saving) return;
            final title = titleCtrl.text.trim();
            if (title.isEmpty) {
              setSheetState(() => error = 'Say what to remind you about.');
              return;
            }
            final session = widget.controller.session;
            if (session == null) return;
            final dateStr = DateFormat('yyyy-MM-dd').format(pickedDate);
            final timeStr =
                '${pickedTime.hour.toString().padLeft(2, '0')}:${pickedTime.minute.toString().padLeft(2, '0')}';
            final rrule = _presetToRrule(repeatValue, pickedDate);

            setSheetState(() {
              saving = true;
              error = null;
            });
            try {
              if (existing == null) {
                await widget.controller.api.createReminder(
                  session.token,
                  title: title,
                  localDate: dateStr,
                  localTime: timeStr,
                  rrule: rrule,
                  recipientPersonId: recipient.isEmpty ? null : recipient,
                  notes: notesCtrl.text.trim().isEmpty
                      ? null
                      : notesCtrl.text.trim(),
                );
              } else {
                await widget.controller.api.updateReminder(
                  session.token,
                  existing.id,
                  title: title,
                  localDate: dateStr,
                  localTime: timeStr,
                  rrule: rrule,
                  clearRrule: rrule == null,
                  recipientPersonId: recipient.isEmpty ? null : recipient,
                  clearRecipient: recipient.isEmpty,
                  notes: notesCtrl.text.trim().isEmpty
                      ? null
                      : notesCtrl.text.trim(),
                  clearNotes: notesCtrl.text.trim().isEmpty,
                );
              }
              if (ctx.mounted) Navigator.of(ctx).pop('saved');
            } catch (e) {
              setSheetState(() {
                saving = false;
                error = friendlyApiMessage(e);
              });
            }
          }

          Future<void> delete() async {
            final session = widget.controller.session;
            if (session == null || existing == null) return;
            final ok = await confirmDestructive(
              ctx,
              title: 'Cancel this reminder?',
              message: '"${existing.title}" will be removed.',
              action: 'Cancel reminder',
            );
            if (!ok) return;
            try {
              await widget.controller.api.deleteReminder(
                session.token,
                existing.id,
              );
              if (ctx.mounted) Navigator.of(ctx).pop('deleted');
            } catch (e) {
              setSheetState(() => error = friendlyApiMessage(e));
            }
          }

          return SafeArea(
            top: false,
            child: SingleChildScrollView(
              padding: EdgeInsets.fromLTRB(
                20,
                16,
                20,
                MediaQuery.of(ctx).viewInsets.bottom + 24,
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(
                    existing == null ? 'New reminder' : 'Edit reminder',
                    style: Theme.of(ctx).textTheme.titleMedium?.copyWith(
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  const SizedBox(height: 14),
                  TextField(
                    key: const Key('reminder_title_input'),
                    controller: titleCtrl,
                    autofocus: existing == null,
                    textCapitalization: TextCapitalization.sentences,
                    decoration: const InputDecoration(
                      labelText: 'Remind about',
                      hintText: 'e.g. Pay for school trip',
                    ),
                  ),
                  const SizedBox(height: 12),
                  Row(
                    children: [
                      Expanded(
                        child: OutlinedButton.icon(
                          key: const Key('reminder_date_button'),
                          icon: const Icon(
                            Icons.calendar_today_outlined,
                            size: 16,
                          ),
                          label: Text(DateFormat('EEE d MMM').format(pickedDate)),
                          onPressed: () async {
                            final d = await showDatePicker(
                              context: ctx,
                              initialDate: pickedDate,
                              firstDate: DateTime.now().subtract(
                                const Duration(days: 1),
                              ),
                              lastDate: DateTime.now().add(
                                const Duration(days: 365 * 3),
                              ),
                            );
                            if (d != null) {
                              setSheetState(() => pickedDate = d);
                            }
                          },
                        ),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: OutlinedButton.icon(
                          key: const Key('reminder_time_button'),
                          icon: const Icon(Icons.access_time, size: 16),
                          label: Text(
                            '${pickedTime.hour.toString().padLeft(2, '0')}:${pickedTime.minute.toString().padLeft(2, '0')}',
                          ),
                          onPressed: () async {
                            final t = await showTimePicker(
                              context: ctx,
                              initialTime: pickedTime,
                            );
                            if (t != null) {
                              setSheetState(() => pickedTime = t);
                            }
                          },
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 12),
                  DropdownButtonFormField<String>(
                    key: const Key('reminder_repeat_dropdown'),
                    initialValue: repeatValue,
                    decoration: const InputDecoration(labelText: 'Repeat'),
                    items: const [
                      DropdownMenuItem(value: 'once', child: Text('Once')),
                      DropdownMenuItem(value: 'daily', child: Text('Daily')),
                      DropdownMenuItem(
                        value: 'weekdays',
                        child: Text('Weekdays (Mon–Fri)'),
                      ),
                      DropdownMenuItem(value: 'weekly', child: Text('Weekly')),
                      DropdownMenuItem(
                        value: 'monthly',
                        child: Text('Monthly'),
                      ),
                    ],
                    onChanged: (v) {
                      if (v != null) setSheetState(() => repeatValue = v);
                    },
                  ),
                  const SizedBox(height: 12),
                  DropdownButtonFormField<String>(
                    key: const Key('reminder_recipient_dropdown'),
                    initialValue: _members.members.any(
                          (m) => m.personId == recipient,
                        )
                        ? recipient
                        : '',
                    decoration: const InputDecoration(labelText: 'Who'),
                    items: [
                      const DropdownMenuItem(
                        value: '',
                        child: Text('Whole household'),
                      ),
                      for (final m in _members.members)
                        DropdownMenuItem(
                          value: m.personId,
                          child: Text(m.label),
                        ),
                    ],
                    onChanged: (v) {
                      if (v != null) setSheetState(() => recipient = v);
                    },
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    controller: notesCtrl,
                    maxLines: 2,
                    decoration: const InputDecoration(
                      labelText: 'Notes (optional)',
                    ),
                  ),
                  if (error != null) ...[
                    const SizedBox(height: 10),
                    Text(
                      error!,
                      style: TextStyle(
                        color: Theme.of(ctx).colorScheme.error,
                        fontSize: 13,
                      ),
                    ),
                  ],
                  const SizedBox(height: 16),
                  FilledButton(
                    key: const Key('reminder_save_button'),
                    onPressed: saving ? null : save,
                    child: Text(
                      saving
                          ? 'Saving…'
                          : (existing == null ? 'Set reminder' : 'Save'),
                    ),
                  ),
                  if (existing != null) ...[
                    const SizedBox(height: 8),
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      children: [
                        if (!existing.isDone)
                          OutlinedButton.icon(
                            onPressed: () async {
                              Navigator.of(ctx).pop();
                              await _snooze(existing, minutes: 60);
                            },
                            icon: const Icon(Icons.snooze, size: 16),
                            label: const Text('Snooze 1h'),
                          ),
                        if (!existing.isDone)
                          OutlinedButton.icon(
                            onPressed: () async {
                              Navigator.of(ctx).pop();
                              await _snooze(existing, untilTomorrow: true);
                            },
                            icon: const Icon(Icons.wb_sunny_outlined, size: 16),
                            label: const Text('Tomorrow 9am'),
                          ),
                        TextButton.icon(
                          key: const Key('reminder_delete_button'),
                          onPressed: delete,
                          icon: Icon(
                            Icons.delete_outline,
                            size: 16,
                            color: Theme.of(ctx).colorScheme.error,
                          ),
                          label: Text(
                            'Delete',
                            style: TextStyle(
                              color: Theme.of(ctx).colorScheme.error,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ],
                ],
              ),
            ),
          );
        },
      ),
    );

    if (result == 'saved' || result == 'deleted') {
      await _load(quiet: true);
    }
  }

  static String _rruleToPreset(String? rrule) {
    if (rrule == null || rrule.isEmpty) return 'once';
    final upper = rrule.toUpperCase();
    if (upper.contains('FREQ=DAILY')) return 'daily';
    if (upper.contains('BYDAY=MO,TU,WE,TH,FR')) return 'weekdays';
    if (upper.contains('FREQ=WEEKLY')) return 'weekly';
    if (upper.contains('FREQ=MONTHLY')) return 'monthly';
    return 'once';
  }

  static String? _presetToRrule(String preset, DateTime anchorDate) {
    const days = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
    return switch (preset) {
      'daily' => 'FREQ=DAILY',
      'weekdays' => 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
      'weekly' => 'FREQ=WEEKLY;BYDAY=${days[anchorDate.weekday - 1]}',
      'monthly' => 'FREQ=MONTHLY',
      _ => null,
    };
  }

  @override
  Widget build(BuildContext context) {
    final fired = _reminders.where((r) => r.isFired).toList();
    final today = _reminders
        .where((r) => r.isScheduled && _isToday(r))
        .toList();
    final later = _reminders
        .where((r) => r.isScheduled && !_isToday(r))
        .toList();
    final done = _reminders.where((r) => r.isDone).toList();

    return Scaffold(
      backgroundColor: Colors.transparent,
      floatingActionButton: FloatingActionButton.extended(
        key: const Key('reminder_add_fab'),
        heroTag: 'reminder_add_fab',
        backgroundColor: KinbrainColors.primary,
        foregroundColor: Colors.white,
        onPressed: () => _openReminderSheet(),
        icon: const Icon(Icons.alarm_add),
        label: const Text('Add reminder'),
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(14, 6, 14, 6),
            child: Align(
              alignment: Alignment.centerLeft,
              child: Wrap(
                spacing: 8,
                children: [
                  ChoiceChip(
                    key: const Key('reminders_filter_upcoming'),
                    label: const Text('Upcoming'),
                    selected: _filter == 'upcoming',
                    onSelected: (_) {
                      if (_filter != 'upcoming') {
                        setState(() => _filter = 'upcoming');
                        _load();
                      }
                    },
                  ),
                  ChoiceChip(
                    key: const Key('reminders_filter_done'),
                    label: const Text('Done'),
                    selected: _filter == 'done',
                    onSelected: (_) {
                      if (_filter != 'done') {
                        setState(() => _filter = 'done');
                        _load();
                      }
                    },
                  ),
                ],
              ),
            ),
          ),
          Expanded(
            child: _loading && _reminders.isEmpty
                ? const Center(child: CircularProgressIndicator())
                : _error != null
                ? LoadErrorView(message: _error!, onRetry: _load)
                : _reminders.isEmpty
                ? Center(
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 32),
                      child: Text(
                        _filter == 'done'
                            ? 'No completed reminders yet.'
                            : 'No upcoming reminders. Add one here, or say "Remind me at 8pm to..." in Chat.',
                        textAlign: TextAlign.center,
                        style: TextStyle(color: KinbrainColors.inkMuted),
                      ),
                    ),
                  )
                : RefreshIndicator(
                    onRefresh: () => _load(quiet: true),
                    child: ListView(
                      padding: EdgeInsets.fromLTRB(
                        14,
                        4,
                        14,
                        MediaQuery.of(context).padding.bottom + 88,
                      ),
                      children: [
                        if (_filter == 'upcoming') ...[
                          if (fired.isNotEmpty) ...[
                            _sectionHeader(
                              context,
                              'Needs attention',
                              highlight: true,
                            ),
                            for (final r in fired) _reminderCard(context, r),
                          ],
                          if (today.isNotEmpty) ...[
                            _sectionHeader(context, 'Today'),
                            for (final r in today) _reminderCard(context, r),
                          ],
                          if (later.isNotEmpty) ...[
                            _sectionHeader(context, 'Upcoming'),
                            for (final r in later) _reminderCard(context, r),
                          ],
                        ] else ...[
                          for (final r in done) _reminderCard(context, r),
                        ],
                      ],
                    ),
                  ),
          ),
        ],
      ),
    );
  }

  Widget _sectionHeader(
    BuildContext context,
    String title, {
    bool highlight = false,
  }) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(4, 10, 4, 6),
      child: Text(
        title.toUpperCase(),
        style: Theme.of(context).textTheme.labelSmall?.copyWith(
          letterSpacing: 0.8,
          fontWeight: FontWeight.w700,
          color: highlight ? Colors.amber.shade800 : KinbrainColors.inkMuted,
        ),
      ),
    );
  }

  Widget _reminderCard(BuildContext context, ReminderItem r) {
    final repeat = _repeatLabel(r.rrule);
    final who = _recipientLabel(r.recipientPersonId);
    final meta = [
      _formatWhen(r),
      if (repeat.isNotEmpty) repeat,
      who,
    ].join(' · ');

    return Card(
      key: Key('reminder_row_${r.id}'),
      margin: const EdgeInsets.only(bottom: 8),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(14),
        side: r.isFired
            ? BorderSide(color: Colors.amber.shade600, width: 1.2)
            : BorderSide.none,
      ),
      child: InkWell(
        borderRadius: BorderRadius.circular(14),
        onTap: () => _openReminderSheet(existing: r),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Padding(
                padding: const EdgeInsets.only(top: 2),
                child: Icon(
                  r.isDone
                      ? Icons.check_circle
                      : r.isFired
                      ? Icons.notifications_active
                      : Icons.alarm,
                  size: 20,
                  color: r.isDone
                      ? KinbrainColors.inkMuted
                      : r.isFired
                      ? Colors.amber.shade700
                      : KinbrainColors.primary,
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      r.title,
                      style: TextStyle(
                        fontWeight: FontWeight.w600,
                        decoration: r.isDone
                            ? TextDecoration.lineThrough
                            : TextDecoration.none,
                      ),
                    ),
                    const SizedBox(height: 3),
                    Text(
                      meta,
                      style: TextStyle(
                        fontSize: 12.5,
                        color: KinbrainColors.inkMuted,
                      ),
                    ),
                    if (r.notes != null && r.notes!.isNotEmpty) ...[
                      const SizedBox(height: 4),
                      Text(
                        r.notes!,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 12.5,
                          color: KinbrainColors.inkMuted,
                        ),
                      ),
                    ],
                  ],
                ),
              ),
              if (!r.isDone) ...[
                IconButton(
                  key: Key('reminder_snooze_${r.id}'),
                  tooltip: 'Snooze 1 hour',
                  icon: const Icon(Icons.snooze, size: 20),
                  onPressed: () => _snooze(r, minutes: 60),
                ),
                IconButton(
                  key: Key('reminder_done_${r.id}'),
                  tooltip: 'Mark done',
                  icon: const Icon(Icons.check_circle_outline, size: 20),
                  onPressed: () => _markDone(r),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}
