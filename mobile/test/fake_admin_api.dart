import 'dart:typed_data';

import 'package:kinbrain_mobile/net/admin_api.dart';
import 'package:kinbrain_mobile/net/admin_models.dart';

/// In-memory [HouseholdAdminApi] for widget tests. Seed the public fields,
/// then assert on [calls]. Set [failWith] to make every method throw it.
///
/// [calls] entries, one per method call:
/// `people`, `add:<name>`, `invite:<role>`, `invite-cancel:<code>`,
/// `member-update:<key>`, `active:<key>:<true|false>`, `remove:<key>`,
/// `mcp-list`, `mcp-mint:<label>:<scope>`, `mcp-revoke:<tokenHash>`,
/// `briefing-get`, `ai-get`, `briefing-save`, `profile-get`,
/// `profile-save:<content>`, `ai-key-save:<provider>`, `ai-key-remove`,
/// `email-get`, `allow:<pattern>`, `disallow:<pattern>`, `feeds-list`,
/// `feed-create:<label>`, `feed-revoke:<token>`, `merge:<duplicateId>:<keepId>`,
/// `hygiene-get`, `hygiene-run`, `vault`, `rotate`, `migrate-r2`,
/// `shred:SHRED <familyId>`, `wipe:WIPE <familyId>`, `staff-access`,
/// `support-grant:<hours>`, `support-end`, `backup-code`, `backup-list`,
/// `export:<code>`, `backup-job:<id>`, `backup-download:<id>`,
/// `backup-delete:<id>`, `restore-start`, `restore-part:<n>`,
/// `restore-complete`, `import:<code>`.
class FakeHouseholdAdminApi implements HouseholdAdminApi {
  final List<String> calls = [];
  Map<String, String?> lastMemberUpdate = {};
  Object? failRevokeWith;
  Object? failWith;

  PeopleDirectory people = const PeopleDirectory(
    members: [
      Member(
        key: 'telegram:90001',
        role: 'member',
        status: 'active',
        label: 'Viv',
      ),
    ],
    invites: [],
    portalUsers: [],
  );
  McpTokenList mcpTokens = const McpTokenList(
    endpointUrl: 'https://f.test/mcp',
    tokens: [],
  );
  BriefingSettings briefing = const BriefingSettings(
    timezone: 'Europe/London',
    hour: 7,
    minute: 30,
  );
  AiConfig aiConfig = const AiConfig(
    provider: 'google',
    model: 'gemini',
    hasCustomKey: false,
  );

  /// When set, wipeHousehold waits on it (lets tests act mid-request).
  Future<void>? wipeGate;
  String mintedToken = 'kinbrain_mcp_secret';
  String profile = '';
  EmailSettings email = const EmailSettings(inboxAddresses: [], allowlist: []);
  List<CalendarFeed> feeds = [];
  int stagedCount = 0;
  HygieneSummary hygiene = const HygieneSummary(
    duplicateMerges: 0,
    duplicateCalendarEvents: 0,
    duplicateTodos: 0,
    expiredEvents: 0,
    overdueTasks: 0,
    expiringWarranties: 0,
  );
  VaultStatus vault = const VaultStatus(
    activeVersion: 1,
    encryptedDocs: 0,
    legacyUnencryptedDocs: 0,
    shreddedDocs: 0,
    shredCount: 0,
  );

  StaffAccess staffAccess = const StaffAccess(entries: [], supportGrant: null);

  void _setPeople({
    List<Member>? members,
    List<Invite>? invites,
    List<PortalUser>? portalUsers,
  }) {
    people = PeopleDirectory(
      members: members ?? people.members,
      invites: invites ?? people.invites,
      portalUsers: portalUsers ?? people.portalUsers,
      peopleNodes: people.peopleNodes,
    );
  }

  void _mapMembers(String key, Member Function(Member) f) => _setPeople(
    members: [for (final m in people.members) m.key == key ? f(m) : m],
  );

  void _rec(String call) {
    calls.add(call);
    final error = failWith;
    if (error != null) throw error;
  }

  @override
  Future<PeopleDirectory> getPeople(String token) async {
    _rec('people');
    return people;
  }

