/// Models for the household admin API (`/api/mobile/...`), parsed leniently
/// from the server's JSON.
library;

String _s(Object? v, [String fallback = '']) => v is String ? v : fallback;
String? _sn(Object? v) => v is String && v.isNotEmpty ? v : null;
int _i(Object? v, [int fallback = 0]) => v is num ? v.toInt() : fallback;
List<Map<String, dynamic>> _maps(Object? v) => v is List
    ? v.whereType<Map>().map((m) => Map<String, dynamic>.from(m)).toList()
    : const [];

class Member {
  const Member({
    required this.key,
    required this.role,
    required this.status,
    this.label,
    this.personId,
    this.email,
  });

  final String key;
  final String role;
  final String status;
  final String? label;
  final String? personId;
  final String? email;

  factory Member.fromJson(Map<String, dynamic> json) {
    final rec = json['record'] is Map
        ? Map<String, dynamic>.from(json['record'] as Map)
        : const <String, dynamic>{};
    return Member(
      key: _s(json['key']),
      role: _s(rec['role'], 'member'),
      status: _s(rec['status'], 'active'),
      label: _sn(rec['label']),
      personId: _sn(rec['personId']),
      email: _sn(rec['email']),
    );
  }
}

class Invite {
  const Invite({
    required this.code,
    required this.role,
    required this.createdAt,
  });

  final String code;
  final String role;
  final String createdAt;

  factory Invite.fromJson(Map<String, dynamic> json) => Invite(
    code: _s(json['code']),
    role: _s(json['role'], 'member'),
    createdAt: _s(json['createdAt']),
  );
}

class PortalUser {
  const PortalUser({
    required this.email,
    required this.role,
    required this.status,
    this.label,
    this.personId,
  });

  final String email;
  final String role;
  final String status;
  final String? label;
  final String? personId;

  factory PortalUser.fromJson(Map<String, dynamic> json) => PortalUser(
    email: _s(json['email']),
    role: _s(json['role'], 'member'),
    status: _s(json['status'], 'active'),
    label: _sn(json['label']),
    personId: _sn(json['personId']),
  );
}

/// A Person record an admin can link a chat to.
class PersonOption {
  const PersonOption({required this.id, required this.label});

  final String id;
  final String label;

  factory PersonOption.fromJson(Map<String, dynamic> json) =>
      PersonOption(id: _s(json['id']), label: _s(json['label']));
}

class PeopleDirectory {
  const PeopleDirectory({
    required this.members,
    required this.invites,
    required this.portalUsers,
    this.peopleNodes = const [],
  });

  final List<Member> members;
  final List<Invite> invites;
  final List<PortalUser> portalUsers;
  final List<PersonOption> peopleNodes;

  factory PeopleDirectory.fromJson(Map<String, dynamic> json) =>
      PeopleDirectory(
        members: _maps(json['members']).map(Member.fromJson).toList(),
        invites: _maps(json['invites']).map(Invite.fromJson).toList(),
        portalUsers: _maps(json['portalUsers'])
            .map(PortalUser.fromJson)
            .toList(),
        peopleNodes: _maps(json['peopleNodes'])
            .map(PersonOption.fromJson)
            .where((p) => p.id.isNotEmpty)
            .toList(),
      );
}

class AddMemberResult {
  const AddMemberResult({
    required this.personId,
    required this.name,
    this.invite,
  });

  final String personId;
  final String name;
  final Invite? invite;

  factory AddMemberResult.fromJson(Map<String, dynamic> json) =>
      AddMemberResult(
        personId: _s(json['personId']),
        name: _s(json['name']),
        invite: json['invite'] is Map
            ? Invite.fromJson(Map<String, dynamic>.from(json['invite'] as Map))
            : null,
      );
}

class McpToken {
  const McpToken({
    required this.tokenHash,
    required this.tokenPrefix,
    required this.label,
    required this.scope,
    required this.createdAt,
    required this.revoked,
  });

  final String tokenHash;
  final String tokenPrefix;
  final String label;
  final String scope;
  final String createdAt;
  final bool revoked;

  factory McpToken.fromJson(Map<String, dynamic> json) => McpToken(
    tokenHash: _s(json['tokenHash']),
    tokenPrefix: _s(json['tokenPrefix']),
    label: _s(json['label']),
    scope: _s(json['scope'], 'read'),
    createdAt: _s(json['createdAt']),
    revoked: json['revoked'] == true,
  );
}

