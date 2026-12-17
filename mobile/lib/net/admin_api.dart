import 'admin_models.dart';
import 'transport.dart';

/// Household administration over `/api/mobile`. Every method takes the session
/// token first. Approval mode stays on `KinbrainApi.updateApprovalMode`.
abstract class HouseholdAdminApi {
  Future<PeopleDirectory> getPeople(String token);
  Future<AddMemberResult> addMember(
    String token, {
    required String name,
    String? email,
    String role = 'member',
    bool inviteCode = false,
  });
  Future<Invite> createInvite(String token, String role);
  Future<void> cancelInvite(String token, String code);
  Future<void> updateMember(
    String token,
    String key, {
    String? role,
    String? label,
    String? personId,
    String? email,
  });
  Future<void> setMemberActive(String token, String key, bool active);
  Future<void> removeMember(String token, String key);
  Future<void> upsertPortalUser(
    String token, {
    required String email,
    String role = 'member',
    String? label,
    String? personId,
  });
  Future<void> deletePortalUser(String token, String email);

  Future<McpTokenList> listMcpTokens(String token);
  Future<MintedMcpToken> mintMcpToken(String token, String label, String scope);
  Future<void> revokeMcpToken(String token, String tokenHash);

  Future<BriefingSettings> getBriefingSettings(String token);
  Future<AiConfig> getAiConfig(String token);
  Future<void> saveBriefingSettings(String token, BriefingSettings settings);

  Future<String> getHouseholdProfile(String token);
  Future<void> saveHouseholdProfile(String token, String content);

  Future<AiConfig> saveAiKey(
    String token, {
    required String provider,
    String? model,
    String? apiKey,
    String? baseUrl,
    Map<String, String>? headers,
  });
  Future<AiConfig> removeAiKey(String token);

  Future<EmailSettings> getEmailSettings(String token);
  Future<void> addAllowedSender(String token, String pattern, String? label);
  Future<void> removeAllowedSender(String token, String pattern);

  Future<List<CalendarFeed>> listCalendarFeeds(String token);
  Future<CalendarFeed> createCalendarFeed(String token, String label);
  Future<void> revokeCalendarFeed(String token, String feedToken);

  Future<void> mergeRecords(String token, String duplicateId, String keepId);
  Future<HygieneSummary> getHygiene(String token);
  Future<HygieneRun> runHygiene(String token);

  Future<VaultStatus> getVault(String token);
  Future<StaffAccess> getStaffAccess(String token);
  Future<SupportGrant?> grantSupportAccess(String token, int hours);
  Future<void> endSupportAccess(String token);
  Future<void> rotateKey(String token);
  Future<void> moveFilesToR2(String token);
  Future<void> shredFiles(String token, String familyId);
  Future<void> wipeHousehold(String token, String familyId);
}

class HttpHouseholdAdminApi implements HouseholdAdminApi {
  HttpHouseholdAdminApi(this._transport);

  final ApiTransport _transport;
  static const _base = '/api/mobile';

  Future<Map<String, dynamic>> _call(
    String method,
    String path,
    String token, {
    Map<String, dynamic>? body,
  }) async {
    final json = await _transport.send(
      method,
      '$_base$path',
      token: token,
      body: body,
    );
    return json ?? const {};
  }

  static String _enc(String v) => Uri.encodeComponent(v);

  static Map<String, dynamic> _map(Object? v) =>
      v is Map ? Map<String, dynamic>.from(v) : const {};

  @override
  Future<PeopleDirectory> getPeople(String token) async =>
      PeopleDirectory.fromJson(await _call('GET', '/people', token));

  @override
  Future<AddMemberResult> addMember(
    String token, {
    required String name,
    String? email,
    String role = 'member',
    bool inviteCode = false,
  }) async {
    final json = await _call(
      'POST',
      '/members/add',
      token,
      body: {
        'name': name,
        if (email != null && email.isNotEmpty) 'email': email,
        'role': role,
        'generateTelegramInvite': inviteCode,
      },
    );
    return AddMemberResult.fromJson(json);
  }

  @override
  Future<Invite> createInvite(String token, String role) async {
    final json = await _call('POST', '/invites', token, body: {'role': role});
    return Invite.fromJson(_map(json['invite']));
  }

  @override
  Future<void> cancelInvite(String token, String code) =>
      _call('DELETE', '/invites/${_enc(code)}', token);

  @override
  Future<void> updateMember(
    String token,
    String key, {
    String? role,
    String? label,
    String? personId,
    String? email,
  }) => _call(
    'PATCH',
    '/members/${_enc(key)}',
    token,
    body: {
      'role': ?role,
      'label': ?label,
      'personId': ?personId,
      'email': ?email,
    },
  );

  @override
  Future<void> setMemberActive(String token, String key, bool active) => _call(
    'POST',
    '/members/status',
    token,
    body: {'routingKey': key, 'status': active ? 'active' : 'revoked'},
  );

  @override
  Future<void> removeMember(String token, String key) =>
      _call('DELETE', '/members/${_enc(key)}', token);

  @override
  Future<void> upsertPortalUser(
    String token, {
    required String email,
    String role = 'member',
    String? label,
    String? personId,
  }) => _call(
    'POST',
    '/portal-users',
    token,
    body: {
      'email': email.trim(),
      'role': role,
      if (label != null && label.trim().isNotEmpty) 'label': label.trim(),
      if (personId != null && personId.trim().isNotEmpty)
        'personId': personId.trim(),
    },
  );

  @override
  Future<void> deletePortalUser(String token, String email) =>
      _call('DELETE', '/portal-users/${_enc(email.trim())}', token);

  @override
  Future<McpTokenList> listMcpTokens(String token) async =>
      McpTokenList.fromJson(await _call('GET', '/mcp/tokens', token));

