import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../../net/api_client.dart';
import '../../net/models.dart';
import '../../state/app_controller.dart';
import '../../theme/kinbrain_theme.dart';
import '../../theme/layout.dart';
import '../feedback/report_mistake_sheet.dart';

/// How often an event repeats, as offered in the app.
enum Repeat { never, daily, weekly, fortnightly, monthly, yearly }

const _byDay = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

extension RepeatLabel on Repeat {
  String get label => switch (this) {
    Repeat.never => 'Does not repeat',
    Repeat.daily => 'Every day',
    Repeat.weekly => 'Every week',
    Repeat.fortnightly => 'Every 2 weeks',
    Repeat.monthly => 'Every month',
    Repeat.yearly => 'Every year',
  };
}

/// Builds an RRULE for [repeat] starting on [date]; empty for [Repeat.never].
String rruleFor(Repeat repeat, DateTime date) {
  final day = _byDay[date.weekday - 1];
  return switch (repeat) {
    Repeat.never => '',
    Repeat.daily => 'FREQ=DAILY',
    Repeat.weekly => 'FREQ=WEEKLY;BYDAY=$day',
    Repeat.fortnightly => 'FREQ=WEEKLY;INTERVAL=2;BYDAY=$day',
    Repeat.monthly => 'FREQ=MONTHLY',
    Repeat.yearly => 'FREQ=YEARLY',
  };
}

/// Best-effort reading of a stored RRULE back into a [Repeat] choice.
Repeat repeatFromRrule(String? rrule) {
  final r = (rrule ?? '').toUpperCase();
  if (r.isEmpty) return Repeat.never;
  if (r.contains('FREQ=DAILY')) return Repeat.daily;
  if (r.contains('FREQ=WEEKLY')) {
    return r.contains('INTERVAL=2') ? Repeat.fortnightly : Repeat.weekly;
  }
  if (r.contains('FREQ=MONTHLY')) return Repeat.monthly;
  if (r.contains('FREQ=YEARLY')) return Repeat.yearly;
  return Repeat.weekly;
}

/// Short human text for a repeating entry, e.g. "Every week".
String repeatSummary(CalendarEntry entry) {
  if (!entry.isRecurring) return '';
  final repeat = repeatFromRrule(entry.rrule);
  return repeat == Repeat.never ? 'Repeats' : repeat.label;
}

/// Asks whether a change applies to one occurrence or the whole series.
/// [verb] is "Edit" or "Delete". Returns 'one', 'all', or null if cancelled.
Future<String?> askRepeatScope(BuildContext context, String verb) {
  final deleting = verb.toLowerCase() == 'delete';
  return showDialog<String>(
    context: context,
    builder: (ctx) => AlertDialog(
      title: Text(
        deleting ? 'Delete a repeating event' : 'Change a repeating event',
      ),
      content: Text(
        deleting
            ? 'Delete just this one, or every time it happens?'
            : 'Change just this one, or every time it happens?',
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(ctx).pop(),
          child: const Text('Cancel'),
        ),
        TextButton(
          key: const Key('scope_all_button'),
          style: deleting
              ? TextButton.styleFrom(foregroundColor: KinbrainColors.destructive)
              : null,
          onPressed: () => Navigator.of(ctx).pop('all'),
          child: const Text('Every time'),
        ),
        FilledButton(
          key: const Key('scope_one_button'),
          style: deleting ? kinbrainDestructiveStyle() : null,
          onPressed: () => Navigator.of(ctx).pop('one'),
          child: const Text('Just this one'),
        ),
      ],
    ),
  );
}

String kindNoun(String kind) => switch (kind) {
  'routine' => 'routine',
  'deadline' => 'deadline',
  _ => 'event',
};

