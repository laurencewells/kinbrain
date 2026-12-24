import '../screens/todos/uk_grocery_lexicon.dart';
import 'dart:typed_data';

import 'api_client.dart';
import 'mistake_models.dart';
import 'models.dart';
import 'tidy_models.dart';

/// Shared in-memory shopping list store used by [DemoKinbrainApi] and test fakes.
class InMemoryShoppingStore {
  InMemoryShoppingStore({
    required List<ShoppingItem> open,
    required List<ShoppingItem> bought,
    required List<ShoppingHistoryItem> history,
    this.actor = 'tessa@example.com',
  }) : open = List.of(open),
       bought = List.of(bought),
       history = List.of(history);

  List<ShoppingItem> open;
  List<ShoppingItem> bought;
  List<ShoppingHistoryItem> history;
  final String actor;

  ShoppingSnapshot snapshot() {
    final sortedOpen = List.of(open)
      ..sort((a, b) {
        final catCmp = kShoppingCategories
            .indexOf(a.category)
            .compareTo(kShoppingCategories.indexOf(b.category));
        if (catCmp != 0) return catCmp;
        return a.name.toLowerCase().compareTo(b.name.toLowerCase());
      });
    final sortedBought = List.of(bought)
      ..sort((a, b) => (b.boughtAt ?? '').compareTo(a.boughtAt ?? ''));
    final sortedHistory = List.of(history)
      ..sort((a, b) {
        final countCmp = b.buyCount.compareTo(a.buyCount);
        if (countCmp != 0) return countCmp;
        return b.lastBoughtAt.compareTo(a.lastBoughtAt);
      });
    return ShoppingSnapshot(
      open: sortedOpen,
      bought: sortedBought,
      history: sortedHistory,
    );
  }

  ShoppingItem addItem({
    required String name,
    String? quantity,
    String? category,
    String? notes,
  }) {
    final trimmed = name.trim();
    final norm = normalizeShoppingQuery(trimmed);
    final now = DateTime.now().toUtc().toIso8601String();
    final cleanQty = quantity != null && quantity.trim().isNotEmpty
        ? quantity.trim()
        : null;
    final cleanNotes = notes != null && notes.trim().isNotEmpty
        ? notes.trim()
        : null;

    final openIdx = open.indexWhere((i) => i.normalizedName == norm);
    if (openIdx >= 0) {
      final existing = open[openIdx];
      final updated = existing.copyWith(
        quantity: cleanQty ?? existing.quantity,
        category: category != null && kShoppingCategories.contains(category)
            ? category
            : existing.category,
        notes: cleanNotes ?? existing.notes,
        updatedAt: now,
      );
      open[openIdx] = updated;
      return updated;
    }

    final boughtIdx = bought.indexWhere((i) => i.normalizedName == norm);
    if (boughtIdx >= 0) {
      final existing = bought.removeAt(boughtIdx);
      final reopened = existing.copyWith(
        status: 'open',
        quantity: cleanQty ?? existing.quantity,
        category: category != null && kShoppingCategories.contains(category)
            ? category
            : existing.category,
        notes: cleanNotes ?? existing.notes,
        boughtAt: null,
        boughtBy: null,
        updatedAt: now,
      );
      open.add(reopened);
      return reopened;
    }

    String resolvedCategory;
    if (category != null && kShoppingCategories.contains(category)) {
      resolvedCategory = category;
    } else {
      final histMatch = history.where((h) => h.normalizedName == norm);
      resolvedCategory = histMatch.isNotEmpty
          ? histMatch.first.category
          : inferShoppingCategoryFromLexicon(trimmed);
    }

    final slug = norm.isEmpty ? 'item' : norm.replaceAll(' ', '-');
    var id = 'shop:$slug';
    var suffix = 2;
    final existingIds = {
      for (final i in open) i.id,
      for (final i in bought) i.id,
    };
    while (existingIds.contains(id)) {
      id = 'shop:$slug-$suffix';
      suffix++;
    }

    final item = ShoppingItem(
      id: id,
      name: trimmed,
      normalizedName: norm,
      quantity: cleanQty,
      category: resolvedCategory,
      notes: cleanNotes,
      status: 'open',
      addedBy: actor,
      createdAt: now,
      updatedAt: now,
    );
    open.add(item);
    return item;
  }

