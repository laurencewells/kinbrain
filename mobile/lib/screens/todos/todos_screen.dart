import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:intl/intl.dart';

import '../../net/api_client.dart';
import '../../net/models.dart';
import '../../state/app_controller.dart';
import '../load_error_view.dart';
import '../../theme/kinbrain_theme.dart';
import '../../theme/layout.dart';
import '../feedback/report_mistake_sheet.dart';
import 'reminders_view.dart';
import 'shopping_view.dart';

/// How long a ticked to-do stays in an open list (struck through) before it
/// slides away, so you can see what you did and undo a mis-tap.
const Duration kTodoLinger = Duration(milliseconds: 1500);

class TodosScreen extends StatefulWidget {
  const TodosScreen({super.key, required this.controller});

  final AppController controller;

  @override
  State<TodosScreen> createState() => _TodosScreenState();
}

class _TodosScreenState extends State<TodosScreen> {
  String _section = 'todos'; // 'todos' | 'reminders' | 'shopping'
  String _filter = 'all'; // 'all' | 'mine' | 'shared' | 'done'
  List<TodoItem> _todos = const [];
  AssignableMembers _members = const AssignableMembers(members: []);
  bool _loading = true;
  String? _error;

  /// To-dos ticked in this list that haven't slid away yet.
  final Map<String, Timer> _lingering = {};

  @override
  void initState() {
    super.initState();
    _loadTodos();
    _loadMembers();
  }

  @override
  void dispose() {
    for (final t in _lingering.values) {
      t.cancel();
    }
    super.dispose();
  }

  Future<void> _loadMembers() async {
    final session = widget.controller.session;
    if (session == null) return;
    try {
      final members = await widget.controller.assignableMembers();
      if (!mounted) return;
      setState(() => _members = members);
    } catch (_) {
      // Names fall back to the record ids; assigning still lists nobody.
    }
  }

