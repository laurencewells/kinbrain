import 'dart:async';
import 'dart:typed_data';

import 'package:kinbrain_mobile/net/api_client.dart';
import 'package:kinbrain_mobile/net/demo_api.dart';
import 'package:kinbrain_mobile/net/mistake_models.dart';
import 'package:kinbrain_mobile/net/models.dart';
import 'package:kinbrain_mobile/net/tidy_models.dart';

class FakeKinbrainApi implements KinbrainApi {
  String lastRequestedEmail = '';

  /// While above zero, each chat, calendar, to-do or brain load fails with a
  /// network error and counts down by one.
  int failLoads = 0;

  void _maybeFailLoad() {
    if (failLoads > 0) {
      failLoads--;
      throw const ApiException(0, 'Network unreachable', fromServer: false);
    }
  }

  /// Role returned for the session and the household overview.
  String role = 'admin';
  String familyId = 'hartley';
  bool loggedOut = false;
  String? lastLogoutPushEndpoint;
  PushConfig pushConfig = const PushConfig(
    enabled: false,
    vapidPublicKey: null,
    subscribedCount: 0,
  );
  final List<Map<String, String>> pushSubscriptions = [];
  final List<String> pushUnsubscriptions = [];
  int testPushCalls = 0;
  String theme = 'ice';
  Uint8List? customIconBytes;
  String? customIconUpdatedAt;
  final List<String> themeUpdates = [];
  int iconUploads = 0;
  int iconResets = 0;
  final List<String> confirmedActions = [];
  final List<String> undoneMutations = [];
  final List<String> completedTodos = [];
  final List<String> reopenedTodos = [];

  /// When set, completeTodo waits for it (to see the screen before the
  /// server answers).
  Completer<void>? completeGate;
  Completer<void>? sendGate;
  bool failSend = false;
  bool failComplete = false;

  List<ChatMessage> messages = [
    const ChatMessage(
      id: 'm1',
      role: 'assistant',
      senderName: 'Kinbrain',
      text: 'Welcome back! How can I help today?',
      createdAt: '2037-12-04T08:00:00Z',
    ),
  ];

  List<StagedActionItem> stagedActions = [
    const StagedActionItem(
      id: 'act_1',
      proposedBy: 'Kinbrain',
      summary: 'Add swimming lesson for Leo on Thursday',
      status: 'pending',
      createdAt: '2037-12-04T08:05:00Z',
    ),
  ];

  List<CalendarEntry> calendarEntries = [
    CalendarEntry(
      id: 'cal:swim',
      kind: 'routine',
      title: 'Leo Swimming',
      startAt: DateTime.now().toIso8601String().substring(0, 10),
      allDay: true,
      location: 'Leisure Centre',
      status: 'confirmed',
    ),
  ];

  List<TodoItem> todos = [
    const TodoItem(
      id: 'todo:1',
      title: 'Book MOT for Volvo',
      priority: 'high',
      status: 'open',
      dueDate: '2037-12-10',
    ),
  ];