  ShoppingItem updateItem(
    String id, {
    String? name,
    String? quantity,
    String? category,
    String? notes,
    String? status,
  }) {
    var inOpen = true;
    var idx = open.indexWhere((i) => i.id == id);
    if (idx < 0) {
      inOpen = false;
      idx = bought.indexWhere((i) => i.id == id);
    }
    if (idx < 0) {
      throw const ApiException(404, 'Shopping item not found.');
    }

    final existing = inOpen ? open[idx] : bought[idx];
    final now = DateTime.now().toUtc().toIso8601String();
    final nextName = name != null && name.trim().isNotEmpty
        ? name.trim()
        : existing.name;
    final nextNorm = name != null && name.trim().isNotEmpty
        ? normalizeShoppingQuery(nextName)
        : existing.normalizedName;
    final nextQty = quantity == null
        ? existing.quantity
        : (quantity.trim().isEmpty ? null : quantity.trim());
    final nextNotes = notes == null
        ? existing.notes
        : (notes.trim().isEmpty ? null : notes.trim());
    final nextCategory = category != null && kShoppingCategories.contains(category)
        ? category
        : existing.category;
    final nextStatus = status == 'bought' || status == 'open'
        ? status!
        : existing.status;

    final movedToBought = existing.status != 'bought' && nextStatus == 'bought';
    final movedToOpen = existing.status == 'bought' && nextStatus == 'open';

    final updated = existing.copyWith(
      name: nextName,
      normalizedName: nextNorm,
      quantity: nextQty,
      category: nextCategory,
      notes: nextNotes,
      status: nextStatus,
      boughtAt: movedToBought ? now : (movedToOpen ? null : existing.boughtAt),
      boughtBy: movedToBought
          ? actor
          : (movedToOpen ? null : existing.boughtBy),
      updatedAt: now,
    );

    if (movedToBought) {
      if (inOpen) open.removeAt(idx);
      bought.add(updated);
      _recordHistory(updated, now);
    } else if (movedToOpen) {
      if (!inOpen) bought.removeAt(idx);
      open.add(updated);
    } else if (inOpen) {
      open[idx] = updated;
    } else {
      bought[idx] = updated;
    }
    return updated;
  }

  void _recordHistory(ShoppingItem item, String now) {
    final histIdx = history.indexWhere(
      (h) => h.normalizedName == item.normalizedName,
    );
    if (histIdx >= 0) {
      final prev = history[histIdx];
      history[histIdx] = ShoppingHistoryItem(
        normalizedName: prev.normalizedName,
        displayName: item.name,
        category: item.category,
        defaultQuantity: item.quantity ?? prev.defaultQuantity,
        buyCount: prev.buyCount + 1,
        lastBoughtAt: now,
      );
    } else {
      history.add(
        ShoppingHistoryItem(
          normalizedName: item.normalizedName,
          displayName: item.name,
          category: item.category,
          defaultQuantity: item.quantity,
          buyCount: 1,
          lastBoughtAt: now,
        ),
      );
    }
  }

  void deleteItem(String id) {
    open.removeWhere((i) => i.id == id);
    bought.removeWhere((i) => i.id == id);
  }

  int clearBought() {
    final count = bought.length;
    bought.clear();
    return count;
  }
}

/// A Kinbrain that runs entirely on the phone with a made-up household, for
/// trying the app and taking screenshots. Build with --dart-define=KINBRAIN_DEMO=true.
class DemoKinbrainApi implements KinbrainApi {
  String lastRequestedEmail = '';
  bool loggedOut = false;
  final List<String> confirmedActions = [];
  final List<String> undoneMutations = [];
  final List<String> completedTodos = [];

  static DateTime get _today {
    final n = DateTime.now();
    return DateTime(n.year, n.month, n.day);
  }

  static String _at(int days, int hour, [int minute = 0]) => _today
      .add(Duration(days: days, hours: hour, minutes: minute))
      .toUtc()
      .toIso8601String();

  static String _day(int days) =>
      _today.add(Duration(days: days)).toIso8601String().substring(0, 10);

  List<ChatMessage> messages = [
    ChatMessage(
      id: 'm1',
      role: 'user',
      senderName: 'Tessa',
      text: 'Swimming for Ella moved to Thursdays 5pm from next week',
      createdAt: _at(-1, 19, 2),
    ),
    ChatMessage(
      id: 'm2',
      role: 'assistant',
      senderName: kAppName,
      text:
          "Moved Ella's **swimming** to Thursdays at 5pm, starting next Thursday. It was on Tuesdays.",
      createdAt: _at(-1, 19, 3),
    ),
    ChatMessage(
      id: 'm3',
      role: 'user',
      senderName: 'Tessa',
      text: "What's on this weekend?",
      createdAt: _at(0, 8, 10),
    ),
    ChatMessage(
      id: 'm4',
      role: 'assistant',
      senderName: kAppName,
      text: '- **Sat 10:00** Ella\'s football (Viv is driving, needs shin pads)\n'
          '- **Sat 15:00** Grandma Jean\'s birthday tea\n'
          '- **Sun** nothing booked\n\n'
          'Heads-up: the car insurance renews in 9 days.',
      createdAt: _at(0, 8, 11),
    ),
  ];

  List<StagedActionItem> stagedActions = [
    StagedActionItem(
      id: 'act_1',
      proposedBy: kAppName,
      summary:
          'Year 4 trip to the Science Museum, Fri 15 Jan. Packed lunch, and the consent form back by Mon 11 Jan. Add both?',
      status: 'pending',
      createdAt: _at(0, 7, 45),
    ),
  ];

