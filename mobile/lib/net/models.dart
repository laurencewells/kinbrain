import 'dart:convert';
import 'dart:typed_data';
import '../net/api_client.dart';

class KinbrainSession {
  const KinbrainSession({
    required this.token,
    required this.email,
    required this.familyId,
    required this.role,
  });

  final String token;
  final String email;
  final String familyId;
  final String role;

  bool get isAdmin => role == 'admin';

  Map<String, dynamic> toJson() => {
    'token': token,
    'email': email,
    'familyId': familyId,
    'role': role,
  };

  static KinbrainSession? fromJsonString(String? raw) {
    if (raw == null || raw.trim().isEmpty) return null;
    try {
      final map = jsonDecode(raw) as Map<String, dynamic>;
      final token = map['token'] as String? ?? '';
      final email = map['email'] as String? ?? '';
      final familyId = map['familyId'] as String? ?? '';
      final role = map['role'] as String? ?? 'member';
      if (token.isEmpty || email.isEmpty || familyId.isEmpty) return null;
      return KinbrainSession(
        token: token,
        email: email,
        familyId: familyId,
        role: role,
      );
    } catch (_) {
      return null;
    }
  }
}

class HouseholdOverview {
  const HouseholdOverview({
    required this.email,
    required this.familyId,
    required this.role,
    required this.timezone,
    required this.approvalMode,
    required this.briefingHour,
    required this.briefingMinute,
    this.theme = 'ice',
    this.customIconUpdatedAt,
    this.linkedChannels = const [],
    this.primaryChannel,
  });

  final String email;
  final String familyId;
  final String role;
  final String timezone;
  final String approvalMode;
  final int briefingHour;
  final int briefingMinute;
  final String theme;
  final String? customIconUpdatedAt;
  final List<String> linkedChannels;
  final String? primaryChannel;

  factory HouseholdOverview.fromJson(Map<String, dynamic> json) {
    final rawChannels = json['linkedChannels'];
    final channels = rawChannels is List
        ? rawChannels.whereType<String>().where((s) => s.isNotEmpty).toList()
        : const <String>[];
    final rawPrimary = json['primaryChannel'];
    final rawIconAt = json['customIconUpdatedAt'];
    final rawTheme = json['theme'];
    return HouseholdOverview(
      email: json['email'] as String? ?? '',
      familyId: json['familyId'] as String? ?? '',
      role: json['role'] as String? ?? 'member',
      timezone: json['timezone'] as String? ?? 'Europe/London',
      approvalMode: json['approvalMode'] as String? ?? 'smart',
      briefingHour: (json['briefingHour'] as num?)?.toInt() ?? 7,
      briefingMinute: (json['briefingMinute'] as num?)?.toInt() ?? 30,
      theme: rawTheme is String && rawTheme.isNotEmpty ? rawTheme : 'ice',
      customIconUpdatedAt: rawIconAt is String && rawIconAt.isNotEmpty
          ? rawIconAt
          : null,
      linkedChannels: channels,
      primaryChannel: rawPrimary is String && rawPrimary.isNotEmpty
          ? rawPrimary
          : null,
    );
  }
}

class ChatMessage {
  const ChatMessage({
    required this.id,
    required this.role,
    required this.senderName,
    required this.text,
    required this.createdAt,
    this.channel = 'app',
    this.undoMutationId,
    this.undoSummary,
    this.reminderStatus,
    this.reminderSnoozedUntil,
  });

  final String id;
  final String role; // 'user' | 'assistant'
  final String senderName;
  final String text;
  final String createdAt;
  final String channel;

  /// Set while this message offers an Undo for a change Kinbrain saved
  /// (e.g. from a forwarded email) that hasn't been undone yet.
  final String? undoMutationId;
  final String? undoSummary;

  /// How a reminder message was answered: 'done', 'snoozed', or null if it
  /// hasn't been.
  final String? reminderStatus;
  final String? reminderSnoozedUntil;

  bool get isUser => role == 'user';