  @override
  Future<AddMemberResult> addMember(
    String token, {
    required String name,
    String? email,
    String role = 'member',
    bool inviteCode = false,
  }) async {
    _rec('add:$name');
    return AddMemberResult(
      personId: 'person:${name.toLowerCase()}',
      name: name,
      invite: inviteCode
          ? Invite(code: 'CODE1234', role: role, createdAt: '2037-12-07')
          : null,
    );
  }

  @override
  Future<Invite> createInvite(String token, String role) async {
    _rec('invite:$role');
    return Invite(code: 'CODE1234', role: role, createdAt: '2037-12-07');
  }

  @override
  Future<void> cancelInvite(String token, String code) async {
    _rec('invite-cancel:$code');
    _setPeople(invites: people.invites.where((i) => i.code != code).toList());
  }

  @override
  Future<void> updateMember(
    String token,
    String key, {
    String? role,
    String? label,
    String? personId,
    String? email,
  }) async {
    _rec('member-update:$key');
    lastMemberUpdate = {
      'label': ?label,
      'role': ?role,
      'personId': ?personId,
      'email': ?email,
    };
    String? clear(String? next, String? prev) =>
        next == null ? prev : (next.isEmpty ? null : next);
    _mapMembers(
      key,
      (m) => Member(
        key: m.key,
        role: role ?? m.role,
        status: m.status,
        label: label ?? m.label,
        personId: clear(personId, m.personId),
        email: clear(email, m.email),
      ),
    );
  }

  @override
  Future<void> setMemberActive(String token, String key, bool active) async {
    _rec('active:$key:$active');
    _mapMembers(
      key,
      (m) => Member(
        key: m.key,
        role: m.role,
        status: active ? 'active' : 'revoked',
        label: m.label,
        personId: m.personId,
        email: m.email,
      ),
    );
  }

  @override
  Future<void> removeMember(String token, String key) async {
    _rec('remove:$key');
    _setPeople(members: people.members.where((m) => m.key != key).toList());
  }

  @override
  Future<void> upsertPortalUser(
    String token, {
    required String email,
    String role = 'member',
    String? label,
    String? personId,
  }) async {
    final norm = email.trim().toLowerCase();
    _rec('portal-upsert:$norm:$role');
    final next = PortalUser(
      email: norm,
      role: role,
      status: 'active',
      label: label?.trim().isNotEmpty == true ? label!.trim() : null,
      personId: personId?.trim().isNotEmpty == true ? personId!.trim() : null,
    );
    _setPeople(
      portalUsers: [
        for (final u in people.portalUsers)
          if (u.email != norm) u,
        next,
      ],
    );
  }

  @override
  Future<void> deletePortalUser(String token, String email) async {
    final norm = email.trim().toLowerCase();
    _rec('portal-delete:$norm');
    _setPeople(
      portalUsers: people.portalUsers.where((u) => u.email != norm).toList(),
    );
  }

  @override
  Future<McpTokenList> listMcpTokens(String token) async {
    _rec('mcp-list');
    return mcpTokens;
  }

  @override
  Future<MintedMcpToken> mintMcpToken(
    String token,
    String label,
    String scope,
  ) async {
    _rec('mcp-mint:$label:$scope');
    return MintedMcpToken(
      token: mintedToken,
      record: McpToken(
        tokenHash: 'hash1',
        tokenPrefix: 'kinbrain_mcp_abcd',
        label: label,
        scope: scope,
        createdAt: '2037-12-07',
        revoked: false,
      ),
      endpointUrl: mcpTokens.endpointUrl,
    );
  }

  @override
  Future<void> revokeMcpToken(String token, String tokenHash) async =>
      _rec('mcp-revoke:$tokenHash');

  @override
  Future<BriefingSettings> getBriefingSettings(String token) async {
    _rec('briefing-get');
    return briefing;
  }

  @override
  Future<AiConfig> getAiConfig(String token) async {
    _rec('ai-get');
    return aiConfig;
  }

  @override
  Future<void> saveBriefingSettings(
    String token,
    BriefingSettings settings,
  ) async {
    _rec('briefing-save');
    briefing = settings;
  }