  List<CalendarEntry> calendarEntries = [
    CalendarEntry(
      id: 'cal:swim',
      kind: 'routine',
      title: "Ella's swimming",
      startAt: _at(0, 17),
      allDay: false,
      location: 'Leisure Centre',
      rrule: 'FREQ=WEEKLY;BYDAY=TH',
      status: 'confirmed',
      instanceDate: _day(0),
      isRecurringInstance: true,
      links: const [CalendarEntryLink(nodeId: 'person:ella', relation: 'ATTENDS', label: 'Ella')],
    ),
    CalendarEntry(
      id: 'cal:dentist',
      kind: 'event',
      title: 'Dentist: Viv',
      startAt: _at(1, 9, 30),
      allDay: false,
      location: 'Smile Dental',
      status: 'confirmed',
    ),
    CalendarEntry(
      id: 'cal:bottles',
      kind: 'routine',
      title: 'Bottles out (recycling)',
      startAt: _day(2),
      allDay: true,
      rrule: 'FREQ=WEEKLY',
      status: 'confirmed',
      instanceDate: _day(2),
      isRecurringInstance: true,
    ),
    CalendarEntry(
      id: 'cal:football',
      kind: 'event',
      title: "Ella's football",
      startAt: _at(3, 10),
      allDay: false,
      location: 'Millbrook Rec',
      notes: 'Shin pads. Viv driving.',
      status: 'confirmed',
    ),
    CalendarEntry(
      id: 'cal:tea',
      kind: 'event',
      title: "Grandma Jean's birthday tea",
      startAt: _at(3, 15),
      allDay: false,
      status: 'confirmed',
    ),
    CalendarEntry(
      id: 'cal:insurance',
      kind: 'deadline',
      title: 'Car insurance renews',
      startAt: _day(9),
      allDay: true,
      status: 'confirmed',
    ),
  ];

  List<TodoItem> todos = [
    TodoItem(
      id: 'todo:1',
      title: 'Book MOT for the Golf',
      priority: 'high',
      status: 'open',
      dueDate: _day(6),
    ),
    TodoItem(
      id: 'todo:2',
      title: 'Return library books',
      priority: 'normal',
      status: 'open',
      dueDate: _day(-1),
    ),
    TodoItem(
      id: 'todo:3',
      title: 'Buy a birthday present for Grandma Jean',
      priority: 'normal',
      status: 'open',
      assigneePersonId: 'person:tessa',
      dueDate: _day(2),
    ),
    const TodoItem(
      id: 'todo:4',
      title: 'Water the plants',
      priority: 'normal',
      status: 'open',
      rrule: 'FREQ=WEEKLY',
    ),
  ];

  BrainSnapshot brain = const BrainSnapshot(
    nodes: [
      BrainNode(id: 'person:ella', type: 'Person', label: 'Ella', props: {'notes': 'Year 4 at St Mary\'s. Swimming on Thursdays.'}),
      BrainNode(id: 'person:viv', type: 'Person', label: 'Viv', props: {'notes': 'Does the Saturday football run.'}),
      BrainNode(id: 'person:tessa', type: 'Person', label: 'Tessa', props: {}),
      BrainNode(id: 'person:grandma-jean', type: 'Person', label: 'Grandma Jean', props: {'notes': 'Birthday this Saturday.'}),
      BrainNode(id: 'pet:biscuit', type: 'Pet', label: 'Biscuit', props: {'notes': 'Cockapoo. Vaccinations due in March.'}),
      BrainNode(id: 'org:st-marys', type: 'Organization', label: "St Mary's Primary", props: {}),
      BrainNode(id: 'place:leisure-centre', type: 'Place', label: 'Leisure Centre', props: {}),
      BrainNode(id: 'vehicle:golf', type: 'Vehicle', label: 'VW Golf', props: {'registration': 'AB19 XYZ', 'mot_due': 'next week'}),
      BrainNode(id: 'asset:boiler', type: 'Asset', label: 'Boiler', props: {'notes': 'Service due in January.'}),
      BrainNode(id: 'account:car-insurance', type: 'Account', label: 'Car insurance', props: {'renews': 'in 9 days'}),
    ],
    profiles: [
      LivingProfile(
        key: 'household',
        content:
            'Tessa, Viv and Ella (9) live in Millbrook with Biscuit the dog. School run at 08:20; Grandma Jean helps on Wednesdays.',
      ),
    ],
    playbooks: [
      PlaybookItem(
        id: 'pb:holiday',
        title: 'Holiday packing',
        body: 'Passports, chargers, Ella\'s inhaler, snacks for the car.',
      ),
    ],
    edges: [
      BrainEdge(sourceId: 'person:ella', targetId: 'org:st-marys', relation: 'ATTENDS'),
      BrainEdge(sourceId: 'person:ella', targetId: 'place:leisure-centre', relation: 'ATTENDS'),
      BrainEdge(sourceId: 'person:viv', targetId: 'person:ella', relation: 'PARENT_OF'),
      BrainEdge(sourceId: 'person:tessa', targetId: 'person:ella', relation: 'PARENT_OF'),
      BrainEdge(sourceId: 'person:grandma-jean', targetId: 'person:ella', relation: 'GRANDPARENT_OF'),
      BrainEdge(sourceId: 'person:tessa', targetId: 'pet:biscuit', relation: 'OWNS'),
      BrainEdge(sourceId: 'person:viv', targetId: 'vehicle:golf', relation: 'OWNS'),
      BrainEdge(sourceId: 'account:car-insurance', targetId: 'vehicle:golf', relation: 'COVERS'),
    ],
  );

