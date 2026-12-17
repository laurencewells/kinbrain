/// One thing in the tidy queue: a quick question about the household.
class TidyOption {
  const TidyOption({required this.id, required this.label, this.hint});

  final String id;
  final String label;
  final String? hint;

  factory TidyOption.fromJson(Map<String, dynamic> j) => TidyOption(
    id: (j['id'] ?? '').toString(),
    label: (j['label'] ?? '').toString(),
    hint: j['hint'] is String && (j['hint'] as String).isNotEmpty
        ? j['hint'] as String
        : null,
  );
}

class TidyCard {
  const TidyCard({
    required this.id,
    required this.kind,
    required this.prompt,
    this.detail,
    required this.input,
    this.options = const [],
  });

  final String id;
  final String kind;
  final String prompt;
  final String? detail;

  /// "yes_no", "pick" or "text".
  final String input;
  final List<TidyOption> options;

  factory TidyCard.fromJson(Map<String, dynamic> j) => TidyCard(
    id: (j['id'] ?? '').toString(),
    kind: (j['kind'] ?? '').toString(),
    prompt: (j['prompt'] ?? '').toString(),
    detail: j['detail'] is String && (j['detail'] as String).isNotEmpty
        ? j['detail'] as String
        : null,
    input: (j['input'] ?? 'yes_no').toString(),
    options: (j['options'] as List? ?? const [])
        .whereType<Map>()
        .map((e) => TidyOption.fromJson(Map<String, dynamic>.from(e)))
        .toList(),
  );
}

/// Someone else already answered this card (or it went out of date).
class TidyConflict implements Exception {
  const TidyConflict({this.stale = false});
  final bool stale;

  @override
  String toString() => 'Already answered';
}

/// When the user last closed the app-open banner, and how many were waiting.
class TidyDismissal {
  const TidyDismissal({required this.count, required this.at});

  final int count;
  final DateTime at;

  Map<String, dynamic> toJson() => {
    'count': count,
    'atMs': at.millisecondsSinceEpoch,
  };

  static TidyDismissal? fromJson(Object? j) {
    if (j is! Map) return null;
    final count = j['count'];
    final atMs = j['atMs'];
    if (count is! int || atMs is! int) return null;
    return TidyDismissal(
      count: count,
      at: DateTime.fromMillisecondsSinceEpoch(atMs),
    );
  }
}

/// Show the banner at 5 or more waiting. After a dismissal, only come back
/// when 3 more have piled up or 3 days have passed.
bool shouldShowTidyBanner({
  required int waiting,
  TidyDismissal? dismissed,
  required DateTime now,
}) {
  if (waiting < 5) return false;
  if (dismissed == null) return true;
  if (waiting >= dismissed.count + 3) return true;
  return now.difference(dismissed.at) >= const Duration(days: 3);
}