  @override
  Future<String> getHouseholdProfile(String token) async {
    _rec('profile-get');
    return profile;
  }

  @override
  Future<void> saveHouseholdProfile(String token, String content) async {
    _rec('profile-save:$content');
    profile = content;
  }

  @override
  Future<AiConfig> saveAiKey(
    String token, {
    required String provider,
    String? model,
    String? apiKey,
    String? baseUrl,
    Map<String, String>? headers,
  }) async {
    _rec('ai-key-save:$provider');
    lastAiSave = (
      provider: provider,
      model: model,
      apiKey: apiKey,
      baseUrl: baseUrl,
      headers: headers,
    );
    final sameProvider = provider == aiConfig.provider;
    final key = apiKey ?? '';
    final tail = key.length > 4 ? key.substring(key.length - 4) : key;
    aiConfig = AiConfig(
      provider: provider,
      model: model ?? aiConfig.model,
      hasCustomKey: key.isNotEmpty || (sameProvider && aiConfig.hasCustomKey),
      keyHint: key.isNotEmpty
          ? '...$tail'
          : (sameProvider ? aiConfig.keyHint : null),
      baseUrl: baseUrl,
      headerNames: headers != null
          ? headers.keys.toList()
          : (sameProvider ? aiConfig.headerNames : const []),
    );
    return aiConfig;
  }

  /// The arguments of the last [saveAiKey] call.
  ({
    String provider,
    String? model,
    String? apiKey,
    String? baseUrl,
    Map<String, String>? headers,
  })?
  lastAiSave;

  @override
  Future<AiConfig> removeAiKey(String token) async {
    _rec('ai-key-remove');
    aiConfig = AiConfig(
      provider: 'google',
      model: aiConfig.model,
      hasCustomKey: false,
    );
    return aiConfig;
  }

  @override
  Future<EmailSettings> getEmailSettings(String token) async {
    _rec('email-get');
    return email;
  }

  @override
  Future<void> addAllowedSender(
    String token,
    String pattern,
    String? label,
  ) async {
    _rec('allow:$pattern');
    email = EmailSettings(
      inboxAddresses: email.inboxAddresses,
      allowlist: [
        ...email.allowlist,
        AllowedSender(pattern: pattern, label: label),
      ],
    );
  }

  @override
  Future<void> removeAllowedSender(String token, String pattern) async {
    _rec('disallow:$pattern');
    email = EmailSettings(
      inboxAddresses: email.inboxAddresses,
      allowlist: email.allowlist.where((a) => a.pattern != pattern).toList(),
    );
  }

  @override
  Future<List<CalendarFeed>> listCalendarFeeds(String token) async {
    _rec('feeds-list');
    return feeds;
  }

  @override
  Future<CalendarFeed> createCalendarFeed(String token, String label) async {
    _rec('feed-create:$label');
    final n = feeds.length + 1;
    final feed = CalendarFeed(
      token: 'feedtok$n',
      label: label,
      subscribeUrl: 'https://f.test/calendar/feedtok$n.ics',
    );
    feeds = [...feeds, feed];
    return feed;
  }

  @override
  Future<void> revokeCalendarFeed(String token, String feedToken) async {
    _rec('feed-revoke:$feedToken');
    if (failRevokeWith != null) throw failRevokeWith!;
    feeds = feeds.where((f) => f.token != feedToken).toList();
  }

  @override
  Future<void> mergeRecords(
    String token,
    String duplicateId,
    String keepId,
  ) async => _rec('merge:$duplicateId:$keepId');

  @override
  Future<HygieneSummary> getHygiene(String token) async {
    _rec('hygiene-get');
    return hygiene;
  }

  @override
  Future<HygieneRun> runHygiene(String token) async {
    _rec('hygiene-run');
    return HygieneRun(stagedCount: stagedCount, summary: hygiene);
  }

  @override
  Future<VaultStatus> getVault(String token) async {
    _rec('vault');
    return vault;
  }

  @override
  Future<StaffAccess> getStaffAccess(String token) async {
    _rec('staff-access');
    return staffAccess;
  }