  @override
  Future<void> requestCode(String email) async {
    lastRequestedEmail = email;
  }

  @override
  Future<KinbrainSession> verifyCode(
    String email,
    String code, {
    String? deviceName,
  }) async {
    return KinbrainSession(
      token: 'kinbrain_mob_test_token_12345678901234567890',
      email: email,
      familyId: 'hartley',
      role: 'admin',
    );
  }

  @override
  Future<void> logout(String token, {String? pushEndpoint}) async {
    loggedOut = true;
  }

  @override
  Future<HouseholdOverview> getOverview(String token) async {
    return const HouseholdOverview(
      email: 'tessa@example.com',
      familyId: 'hartley',
      role: 'admin',
      timezone: 'Europe/London',
      approvalMode: 'smart',
      briefingHour: 7,
      briefingMinute: 30,
    );
  }

  @override
  Future<void> updateApprovalMode(String token, String mode) async {}

  @override
  Future<void> setPrimaryChannel(String token, String? channel) async {}

  @override
  Future<String> getBriefingPreview(String token) async =>
      '''Good morning Tessa.

Today: Ella's swimming at 17:00 (goggles!).
Tomorrow: Viv's dentist at 09:30.

To-dos: return the library books (overdue), book the Golf's MOT.
Heads-up: car insurance renews in 9 days.''';

  @override
  Future<ChatHistoryResponse> getChatHistory(
    String token, {
    int limit = 50,
    String? before,
  }) async {
    final older = before == null
        ? messages
        : messages.where((m) => m.createdAt.compareTo(before) < 0).toList();
    final page = older.length > limit ? older.sublist(older.length - limit) : older;
    return ChatHistoryResponse(
      messages: List.of(page),
      stagedActions: before == null ? List.of(stagedActions) : const [],
      hasMore: older.length > limit,
    );
  }

  bool chatCleared = false;

  @override
  Future<void> clearChat(String token) async {
    chatCleared = true;
    messages = [];
  }

  @override
  Future<SendChatResponse> sendChatMessage(
    String token, {
    String? text,
    ChatAttachmentUpload? attachment,
  }) async {
    final userMsg = ChatMessage(
      id: 'u_${messages.length}',
      role: 'user',
      senderName: 'Robin',
      text: text ?? '[Attachment]',
      createdAt: '2037-12-04T08:10:00Z',
    );
    final botMsg = ChatMessage(
      id: 'a_${messages.length}',
      role: 'assistant',
      senderName: kAppName,
      text: 'Added Oat Milk to your shopping list.',
      createdAt: '2037-12-04T08:10:01Z',
    );
    messages.addAll([userMsg, botMsg]);
    return SendChatResponse(
      reply: botMsg.text,
      userMessage: userMsg,
      assistantMessage: botMsg,
      stagedActions: const [],
      undoMutationId: 'mut_1',
      committedSummary: 'Added Oat Milk',
    );
  }

  @override
  Future<String> confirmStagedAction(String token, String actionId) async {
    confirmedActions.add(actionId);
    stagedActions.removeWhere((a) => a.id == actionId);
    return 'Added swimming lesson';
  }

  @override
  Future<void> ignoreStagedAction(String token, String actionId) async {
    stagedActions.removeWhere((a) => a.id == actionId);
  }

  @override
  Future<String> undoMutation(String token, String mutationId) async {
    undoneMutations.add(mutationId);
    return 'Removed Oat Milk';
  }

  @override
  Future<List<CalendarEntry>> listCalendar(
    String token, {
    required String fromIso,
    required String toIso,
  }) async {
    return List.of(calendarEntries);
  }

  @override
  Future<CalendarEntry> createCalendarEntry(
    String token, {
    required String title,
    required String kind,
    required String startAt,
    String? endAt,
    bool allDay = false,
    String? location,
    String? notes,
    String? rrule,
    List<String>? attendees,
    List<String>? involves,
  }) async {
    calendarCreates.add({'title': title, 'attendees': attendees});
    final entry = CalendarEntry(
      id: 'cal:${calendarEntries.length + 1}',
      kind: kind,
      title: title,
      startAt: startAt,
      allDay: allDay,
      location: location,
      notes: notes,
      rrule: rrule,
      status: 'confirmed',
      links: [
        for (final id in attendees ?? const <String>[])
          CalendarEntryLink(nodeId: id, relation: 'ATTENDS', label: _personLabel(id)),
      ],
    );
    calendarEntries.add(entry);
    return entry;
  }

  final List<Map<String, Object?>> calendarCreates = [];
  final List<Map<String, Object?>> calendarUpdates = [];

  String? _personLabel(String id) {
    for (final n in brain.nodes) {
      if (n.id == id) return n.label;
    }
    return null;
  }
  final List<(String, String?)> calendarDeletes = [];