  factory ChatMessage.fromJson(Map<String, dynamic> json) {
    return ChatMessage(
      id: json['id'] as String? ?? '',
      role: json['role'] as String? ?? 'assistant',
      senderName: json['sender_name'] as String? ?? kAppName,
      text: json['text'] as String? ?? '',
      createdAt: json['created_at'] as String? ?? '',
      channel: json['channel'] as String? ?? 'app',
      undoMutationId: json['undo_mutation_id'] as String?,
      undoSummary: json['undo_summary'] as String?,
      reminderStatus: json['reminder_status'] as String?,
      reminderSnoozedUntil: json['reminder_snoozed_until'] as String?,
    );
  }
}

class StagedActionItem {
  const StagedActionItem({
    required this.id,
    required this.proposedBy,
    required this.summary,
    required this.status,
    required this.createdAt,
    this.sourceChannel,
    this.changes = const [],
  });

  final String id;
  final String proposedBy;
  final String summary;
  final String status;
  final String createdAt;
  final String? sourceChannel;

  /// Human-friendly label for the channel/source that originated this card.
  String? get sourceChannelLabel => switch (sourceChannel) {
    'telegram' => 'From Telegram',
    'email' => 'From Email',
    'app' => 'From App',
    'tidy' => 'From Tidy-up',
    'wrap_up' => 'From chat wrap-up',
    _ => null,
  };

  /// What confirming would do, one line each ("Add event: Swimming, Thu
  /// 10 Dec 17:00"), read from the staged calendar and to-do operations.
  final List<StagedChange> changes;

  factory StagedActionItem.fromJson(Map<String, dynamic> json) {
    final payload = json['payload'] as Map<String, dynamic>? ?? const {};
    final rawSource = payload['sourceChannel'];
    return StagedActionItem(
      id: json['id'] as String? ?? '',
      proposedBy: json['proposed_by'] as String? ?? kAppName,
      summary:
          payload['summary'] as String? ??
          json['summary'] as String? ??
          'Proposed household update',
      status: json['status'] as String? ?? 'pending',
      createdAt: json['created_at'] as String? ?? '',
      sourceChannel: rawSource is String && rawSource.isNotEmpty
          ? rawSource
          : null,
      changes: StagedChange.fromPayload(payload),
    );
  }
}

/// One change a staged action would make.
class StagedChange {
  const StagedChange({
    required this.kind,
    required this.verb,
    required this.title,
    this.when,
  });

  /// 'event' | 'todo' | 'record'
  final String kind;

  /// 'Add', 'Move', 'Cancel', 'Skip', 'Complete', 'Remember', ...
  final String verb;
  final String title;

  /// ISO start or due date, when there is one.
  final String? when;

  static List<StagedChange> fromPayload(Map<String, dynamic> payload) {
    final out = <StagedChange>[];
    for (final raw
        in payload['calendarProposals'] as List<dynamic>? ?? const []) {
      if (raw is! Map<String, dynamic>) continue;
      final op = raw['op'] as String? ?? 'upsert';
      out.add(
        StagedChange(
          kind: 'event',
          verb: switch (op) {
            'reschedule' => 'Move',
            'skip_instance' => 'Skip once',
            'cancel' => 'Cancel',
            _ => raw['id'] == null ? 'Add' : 'Change',
          },
          title: raw['title'] as String? ?? raw['id'] as String? ?? 'event',
          when: raw['start_at'] as String? ?? raw['instanceDate'] as String?,
        ),
      );
    }
    for (final raw in payload['todoProposals'] as List<dynamic>? ?? const []) {
      if (raw is! Map<String, dynamic>) continue;
      final op = raw['op'] as String? ?? 'upsert';
      out.add(
        StagedChange(
          kind: 'todo',
          verb: switch (op) {
            'complete' => 'Tick off',
            'reopen' => 'Reopen',
            'skip' => 'Skip once',
            'cancel' => 'Cancel',
            _ => raw['id'] == null ? 'Add' : 'Change',
          },
          title: raw['title'] as String? ?? raw['id'] as String? ?? 'to-do',
          when: raw['due_date'] as String?,
        ),
      );
    }
    for (final raw in payload['mergeProposals'] as List<dynamic>? ?? const []) {
      if (raw is! Map<String, dynamic>) continue;
      out.add(
        StagedChange(
          kind: 'record',
          verb: 'Merge',
          title:
              '${raw['duplicateLabel'] ?? ''} into ${raw['canonicalLabel'] ?? ''}',
        ),
      );
    }
    return out;
  }
}