class McpTokenList {
  const McpTokenList({required this.endpointUrl, required this.tokens});

  final String endpointUrl;
  final List<McpToken> tokens;

  factory McpTokenList.fromJson(Map<String, dynamic> json) => McpTokenList(
    endpointUrl: _s(json['endpointUrl']),
    tokens: _maps(json['tokens']).map(McpToken.fromJson).toList(),
  );
}

class MintedMcpToken {
  const MintedMcpToken({
    required this.token,
    required this.record,
    required this.endpointUrl,
  });

  final String token;
  final McpToken record;
  final String endpointUrl;

  factory MintedMcpToken.fromJson(Map<String, dynamic> json) => MintedMcpToken(
    token: _s(json['token']),
    record: McpToken.fromJson(
      json['record'] is Map
          ? Map<String, dynamic>.from(json['record'] as Map)
          : const {},
    ),
    endpointUrl: _s(json['endpointUrl']),
  );
}

class BriefingSettings {
  const BriefingSettings({
    required this.timezone,
    required this.hour,
    required this.minute,
    this.enabled = true,
    this.includeCalendar = true,
    this.includeTodos = true,
    this.includeDeadlines = true,
    this.includeWarranties = true,
    this.includeOverdueTasks = true,
  });

  final String timezone;
  final int hour;
  final int minute;
  final bool enabled;
  final bool includeCalendar;
  final bool includeTodos;
  final bool includeDeadlines;
  final bool includeWarranties;
  final bool includeOverdueTasks;

  /// From the `GET /me` response.
  factory BriefingSettings.fromJson(Map<String, dynamic> json) {
    final prefs = json['briefingPrefs'] is Map
        ? Map<String, dynamic>.from(json['briefingPrefs'] as Map)
        : const <String, dynamic>{};
    bool pref(String k) => prefs[k] is bool ? prefs[k] as bool : true;
    return BriefingSettings(
      timezone: _s(json['timezone'], 'Europe/London'),
      hour: _i(json['briefingHour'], 7),
      minute: _i(json['briefingMinute'], 30),
      enabled: pref('enabled'),
      includeCalendar: pref('includeCalendar'),
      includeTodos: pref('includeTodos'),
      includeDeadlines: pref('includeDeadlines'),
      includeWarranties: pref('includeWarranties'),
      includeOverdueTasks: pref('includeOverdueTasks'),
    );
  }

  BriefingSettings copyWith({
    String? timezone,
    int? hour,
    int? minute,
    bool? enabled,
    bool? includeCalendar,
    bool? includeTodos,
    bool? includeDeadlines,
    bool? includeWarranties,
    bool? includeOverdueTasks,
  }) => BriefingSettings(
    timezone: timezone ?? this.timezone,
    hour: hour ?? this.hour,
    minute: minute ?? this.minute,
    enabled: enabled ?? this.enabled,
    includeCalendar: includeCalendar ?? this.includeCalendar,
    includeTodos: includeTodos ?? this.includeTodos,
    includeDeadlines: includeDeadlines ?? this.includeDeadlines,
    includeWarranties: includeWarranties ?? this.includeWarranties,
    includeOverdueTasks: includeOverdueTasks ?? this.includeOverdueTasks,
  );

  /// The `POST /settings/briefing` body.
  Map<String, dynamic> toJson() => {
    'timezone': timezone,
    'briefingHour': hour,
    'briefingMinute': minute,
    'briefingPrefs': {
      'enabled': enabled,
      'includeCalendar': includeCalendar,
      'includeTodos': includeTodos,
      'includeDeadlines': includeDeadlines,
      'includeWarranties': includeWarranties,
      'includeOverdueTasks': includeOverdueTasks,
    },
  };
}

class AiConfig {
  const AiConfig({
    required this.provider,
    required this.model,
    required this.hasCustomKey,
    this.keyHint,
    this.baseUrl,
    this.headerNames = const [],
  });

  final String provider;
  final String model;
  final bool hasCustomKey;
  final String? keyHint;
  final String? baseUrl;

  /// Names of saved extra request headers. Values never leave the server.
  final List<String> headerNames;

  factory AiConfig.fromJson(Map<String, dynamic> json) => AiConfig(
    provider: _s(json['provider'], 'google'),
    model: _s(json['model']),
    hasCustomKey: json['hasCustomKey'] == true,
    keyHint: _sn(json['keyHint']),
    baseUrl: _sn(json['baseUrl']),
    headerNames: [
      for (final n in (json['headerNames'] as List? ?? const []))
        if (n is String) n,
    ],
  );
}