  @override
  Future<CalendarEntry> updateCalendarEntry(
    String token,
    String eventId, {
    String? title,
    String? startAt,
    String? endAt,
    bool? allDay,
    String? location,
    String? notes,
    String? rrule,
    String? instanceDate,
    List<String>? attendees,
    List<String>? involves,
    String? kind,
  }) async {
    calendarUpdates.add({
      'id': eventId,
      'title': title,
      'startAt': startAt,
      'rrule': rrule,
      'instanceDate': instanceDate,
      'attendees': attendees,
    });
    final i = calendarEntries.indexWhere((e) => e.id == eventId);
    final old = calendarEntries[i];
    final updated = CalendarEntry(
      id: old.id,
      kind: old.kind,
      title: title ?? old.title,
      startAt: startAt ?? old.startAt,
      allDay: allDay ?? old.allDay,
      location: location ?? old.location,
      notes: notes ?? old.notes,
      rrule: instanceDate == null && rrule != null ? rrule : old.rrule,
      status: old.status,
      instanceDate: old.instanceDate,
      isRecurringInstance: old.isRecurringInstance,
      links: attendees == null
          ? old.links
          : [
              ...old.links.where((l) => !(l.isPerson && l.relation == 'ATTENDS')),
              for (final id in attendees)
                CalendarEntryLink(nodeId: id, relation: 'ATTENDS', label: _personLabel(id)),
            ],
    );
    calendarEntries[i] = updated;
    return updated;
  }

  @override
  Future<void> deleteCalendarEntry(
    String token,
    String eventId, {
    String? instanceDate,
  }) async {
    calendarDeletes.add((eventId, instanceDate));
    if (instanceDate == null) calendarEntries.removeWhere((e) => e.id == eventId);
  }

  @override
  Future<String> getCalendarSubscribeUrl(String token) async =>
      'https://kinbrain.example/calendar/abc.ics';

  final List<Map<String, Object?>> todoUpdates = [];

  @override
  Future<void> updateTodo(
    String token,
    String todoId, {
    String? title,
    String? notes,
    String? dueDate,
    String? priority,
    String? assigneePersonId,
  }) async {
    todoUpdates.add({'id': todoId, 'title': title, 'dueDate': dueDate, 'assignee': assigneePersonId});
    todos = todos
        .map((t) => t.id == todoId
            ? TodoItem(
                id: t.id,
                title: title ?? t.title,
                notes: notes ?? t.notes,
                priority: priority ?? t.priority,
                assigneePersonId: assigneePersonId == null
                    ? t.assigneePersonId
                    : (assigneePersonId.isEmpty ? null : assigneePersonId),
                rrule: t.rrule,
                status: t.status,
                dueDate: dueDate == null ? t.dueDate : (dueDate.isEmpty ? null : dueDate),
              )
            : t)
        .toList();
  }

  @override
  Future<List<TodoItem>> listTodos(String token, {String status = 'open'}) async {
    return todos.where((t) => status == 'done' ? t.isDone : !t.isDone).toList();
  }

  @override
  Future<TodoItem> createTodo(
    String token, {
    required String title,
    String? notes,
    String? assigneePersonId,
    String priority = 'normal',
    String? dueDate,
  }) async {
    final todo = TodoItem(
      id: 'todo:${todos.length + 1}',
      title: title,
      notes: notes,
      assigneePersonId: assigneePersonId,
      priority: priority,
      status: 'open',
      dueDate: dueDate,
    );
    todos.add(todo);
    return todo;
  }

  @override
  Future<void> completeTodo(String token, String todoId) async {
    completedTodos.add(todoId);
    todos = todos
        .map((t) => t.id == todoId
            ? TodoItem(
                id: t.id,
                title: t.title,
                priority: t.priority,
                status: 'done',
                dueDate: t.dueDate,
              )
            : t)
        .toList();
  }

  @override
  Future<void> reopenTodo(String token, String todoId) async {}

  @override
  Future<void> skipTodo(String token, String todoId) async {}

  @override
  Future<void> deleteTodo(String token, String todoId) async {
    todos.removeWhere((t) => t.id == todoId);
  }

  @override
  Future<BrainSnapshot> getBrainSnapshot(String token) async => brain;

  @override
  Future<AssignableMembers> listAssignableMembers(String token) async =>
      const AssignableMembers(
        members: [
          AssignableMember(personId: 'person:viv', label: 'Viv'),
          AssignableMember(personId: 'person:tessa', label: 'Tessa'),
        ],
        me: 'person:tessa',
      );

  @override
  Future<void> updateNode(
    String token,
    String nodeId, {
    required String label,
    Map<String, dynamic>? props,
  }) async {}

  @override
  Future<void> deleteNode(String token, String nodeId) async {}

  final List<BrainNode> createdNodes = [];

  @override
  Future<BrainNode> createNode(
    String token, {
    required String type,
    required String label,
    String? notes,
  }) async {
    final node = BrainNode(
      id: '${type.toLowerCase()}:${label.toLowerCase().replaceAll(' ', '-')}',
      type: type,
      label: label,
      props: {'notes': ?notes},
    );
    createdNodes.add(node);
    return node;
  }