class ChatHistoryResponse {
  const ChatHistoryResponse({
    required this.messages,
    required this.stagedActions,
    this.hasMore = false,
  });

  final List<ChatMessage> messages;
  final List<StagedActionItem> stagedActions;

  /// True when older messages can be fetched with `before`.
  final bool hasMore;
}

class SendChatResponse {
  const SendChatResponse({
    required this.reply,
    required this.userMessage,
    required this.assistantMessage,
    required this.stagedActions,
    this.undoMutationId,
    this.committedSummary,
  });

  final String reply;
  final ChatMessage userMessage;
  final ChatMessage assistantMessage;
  final List<StagedActionItem> stagedActions;
  final String? undoMutationId;
  final String? committedSummary;
}

class ChatAttachmentUpload {
  const ChatAttachmentUpload({
    required this.filename,
    required this.mimeType,
    required this.bytes,
  });

  final String filename;
  final String mimeType;
  final Uint8List bytes;
}

class CalendarEntryLink {
  const CalendarEntryLink({
    required this.nodeId,
    required this.relation,
    this.label,
  });

  final String nodeId;
  final String relation;
  final String? label;

  factory CalendarEntryLink.fromJson(Map<String, dynamic> json) {
    return CalendarEntryLink(
      nodeId: json['node_id'] as String? ?? '',
      relation: json['relation'] as String? ?? '',
      label: json['label'] as String? ?? json['node_label'] as String?,
    );
  }

  bool get isPerson => nodeId.startsWith('person:');
}

/// Relations that make an event someone's own.
const attendanceRelations = {'ATTENDS', 'DRIVES_TO', 'ASSIGNED_TO'};

class CalendarEntry {
  const CalendarEntry({
    required this.id,
    required this.kind,
    required this.title,
    required this.startAt,
    this.endAt,
    required this.allDay,
    this.location,
    this.notes,
    this.rrule,
    required this.status,
    this.links = const [],
    this.instanceDate,
    this.isRecurringInstance = false,
  });

  final String id;
  final String kind; // 'event' | 'routine' | 'deadline'
  final String title;
  final String startAt;
  final String? endAt;
  final bool allDay;
  final String? location;
  final String? notes;
  final String? rrule;
  final String status;
  final List<CalendarEntryLink> links;

  /// The occurrence date (YYYY-MM-DD) when this entry is one instance of a repeating event.
  final String? instanceDate;
  final bool isRecurringInstance;

  /// People the entry is for. None means the whole family.
  List<String> get attendeeIds => <String>{
    for (final l in links)
      if (l.isPerson && attendanceRelations.contains(l.relation)) l.nodeId,
  }.toList();

  /// Records the entry is about without being theirs (linked ABOUT), e.g.
  /// Grandma Jean for her birthday lunch, or the car for its MOT.
  List<String> get involvedIds => <String>{
    for (final l in links)
      if (l.relation == 'ABOUT') l.nodeId,
  }.toList();

  bool get isRecurring =>
      isRecurringInstance || (rrule != null && rrule!.trim().isNotEmpty);

  /// The start as a local DateTime, or null for all-day entries.
  DateTime? get localStart {
    if (allDay) return null;
    final parsed = DateTime.tryParse(startAt);
    return parsed?.toLocal();
  }