  @override
  Future<MintedMcpToken> mintMcpToken(
    String token,
    String label,
    String scope,
  ) async => MintedMcpToken.fromJson(
    await _call(
      'POST',
      '/mcp/tokens',
      token,
      body: {'label': label, 'scope': scope},
    ),
  );

  @override
  Future<void> revokeMcpToken(String token, String tokenHash) =>
      _call('DELETE', '/mcp/tokens', token, body: {'tokenHash': tokenHash});

  @override
  Future<BriefingSettings> getBriefingSettings(String token) async =>
      BriefingSettings.fromJson(await _call('GET', '/me', token));

  @override
  Future<AiConfig> getAiConfig(String token) async =>
      AiConfig.fromJson(_map((await _call('GET', '/me', token))['aiConfig']));

  @override
  Future<void> saveBriefingSettings(String token, BriefingSettings settings) =>
      _call('POST', '/settings/briefing', token, body: settings.toJson());

  @override
  Future<String> getHouseholdProfile(String token) async {
    final json = await _call('GET', '/graph', token);
    final profiles = json['profiles'];
    if (profiles is List) {
      for (final p in profiles) {
        if (p is Map && p['key'] == 'household') {
          final content = p['content'];
          return content is String ? content : '';
        }
      }
    }
    return '';
  }

  @override
  Future<void> saveHouseholdProfile(String token, String content) => _call(
    'POST',
    '/profile',
    token,
    body: {'key': 'household', 'content': content},
  );

  @override
  Future<AiConfig> saveAiKey(
    String token, {
    required String provider,
    String? model,
    String? apiKey,
    String? baseUrl,
    Map<String, String>? headers,
  }) async {
    final json = await _call(
      'POST',
      '/ai-config',
      token,
      body: {
        'provider': provider,
        if (model != null && model.isNotEmpty) 'model': model,
        if (apiKey != null && apiKey.isNotEmpty) 'apiKey': apiKey,
        if (baseUrl != null && baseUrl.isNotEmpty) 'baseUrl': baseUrl,
        'headers': ?headers,
      },
    );
    return AiConfig.fromJson(_map(json['config']));
  }

  @override
  Future<AiConfig> removeAiKey(String token) async {
    final json = await _call('DELETE', '/ai-config', token);
    return AiConfig.fromJson(_map(json['config']));
  }

  @override
  Future<EmailSettings> getEmailSettings(String token) async =>
      EmailSettings.fromJson(await _call('GET', '/email', token));

  @override
  Future<void> addAllowedSender(String token, String pattern, String? label) =>
      _call(
        'POST',
        '/email/allowlist',
        token,
        body: {
          'pattern': pattern,
          if (label != null && label.isNotEmpty) 'label': label,
        },
      );

  @override
  Future<void> removeAllowedSender(String token, String pattern) =>
      _call('DELETE', '/email/allowlist/${_enc(pattern)}', token);

  @override
  Future<List<CalendarFeed>> listCalendarFeeds(String token) async {
    final json = await _call('GET', '/calendar/feeds', token);
    final feeds = json['feeds'];
    if (feeds is! List) return const [];
    return feeds
        .whereType<Map>()
        .map((f) => CalendarFeed.fromJson(Map<String, dynamic>.from(f)))
        .toList();
  }

  @override
  Future<CalendarFeed> createCalendarFeed(String token, String label) async {
    final json = await _call(
      'POST',
      '/calendar/feeds',
      token,
      body: {'label': label},
    );
    return CalendarFeed.fromJson(
      _map(json['feed']),
      subscribeUrl: json['subscribeUrl'] as String?,
    );
  }

  @override
  Future<void> revokeCalendarFeed(String token, String feedToken) =>
      _call('DELETE', '/calendar/feeds', token, body: {'token': feedToken});

  @override
  Future<void> mergeRecords(String token, String duplicateId, String keepId) =>
      _call(
        'POST',
        '/merge',
        token,
        body: {'duplicateId': duplicateId, 'canonicalId': keepId},
      );

  @override
  Future<HygieneSummary> getHygiene(String token) async =>
      HygieneSummary.fromReport(
        _map((await _call('GET', '/hygiene', token))['report']),
      );

  @override
  Future<HygieneRun> runHygiene(String token) async =>
      HygieneRun.fromJson(await _call('POST', '/hygiene/run', token));

  @override
  Future<VaultStatus> getVault(String token) async =>
      VaultStatus.fromJson(await _call('GET', '/security/vault', token));

  @override
  Future<StaffAccess> getStaffAccess(String token) async =>
      StaffAccess.fromJson(await _call('GET', '/security/staff-access', token));

  @override
  Future<SupportGrant?> grantSupportAccess(String token, int hours) async {
    final json = await _call(
      'POST',
      '/security/support-access',
      token,
      body: {'hours': hours},
    );
    return SupportGrant.fromJson(json['supportGrant']);
  }

  @override
  Future<void> endSupportAccess(String token) =>
      _call('DELETE', '/security/support-access', token);

  @override
  Future<void> rotateKey(String token) => _call(
    'POST',
    '/security/rotate-key',
    token,
    body: {'reencryptExisting': true},
  );

  @override
  Future<void> moveFilesToR2(String token) =>
      _call('POST', '/security/migrate-r2', token, body: {});

  @override
  Future<void> shredFiles(String token, String familyId) => _call(
    'POST',
    '/security/shred-files',
    token,
    body: {'confirm': 'SHRED $familyId'},
  );

  @override
  Future<void> wipeHousehold(String token, String familyId) => _call(
    'POST',
    '/security/wipe-household',
    token,
    body: {'confirm': 'WIPE $familyId'},
  );
}