  // Mistake reports kept in memory for the demo household.
  final List<MistakeReport> _mistakes = [];

  @override
  Future<void> reportMistake(
    String token, {
    required String source,
    String? targetKind,
    String? targetId,
    String? reason,
    String? comment,
  }) async {
    final trimmed = comment?.trim();
    _mistakes.insert(
      0,
      MistakeReport(
        id: 'demo_mistake_${_mistakes.length + 1}',
        createdAt: DateTime.now().toUtc().toIso8601String(),
        reporterName: 'you',
        source: source,
        reason: reason,
        comment: trimmed == null || trimmed.isEmpty ? null : trimmed,
        status: 'open',
      ),
    );
  }

  @override
  Future<List<MistakeReport>> listMistakes(
    String token, {
    String? status,
  }) async =>
      _mistakes.where((m) => status == null || m.status == status).toList();

  @override
  Future<void> markMistakeReviewed(String token, String id) async {
    final i = _mistakes.indexWhere((m) => m.id == id);
    if (i < 0) {
      return;
    }
    final m = _mistakes[i];
    _mistakes[i] = MistakeReport(
      id: m.id,
      createdAt: m.createdAt,
      reporterName: m.reporterName,
      source: m.source,
      reason: m.reason,
      comment: m.comment,
      status: 'reviewed',
      events: m.events,
      messages: m.messages,
      briefingText: m.briefingText,
    );
  }

  @override
  Future<void> deleteMistake(String token, String id) async {
    _mistakes.removeWhere((m) => m.id == id);
  }

  // Tidy up queue: two canned cards for the demo household.
  final List<TidyCard> _tidy = [
    const TidyCard(
      id: 'demo_tidy_1',
      kind: 'person_pair',
      prompt: 'Are these the same person?',
      input: 'yes_no',
      options: [
        TidyOption(id: 'a', label: 'Gran', hint: 'Mentioned in 4 events'),
        TidyOption(id: 'b', label: 'Granny Pat', hint: 'Mentioned in 1 event'),
      ],
    ),
    const TidyCard(
      id: 'demo_tidy_2',
      kind: 'gap_question',
      prompt: "What's the name of Ella's school?",
      input: 'text',
    ),
  ];

  @override
  Future<int> tidySummary(String token) async => _tidy.length;

  @override
  Future<List<TidyCard>> tidyCards(String token, {int limit = 10}) async =>
      _tidy.take(limit).toList();

  @override
  Future<String?> answerTidyCard(
    String token,
    String id,
    String answer, {
    String? value,
  }) async {
    final i = _tidy.indexWhere((c) => c.id == id);
    if (i < 0) throw const TidyConflict();
    _tidy.removeAt(i);
    if (answer != 'yes') return null;
    return i == 0 && value == null
        ? 'Gran and Granny Pat are now one person'
        : 'Saved';
  }