class AllowedSender {
  const AllowedSender({required this.pattern, this.label});

  final String pattern;
  final String? label;

  factory AllowedSender.fromJson(Map<String, dynamic> json) =>
      AllowedSender(pattern: _s(json['pattern']), label: _sn(json['label']));
}

class EmailSettings {
  const EmailSettings({required this.inboxAddresses, required this.allowlist});

  final List<String> inboxAddresses;
  final List<AllowedSender> allowlist;

  factory EmailSettings.fromJson(Map<String, dynamic> json) => EmailSettings(
    inboxAddresses: _maps(json['routes'])
        .map((r) => _s(r['address']))
        .where((a) => a.isNotEmpty)
        .toList(),
    allowlist: _maps(json['allowlist']).map(AllowedSender.fromJson).toList(),
  );
}

class CalendarFeed {
  const CalendarFeed({
    required this.token,
    required this.label,
    required this.subscribeUrl,
  });

  final String token;
  final String label;
  final String subscribeUrl;

  factory CalendarFeed.fromJson(
    Map<String, dynamic> json, {
    String? subscribeUrl,
  }) => CalendarFeed(
    token: _s(json['token']),
    label: _s(json['label']),
    subscribeUrl: subscribeUrl ?? _s(json['subscribeUrl']),
  );
}

class HygieneSummary {
  const HygieneSummary({
    required this.duplicateMerges,
    required this.duplicateCalendarEvents,
    required this.duplicateTodos,
    required this.expiredEvents,
    required this.overdueTasks,
    required this.expiringWarranties,
  });

  final int duplicateMerges;
  final int duplicateCalendarEvents;
  final int duplicateTodos;
  final int expiredEvents;
  final int overdueTasks;
  final int expiringWarranties;

  int get total =>
      duplicateMerges +
      duplicateCalendarEvents +
      duplicateTodos +
      expiredEvents +
      overdueTasks +
      expiringWarranties;

  /// From the `report` object (each field is a list; we keep its length).
  factory HygieneSummary.fromReport(Map<String, dynamic>? report) {
    int n(String k) => report?[k] is List ? (report![k] as List).length : 0;
    return HygieneSummary(
      duplicateMerges: n('duplicateMerges'),
      duplicateCalendarEvents: n('duplicateCalendarEvents'),
      duplicateTodos: n('duplicateTodos'),
      expiredEvents: n('expiredEvents'),
      overdueTasks: n('overdueTasks'),
      expiringWarranties: n('expiringWarranties'),
    );
  }
}

class HygieneRun {
  const HygieneRun({required this.stagedCount, required this.summary});

  final int stagedCount;
  final HygieneSummary summary;

  factory HygieneRun.fromJson(Map<String, dynamic> json) => HygieneRun(
    stagedCount: _i(json['stagedCount']),
    summary: HygieneSummary.fromReport(
      json['report'] is Map
          ? Map<String, dynamic>.from(json['report'] as Map)
          : null,
    ),
  );
}

class VaultStatus {
  const VaultStatus({
    required this.activeVersion,
    required this.encryptedDocs,
    required this.legacyUnencryptedDocs,
    required this.shreddedDocs,
    required this.shredCount,
  });

  final int activeVersion;
  final int encryptedDocs;
  final int legacyUnencryptedDocs;
  final int shreddedDocs;
  final int shredCount;

  factory VaultStatus.fromJson(Map<String, dynamic> json) => VaultStatus(
    activeVersion: _i(json['activeVersion']),
    encryptedDocs: _i(json['encryptedDocs']),
    legacyUnencryptedDocs: _i(json['legacyUnencryptedDocs']),
    shreddedDocs: _i(json['shreddedDocs']),
    shredCount: _i(json['shredCount']),
  );
}

/// One thing Kinbrain staff did to the household (or a support grant change),
/// newest first. Shown so the household can see every staff touch.
class StaffAccessEntry {
  const StaffAccessEntry({
    required this.at,
    required this.actor,
    required this.action,
    required this.detail,
  });

  final DateTime at;
  final String actor;
  final String action;
  final String detail;

  factory StaffAccessEntry.fromJson(Map<String, dynamic> json) =>
      StaffAccessEntry(
        at: DateTime.fromMillisecondsSinceEpoch(_i(json['atMs'])),
        actor: _s(json['actor']),
        action: _s(json['action']),
        detail: _s(json['detail']),
      );
}