  /// The local calendar day this entry falls on (YYYY-MM-DD).
  String get dateKey {
    final local = localStart;
    if (local != null) {
      return '${local.year.toString().padLeft(4, '0')}-'
          '${local.month.toString().padLeft(2, '0')}-'
          '${local.day.toString().padLeft(2, '0')}';
    }
    if (startAt.length >= 10) return startAt.substring(0, 10);
    return startAt;
  }

  factory CalendarEntry.fromJson(Map<String, dynamic> json) {
    final rawLinks = json['links'] as List<dynamic>? ?? const [];
    return CalendarEntry(
      id: json['event_id'] as String? ?? json['id'] as String? ?? '',
      kind: json['kind'] as String? ?? 'event',
      title: json['title'] as String? ?? '',
      startAt: json['start_at'] as String? ?? '',
      endAt: json['end_at'] as String?,
      allDay: json['all_day'] == true || json['all_day'] == 1,
      location: json['location'] as String?,
      notes: json['notes'] as String?,
      rrule: json['rrule'] as String?,
      status: json['status'] as String? ?? 'confirmed',
      links: rawLinks
          .whereType<Map<String, dynamic>>()
          .map(CalendarEntryLink.fromJson)
          .toList(),
      instanceDate: json['instanceDate'] as String?,
      isRecurringInstance: json['isRecurringInstance'] == true,
    );
  }
}

class TodoItem {
  const TodoItem({
    required this.id,
    required this.title,
    this.notes,
    this.assigneePersonId,
    required this.priority,
    required this.status,
    this.dueDate,
    this.rrule,
  });

  final String id;
  final String title;
  final String? notes;
  final String? assigneePersonId;
  final String priority; // 'normal' | 'high'
  final String status; // 'open' | 'done' | 'cancelled'
  final String? dueDate;
  final String? rrule;

  bool get isDone => status == 'done';
  bool get isShared => assigneePersonId == null || assigneePersonId!.isEmpty;

  TodoItem copyWith({String? status, String? dueDate}) => TodoItem(
    id: id,
    title: title,
    notes: notes,
    assigneePersonId: assigneePersonId,
    priority: priority,
    status: status ?? this.status,
    dueDate: dueDate ?? this.dueDate,
    rrule: rrule,
  );
  bool get isRecurring => rrule != null && rrule!.trim().isNotEmpty;

  factory TodoItem.fromJson(Map<String, dynamic> json) {
    return TodoItem(
      id: json['id'] as String? ?? '',
      title: json['title'] as String? ?? '',
      notes: json['notes'] as String?,
      assigneePersonId: json['assignee_person_id'] as String?,
      priority: json['priority'] as String? ?? 'normal',
      status: json['status'] as String? ?? 'open',
      dueDate: json['due_date'] as String?,
      rrule: json['rrule'] as String?,
    );
  }
}

class BrainNode {
  const BrainNode({
    required this.id,
    required this.type,
    required this.label,
    required this.props,
    this.updatedAt,
  });

  final String id;
  final String type;
  final String label;
  final Map<String, dynamic> props;
  final String? updatedAt;

  factory BrainNode.fromJson(Map<String, dynamic> json) {
    return BrainNode(
      id: json['id'] as String? ?? '',
      type: json['type'] as String? ?? 'Item',
      label: json['label'] as String? ?? '',
      props: (json['props'] as Map<String, dynamic>?) ?? const {},
      updatedAt: json['updated_at'] as String?,
    );
  }
}

class LivingProfile {
  const LivingProfile({
    required this.key,
    required this.content,
    this.updatedAt,
  });

  final String key;
  final String content;
  final String? updatedAt;

  factory LivingProfile.fromJson(Map<String, dynamic> json) {
    return LivingProfile(
      key: json['key'] as String? ?? 'household',
      content: json['content'] as String? ?? '',
      updatedAt: json['updated_at'] as String?,
    );
  }
}

class PlaybookItem {
  const PlaybookItem({
    required this.id,
    required this.title,
    required this.body,
  });

  final String id;
  final String title;
  final String body;