  /// Loads the list. Only the first load (or a retry after an error) shows a
  /// spinner; refreshes after an edit swap the list in place.
  Future<void> _loadTodos({bool quiet = false}) async {
    final session = widget.controller.session;
    if (session == null) return;
    if (!quiet) {
      setState(() {
        _loading = true;
        _error = null;
      });
    }
    try {
      final statusParam = _filter == 'done' ? 'done' : 'open';
      final list = await widget.controller.api.listTodos(
        session.token,
        status: statusParam,
      );
      if (!mounted) return;
      setState(() {
        // Keep ticked rows on screen until their linger time is up.
        final lingering = _todos.where((t) => _lingering.containsKey(t.id));
        final ids = list.map((t) => t.id).toSet();
        _todos = [...list, ...lingering.where((t) => !ids.contains(t.id))];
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

  void _snack(String text, {SnackBarAction? action}) {
    final messenger = ScaffoldMessenger.of(context);
    messenger.hideCurrentSnackBar();
    messenger.showSnackBar(
      SnackBar(
        content: Text(text),
        action: action,
        duration: const Duration(seconds: 5),
        // Snackbars with an action stay until dismissed unless told not to.
        persist: false,
      ),
    );
  }

  void _replace(TodoItem updated) {
    setState(() {
      _todos = [for (final t in _todos) t.id == updated.id ? updated : t];
    });
  }

  /// Ticks or unticks a to-do straight away, then tells the server. A failed
  /// call puts the row back as it was.
  Future<void> _toggleTodo(TodoItem todo) async {
    final session = widget.controller.session;
    if (session == null) return;
    final completing = !todo.isDone;
    HapticFeedback.lightImpact();
    _replace(todo.copyWith(status: completing ? 'done' : 'open'));

    // A repeating to-do comes back with its next date instead of leaving.
    final leaves = completing
        ? _filter != 'done' && !todo.isRecurring
        : _filter == 'done';
    if (leaves) {
      _lingering[todo.id]?.cancel();
      _lingering[todo.id] = Timer(kTodoLinger, () {
        _lingering.remove(todo.id);
        if (!mounted) return;
        setState(() => _todos = _todos.where((t) => t.id != todo.id).toList());
      });
    }

    if (completing) {
      _snack(
        'Done: ${todo.title}',
        action: SnackBarAction(label: 'Undo', onPressed: () => _undoDone(todo)),
      );
    }

    try {
      if (completing) {
        await widget.controller.api.completeTodo(session.token, todo.id);
      } else {
        await widget.controller.api.reopenTodo(session.token, todo.id);
      }
      if (completing && todo.isRecurring) {
        await Future<void>.delayed(kTodoLinger);
        await _loadTodos(quiet: true);
        if (!mounted) return;
        final next = _todos.where((t) => t.id == todo.id && !t.isDone);
        if (next.isNotEmpty && next.first.dueDate != null) {
          _snack(
            'Done. Next one due ${_formatDue(next.first.dueDate!)}',
            action: SnackBarAction(
              label: 'Undo',
              onPressed: () => _undoDone(todo),
            ),
          );
        }
      } else {
        unawaited(_loadTodos(quiet: true));
      }
    } catch (error) {
      if (!mounted) return;
      _lingering.remove(todo.id)?.cancel();
      final restored = [for (final t in _todos) t.id == todo.id ? todo : t];
      setState(() {
        _todos = restored.any((t) => t.id == todo.id)
            ? restored
            : [...restored, todo];
      });
      _snack("Couldn't save that. ${friendlyApiMessage(error)}");
    }
  }

  Future<void> _undoDone(TodoItem original) async {
    final session = widget.controller.session;
    if (session == null) return;
    _lingering.remove(original.id)?.cancel();
    setState(() {
      final has = _todos.any((t) => t.id == original.id);
      _todos = has
          ? [for (final t in _todos) t.id == original.id ? original : t]
          : [..._todos, original];
    });
    try {
      await widget.controller.api.reopenTodo(session.token, original.id);
      if (original.dueDate != null && original.isRecurring) {
        await widget.controller.api.updateTodo(
          session.token,
          original.id,
          dueDate: original.dueDate,
        );
      }
      unawaited(_loadTodos(quiet: true));
    } catch (error) {
      if (!mounted) return;
      _snack("Couldn't undo. ${friendlyApiMessage(error)}");
      unawaited(_loadTodos(quiet: true));
    }
  }

  Future<void> _skipTodo(TodoItem todo) async {
    final session = widget.controller.session;
    if (session == null) return;
    try {
      await widget.controller.api.skipTodo(session.token, todo.id);
      await _loadTodos(quiet: true);
      if (!mounted) return;
      _snack('Skipped this time: ${todo.title}');
    } catch (error) {
      if (!mounted) return;
      _snack(friendlyApiMessage(error));
    }
  }

  Future<void> _openAddSheet() => _openTodoSheet();

  /// Add (no [existing]) or edit a to-do: title, notes, who it's for, due
  /// date and priority. Editing also offers Mark done and Delete.
  Future<void> _openTodoSheet({TodoItem? existing}) async {
    final titleCtrl = TextEditingController(text: existing?.title ?? '');
    final notesCtrl = TextEditingController(text: existing?.notes ?? '');
    String priority = existing?.priority ?? 'normal';
    String assignee = existing?.assigneePersonId ?? '';
    DateTime? due = existing?.dueDate != null
        ? DateTime.tryParse(existing!.dueDate!)
        : null;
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
              setSheetState(() => error = 'Say what needs doing.');
              return;
            }
            final session = widget.controller.session;
            if (session == null) return;
            final dueIso = due == null
                ? null
                : DateFormat('yyyy-MM-dd').format(due!);
            setSheetState(() {
              saving = true;
              error = null;
            });
            try {
              if (existing == null) {
                await widget.controller.api.createTodo(
                  session.token,
                  title: title,
                  notes: notesCtrl.text.trim(),
                  priority: priority,
                  dueDate: dueIso,
                  assigneePersonId: assignee.isEmpty ? null : assignee,
                );
              } else {
                await widget.controller.api.updateTodo(
                  session.token,
                  existing.id,
                  title: title,
                  notes: notesCtrl.text.trim(),
                  priority: priority,
                  dueDate: dueIso ?? '',
                  assigneePersonId: assignee,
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
              title: 'Delete this to-do?',
              message: '"${existing.title}" will be gone for everyone.',
              action: 'Delete',
            );
            if (!ok) return;
            try {
              await widget.controller.api.deleteTodo(
                session.token,
                existing.id,
              );
              if (ctx.mounted) Navigator.of(ctx).pop('deleted');
            } catch (e) {
              setSheetState(() => error = friendlyApiMessage(e));
            }
          }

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
                  title: existing == null ? 'New to-do' : 'Edit to-do',
                  actions: [
                    if (existing != null)
                      ReportMistakeButton(
                        key: const Key('todo_report_mistake'),
                        size: 22,
                        onPressed: () => showReportMistakeSheet(
                          ctx,
                          controller: widget.controller,
                          source: 'app_todo',
                          targetKind: 'todo',
                          targetId: existing.id,
                          subjectLabel: existing.title,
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
                        key: const Key('todo_title_field'),
                        controller: titleCtrl,
                        autofocus: existing == null,
                        textCapitalization: TextCapitalization.sentences,
                        decoration: const InputDecoration(
                          labelText: 'What needs doing?',
                        ),
                      ),
                      const SizedBox(height: 10),
                      TextField(
                        controller: notesCtrl,
                        minLines: 1,
                        maxLines: 3,
                        decoration: const InputDecoration(
                          labelText: 'Notes (optional)',
                        ),
                      ),
                      const SizedBox(height: 14),
                      _AssigneePicker(
                        members: _members,
                        selected: assignee,
                        onChanged: (v) => setSheetState(() => assignee = v),
                      ),
                      const SizedBox(height: 14),
                      Row(
                        children: [
                          Expanded(
                            child: OutlinedButton.icon(
                              key: const Key('todo_due_button'),
                              onPressed: () async {
                                final picked = await showDatePicker(
                                  context: ctx,
                                  initialDate: due ?? DateTime.now(),
                                  firstDate: DateTime(2020),
                                  lastDate: DateTime(2040),
                                );
                                if (picked != null) {
                                  setSheetState(() => due = picked);
                                }
                              },
                              icon: const Icon(Icons.event, size: 18),
                              label: Text(
                                due == null
                                    ? 'No due date'
                                    : 'Due ${DateFormat('EEE d MMM').format(due!)}',
                              ),
                            ),
                          ),
                          if (due != null)
                            IconButton(
                              tooltip: 'Clear due date',
                              onPressed: () => setSheetState(() => due = null),
                              icon: const Icon(Icons.close),
                            ),
                        ],
                      ),
                      const SizedBox(height: 10),
                      SegmentedButton<String>(
                        segments: const [
                          ButtonSegment(value: 'normal', label: Text('Normal')),
                          ButtonSegment(
                            value: 'high',
                            label: Text('High priority'),
                          ),
                        ],
                        selected: {priority},
                        onSelectionChanged: (s) =>
                            setSheetState(() => priority = s.first),
                      ),
                      if (error != null) ...[
                        const SizedBox(height: 10),
                        Text(
                          error!,
                          style: TextStyle(color: KinbrainColors.warning),
                        ),
                      ],
                      const SizedBox(height: 16),
                      FilledButton(
                        key: const Key('todo_save_button'),
                        onPressed: saving ? null : save,
                        child: Text(
                          saving
                              ? 'Saving…'
                              : existing == null
                              ? 'Add to-do'
                              : 'Save',
                        ),
                      ),
                      if (existing != null && !existing.isDone) ...[
                        const SizedBox(height: 8),
                        OutlinedButton.icon(
                          key: const Key('todo_mark_done_button'),
                          onPressed: saving
                              ? null
                              : () => Navigator.of(ctx).pop('done'),
                          icon: const Icon(Icons.check),
                          label: const Text('Mark done'),
                        ),
                      ],
                      if (existing != null) ...[
                        const SizedBox(height: 20),
                        Align(
                          alignment: Alignment.centerLeft,
                          child: TextButton.icon(
                            key: const Key('todo_delete_button'),
                            style: TextButton.styleFrom(
                              foregroundColor: KinbrainColors.destructive,
                            ),
                            onPressed: saving ? null : delete,
                            icon: const Icon(Icons.delete_outline),
                            label: const Text('Delete to-do'),
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
              ],
            ),
          );
        },
      ),
    );

    if (!mounted) return;
    if (result == 'done' && existing != null) {
      await _toggleTodo(existing);
    } else if (result == 'deleted' && existing != null) {
      setState(() => _todos = _todos.where((t) => t.id != existing.id).toList());
      _snack('Deleted: ${existing.title}');
      unawaited(_loadTodos(quiet: true));
    } else if (result == 'saved') {
      await _loadTodos(quiet: true);
    }
  }

  String _formatDue(String iso) {
    final d = DateTime.tryParse(iso);
    return d == null ? iso : DateFormat('EEE d MMM').format(d);
  }

  String _personName(String personId) {
    final known = _members.labelFor(personId);
    if (known != null) return known;
    final raw = personId.contains(':') ? personId.split(':').last : personId;
    final words = raw.replaceAll(RegExp(r'[-_]+'), ' ').trim();
    if (words.isEmpty) return personId;
    return words
        .split(' ')
        .map((w) => w.isEmpty ? w : w[0].toUpperCase() + w.substring(1))
        .join(' ');
  }

  bool _isOverdue(TodoItem t) {
    if (t.isDone || t.dueDate == null) return false;
    final d = DateTime.tryParse(t.dueDate!);
    if (d == null) return false;
    final now = DateTime.now();
    return d.isBefore(DateTime(now.year, now.month, now.day));
  }

  /// Overdue first, then by due date (undated last), keeping server order
  /// otherwise.
  List<TodoItem> _sorted(List<TodoItem> list) {
    final indexed = list.asMap().entries.toList();
    indexed.sort((a, b) {
      final ta = a.value, tb = b.value;
      final oa = _isOverdue(ta) ? 0 : 1, ob = _isOverdue(tb) ? 0 : 1;
      if (oa != ob) return oa - ob;
      final da = ta.dueDate, db = tb.dueDate;
      if (da != null && db != null && da != db) return da.compareTo(db);
      if (da != null && db == null) return -1;
      if (da == null && db != null) return 1;
      return a.key - b.key;
    });
    return indexed.map((e) => e.value).toList();
  }

  String get _emptyMessage => switch (_filter) {
    'done' => 'Nothing ticked off yet.',
    'mine' => 'Nothing on your list.',
    'shared' => 'No shared to-dos.',
    _ =>
      "All clear. Add one here, or tell $kAppName in Chat, like “remind me to book the MOT”.",
  };

  @override
  Widget build(BuildContext context) {
    final me = _members.me;
    final filters = [
      ('all', 'All'),
      if (me != null) ('mine', 'Mine'),
      ('shared', 'Shared'),
      ('done', 'Completed'),
    ];
    final visible = _sorted(
      _todos.where((t) {
        if (_filter == 'shared') return t.isShared;
        if (_filter == 'mine') return t.assigneePersonId == me;
        return true;
      }).toList(),
    );

    return Scaffold(
      backgroundColor: Colors.transparent,
      floatingActionButton: _section == 'todos'
          ? FloatingActionButton.extended(
              key: const Key('todo_add_fab'),
              heroTag: 'todo_add_fab',
              backgroundColor: KinbrainColors.primary,
              foregroundColor: Colors.white,
              onPressed: _openAddSheet,
              icon: const Icon(Icons.add),
              label: const Text('Add to-do'),
            )
          : null,
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(14, 10, 14, 4),
            child: SizedBox(
              width: double.infinity,
              child: SegmentedButton<String>(
                key: const Key('todos_mode_switcher'),
                showSelectedIcon: false,
                segments: const [
                  ButtonSegment(value: 'todos', label: Text('To-dos')),
                  ButtonSegment(value: 'reminders', label: Text('Reminders')),
                  ButtonSegment(value: 'shopping', label: Text('Shopping')),
                ],
                selected: {_section},
                onSelectionChanged: (s) => setState(() => _section = s.first),
              ),
            ),
          ),
          if (_section == 'reminders')
            Expanded(
              child: RemindersView(
                controller: widget.controller,
                members: _members,
              ),
            )
          else if (_section == 'shopping')
            Expanded(child: ShoppingView(controller: widget.controller))
          else ...[
            Padding(
              padding: const EdgeInsets.fromLTRB(14, 6, 14, 6),
              child: Align(
                alignment: Alignment.centerLeft,
                child: Wrap(
                  spacing: 8,
                  runSpacing: 4,
                  children: [
                    for (final entry in filters)
                      ChoiceChip(
                        label: Text(entry.$2),
                        selected: _filter == entry.$1,
                        onSelected: (_) {
                          final reload =
                              (entry.$1 == 'done') != (_filter == 'done');
                          setState(() => _filter = entry.$1);
                          if (reload) _loadTodos();
                        },
                      ),
                  ],
                ),
              ),
            ),
            Expanded(
              child: _loading && _todos.isEmpty
                  ? const Center(child: CircularProgressIndicator())
                  : _error != null
                  ? LoadErrorView(message: _error!, onRetry: _loadTodos)
                  : visible.isEmpty
                  ? Center(
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 32),
                        child: Text(
                          _emptyMessage,
                          textAlign: TextAlign.center,
                          style: TextStyle(color: KinbrainColors.inkMuted),
                        ),
                      ),
                    )
                  : RefreshIndicator(
                      onRefresh: () => _loadTodos(quiet: true),
                      child: ListView.builder(
                        padding: const EdgeInsets.fromLTRB(14, 6, 14, 88),
                        itemCount: visible.length,
                        itemBuilder: (context, index) =>
                            _buildRow(visible[index]),
                      ),
                    ),
            ),
          ],
        ],
      ),
    );
  }

  Widget _buildRow(TodoItem todo) {
    final overdue = _isOverdue(todo);
    final muted = TextStyle(fontSize: 13, color: KinbrainColors.inkMuted);
    final card = Card(
      child: ListTile(
        contentPadding: const EdgeInsets.only(left: 4, right: 8),
        onTap: () => _openTodoSheet(existing: todo),
        leading: Semantics(
          label: todo.isDone
              ? 'Reopen ${todo.title}'
              : 'Complete ${todo.title}',
          child: SizedBox(
            width: 48,
            height: 48,
            child: Checkbox(
              key: Key('todo_check_${todo.id}'),
              value: todo.isDone,
              activeColor: KinbrainColors.primary,
              onChanged: (_) => _toggleTodo(todo),
            ),
          ),
        ),
        title: AnimatedDefaultTextStyle(
          duration: const Duration(milliseconds: 200),
          style: TextStyle(
            fontSize: 16,
            fontWeight: FontWeight.w600,
            color: todo.isDone ? KinbrainColors.inkMuted : KinbrainColors.ink,
            decoration: todo.isDone ? TextDecoration.lineThrough : null,
          ),
          child: Text(todo.title),
        ),
        subtitle: Wrap(
          spacing: 10,
          children: [
            if (todo.priority == 'high')
              Text(
                'High priority',
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w700,
                  color: KinbrainColors.warning,
                ),
              ),
            Text(
              todo.isShared
                  ? 'Shared'
                  : todo.assigneePersonId == _members.me
                  ? 'You'
                  : _personName(todo.assigneePersonId!),
              style: muted,
            ),
            if (todo.dueDate != null)
              Text(
                overdue
                    ? 'Overdue · ${_formatDue(todo.dueDate!)}'
                    : 'Due ${_formatDue(todo.dueDate!)}',
                style: overdue
                    ? TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.w600,
                        color: KinbrainColors.warning,
                      )
                    : muted,
              ),
            if (todo.isRecurring)
              Text('Repeats', style: TextStyle(fontSize: 13, color: KinbrainColors.info)),
          ],
        ),
        trailing: todo.isRecurring && !todo.isDone
            ? IconButton(
                tooltip: 'Skip this time',
                icon: const Icon(Icons.skip_next),
                onPressed: () => _skipTodo(todo),
              )
            : null,
      ),
    );

    return Padding(
      key: ValueKey(todo.id),
      padding: const EdgeInsets.only(bottom: 10),
      child: todo.isDone
          ? card
          : Dismissible(
              key: ValueKey('dismiss_${todo.id}'),
              direction: DismissDirection.startToEnd,
              confirmDismiss: (_) async {
                await _toggleTodo(todo);
                return false; // the row animates out on its own after linger
              },
              background: Container(
                alignment: Alignment.centerLeft,
                padding: const EdgeInsets.only(left: 20),
                decoration: BoxDecoration(
                  color: KinbrainColors.primarySoft,
                  borderRadius: BorderRadius.circular(14),
                ),
                child: Row(
                  children: [
                    Icon(Icons.check, color: KinbrainColors.accent),
                    const SizedBox(width: 8),
                    Text(
                      'Done',
                      style: TextStyle(
                        color: KinbrainColors.accent,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ],
                ),
              ),
              child: card,
            ),
    );
  }
}