  final InMemoryShoppingStore _shopping = InMemoryShoppingStore(
    actor: 'tessa@example.com',
    open: [
      ShoppingItem(
        id: 'shop:bananas',
        name: 'Bananas',
        normalizedName: 'bananas',
        quantity: '1 bunch',
        category: 'produce',
        status: 'open',
        addedBy: 'tessa@example.com',
        createdAt: _at(-1, 18),
        updatedAt: _at(-1, 18),
      ),
      ShoppingItem(
        id: 'shop:sourdough',
        name: 'Sourdough',
        normalizedName: 'sourdough',
        category: 'bakery',
        status: 'open',
        addedBy: 'viv@example.com',
        createdAt: _at(-1, 19),
        updatedAt: _at(-1, 19),
      ),
      ShoppingItem(
        id: 'shop:oat-milk',
        name: 'Oat milk',
        normalizedName: 'oat milk',
        quantity: '2L',
        category: 'dairy',
        notes: 'Barista',
        status: 'open',
        addedBy: 'tessa@example.com',
        createdAt: _at(0, 7, 30),
        updatedAt: _at(0, 7, 30),
      ),
      ShoppingItem(
        id: 'shop:free-range-eggs',
        name: 'Free range eggs',
        normalizedName: 'free range eggs',
        quantity: '6',
        category: 'dairy',
        status: 'open',
        addedBy: 'tessa@example.com',
        createdAt: _at(0, 7, 35),
        updatedAt: _at(0, 7, 35),
      ),
      ShoppingItem(
        id: 'shop:chicken-breasts',
        name: 'Chicken breasts',
        normalizedName: 'chicken breasts',
        quantity: '500g',
        category: 'meat_fish',
        status: 'open',
        addedBy: 'viv@example.com',
        createdAt: _at(0, 8),
        updatedAt: _at(0, 8),
      ),
      ShoppingItem(
        id: 'shop:tinned-tomatoes',
        name: 'Tinned tomatoes',
        normalizedName: 'tinned tomatoes',
        quantity: '2',
        category: 'pantry',
        status: 'open',
        addedBy: 'tessa@example.com',
        createdAt: _at(0, 8, 10),
        updatedAt: _at(0, 8, 10),
      ),
    ],
    bought: [
      ShoppingItem(
        id: 'shop:butter',
        name: 'Butter',
        normalizedName: 'butter',
        category: 'dairy',
        status: 'bought',
        addedBy: 'tessa@example.com',
        boughtAt: _at(0, 8, 15),
        boughtBy: 'tessa@example.com',
        createdAt: _at(-1, 17),
        updatedAt: _at(0, 8, 15),
      ),
      ShoppingItem(
        id: 'shop:washing-up-liquid',
        name: 'Washing-up liquid',
        normalizedName: 'washing up liquid',
        category: 'household',
        status: 'bought',
        addedBy: 'viv@example.com',
        boughtAt: _at(0, 8, 12),
        boughtBy: 'viv@example.com',
        createdAt: _at(-1, 17),
        updatedAt: _at(0, 8, 12),
      ),
    ],
    history: [
      ShoppingHistoryItem(
        normalizedName: 'oat milk',
        displayName: 'Oat milk',
        category: 'dairy',
        defaultQuantity: '2L',
        buyCount: 9,
        lastBoughtAt: _at(-2, 10),
      ),
      ShoppingHistoryItem(
        normalizedName: 'whole milk',
        displayName: 'Whole milk',
        category: 'dairy',
        defaultQuantity: '2 pints',
        buyCount: 6,
        lastBoughtAt: _at(-4, 11),
      ),
      ShoppingHistoryItem(
        normalizedName: 'bananas',
        displayName: 'Bananas',
        category: 'produce',
        defaultQuantity: '1 bunch',
        buyCount: 8,
        lastBoughtAt: _at(-3, 9),
      ),
      ShoppingHistoryItem(
        normalizedName: 'sourdough',
        displayName: 'Sourdough',
        category: 'bakery',
        buyCount: 5,
        lastBoughtAt: _at(-5, 10),
      ),
      ShoppingHistoryItem(
        normalizedName: 'free range eggs',
        displayName: 'Free range eggs',
        category: 'dairy',
        defaultQuantity: '6',
        buyCount: 7,
        lastBoughtAt: _at(-3, 12),
      ),
    ],
  );

  @override
  Future<ShoppingSnapshot> getShopping(String token) async =>
      _shopping.snapshot();

  @override
  Future<ShoppingItem> addShoppingItem(
    String token, {
    required String name,
    String? quantity,
    String? category,
    String? notes,
  }) async => _shopping.addItem(
    name: name,
    quantity: quantity,
    category: category,
    notes: notes,
  );

  @override
  Future<ShoppingItem> updateShoppingItem(
    String token,
    String id, {
    String? name,
    String? quantity,
    String? category,
    String? notes,
    String? status,
  }) async => _shopping.updateItem(
    id,
    name: name,
    quantity: quantity,
    category: category,
    notes: notes,
    status: status,
  );

  @override
  Future<void> deleteShoppingItem(String token, String id) async =>
      _shopping.deleteItem(id);

  @override
  Future<int> clearBoughtShopping(String token) async =>
      _shopping.clearBought();

  late final List<ReminderItem> _reminders = [
    ReminderItem(
      id: 'rem:pay-school-trip',
      title: 'Pay for Year 4 Science Museum trip',
      status: 'scheduled',
      fireAt: DateTime.now()
          .add(const Duration(hours: 3))
          .toUtc()
          .toIso8601String(),
      fireAtMs: DateTime.now()
          .add(const Duration(hours: 3))
          .millisecondsSinceEpoch,
      localTime: '20:00',
      recipientPersonId: 'person:tessa',
    ),
    ReminderItem(
      id: 'rem:pack-pe-kit',
      title: 'Pack PE kit and goggles',
      status: 'scheduled',
      fireAt: DateTime.now()
          .add(const Duration(days: 1))
          .toUtc()
          .toIso8601String(),
      fireAtMs: DateTime.now()
          .add(const Duration(days: 1))
          .millisecondsSinceEpoch,
      localTime: '07:45',
      rrule: 'FREQ=WEEKLY;BYDAY=WE',
      recipientPersonId: null,
    ),
  ];

  @override
  Future<List<ReminderItem>> listReminders(
    String token, {
    String status = 'upcoming',
  }) async {
    if (status == 'done') {
      return _reminders.where((r) => r.status == 'done').toList();
    }
    if (status == 'all') {
      return _reminders.where((r) => r.status != 'cancelled').toList();
    }
    return _reminders
        .where((r) => r.status == 'fired' || r.status == 'scheduled')
        .toList();
  }