  factory PlaybookItem.fromJson(Map<String, dynamic> json) {
    return PlaybookItem(
      id: json['id'] as String? ?? '',
      title: json['title'] as String? ?? '',
      body: json['body'] as String? ?? json['steps'] as String? ?? '',
    );
  }
}

/// A link between two records, e.g. Ella ATTENDS St Mary's.
class BrainEdge {
  const BrainEdge({
    required this.sourceId,
    required this.targetId,
    required this.relation,
  });

  final String sourceId;
  final String targetId;
  final String relation;

  factory BrainEdge.fromJson(Map<String, dynamic> json) {
    return BrainEdge(
      sourceId: json['source_id'] as String? ?? json['from'] as String? ?? '',
      targetId: json['target_id'] as String? ?? json['to'] as String? ?? '',
      relation: json['relation'] as String? ?? 'RELATED_TO',
    );
  }
}

class BrainSnapshot {
  const BrainSnapshot({
    required this.nodes,
    required this.profiles,
    required this.playbooks,
    this.edges = const [],
  });

  final List<BrainNode> nodes;
  final List<LivingProfile> profiles;
  final List<PlaybookItem> playbooks;
  final List<BrainEdge> edges;
}

/// A household member with a Kinbrain account: someone who can be given a
/// to-do or an event. Everyone else in the brain can only be linked.
class AssignableMember {
  const AssignableMember({required this.personId, required this.label});

  final String personId;
  final String label;

  factory AssignableMember.fromJson(Map<String, dynamic> json) {
    return AssignableMember(
      personId: json['personId'] as String? ?? '',
      label: json['label'] as String? ?? '',
    );
  }
}

class AssignableMembers {
  const AssignableMembers({required this.members, this.me});

  final List<AssignableMember> members;

  /// The signed-in person, when their account is linked to one.
  final String? me;

  String? labelFor(String? personId) {
    if (personId == null) return null;
    for (final m in members) {
      if (m.personId == personId) return m.label;
    }
    return null;
  }
}

/// Supermarket-ordered shopping aisle categories matching the backend schema.
const List<String> kShoppingCategories = [
  'produce',
  'bakery',
  'dairy',
  'meat_fish',
  'pantry',
  'frozen',
  'drinks',
  'household',
  'other',
];

/// Display label for a [kShoppingCategories] value.
String shoppingCategoryLabel(String category) => switch (category) {
  'produce' => 'Produce',
  'bakery' => 'Bakery',
  'dairy' => 'Dairy & Eggs',
  'meat_fish' => 'Meat & Fish',
  'pantry' => 'Pantry',
  'frozen' => 'Frozen',
  'drinks' => 'Drinks',
  'household' => 'Household',
  _ => 'Other',
};

String _normalizeShoppingCategory(String? raw) =>
    kShoppingCategories.contains(raw) ? raw! : 'other';

const Object _shoppingUnset = Object();

/// A single item on the household's shared shopping list.
class ShoppingItem {
  const ShoppingItem({
    required this.id,
    required this.name,
    required this.normalizedName,
    this.quantity,
    required this.category,
    this.notes,
    required this.status,
    this.addedBy,
    this.boughtAt,
    this.boughtBy,
    required this.createdAt,
    required this.updatedAt,
  });

  final String id;
  final String name;
  final String normalizedName;
  final String? quantity;
  final String category;
  final String? notes;
  final String status; // 'open' | 'bought'
  final String? addedBy;
  final String? boughtAt;
  final String? boughtBy;
  final String createdAt;
  final String updatedAt;

  bool get isBought => status == 'bought';
  bool get isOpen => !isBought;

