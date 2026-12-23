import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:kinbrain_mobile/net/admin_api.dart';
import 'package:kinbrain_mobile/net/admin_models.dart';
import 'package:kinbrain_mobile/net/api_client.dart';
import 'package:kinbrain_mobile/net/models.dart';
import 'package:kinbrain_mobile/net/session_storage.dart';
import 'package:kinbrain_mobile/net/transport.dart';
import 'package:kinbrain_mobile/state/app_controller.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'fake_admin_api.dart';
import 'fake_kinbrain_api.dart';

late http.Request seen;

HttpHouseholdAdminApi _api(Object response, {int status = 200}) {
  return HttpHouseholdAdminApi(
    ApiTransport(
      baseUrl: 'https://f.test',
      client: MockClient((r) async {
        seen = r;
        return http.Response(
          jsonEncode(response),
          status,
          headers: {'content-type': 'application/json'},
        );
      }),
    ),
  );
}

Object? _body() => jsonDecode(seen.body);

void main() {
  test('people parses members, invites and portal users', () async {
    final api = _api({
      'familyId': 'fam-a',
      'members': [
        {
          'key': 'telegram:90001',
          'record': {
            'role': 'admin',
            'status': 'active',
            'label': 'Viv',
            'personId': 'person:viv',
            'email': 's@x.example',
          },
        },
        {
          'key': 'telegram:90002',
          'record': {'role': 'child', 'status': 'revoked'},
        },
      ],
      'invites': [
        {'code': 'ABC', 'role': 'member', 'createdAt': '2037-12-01'},
      ],
      'portalUsers': [
        {'email': 'a@x.example', 'role': 'admin', 'status': 'active', 'label': 'A'},
      ],
      'peopleNodes': [],
    });
    final dir = await api.getPeople('t');
    expect(seen.method, 'GET');
    expect(seen.url.path, '/api/mobile/people');
    expect(seen.headers['Authorization'], 'Bearer t');
    expect(dir.members.length, 2);
    expect(dir.members[0].key, 'telegram:90001');
    expect(dir.members[0].role, 'admin');
    expect(dir.members[0].personId, 'person:viv');
    expect(dir.members[1].label, isNull);
    expect(dir.members[1].status, 'revoked');
    expect(dir.invites.single.code, 'ABC');
    expect(dir.portalUsers.single.email, 'a@x.example');
  });

  test('addMember posts body and parses the optional invite', () async {
    final api = _api({
      'ok': true,
      'personId': 'person:kim',
      'name': 'Kim',
      'role': 'child',
      'invite': {'code': 'XYZ', 'role': 'child', 'createdAt': 'now'},
    });
    final r = await api.addMember(
      't',
      name: 'Kim',
      email: 'k@x.example',
      role: 'child',
      inviteCode: true,
    );
    expect(seen.method, 'POST');
    expect(seen.url.path, '/api/mobile/members/add');
    expect(_body(), {
      'name': 'Kim',
      'email': 'k@x.example',
      'role': 'child',
      'generateTelegramInvite': true,
    });
    expect(r.personId, 'person:kim');
    expect(r.invite?.code, 'XYZ');
  });

  test('addMember without invite yields null invite', () async {
    final api = _api({
      'ok': true,
      'personId': 'p',
      'name': 'N',
      'role': 'member',
    });
    final r = await api.addMember('t', name: 'N');
    expect(r.invite, isNull);
    expect((_body() as Map)['generateTelegramInvite'], false);
  });

  test('createInvite and cancelInvite', () async {
    var api = _api({
      'ok': true,
      'invite': {'code': 'C1', 'role': 'member', 'createdAt': 'now'},
    });
    final inv = await api.createInvite('t', 'member');
    expect(seen.url.path, '/api/mobile/invites');
    expect(_body(), {'role': 'member'});
    expect(inv.code, 'C1');
    api = _api({'ok': true});
    await api.cancelInvite('t', 'C 1');
    expect(seen.method, 'DELETE');
    expect(seen.url.path, '/api/mobile/invites/C%201');
  });

  test('updateMember patches only the given fields, key url-encoded', () async {
    final api = _api({'ok': true});
    await api.updateMember('t', 'telegram:90001', role: 'admin');
    expect(seen.method, 'PATCH');
    expect(seen.url.path, '/api/mobile/members/telegram%3A90001');
    expect(_body(), {'role': 'admin'});
    await api.updateMember('t', 'telegram:90001', label: 'Viv');
    expect(_body(), {'label': 'Viv'});
  });

  test(
    'updateMember sends personId and email, including empty to clear',
    () async {
      final api = _api({'ok': true});
      await api.updateMember(
        't',
        'telegram:1',
        personId: 'person:beth',
        email: 'j@x.example',
      );
      expect(_body(), {'personId': 'person:beth', 'email': 'j@x.example'});
      await api.updateMember('t', 'telegram:1', personId: '', email: '');
      expect(_body(), {'personId': '', 'email': ''});
    },
  );

  test('PeopleDirectory parses peopleNodes and portal personId', () {
    final dir = PeopleDirectory.fromJson({
      'members': [],
      'invites': [],
      'portalUsers': [
        {
          'email': 'a@x.example',
          'role': 'admin',
          'status': 'active',
          'personId': 'person:a',
        },
      ],
      'peopleNodes': [
        {'id': 'person:a', 'label': 'Al', 'type': 'Person'},
      ],
    });
    expect(dir.portalUsers.first.personId, 'person:a');
    expect(dir.peopleNodes.single.label, 'Al');
    expect(dir.peopleNodes.single.id, 'person:a');
  });

  test('setMemberActive maps to active / revoked', () async {
    final api = _api({'ok': true});
    await api.setMemberActive('t', 'telegram:90001', false);
    expect(seen.url.path, '/api/mobile/members/status');
    expect(_body(), {'routingKey': 'telegram:90001', 'status': 'revoked'});
    await api.setMemberActive('t', 'telegram:90001', true);
    expect((_body() as Map)['status'], 'active');
  });

  test('removeMember url-encodes the routing key', () async {
    final api = _api({'ok': true});
    await api.removeMember('t', 'telegram:90001');
    expect(seen.method, 'DELETE');
    expect(seen.url.path, '/api/mobile/members/telegram%3A90001');
  });

  test('mcp tokens: list, mint, revoke', () async {
    var api = _api({
      'familyId': 'f',
      'endpointUrl': 'https://f.test/mcp',
      'tokens': [
        {
          'tokenHash': 'h1',
          'tokenPrefix': 'kinbrain_mcp_ab',
          'label': 'Claude',
          'scope': 'read',
          'createdAt': 'now',
          'revoked': false,
          'familyId': 'f',
        },
      ],
    });
    final list = await api.listMcpTokens('t');
    expect(seen.url.path, '/api/mobile/mcp/tokens');
    expect(list.endpointUrl, 'https://f.test/mcp');
    expect(list.tokens.single.tokenHash, 'h1');
    expect(list.tokens.single.revoked, false);

    api = _api({
      'ok': true,
      'token': 'kinbrain_mcp_secret',
      'record': {
        'tokenHash': 'h2',
        'tokenPrefix': 'kinbrain_mcp_cd',
        'label': 'Cursor',
        'scope': 'read-write',
        'createdAt': 'now',
        'revoked': false,
      },
      'endpointUrl': 'https://f.test/mcp',
    });
    final minted = await api.mintMcpToken('t', 'Cursor', 'read-write');
    expect(seen.method, 'POST');
    expect(_body(), {'label': 'Cursor', 'scope': 'read-write'});
    expect(minted.token, 'kinbrain_mcp_secret');
    expect(minted.record.scope, 'read-write');

    api = _api({'ok': true, 'revoked': true});
    await api.revokeMcpToken('t', 'h2');
    expect(seen.method, 'DELETE');
    expect(_body(), {'tokenHash': 'h2'});
  });

  test('briefing prefs default to true when missing', () async {
    final api = _api({
      'timezone': 'Europe/Paris',
      'briefingHour': 6,
      'briefingMinute': 15,
      'aiConfig': {'provider': 'google', 'model': 'm', 'hasCustomKey': false},
    });
    final b = await api.getBriefingSettings('t');
    expect(seen.url.path, '/api/mobile/me');
    expect(b.timezone, 'Europe/Paris');
    expect(b.hour, 6);
    expect(b.minute, 15);
    expect([
      b.enabled,
      b.includeCalendar,
      b.includeTodos,
      b.includeDeadlines,
      b.includeWarranties,
      b.includeOverdueTasks,
    ], everyElement(true));
  });

  test('briefing prefs honour explicit false and toJson shape', () async {
    final api = _api({
      'timezone': 'Europe/London',
      'briefingHour': 7,
      'briefingMinute': 0,
      'briefingPrefs': {'enabled': false, 'includeTodos': false},
    });
    final b = await api.getBriefingSettings('t');
    expect(b.enabled, false);
    expect(b.includeTodos, false);
    expect(b.includeCalendar, true);
    await _api({'ok': true}).saveBriefingSettings('t', b);
    expect(seen.method, 'POST');
    expect(seen.url.path, '/api/mobile/settings/briefing');
    expect(_body(), {
      'timezone': 'Europe/London',
      'briefingHour': 7,
      'briefingMinute': 0,
      'briefingPrefs': {
        'enabled': false,
        'includeCalendar': true,
        'includeTodos': false,
        'includeDeadlines': true,
        'includeWarranties': true,
        'includeOverdueTasks': true,
      },
    });
  });

  test('getAiConfig reads /me.aiConfig', () async {
    final api = _api({
      'aiConfig': {
        'provider': 'openai',
        'model': 'gpt',
        'hasCustomKey': true,
        'keyHint': '...abcd',
        'baseUrl': 'https://x.test',
      },
    });
    final ai = await api.getAiConfig('t');
    expect(ai.provider, 'openai');
    expect(ai.hasCustomKey, true);
    expect(ai.keyHint, '...abcd');
    expect(ai.baseUrl, 'https://x.test');
  });

  test('household profile: read from graph, save to /profile', () async {
    var api = _api({
      'profiles': [
        {'key': 'other', 'content': 'nope'},
        {'key': 'household', 'content': 'We have a dog.'},
      ],
    });
    expect(await api.getHouseholdProfile('t'), 'We have a dog.');
    expect(seen.url.path, '/api/mobile/graph');
    api = _api({'nodes': []});
    expect(await api.getHouseholdProfile('t'), '');
    api = _api({'ok': true});
    await api.saveHouseholdProfile('t', 'Hello');
    expect(seen.url.path, '/api/mobile/profile');
    expect(_body(), {'key': 'household', 'content': 'Hello'});
  });

  test('ai key: save and remove return the config', () async {
    var api = _api({
      'ok': true,
      'config': {
        'provider': 'anthropic',
        'model': 'claude',
        'hasCustomKey': true,
        'keyHint': '...1234',
      },
    });
    final saved = await api.saveAiKey(
      't',
      provider: 'anthropic',
      model: 'claude',
      apiKey: 'sk-1234',
    );
    expect(seen.method, 'POST');
    expect(seen.url.path, '/api/mobile/ai-config');
    expect(_body(), {
      'provider': 'anthropic',
      'model': 'claude',
      'apiKey': 'sk-1234',
    });
    expect(saved.keyHint, '...1234');
    api = _api({
      'ok': true,
      'config': {'provider': 'google', 'model': 'g', 'hasCustomKey': false},
    });
    final removed = await api.removeAiKey('t');
    expect(seen.method, 'DELETE');
    expect(removed.hasCustomKey, false);
  });

  test('email settings and allowlist', () async {
    var api = _api({
      'routes': [
        {'address': 'fam@in.test'},
      ],
      'allowlist': [
        {'pattern': '*@school.org', 'label': 'School'},
        {'pattern': 'a@b.example'},
      ],
      'recentEmails': [],
    });
    final e = await api.getEmailSettings('t');
    expect(seen.url.path, '/api/mobile/email');
    expect(e.inboxAddresses, ['fam@in.test']);
    expect(e.allowlist[0].label, 'School');
    expect(e.allowlist[1].label, isNull);
    api = _api({'ok': true});
    await api.addAllowedSender('t', '*@school.org', 'School');
    expect(seen.url.path, '/api/mobile/email/allowlist');
    expect(_body(), {'pattern': '*@school.org', 'label': 'School'});
    await api.removeAllowedSender('t', '*@school.org');
    expect(seen.method, 'DELETE');
    expect(seen.url.path, '/api/mobile/email/allowlist/*%40school.org');
  });

  test('calendar feeds: list, create, revoke', () async {
    var api = _api({
      'feeds': [
        {
          'token': 'tk1',
          'label': 'Fam',
          'subscribeUrl': 'https://f.test/calendar/tk1.ics',
        },
      ],
    });
    final feeds = await api.listCalendarFeeds('t');
    expect(feeds.single.subscribeUrl, 'https://f.test/calendar/tk1.ics');
    api = _api({
      'ok': true,
      'feed': {'token': 'tk2', 'label': 'Kids'},
      'subscribeUrl': 'https://f.test/calendar/tk2.ics',
    }, status: 201);
    final feed = await api.createCalendarFeed('t', 'Kids');
    expect(_body(), {'label': 'Kids'});
    expect(feed.token, 'tk2');
    expect(feed.subscribeUrl, 'https://f.test/calendar/tk2.ics');
    api = _api({'ok': true, 'revoked': true});
    await api.revokeCalendarFeed('t', 'tk2');
    expect(seen.method, 'DELETE');
    expect(_body(), {'token': 'tk2'});
  });

  test('mergeRecords sends duplicateId and canonicalId', () async {
    final api = _api({'ok': true});
    await api.mergeRecords('t', 'dup', 'keep');
    expect(seen.url.path, '/api/mobile/merge');
    expect(_body(), {'duplicateId': 'dup', 'canonicalId': 'keep'});
  });

  test('hygiene counts list lengths', () async {
    var api = _api({
      'report': {
        'duplicateMerges': [1, 2],
        'duplicateCalendarEvents': [],
        'duplicateTodos': [1],
        'expiredEvents': [1, 2, 3],
        'overdueTasks': [],
        'expiringWarranties': [1],
      },
    });
    final s = await api.getHygiene('t');
    expect(seen.url.path, '/api/mobile/hygiene');
    expect(s.duplicateMerges, 2);
    expect(s.duplicateTodos, 1);
    expect(s.expiredEvents, 3);
    expect(s.expiringWarranties, 1);
    expect(s.total, 7);
    api = _api({
      'ok': true,
      'stagedCount': 4,
      'report': {
        'duplicateMerges': [1],
      },
    });
    final run = await api.runHygiene('t');
    expect(seen.method, 'POST');
    expect(seen.url.path, '/api/mobile/hygiene/run');
    expect(run.stagedCount, 4);
    expect(run.summary.duplicateMerges, 1);
    expect(run.summary.overdueTasks, 0);
  });

  test('vault status and security actions', () async {
    var api = _api({
      'familyId': 'f',
      'activeVersion': 2,
      'encryptedDocs': 5,
      'legacyUnencryptedDocs': 1,
      'shreddedDocs': 0,
      'shredCount': 3,
      'keys': [],
    });
    final v = await api.getVault('t');
    expect(seen.url.path, '/api/mobile/security/vault');
    expect(v.activeVersion, 2);
    expect(v.legacyUnencryptedDocs, 1);
    expect(v.shredCount, 3);
    api = _api({'ok': true});
    await api.rotateKey('t');
    expect(seen.url.path, '/api/mobile/security/rotate-key');
    expect(_body(), {'reencryptExisting': true});
    await api.moveFilesToR2('t');
    expect(seen.url.path, '/api/mobile/security/migrate-r2');
    expect(_body(), <String, dynamic>{});
  });

  test('shred sends the exact confirmation', () async {
    final api = _api({'ok': true});
    await api.shredFiles('t', 'fam-a');
    expect(seen.url.path, '/api/mobile/security/shred-files');
    expect(_body(), {'confirm': 'SHRED fam-a'});
  });

  test('wipe sends the exact confirmation', () async {
    final api = _api({'ok': true});
    await api.wipeHousehold('t', 'fam-a');
    expect(seen.url.path, '/api/mobile/security/wipe-household');
    expect(_body(), {'confirm': 'WIPE fam-a'});
  });

  test('server errors surface as ApiException', () async {
    final api = _api({'error': 'Admin only.'}, status: 403);
    expect(
      api.getVault('t'),
      throwsA(
        isA<ApiException>()
            .having((e) => e.statusCode, 'status', 403)
            .having((e) => e.message, 'message', 'Admin only.'),
      ),
    );
  });

  test('FakeHouseholdAdminApi records calls and honours failWith', () async {
    final fake = FakeHouseholdAdminApi();
    await fake.wipeHousehold('t', 'fam-a');
    await fake.setMemberActive('t', 'k', false);
    expect(fake.calls, ['wipe:WIPE fam-a', 'active:k:false']);
    fake.failWith = const ApiException(500, 'boom');
    expect(fake.getPeople('t'), throwsA(isA<ApiException>()));
  });

  group('AppController.isAdmin', () {
    test('true for the fake admin session and exposes adminApi', () async {
      final c = AppController(
        api: FakeKinbrainApi(),
        adminApi: FakeHouseholdAdminApi(),
        storage: MemorySessionStorage(),
      );
      await c.init();
      await c.verifyLoginCode('a@example.com', '123456');
      expect(c.isAdmin, true);
      expect(c.adminApi, isA<FakeHouseholdAdminApi>());
    });

    test('isAdmin prefers overview role over session role', () async {
      final storage = MemorySessionStorage();
      await storage.write(
        jsonEncode(
          const KinbrainSession(
            token: 'tok',
            email: 'a@example.com',
            familyId: 'hartley',
            role: 'member',
          ).toJson(),
        ),
      );
      final c = AppController(api: FakeKinbrainApi(), storage: storage);
      await c.init(); // fake overview says admin; stored session says member
      expect(c.session?.role, 'member');
      expect(c.overview?.role, 'admin');
      expect(c.isAdmin, true);
    });

    test('is false without a session or overview', () {
      final c = AppController(
        api: FakeKinbrainApi(),
        storage: MemorySessionStorage(),
      );
      expect(c.isAdmin, false);
    });
  });

  test('ai key: headers go in the body, an empty key is left out', () async {
    final api = _api({
      'ok': true,
      'config': {
        'provider': 'openai',
        'model': 'm',
        'hasCustomKey': true,
        'baseUrl': 'https://x/v1',
        'headerNames': ['X-Databricks-Org-Id'],
      },
    });
    final saved = await api.saveAiKey(
      't',
      provider: 'openai',
      baseUrl: 'https://x/v1',
      headers: {'X-Databricks-Org-Id': '1234'},
    );
    expect(_body(), {
      'provider': 'openai',
      'baseUrl': 'https://x/v1',
      'headers': {'X-Databricks-Org-Id': '1234'},
    });
    expect(saved.headerNames, ['X-Databricks-Org-Id']);
    await api.saveAiKey('t', provider: 'openai', apiKey: '', headers: {});
    expect(_body(), {'provider': 'openai', 'headers': {}});
  });

  test('AiConfig reads header names, defaulting to none', () {
    expect(
      AiConfig.fromJson({
        'headerNames': ['X-A'],
      }).headerNames,
      ['X-A'],
    );
    expect(AiConfig.fromJson({}).headerNames, isEmpty);
  });

  test('backup calls use the server routes and shapes', () async {
    var api = _api({'jobId': 'bk_abc'});
    expect(await api.startExport('t', '123456', 'a long passphrase'), 'bk_abc');
    expect(seen.url.path, '/api/mobile/backup/export');
    expect(_body(), {'code': '123456', 'passphrase': 'a long passphrase'});

    api = _api({'etag': 'e1'});
    final etag = await api.uploadRestorePart(
      't',
      'bk_abc',
      2,
      Uint8List.fromList([1, 2, 3]),
    );
    expect(etag, 'e1');
    expect(seen.method, 'PUT');
    expect(seen.url.path, '/api/mobile/backup/uploads/bk_abc/parts/2');
    expect(seen.bodyBytes, [1, 2, 3]);
    expect(seen.headers['Authorization'], 'Bearer t');

    api = _api({
      'id': 'bk_abc',
      'kind': 'export',
      'status': 'ready',
      'counts': {'rows': 3},
      'error': null,
      'snapshotAt': 2113455200000,
      'expiresAt': 2114055200000,
    });
    final job = await api.getBackupJob('t', 'bk_abc');
    expect(job.status, 'ready');
    expect(job.counts['rows'], 3);
    expect(job.expiresAt, isNotNull);
  });
}