/// Opens the add/edit form at once; who can be picked loads inside it.
/// Returns true when something was saved.
Future<bool> showEventSheet(
  BuildContext context, {
  required AppController controller,
  CalendarEntry? existing,
  required DateTime initialDate,
}) async {
  final titleCtrl = TextEditingController(text: existing?.title ?? '');
  final locationCtrl = TextEditingController(text: existing?.location ?? '');
  final notesCtrl = TextEditingController(text: existing?.notes ?? '');
  String kind = existing?.kind ?? 'event';
  final originalKind = kind;
  bool allDay = existing?.allDay ?? false;
  final start = existing?.localStart;
  DateTime date = start ?? initialDate;
  if (existing != null && existing.allDay) {
    date = DateTime.tryParse(existing.dateKey) ?? initialDate;
  }
  TimeOfDay time = start != null
      ? TimeOfDay.fromDateTime(start)
      : const TimeOfDay(hour: 9, minute: 0);
  final existingEnd = existing?.endAt == null || (existing?.allDay ?? false)
      ? null
      : DateTime.tryParse(existing!.endAt!)?.toLocal();
  TimeOfDay endTime = existingEnd != null
      ? TimeOfDay.fromDateTime(existingEnd)
      : TimeOfDay(hour: (time.hour + 1) % 24, minute: time.minute);
  bool endTouched = existingEnd != null;
  Repeat repeat = repeatFromRrule(existing?.rrule);
  String startFor(bool allDay, DateTime date, TimeOfDay time) => allDay
      ? DateFormat('yyyy-MM-dd').format(date)
      : DateTime(
          date.year,
          date.month,
          date.day,
          time.hour,
          time.minute,
        ).toUtc().toIso8601String();
  String? endFor() => allDay
      ? null
      : DateTime(
          date.year,
          date.month,
          date.day,
          endTime.hour,
          endTime.minute,
        ).toUtc().toIso8601String();
  final originalStart = startFor(allDay, date, time);
  final originalEnd = existing?.endAt;
  final originalRepeat = repeat;
  String? error;
  bool saving = false;

  // Labels for records already linked, before the brain is loaded.
  final labels = <String, String>{
    for (final l in existing?.links ?? const <CalendarEntryLink>[])
      if (l.label != null && l.label!.isNotEmpty) l.nodeId: l.label!,
  };
  final membersFuture = controller.assignableMembers();
  final memberIds = <String>{};
  // "For": members whose event it is. Attending non-members move to
  // "Also involves" when the event is saved with a change.
  final originalAttendees = {...?existing?.attendeeIds};
  final who = <String>{...originalAttendees};
  final originalInvolved = {...?existing?.involvedIds};
  final involved = <String>{...originalInvolved};
  bool showMore =
      (existing?.location ?? '').isNotEmpty ||
      (existing?.notes ?? '').isNotEmpty;

  bool sameSet(Set<String> a, Set<String> b) =>
      a.length == b.length && a.containsAll(b);

  if (!context.mounted) return false;
  final saved = await showKinbrainSheet<bool>(
    context,
    builder: (ctx) => StatefulBuilder(
      builder: (ctx, setSheet) {
        Future<void> pickInvolved() async {
          final picked = await _pickRecord(
            ctx,
            controller,
            exclude: {...memberIds, ...involved},
          );
          if (picked == null) return;
          setSheet(() {
            labels[picked.id] = picked.label;
            involved.add(picked.id);
          });
        }

        Future<void> save() async {
          final title = titleCtrl.text.trim();
          if (title.isEmpty) {
            setSheet(() => error = 'Give it a title.');
            return;
          }
          if (!allDay) {
            final s = time.hour * 60 + time.minute;
            final e = endTime.hour * 60 + endTime.minute;
            if (e <= s) {
              setSheet(() => error = 'It has to end after it starts.');
              return;
            }
          }
          final session = controller.session;
          if (session == null) return;
          final startAt = startFor(allDay, date, time);
          final endAt = endFor();
          final rrule = rruleFor(repeat, date);
          // Anyone attending who isn't a member is kept as a link instead.
          // If the member list can't be loaded, leave who's going as it is.
          bool membersKnown = true;
          try {
            final m = await membersFuture;
            memberIds
              ..clear()
              ..addAll(m.members.map((x) => x.personId));
            membersKnown = memberIds.isNotEmpty;
          } catch (_) {
            membersKnown = false;
          }
          final attendees = membersKnown
              ? who.where(memberIds.contains).toSet()
              : {...who};
          final involvedAll = {
            ...involved,
            if (membersKnown) ...who.where((id) => !memberIds.contains(id)),
          };

          String? scope;
          if (existing != null && existing.isRecurring) {
            if (!ctx.mounted) return;
            scope = await askRepeatScope(ctx, 'Edit');
            if (scope == null) return;
          }
          setSheet(() {
            saving = true;
            error = null;
          });
          try {
            if (existing == null) {
              await controller.api.createCalendarEntry(
                session.token,
                title: title,
                kind: kind,
                startAt: startAt,
                endAt: endAt,
                allDay: allDay,
                location: locationCtrl.text.trim(),
                notes: notesCtrl.text.trim(),
                rrule: rrule,
                attendees: attendees.toList(),
                involves: involvedAll.toList(),
              );
            } else {
              final onlyThis = scope == 'one';
              final whoChanged =
                  !sameSet(who, originalAttendees) ||
                  !sameSet(involved, originalInvolved);
              await controller.api.updateCalendarEntry(
                session.token,
                existing.id,
                title: title,
                // Moving the whole series re-anchors it on this date, so only
                // send a start when the date or time actually changed.
                startAt: onlyThis || startAt != originalStart ? startAt : null,
                endAt:
                    endAt != null &&
                        (onlyThis || endTouched || endAt != originalEnd)
                    ? endAt
                    : null,
                allDay: allDay,
                location: locationCtrl.text.trim(),
                notes: notesCtrl.text.trim(),
                rrule: onlyThis || repeat == originalRepeat ? null : rrule,
                instanceDate: onlyThis ? existing.instanceDate : null,
                attendees: whoChanged ? attendees.toList() : null,
                involves: whoChanged ? involvedAll.toList() : null,
                kind: kind == originalKind ? null : kind,
              );
            }
            if (ctx.mounted) Navigator.of(ctx).pop(true);
          } catch (e) {
            setSheet(() {
              saving = false;
              error = friendlyApiMessage(e);
            });
          }
        }

        final sectionLabel = TextStyle(
          fontSize: 13,
          fontWeight: FontWeight.w600,
          color: KinbrainColors.inkMuted,
        );

        return Padding(
          padding: EdgeInsets.fromLTRB(
            20,
            12,
            12,
            MediaQuery.of(ctx).viewInsets.bottom + 20,
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              KinbrainSheetHeader(
                title: existing == null
                    ? 'Add to calendar'
                    : 'Edit ${kindNoun(kind)}',
                actions: [
                  if (existing != null)
                    ReportMistakeButton(
                      key: const Key('calendar_report_mistake'),
                      size: 22,
                      onPressed: () => showReportMistakeSheet(
                        ctx,
                        controller: controller,
                        source: 'app_event',
                        targetKind: 'event',
                        targetId: existing.id,
                        subjectLabel: existing.allDay
                            ? '${existing.title} · ${DateFormat('EEE d MMM').format(DateTime.tryParse(existing.dateKey) ?? initialDate)}'
                            : '${existing.title} · ${DateFormat('EEE d MMM, HH:mm').format(existing.localStart ?? initialDate)}',
                      ),
                    ),
                ],
              ),
              const SizedBox(height: 8),
              Padding(
                padding: const EdgeInsets.only(right: 8),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    TextField(
                      key: const Key('calendar_title_field'),
                      controller: titleCtrl,
                      autofocus: existing == null,
                      textCapitalization: TextCapitalization.sentences,
                      decoration: const InputDecoration(labelText: 'Title'),
                    ),
                    const SizedBox(height: 10),
                    SegmentedButton<String>(
                      segments: const [
                        ButtonSegment(value: 'event', label: Text('Event')),
                        ButtonSegment(value: 'routine', label: Text('Routine')),
                        ButtonSegment(
                          value: 'deadline',
                          label: Text('Deadline'),
                        ),
                      ],
                      selected: {kind},
                      onSelectionChanged: (s) => setSheet(() {
                        kind = s.first;
                        if (kind == 'routine' && repeat == Repeat.never) {
                          repeat = Repeat.weekly;
                        }
                      }),
                    ),
                    const SizedBox(height: 10),
                    OutlinedButton.icon(
                      key: const Key('calendar_date_button'),
                      onPressed: () async {
                        final picked = await showDatePicker(
                          context: ctx,
                          initialDate: date,
                          firstDate: DateTime(2020),
                          lastDate: DateTime(2040),
                        );
                        if (picked != null) setSheet(() => date = picked);
                      },
                      icon: const Icon(Icons.calendar_today, size: 18),
                      label: Text(DateFormat('EEE d MMM y').format(date)),
                    ),
                    if (!allDay) ...[
                      const SizedBox(height: 8),
                      Row(
                        children: [
                          Expanded(
                            child: OutlinedButton.icon(
                              key: const Key('calendar_time_button'),
                              onPressed: () async {
                                final picked = await showTimePicker(
                                  context: ctx,
                                  initialTime: time,
                                );
                                if (picked == null) return;
                                setSheet(() {
                                  // Keep the length when the start moves.
                                  if (!endTouched) {
                                    endTime = TimeOfDay(
                                      hour: (picked.hour + 1) % 24,
                                      minute: picked.minute,
                                    );
                                  }
                                  time = picked;
                                });
                              },
                              icon: const Icon(Icons.schedule, size: 18),
                              label: Text('Starts ${time.format(ctx)}'),
                            ),
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: OutlinedButton.icon(
                              key: const Key('calendar_end_time_button'),
                              onPressed: () async {
                                final picked = await showTimePicker(
                                  context: ctx,
                                  initialTime: endTime,
                                );
                                if (picked == null) return;
                                setSheet(() {
                                  endTime = picked;
                                  endTouched = true;
                                });
                              },
                              icon: const Icon(
                                Icons.schedule_outlined,
                                size: 18,
                              ),
                              label: Text('Ends ${endTime.format(ctx)}'),
                            ),
                          ),
                        ],
                      ),
                    ],
                    SwitchListTile(
                      key: const Key('calendar_all_day_switch'),
                      contentPadding: EdgeInsets.zero,
                      title: const Text('All day'),
                      value: allDay,
                      onChanged: (v) => setSheet(() => allDay = v),
                    ),
                    DropdownButtonFormField<Repeat>(
                      key: const Key('calendar_repeat_field'),
                      initialValue: repeat,
                      decoration: const InputDecoration(labelText: 'Repeats'),
                      items: Repeat.values
                          .map(
                            (r) => DropdownMenuItem(
                              value: r,
                              child: Text(
                                r == Repeat.weekly || r == Repeat.fortnightly
                                    ? '${r.label} on ${DateFormat('EEEE').format(date)}'
                                    : r.label,
                              ),
                            ),
                          )
                          .toList(),
                      onChanged: (r) =>
                          setSheet(() => repeat = r ?? Repeat.never),
                    ),
                    const SizedBox(height: 16),
                    Text('For', style: sectionLabel),
                    const SizedBox(height: 6),
                    FutureBuilder<AssignableMembers>(
                      future: membersFuture,
                      builder: (ctx, snap) {
                        if (snap.connectionState != ConnectionState.done) {
                          return const Padding(
                            padding: EdgeInsets.symmetric(vertical: 8),
                            child: LinearProgressIndicator(),
                          );
                        }
                        final members = snap.data?.members ?? const [];
                        memberIds
                          ..clear()
                          ..addAll(members.map((m) => m.personId));
                        return Wrap(
                          spacing: 8,
                          runSpacing: 4,
                          children: [
                            FilterChip(
                              key: const Key('who_chip_everyone'),
                              label: const Text('Whole household'),
                              selected: who.where(memberIds.contains).isEmpty,
                              onSelected: (_) => setSheet(
                                () => who.removeWhere(memberIds.contains),
                              ),
                            ),
                            for (final m in members)
                              FilterChip(
                                key: Key('who_chip_${m.personId}'),
                                label: Text(
                                  m.personId == snap.data?.me
                                      ? '${m.label} (you)'
                                      : m.label,
                                ),
                                selected: who.contains(m.personId),
                                onSelected: (on) => setSheet(() {
                                  if (on) {
                                    who.add(m.personId);
                                  } else {
                                    who.remove(m.personId);
                                  }
                                }),
                              ),
                          ],
                        );
                      },
                    ),
                    const SizedBox(height: 14),
                    Text('Also involves', style: sectionLabel),
                    const SizedBox(height: 6),
                    FutureBuilder<AssignableMembers>(
                      future: membersFuture,
                      builder: (ctx, snap) {
                        final ids = <String>{
                          ...involved,
                          // Attending non-members show here.
                          if (snap.connectionState == ConnectionState.done)
                            ...who.where((id) => !memberIds.contains(id)),
                        };
                        return Wrap(
                          spacing: 8,
                          runSpacing: 4,
                          children: [
                            for (final id in ids)
                              InputChip(
                                key: Key('involves_chip_$id'),
                                label: Text(labels[id] ?? _labelFromId(id)),
                                onDeleted: () => setSheet(() {
                                  involved.remove(id);
                                  who.remove(id);
                                }),
                                deleteButtonTooltipMessage:
                                    'Remove ${labels[id] ?? _labelFromId(id)}',
                              ),
                            ActionChip(
                              key: const Key('involves_add_chip'),
                              avatar: const Icon(Icons.add, size: 18),
                              label: const Text('Link someone or something'),
                              onPressed: pickInvolved,
                            ),
                          ],
                        );
                      },
                    ),
                    const SizedBox(height: 10),
                    if (!showMore)
                      Align(
                        alignment: Alignment.centerLeft,
                        child: TextButton.icon(
                          key: const Key('calendar_more_button'),
                          onPressed: () => setSheet(() => showMore = true),
                          icon: const Icon(Icons.add),
                          label: const Text('Add a place or notes'),
                        ),
                      )
                    else ...[
                      TextField(
                        key: const Key('calendar_location_field'),
                        controller: locationCtrl,
                        decoration: const InputDecoration(
                          labelText: 'Where (optional)',
                        ),
                      ),
                      const SizedBox(height: 10),
                      TextField(
                        controller: notesCtrl,
                        minLines: 1,
                        maxLines: 4,
                        decoration: const InputDecoration(
                          labelText: 'Notes (optional)',
                        ),
                      ),
                    ],
                    if (error != null) ...[
                      const SizedBox(height: 10),
                      Text(
                        error!,
                        style: TextStyle(color: KinbrainColors.warning),
                      ),
                    ],
                    const SizedBox(height: 16),
                    FilledButton(
                      key: const Key('calendar_save_button'),
                      onPressed: saving ? null : save,
                      child: Text(saving ? 'Saving…' : 'Save'),
                    ),
                  ],
                ),
              ),
            ],
          ),
        );
      },
    ),
  );
  return saved == true;
}