/// "For": the whole household, or one member with a Kinbrain account.
class _AssigneePicker extends StatelessWidget {
  const _AssigneePicker({
    required this.members,
    required this.selected,
    required this.onChanged,
  });

  final AssignableMembers members;

  /// '' = shared with the whole household.
  final String selected;
  final ValueChanged<String> onChanged;

  @override
  Widget build(BuildContext context) {
    final options = <(String, String)>[
      ('', 'Whole household'),
      for (final m in members.members)
        (m.personId, m.personId == members.me ? '${m.label} (you)' : m.label),
    ];
    // Someone no longer on the members list keeps their chip while editing.
    if (selected.isNotEmpty && !options.any((o) => o.$1 == selected)) {
      final raw = selected.split(':').last.replaceAll('-', ' ');
      options.add((selected, raw.isEmpty ? selected : raw));
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          'For',
          style: TextStyle(
            fontSize: 13,
            fontWeight: FontWeight.w600,
            color: KinbrainColors.inkMuted,
          ),
        ),
        const SizedBox(height: 6),
        Wrap(
          spacing: 8,
          runSpacing: 4,
          children: [
            for (final o in options)
              ChoiceChip(
                key: Key('todo_for_${o.$1.isEmpty ? 'household' : o.$1}'),
                label: Text(o.$2),
                selected: selected == o.$1,
                onSelected: (_) => onChanged(o.$1),
              ),
          ],
        ),
      ],
    );
  }
}
