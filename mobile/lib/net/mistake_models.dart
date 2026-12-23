/// A 👎 mistake report and its frozen snapshot, as admins review them.
library;

/// Reasons a person can pick when reporting a mistake, in display order.
const mistakeReasons = <String, String>{
  'wrong_date': 'Wrong date/time',
  'wrong_person': 'Wrong person',
  'duplicate': 'Duplicate',
  'shouldnt_exist': "Shouldn't exist",
  'other': 'Other',
};

String mistakeReasonLabel(String? reason) =>
    reason == null ? 'No reason given' : (mistakeReasons[reason] ?? 'Other');

String _s(Object? v) => v is String ? v : '';
String? _ns(Object? v) => v is String && v.isNotEmpty ? v : null;

class MistakeEvent {
  const MistakeEvent({
    required this.id,
    required this.title,
    required this.startAt,
    required this.endAt,
    required this.allDay,
    required this.forPeople,
    required this.role,
  });

  final String id;
  final String title;
  final String startAt;
  final String? endAt;
  final bool allDay;
  final List<String> forPeople;

  /// target · touched · near_duplicate · briefing_window
  final String role;

  factory MistakeEvent.fromJson(Map<String, dynamic> j) => MistakeEvent(
    id: _s(j['id']),
    title: _s(j['title']),
    startAt: _s(j['start_at']),
    endAt: _ns(j['end_at']),
    allDay: j['all_day'] == true,
    forPeople: (j['forPeople'] as List? ?? const [])
        .whereType<String>()
        .toList(),
    role: _s(j['role']),
  );
}

class MistakeMessage {
  const MistakeMessage({
    required this.role,
    required this.senderName,
    required this.text,
    required this.createdAt,
  });

  final String role;
  final String senderName;
  final String text;
  final String createdAt;

  bool get isKinbrain => role == 'assistant';

  factory MistakeMessage.fromJson(Map<String, dynamic> j) => MistakeMessage(
    role: _s(j['role']),
    senderName: _s(j['senderName']),
    text: _s(j['text']),
    createdAt: _s(j['createdAt']),
  );
}

class MistakeReport {
  const MistakeReport({
    required this.id,
    required this.createdAt,
    required this.reporterName,
    required this.source,
    required this.reason,
    required this.comment,
    required this.status,
    this.events = const [],
    this.messages = const [],
    this.briefingText,
  });

  final String id;
  final String createdAt;
  final String reporterName;

  /// chat · briefing · app_chat · app_event · app_todo
  final String source;
  final String? reason;
  final String? comment;

  /// open · reviewed
  final String status;
  final List<MistakeEvent> events;
  final List<MistakeMessage> messages;
  final String? briefingText;

  bool get isOpen => status != 'reviewed';

  /// What the report is about, in a few words.
  String get subject {
    for (final e in events) {
      if (e.role == 'target') return e.title;
    }
    switch (source) {
      case 'briefing':
        return 'Morning briefing';
      case 'app_todo':
        return 'A to-do';
      case 'app_event':
        return 'A calendar entry';
      default:
        return 'A chat reply';
    }
  }

  factory MistakeReport.fromJson(Map<String, dynamic> j) {
    final snap = j['snapshot'] is Map
        ? Map<String, dynamic>.from(j['snapshot'] as Map)
        : const <String, dynamic>{};
    final briefing = snap['briefing'] is Map ? snap['briefing'] as Map : null;
    return MistakeReport(
      id: _s(j['id']),
      createdAt: _s(j['createdAt']),
      reporterName: _s(j['reporterName']),
      source: _s(j['source']),
      reason: _ns(j['reason']),
      comment: _ns(j['comment']),
      status: _s(j['status']),
      events: (snap['events'] as List? ?? const [])
          .whereType<Map>()
          .map((e) => MistakeEvent.fromJson(Map<String, dynamic>.from(e)))
          .toList(),
      messages: (snap['messages'] as List? ?? const [])
          .whereType<Map>()
          .map((e) => MistakeMessage.fromJson(Map<String, dynamic>.from(e)))
          .toList(),
      briefingText: briefing == null ? null : _ns(briefing['text']),
    );
  }
}