  @override
  Future<ReminderItem> createReminder(
    String token, {
    required String title,
    String? localDate,
    String? localTime,
    int? inMinutes,
    String? rrule,
    String? recipientPersonId,
    String? notes,
  }) async {
    final now = DateTime.now();
    final target = inMinutes != null
        ? now.add(Duration(minutes: inMinutes))
        : _parseDemoLocal(localDate, localTime) ??
              now.add(const Duration(hours: 1));
    final hh = target.hour.toString().padLeft(2, '0');
    final mm = target.minute.toString().padLeft(2, '0');
    final item = ReminderItem(
      id: 'rem:demo-${_reminders.length + 1}',
      title: title,
      status: 'scheduled',
      fireAt: target.toUtc().toIso8601String(),
      fireAtMs: target.millisecondsSinceEpoch,
      localTime: localTime ?? '$hh:$mm',
      rrule: rrule,
      recipientPersonId: recipientPersonId,
      notes: notes,
    );
    _reminders.add(item);
    return item;
  }

  DateTime? _parseDemoLocal(String? localDate, String? localTime) {
    final now = DateTime.now();
    final parts = (localTime ?? '09:00').split(':');
    final h = int.tryParse(parts[0]) ?? 9;
    final m = parts.length > 1 ? (int.tryParse(parts[1]) ?? 0) : 0;
    if (localDate != null && localDate.isNotEmpty) {
      final d = DateTime.tryParse(localDate);
      if (d != null) return DateTime(d.year, d.month, d.day, h, m);
    }
    var candidate = DateTime(now.year, now.month, now.day, h, m);
    if (!candidate.isAfter(now)) {
      candidate = candidate.add(const Duration(days: 1));
    }
    return candidate;
  }

  @override
  Future<ReminderItem> updateReminder(
    String token,
    String id, {
    String? title,
    String? localDate,
    String? localTime,
    String? rrule,
    bool clearRrule = false,
    String? recipientPersonId,
    bool clearRecipient = false,
    String? notes,
    bool clearNotes = false,
  }) async {
    final idx = _reminders.indexWhere((r) => r.id == id);
    if (idx < 0) throw ApiException(404, 'Not found');
    final cur = _reminders[idx];
    final nextDt = (localDate != null || localTime != null)
        ? _parseDemoLocal(localDate, localTime ?? cur.localTime)
        : null;
    final updated = cur.copyWith(
      title: title,
      localTime: localTime,
      fireAt: nextDt?.toUtc().toIso8601String(),
      fireAtMs: nextDt?.millisecondsSinceEpoch,
      rrule: rrule,
      clearRrule: clearRrule,
      recipientPersonId: recipientPersonId,
      clearRecipient: clearRecipient,
      notes: notes,
      clearNotes: clearNotes,
    );
    _reminders[idx] = updated;
    return updated;
  }

  @override
  Future<ReminderItem> completeReminder(String token, String id) async {
    final idx = _reminders.indexWhere((r) => r.id == id);
    if (idx < 0) throw ApiException(404, 'Not found');
    final updated = _reminders[idx].copyWith(status: 'done');
    _reminders[idx] = updated;
    return updated;
  }

  @override
  Future<ReminderItem> snoozeReminder(
    String token,
    String id, {
    int? minutes,
    bool untilTomorrow = false,
  }) async {
    final idx = _reminders.indexWhere((r) => r.id == id);
    if (idx < 0) throw ApiException(404, 'Not found');
    final now = DateTime.now();
    final target = untilTomorrow
        ? DateTime(now.year, now.month, now.day + 1, 9, 0)
        : now.add(Duration(minutes: minutes ?? 60));
    final updated = _reminders[idx].copyWith(
      status: 'scheduled',
      fireAt: target.toUtc().toIso8601String(),
      fireAtMs: target.millisecondsSinceEpoch,
      snoozedUntil: target.toUtc().toIso8601String(),
      snoozeCount: _reminders[idx].snoozeCount + 1,
    );
    _reminders[idx] = updated;
    return updated;
  }

  @override
  Future<void> deleteReminder(String token, String id) async {
    _reminders.removeWhere((r) => r.id == id);
  }

  @override
  Future<PushConfig> getPushConfig(String token) async =>
      const PushConfig(enabled: false, vapidPublicKey: null, subscribedCount: 0);

  @override
  Future<int> subscribePush(
    String token, {
    required String endpoint,
    required String p256dh,
    required String auth,
  }) async => 1;

  @override
  Future<int> unsubscribePush(String token, String endpoint) async => 0;

  @override
  Future<PushTestResult> sendTestPush(String token) async =>
      const PushTestResult(attempted: 1, delivered: 1, removed: 0);

  String _theme = 'ice';
  Uint8List? _customIcon;

  @override
  Future<String> setTheme(String token, String theme) async {
    _theme = theme;
    return _theme;
  }

  @override
  Future<Uint8List> getDocumentFile(String token, String nodeId) async =>
      throw const ApiException(
        404,
        "The demo household doesn't store files.",
        fromServer: true,
      );

  @override
  Future<Uint8List?> getCustomIcon(String token) async => _customIcon;

  @override
  Future<String> uploadCustomIcon(String token, Uint8List bytes) async {
    _customIcon = bytes;
    return DateTime.now().toUtc().toIso8601String();
  }

  @override
  Future<void> resetCustomIcon(String token) async {
    _customIcon = null;
  }
}