/// Time-limited permission, from a household admin, for Kinbrain support to
/// see recent messages.
class SupportGrant {
  const SupportGrant({required this.grantedBy, required this.expiresAt});

  final String grantedBy;
  final DateTime expiresAt;

  static SupportGrant? fromJson(Object? json) {
    if (json is! Map) return null;
    final m = Map<String, dynamic>.from(json);
    return SupportGrant(
      grantedBy: _s(m['grantedBy']),
      expiresAt: DateTime.fromMillisecondsSinceEpoch(_i(m['expiresAtMs'])),
    );
  }
}

class StaffAccess {
  const StaffAccess({
    required this.entries,
    required this.supportGrant,
    this.hosted = true,
  });

  final List<StaffAccessEntry> entries;
  final SupportGrant? supportGrant;

  /// False on a self-run install, where there are no staff and no support team.
  final bool hosted;

  factory StaffAccess.fromJson(Map<String, dynamic> json) => StaffAccess(
    entries: [
      for (final e
          in (json['entries'] is List ? json['entries'] as List : const []))
        if (e is Map) StaffAccessEntry.fromJson(Map<String, dynamic>.from(e)),
    ],
    supportGrant: SupportGrant.fromJson(json['supportGrant']),
    hosted: json['hosted'] == true,
  );
}

/// `GET /backup/jobs`: the recent jobs and whether a restore can go in.
class BackupJobList {
  const BackupJobList({
    this.jobs = const [],
    this.empty = true,
    this.emptyReason,
    this.rollbackPending = false,
  });

  /// Newest first.
  final List<BackupJob> jobs;

  /// Whether the household is empty enough to restore into.
  final bool empty;

  /// Why it isn't, in the server's words.
  final String? emptyReason;

  /// A failed restore is still being undone: nothing new can start yet.
  final bool rollbackPending;

  factory BackupJobList.fromJson(Map<String, dynamic> json) => BackupJobList(
    jobs: [
      for (final j in json['jobs'] is List ? json['jobs'] as List : const [])
        if (j is Map) BackupJob.fromJson(Map<String, dynamic>.from(j)),
    ],
    empty: json['empty'] != false,
    emptyReason: json['emptyReason'] is String
        ? json['emptyReason'] as String
        : null,
    rollbackPending: json['rollbackPending'] == true,
  );
}

/// One backup or restore job as `GET /backup/jobs/:id` reports it.
class BackupJob {
  const BackupJob({
    required this.id,
    required this.kind,
    required this.status,
    this.counts = const {},
    this.error,
    this.snapshotAt,
    this.expiresAt,
    this.uploaded = false,
  });

  final String id;

  /// A restore upload whose parts are all in: only the passphrase and code
  /// are left.
  final bool uploaded;

  /// `export` or `import`.
  final String kind;

  /// `uploading | snapshotting | running | ready | failed | expired`.
  final String status;

  /// Progress numbers; for a finished import also its report (`rows:<table>`,
  /// `documents_restored`, `skipped_members`, `unlinked_members`,
  /// `dropped_recipients`, `skipped_tables`,
  /// `dropped:<column>`, `next_steps`).
  final Map<String, dynamic> counts;
  final String? error;
  final DateTime? snapshotAt;
  final DateTime? expiresAt;

  bool get isFinished =>
      status == 'ready' || status == 'failed' || status == 'expired';

  factory BackupJob.fromJson(Map<String, dynamic> json) => BackupJob(
    id: _s(json['id']),
    kind: _s(json['kind']),
    status: _s(json['status']),
    counts: json['counts'] is Map
        ? Map<String, dynamic>.from(json['counts'] as Map)
        : const {},
    error: _sn(json['error']),
    uploaded: json['uploaded'] == true,
    snapshotAt: json['snapshotAt'] is num
        ? DateTime.fromMillisecondsSinceEpoch(_i(json['snapshotAt']))
        : null,
    expiresAt: json['expiresAt'] is num
        ? DateTime.fromMillisecondsSinceEpoch(_i(json['expiresAt']))
        : null,
  );
}

/// A restore upload the server has opened: send the file in [partBytes] parts.
class RestoreUpload {
  const RestoreUpload({required this.jobId, required this.partBytes});

  final String jobId;
  final int partBytes;
}