  ShoppingItem copyWith({
    String? id,
    String? name,
    String? normalizedName,
    Object? quantity = _shoppingUnset,
    String? category,
    Object? notes = _shoppingUnset,
    String? status,
    Object? addedBy = _shoppingUnset,
    Object? boughtAt = _shoppingUnset,
    Object? boughtBy = _shoppingUnset,
    String? createdAt,
    String? updatedAt,
  }) {
    return ShoppingItem(
      id: id ?? this.id,
      name: name ?? this.name,
      normalizedName: normalizedName ?? this.normalizedName,
      quantity: identical(quantity, _shoppingUnset)
          ? this.quantity
          : quantity as String?,
      category: category ?? this.category,
      notes: identical(notes, _shoppingUnset) ? this.notes : notes as String?,
      status: status ?? this.status,
      addedBy: identical(addedBy, _shoppingUnset)
          ? this.addedBy
          : addedBy as String?,
      boughtAt: identical(boughtAt, _shoppingUnset)
          ? this.boughtAt
          : boughtAt as String?,
      boughtBy: identical(boughtBy, _shoppingUnset)
          ? this.boughtBy
          : boughtBy as String?,
      createdAt: createdAt ?? this.createdAt,
      updatedAt: updatedAt ?? this.updatedAt,
    );
  }

  factory ShoppingItem.fromJson(Map<String, dynamic> json) {
    return ShoppingItem(
      id: json['id'] as String? ?? '',
      name: json['name'] as String? ?? '',
      normalizedName: json['normalized_name'] as String? ?? '',
      quantity: json['quantity'] as String?,
      category: _normalizeShoppingCategory(json['category'] as String?),
      notes: json['notes'] as String?,
      status: json['status'] == 'bought' ? 'bought' : 'open',
      addedBy: json['added_by'] as String?,
      boughtAt: json['bought_at'] as String?,
      boughtBy: json['bought_by'] as String?,
      createdAt: json['created_at'] as String? ?? '',
      updatedAt: json['updated_at'] as String? ?? '',
    );
  }
}

/// A previously bought item remembered in the household's shopping history.
class ShoppingHistoryItem {
  const ShoppingHistoryItem({
    required this.normalizedName,
    required this.displayName,
    required this.category,
    this.defaultQuantity,
    required this.buyCount,
    required this.lastBoughtAt,
  });

  final String normalizedName;
  final String displayName;
  final String category;
  final String? defaultQuantity;
  final int buyCount;
  final String lastBoughtAt;

  factory ShoppingHistoryItem.fromJson(Map<String, dynamic> json) {
    return ShoppingHistoryItem(
      normalizedName: json['normalized_name'] as String? ?? '',
      displayName: json['display_name'] as String? ?? '',
      category: _normalizeShoppingCategory(json['category'] as String?),
      defaultQuantity: json['default_quantity'] as String?,
      buyCount: (json['buy_count'] as num?)?.toInt() ?? 0,
      lastBoughtAt: json['last_bought_at'] as String? ?? '',
    );
  }
}

/// Snapshot returned by `GET /api/mobile/shopping`.
class ShoppingSnapshot {
  const ShoppingSnapshot({
    this.open = const [],
    this.bought = const [],
    this.history = const [],
  });

  final List<ShoppingItem> open;
  final List<ShoppingItem> bought;
  final List<ShoppingHistoryItem> history;