  String? lastApprovalMode;
  BrainSnapshot brain = const BrainSnapshot(
    nodes: [
      BrainNode(
        id: 'vehicle:volvo',
        type: 'Vehicle',
        label: 'Volvo XC60',
        props: {'mot': '2037-12-15'},
      ),
      BrainNode(
        id: 'person:leo',
        type: 'Person',
        label: 'Leo',
        props: {'role': 'child'},
      ),
      BrainNode(
        id: 'person:ella',
        type: 'Person',
        label: 'Ella',
        props: {'role': 'child'},
      ),
    ],
    profiles: [
      LivingProfile(
        key: 'household',
        content: 'Hartley family in London. School run at 08:20.',
      ),
    ],
    playbooks: [
      PlaybookItem(
        id: 'pb:holiday',
        title: 'Holiday Packing',
        body: 'Passports, chargers, kids snacks',
      ),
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
    if (code != '123456') {
      throw const ApiException(401, 'Incorrect code.');
    }
    return KinbrainSession(
      token: 'kinbrain_mob_test_token_12345678901234567890',
      email: email,
      familyId: familyId,
      role: role,
    );
  }

  @override
  Future<void> logout(String token, {String? pushEndpoint}) async {
    loggedOut = true;
    lastLogoutPushEndpoint = pushEndpoint;
  }

  @override
  Future<HouseholdOverview> getOverview(String token) async {
    return HouseholdOverview(
      email: 'robin@example.com',
      familyId: familyId,
      role: role,
      timezone: 'Europe/London',
      approvalMode: 'smart',
      briefingHour: 7,
      briefingMinute: 30,
      theme: theme,
      customIconUpdatedAt: customIconUpdatedAt,
    );
  }

  @override
  Future<void> updateApprovalMode(String token, String mode) async {
    lastApprovalMode = mode;
  }

  String? lastPrimaryChannel;
  bool primaryChannelUpdated = false;

  @override
  Future<void> setPrimaryChannel(String token, String? channel) async {
    primaryChannelUpdated = true;
    lastPrimaryChannel = channel;
  }

  @override
  Future<String> getBriefingPreview(String token) async =>
      'Good morning! Leo Swimming today.';

  @override
  Future<ChatHistoryResponse> getChatHistory(
    String token, {
    int limit = 50,
    String? before,
  }) async {
    _maybeFailLoad();
    final older = before == null
        ? messages
        : messages.where((m) => m.createdAt.compareTo(before) < 0).toList();
    final page = older.length > limit
        ? older.sublist(older.length - limit)
        : older;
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
    if (sendGate != null) await sendGate!.future;
    if (failSend) throw const ApiException(0, 'offline', fromServer: false);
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
      senderName: 'Kinbrain',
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
    _maybeFailLoad();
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
    calendarCreates.add({
      'title': title,
      'attendees': attendees,
      'involves': involves,
      'endAt': endAt,
    });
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
          CalendarEntryLink(
            nodeId: id,
            relation: 'ATTENDS',
            label: _personLabel(id),
          ),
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
      'involves': involves,
      'kind': kind,
      'endAt': endAt,
    });
    final i = calendarEntries.indexWhere((e) => e.id == eventId);
    final old = calendarEntries[i];
    final updated = CalendarEntry(
      id: old.id,
      kind: kind ?? old.kind,
      title: title ?? old.title,
      startAt: startAt ?? old.startAt,
      endAt: endAt ?? old.endAt,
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
              ...old.links.where(
                (l) => !(l.isPerson && l.relation == 'ATTENDS'),
              ),
              for (final id in attendees)
                CalendarEntryLink(
                  nodeId: id,
                  relation: 'ATTENDS',
                  label: _personLabel(id),
                ),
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
    if (instanceDate == null) {
      calendarEntries.removeWhere((e) => e.id == eventId);
    }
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
    todoUpdates.add({
      'id': todoId,
      'title': title,
      'dueDate': dueDate,
      'assignee': assigneePersonId,
    });
    todos = todos
        .map(
          (t) => t.id == todoId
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
                  dueDate: dueDate == null
                      ? t.dueDate
                      : (dueDate.isEmpty ? null : dueDate),
                )
              : t,
        )
        .toList();
  }

  @override
  Future<List<TodoItem>> listTodos(
    String token, {
    String status = 'open',
  }) async {
    _maybeFailLoad();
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
    if (completeGate != null) await completeGate!.future;
    if (failComplete) throw ApiException(500, 'Internal server error');
    todos = todos
        .map(
          (t) => t.id == todoId
              ? TodoItem(
                  id: t.id,
                  title: t.title,
                  priority: t.priority,
                  status: 'done',
                  dueDate: t.dueDate,
                )
              : t,
        )
        .toList();
  }

  @override
  Future<void> reopenTodo(String token, String todoId) async {
    reopenedTodos.add(todoId);
    todos = [
      for (final t in todos) t.id == todoId ? t.copyWith(status: 'open') : t,
    ];
  }

  @override
  Future<void> skipTodo(String token, String todoId) async {}

  @override
  Future<void> deleteTodo(String token, String todoId) async {
    todos.removeWhere((t) => t.id == todoId);
  }

  @override
  Future<BrainSnapshot> getBrainSnapshot(String token) async {
    _maybeFailLoad();
    return brain;
  }

  AssignableMembers assignable = const AssignableMembers(
    members: [
      AssignableMember(personId: 'person:leo', label: 'Leo'),
      AssignableMember(personId: 'person:mia', label: 'Mia'),
    ],
    me: 'person:mia',
  );

  @override
  Future<AssignableMembers> listAssignableMembers(String token) async =>
      assignable;

  @override
  Future<void> updateNode(
    String token,
    String nodeId, {
    required String label,
    Map<String, dynamic>? props,
  }) async {}

  @override
  Future<void> deleteNode(String token, String nodeId) async {}

  final List<String> openedDocuments = [];
  Uint8List documentFile = Uint8List(0);
  ApiException? documentError;
  Future<void>? documentGate;

  @override
  Future<Uint8List> getDocumentFile(String token, String nodeId) async {
    openedDocuments.add(nodeId);
    await documentGate;
    if (documentError != null) throw documentError!;
    return documentFile;
  }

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

  // Mistake reports (👎)
  final List<Map<String, String?>> reportedMistakes = [];
  List<MistakeReport> mistakes = [];
  final List<String> reviewedMistakes = [];
  final List<String> deletedMistakes = [];

  /// When set, reportMistake throws it.
  ApiException? reportMistakeError;

  @override
  Future<void> reportMistake(
    String token, {
    required String source,
    String? targetKind,
    String? targetId,
    String? reason,
    String? comment,
  }) async {
    if (reportMistakeError != null) throw reportMistakeError!;
    reportedMistakes.add({
      'source': source,
      'targetKind': targetKind,
      'targetId': targetId,
      'reason': reason,
      'comment': comment,
    });
  }

  @override
  Future<List<MistakeReport>> listMistakes(
    String token, {
    String? status,
  }) async {
    _maybeFailLoad();
    return mistakes.where((m) => status == null || m.status == status).toList();
  }

  @override
  Future<void> markMistakeReviewed(String token, String id) async {
    reviewedMistakes.add(id);
  }

  @override
  Future<void> deleteMistake(String token, String id) async {
    deletedMistakes.add(id);
    mistakes = mistakes.where((m) => m.id != id).toList();
  }

  // Tidy up queue
  int tidyWaiting = 0;
  Object? tidySummaryError;
  List<TidyCard> tidyQueue = [];
  final List<Map<String, String?>> tidyAnswers = [];

  /// When set, answerTidyCard throws it (once), then clears it.
  Object? tidyAnswerError;
  String? tidyApplied;

  @override
  Future<int> tidySummary(String token) async {
    final err = tidySummaryError;
    if (err != null) throw err;
    return tidyWaiting;
  }

  @override
  Future<List<TidyCard>> tidyCards(String token, {int limit = 10}) async =>
      tidyQueue.take(limit).toList();

  @override
  Future<String?> answerTidyCard(
    String token,
    String id,
    String answer, {
    String? value,
  }) async {
    final err = tidyAnswerError;
    if (err != null) {
      tidyAnswerError = null;
      throw err;
    }
    tidyAnswers.add({'id': id, 'answer': answer, 'value': value});
    return tidyApplied;
  }

  // Shopping
  final InMemoryShoppingStore shopping = InMemoryShoppingStore(
    actor: 'robin@example.com',
    open: const [
      ShoppingItem(
        id: 'shop:apples',
        name: 'Apples',
        normalizedName: 'apples',
        quantity: '6',
        category: 'produce',
        status: 'open',
        addedBy: 'robin@example.com',
        createdAt: '2037-12-09T08:00:00Z',
        updatedAt: '2037-12-09T08:00:00Z',
      ),
      ShoppingItem(
        id: 'shop:whole-milk',
        name: 'Whole milk',
        normalizedName: 'whole milk',
        quantity: '2 pints',
        category: 'dairy',
        status: 'open',
        addedBy: 'robin@example.com',
        createdAt: '2037-12-09T08:05:00Z',
        updatedAt: '2037-12-09T08:05:00Z',
      ),
    ],
    bought: const [
      ShoppingItem(
        id: 'shop:bread',
        name: 'Bread',
        normalizedName: 'bread',
        category: 'bakery',
        status: 'bought',
        addedBy: 'robin@example.com',
        boughtAt: '2037-12-09T10:00:00Z',
        boughtBy: 'robin@example.com',
        createdAt: '2037-12-08T10:00:00Z',
        updatedAt: '2037-12-09T10:00:00Z',
      ),
    ],
    history: const [
      ShoppingHistoryItem(
        normalizedName: 'oat milk',
        displayName: 'Oat milk',
        category: 'dairy',
        defaultQuantity: '2L',
        buyCount: 8,
        lastBoughtAt: '2037-12-08T10:00:00Z',
      ),
      ShoppingHistoryItem(
        normalizedName: 'whole milk',
        displayName: 'Whole milk',
        category: 'dairy',
        defaultQuantity: '2 pints',
        buyCount: 6,
        lastBoughtAt: '2037-12-07T10:00:00Z',
      ),
      ShoppingHistoryItem(
        normalizedName: 'apples',
        displayName: 'Apples',
        category: 'produce',
        defaultQuantity: '6',
        buyCount: 5,
        lastBoughtAt: '2037-12-06T10:00:00Z',
      ),
    ],
  );

  final List<Map<String, Object?>> shoppingAdds = [];
  final List<Map<String, Object?>> shoppingUpdates = [];
  final List<String> shoppingDeletes = [];
  int clearBoughtCalls = 0;

  @override
  Future<ShoppingSnapshot> getShopping(String token) async {
    _maybeFailLoad();
    return shopping.snapshot();
  }

  @override
  Future<ShoppingItem> addShoppingItem(
    String token, {
    required String name,
    String? quantity,
    String? category,
    String? notes,
  }) async {
    shoppingAdds.add({
      'name': name,
      'quantity': quantity,
      'category': category,
      'notes': notes,
    });
    return shopping.addItem(
      name: name,
      quantity: quantity,
      category: category,
      notes: notes,
    );
  }

  @override
  Future<ShoppingItem> updateShoppingItem(
    String token,
    String id, {
    String? name,
    String? quantity,
    String? category,
    String? notes,
    String? status,
  }) async {
    shoppingUpdates.add({
      'id': id,
      'name': name,
      'quantity': quantity,
      'category': category,
      'notes': notes,
      'status': status,
    });
    return shopping.updateItem(
      id,
      name: name,
      quantity: quantity,
      category: category,
      notes: notes,
      status: status,
    );
  }

  @override
  Future<void> deleteShoppingItem(String token, String id) async {
    shoppingDeletes.add(id);
    shopping.deleteItem(id);
  }

  @override
  Future<int> clearBoughtShopping(String token) async {
    clearBoughtCalls++;
    return shopping.clearBought();
  }

  List<ReminderItem> reminders = [];
  final List<String> completedReminders = [];
  final List<Map<String, dynamic>> snoozedReminders = [];
  final List<String> deletedReminders = [];

  @override
  Future<List<ReminderItem>> listReminders(
    String token, {
    String status = 'upcoming',
  }) async {
    _maybeFailLoad();
    if (status == 'done') {
      return reminders.where((r) => r.status == 'done').toList();
    }
    if (status == 'all') {
      return reminders.where((r) => r.status != 'cancelled').toList();
    }
    return reminders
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
    final dt = inMinutes != null
        ? now.add(Duration(minutes: inMinutes))
        : now.add(const Duration(hours: 2));
    final item = ReminderItem(
      id: 'rem:${reminders.length + 1}',
      title: title,
      status: 'scheduled',
      fireAt: dt.toUtc().toIso8601String(),
      fireAtMs: dt.millisecondsSinceEpoch,
      localTime: localTime ?? '20:00',
      rrule: rrule,
      recipientPersonId: recipientPersonId,
      notes: notes,
    );
    reminders.add(item);
    return item;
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
    final idx = reminders.indexWhere((r) => r.id == id);
    if (idx < 0) throw ApiException(404, 'Not found');
    final updated = reminders[idx].copyWith(
      title: title,
      localTime: localTime,
      rrule: rrule,
      clearRrule: clearRrule,
      recipientPersonId: recipientPersonId,
      clearRecipient: clearRecipient,
      notes: notes,
      clearNotes: clearNotes,
    );
    reminders[idx] = updated;
    return updated;
  }

  @override
  Future<ReminderItem> completeReminder(String token, String id) async {
    completedReminders.add(id);
    final idx = reminders.indexWhere((r) => r.id == id);
    if (idx < 0) throw ApiException(404, 'Not found');
    final updated = reminders[idx].copyWith(status: 'done');
    reminders[idx] = updated;
    return updated;
  }

  @override
  Future<ReminderItem> snoozeReminder(
    String token,
    String id, {
    int? minutes,
    bool untilTomorrow = false,
  }) async {
    snoozedReminders.add({
      'id': id,
      'minutes': minutes,
      'untilTomorrow': untilTomorrow,
    });
    final idx = reminders.indexWhere((r) => r.id == id);
    if (idx < 0) throw ApiException(404, 'Not found');
    final target = untilTomorrow
        ? DateTime.now().add(const Duration(days: 1))
        : DateTime.now().add(Duration(minutes: minutes ?? 60));
    final updated = reminders[idx].copyWith(
      status: 'scheduled',
      fireAt: target.toUtc().toIso8601String(),
      fireAtMs: target.millisecondsSinceEpoch,
      snoozedUntil: target.toUtc().toIso8601String(),
      snoozeCount: reminders[idx].snoozeCount + 1,
    );
    reminders[idx] = updated;
    return updated;
  }

  @override
  Future<void> deleteReminder(String token, String id) async {
    deletedReminders.add(id);
    reminders.removeWhere((r) => r.id == id);
  }

  @override
  Future<PushConfig> getPushConfig(String token) async => pushConfig;

  @override
  Future<int> subscribePush(
    String token, {
    required String endpoint,
    required String p256dh,
    required String auth,
  }) async {
    pushSubscriptions.add({
      'endpoint': endpoint,
      'p256dh': p256dh,
      'auth': auth,
    });
    pushConfig = PushConfig(
      enabled: pushConfig.enabled,
      vapidPublicKey: pushConfig.vapidPublicKey,
      subscribedCount: pushConfig.subscribedCount + 1,
    );
    return pushConfig.subscribedCount;
  }

  @override
  Future<int> unsubscribePush(String token, String endpoint) async {
    pushUnsubscriptions.add(endpoint);
    final next = pushConfig.subscribedCount > 0 ? pushConfig.subscribedCount - 1 : 0;
    pushConfig = PushConfig(
      enabled: pushConfig.enabled,
      vapidPublicKey: pushConfig.vapidPublicKey,
      subscribedCount: next,
    );
    return next;
  }

  @override
  Future<PushTestResult> sendTestPush(String token) async {
    testPushCalls++;
    return const PushTestResult(attempted: 1, delivered: 1, removed: 0);
  }

  @override
  Future<String> setTheme(String token, String nextTheme) async {
    theme = nextTheme;
    themeUpdates.add(nextTheme);
    return theme;
  }

  @override
  Future<Uint8List?> getCustomIcon(String token) async => customIconBytes;

  @override
  Future<String> uploadCustomIcon(String token, Uint8List bytes) async {
    iconUploads++;
    customIconBytes = bytes;
    customIconUpdatedAt = DateTime.now().toUtc().toIso8601String();
    return customIconUpdatedAt!;
  }

  @override
  Future<void> resetCustomIcon(String token) async {
    iconResets++;
    customIconBytes = null;
    customIconUpdatedAt = null;
  }
}