  @override
  Future<SupportGrant?> grantSupportAccess(String token, int hours) async {
    _rec('support-grant:$hours');
    final grant = SupportGrant(
      grantedBy: 'robin@example.com',
      expiresAt: DateTime.now().add(Duration(hours: hours)),
    );
    staffAccess = StaffAccess(
      entries: staffAccess.entries,
      supportGrant: grant,
    );
    return grant;
  }

  @override
  Future<void> endSupportAccess(String token) async {
    _rec('support-end');
    staffAccess = StaffAccess(entries: staffAccess.entries, supportGrant: null);
  }

  @override
  Future<void> rotateKey(String token) async => _rec('rotate');

  @override
  Future<void> moveFilesToR2(String token) async => _rec('migrate-r2');

  @override
  Future<void> shredFiles(String token, String familyId) async =>
      _rec('shred:SHRED $familyId');

  @override
  Future<void> wipeHousehold(String token, String familyId) async {
    _rec('wipe:WIPE $familyId');
    await wipeGate;
  }

  // ---- backup ----

  /// Statuses returned by successive [getBackupJob] calls; the last repeats.
  List<BackupJob> backupJobs = [
    BackupJob(
      id: 'bk_test00000001',
      kind: 'export',
      status: 'ready',
      expiresAt: DateTime(2037, 12, 28),
    ),
  ];
  int _backupJobPolls = 0;
  String? lastPassphrase;
  Object? startRestoreFailure;
  Object? importFailure;
  Object? uploadPartFailure;

  /// When set, [getBackupJob] throws it.
  Object? jobPollFailure;
  int restorePartBytes = 8 * 1024 * 1024;
  Uint8List downloadBytes = Uint8List.fromList([1, 2, 3]);

  @override
  Future<void> requestBackupCode(String token) async => _rec('backup-code');

  @override
  Future<String> startExport(
    String token,
    String code,
    String passphrase,
  ) async {
    _rec('export:$code');
    lastPassphrase = passphrase;
    _backupJobPolls = 0;
    return 'bk_test00000001';
  }

  @override
  Future<BackupJob> getBackupJob(String token, String id) async {
    _rec('backup-job:$id');
    final failure = jobPollFailure;
    if (failure != null) throw failure;
    final i = _backupJobPolls < backupJobs.length
        ? _backupJobPolls
        : backupJobs.length - 1;
    _backupJobPolls++;
    return backupJobs[i];
  }

  /// What [listBackupJobs] returns (newest first).
  List<BackupJob> backupJobList = [];

  /// The household state [listBackupJobs] reports with the jobs.
  bool backupEmpty = true;
  String? backupEmptyReason;
  bool backupRollbackPending = false;

  @override
  Future<BackupJobList> listBackupJobs(String token) async {
    _rec('backup-list');
    return BackupJobList(
      jobs: backupJobList,
      empty: backupEmpty,
      emptyReason: backupEmptyReason,
      rollbackPending: backupRollbackPending,
    );
  }

  @override
  Future<Uint8List> downloadBackup(String token, String id) async {
    _rec('backup-download:$id');
    return downloadBytes;
  }

  @override
  Future<void> deleteBackup(String token, String id) async =>
      _rec('backup-delete:$id');

  @override
  Future<RestoreUpload> startRestoreUpload(String token) async {
    _rec('restore-start');
    final error = startRestoreFailure;
    if (error != null) throw error;
    _backupJobPolls = 0;
    return RestoreUpload(jobId: 'bk_test00000002', partBytes: restorePartBytes);
  }

  @override
  Future<String> uploadRestorePart(
    String token,
    String jobId,
    int n,
    Uint8List bytes,
  ) async {
    _rec('restore-part:$n');
    final failure = uploadPartFailure;
    if (failure != null) throw failure;
    return 'etag$n';
  }

  @override
  Future<void> completeRestoreUpload(String token, String jobId) async =>
      _rec('restore-complete');

  @override
  Future<void> startImport(
    String token,
    String jobId,
    String code,
    String passphrase,
  ) async {
    _rec('import:$code');
    lastPassphrase = passphrase;
    final error = importFailure;
    if (error != null) {
      importFailure = null;
      throw error;
    }
  }
}