  factory ShoppingSnapshot.fromJson(Map<String, dynamic> json) {
    return ShoppingSnapshot(
      open: (json['open'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(ShoppingItem.fromJson)
          .toList(),
      bought: (json['bought'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(ShoppingItem.fromJson)
          .toList(),
      history: (json['history'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(ShoppingHistoryItem.fromJson)
          .toList(),
    );
  }
}

/// First-class timed or recurring reminder from `/api/mobile/reminders`.
class ReminderItem {
  const ReminderItem({
    required this.id,
    required this.title,
    required this.status,
    required this.fireAt,
    required this.fireAtMs,
    required this.localTime,
    this.timezone = 'Europe/London',
    this.notes,
    this.recipientPersonId,
    this.rrule,
    this.snoozedUntil,
    this.snoozeCount = 0,
    this.lastFiredAt,
  });

  final String id;
  final String title;
  final String status; // 'scheduled' | 'fired' | 'done' | 'cancelled'
  final String fireAt;
  final int fireAtMs;
  final String localTime;
  final String timezone;
  final String? notes;
  final String? recipientPersonId;
  final String? rrule;
  final String? snoozedUntil;
  final int snoozeCount;
  final String? lastFiredAt;

  bool get isFired => status == 'fired';
  bool get isScheduled => status == 'scheduled';
  bool get isDone => status == 'done';
  bool get isHousehold =>
      recipientPersonId == null || recipientPersonId!.isEmpty;
  bool get isRecurring => rrule != null && rrule!.isNotEmpty;

  DateTime? get fireDateTime => DateTime.tryParse(fireAt)?.toLocal();

  ReminderItem copyWith({
    String? title,
    String? status,
    String? fireAt,
    int? fireAtMs,
    String? localTime,
    String? timezone,
    String? notes,
    bool clearNotes = false,
    String? recipientPersonId,
    bool clearRecipient = false,
    String? rrule,
    bool clearRrule = false,
    String? snoozedUntil,
    bool clearSnoozed = false,
    int? snoozeCount,
    String? lastFiredAt,
  }) {
    return ReminderItem(
      id: id,
      title: title ?? this.title,
      status: status ?? this.status,
      fireAt: fireAt ?? this.fireAt,
      fireAtMs: fireAtMs ?? this.fireAtMs,
      localTime: localTime ?? this.localTime,
      timezone: timezone ?? this.timezone,
      notes: clearNotes ? null : (notes ?? this.notes),
      recipientPersonId: clearRecipient
          ? null
          : (recipientPersonId ?? this.recipientPersonId),
      rrule: clearRrule ? null : (rrule ?? this.rrule),
      snoozedUntil: clearSnoozed ? null : (snoozedUntil ?? this.snoozedUntil),
      snoozeCount: snoozeCount ?? this.snoozeCount,
      lastFiredAt: lastFiredAt ?? this.lastFiredAt,
    );
  }

  factory ReminderItem.fromJson(Map<String, dynamic> json) {
    final fireAt = json['fire_at'] as String? ?? '';
    final parsedMs =
        (json['fire_at_ms'] as num?)?.toInt() ??
        DateTime.tryParse(fireAt)?.millisecondsSinceEpoch ??
        0;
    return ReminderItem(
      id: json['id'] as String? ?? '',
      title: json['title'] as String? ?? '',
      status: json['status'] as String? ?? 'scheduled',
      fireAt: fireAt,
      fireAtMs: parsedMs,
      localTime: json['local_time'] as String? ?? '09:00',
      timezone: json['timezone'] as String? ?? 'Europe/London',
      notes: json['notes'] as String?,
      recipientPersonId: json['recipient_person_id'] as String?,
      rrule: json['rrule'] as String?,
      snoozedUntil: json['snoozed_until'] as String?,
      snoozeCount: (json['snooze_count'] as num?)?.toInt() ?? 0,
      lastFiredAt: json['last_fired_at'] as String?,
    );
  }
}

class PushConfig {
  const PushConfig({
    required this.enabled,
    required this.vapidPublicKey,
    required this.subscribedCount,
  });

  final bool enabled;
  final String? vapidPublicKey;
  final int subscribedCount;

  factory PushConfig.fromJson(Map<String, dynamic> json) {
    return PushConfig(
      enabled: json['enabled'] == true,
      vapidPublicKey: json['vapidPublicKey'] as String?,
      subscribedCount: (json['subscribedCount'] as num?)?.toInt() ?? 0,
    );
  }
}

class PushTestResult {
  const PushTestResult({
    required this.attempted,
    required this.delivered,
    required this.removed,
  });

  final int attempted;
  final int delivered;
  final int removed;

  factory PushTestResult.fromJson(Map<String, dynamic> json) {
    return PushTestResult(
      attempted: (json['attempted'] as num?)?.toInt() ?? 0,
      delivered: (json['delivered'] as num?)?.toInt() ?? 0,
      removed: (json['removed'] as num?)?.toInt() ?? 0,
    );
  }
}