String _labelFromId(String id) {
  final raw = id.contains(':') ? id.split(':').last : id;
  final words = raw.replaceAll(RegExp(r'[-_]+'), ' ').trim();
  if (words.isEmpty) return id;
  return words
      .split(' ')
      .map((w) => w.isEmpty ? w : w[0].toUpperCase() + w.substring(1))
      .join(' ');
}

/// Search the household's records (people, pets, places, ...) to link one.
Future<BrainNode?> _pickRecord(
  BuildContext context,
  AppController controller, {
  required Set<String> exclude,
}) async {
  final session = controller.session;
  if (session == null) return null;
  final nodesFuture = controller.api
      .getBrainSnapshot(session.token)
      .then(
        (s) => s.nodes.where((n) => !exclude.contains(n.id)).toList()
          ..sort(
            (a, b) => a.label.toLowerCase().compareTo(b.label.toLowerCase()),
          ),
      );
  var query = '';
  return showDialog<BrainNode>(
    context: context,
    builder: (ctx) => StatefulBuilder(
      builder: (ctx, setD) => AlertDialog(
        title: const Text('Link someone or something'),
        contentPadding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
        content: SizedBox(
          width: 360,
          height: 360,
          child: Column(
            children: [
              TextField(
                key: const Key('involves_search_field'),
                autofocus: true,
                decoration: const InputDecoration(
                  labelText: 'Search people, pets, places…',
                  prefixIcon: Icon(Icons.search),
                ),
                onChanged: (v) => setD(() => query = v.trim().toLowerCase()),
              ),
              const SizedBox(height: 8),
              Expanded(
                child: FutureBuilder<List<BrainNode>>(
                  future: nodesFuture,
                  builder: (ctx, snap) {
                    if (snap.connectionState != ConnectionState.done) {
                      return const Center(child: CircularProgressIndicator());
                    }
                    if (snap.hasError) {
                      return Center(
                        child: Text(friendlyApiMessage(snap.error!)),
                      );
                    }
                    final matches = (snap.data ?? const <BrainNode>[])
                        .where(
                          (n) =>
                              query.isEmpty ||
                              n.label.toLowerCase().contains(query),
                        )
                        .toList();
                    if (matches.isEmpty) {
                      return Center(
                        child: Text(
                          'Nothing saved by that name yet.',
                          style: TextStyle(color: KinbrainColors.inkMuted),
                        ),
                      );
                    }
                    return ListView.builder(
                      itemCount: matches.length,
                      itemBuilder: (ctx, i) => ListTile(
                        title: Text(matches[i].label),
                        subtitle: Text(matches[i].type),
                        onTap: () => Navigator.of(ctx).pop(matches[i]),
                      ),
                    );
                  },
                ),
              ),
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(),
            child: const Text('Cancel'),
          ),
        ],
      ),
    ),
  );
}
