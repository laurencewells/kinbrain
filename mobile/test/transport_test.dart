import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:kinbrain_mobile/net/api_client.dart';
import 'package:kinbrain_mobile/net/transport.dart';

void main() {
  test('sends bearer and json body; parses response', () async {
    late http.Request seen;
    final t = ApiTransport(
      baseUrl: 'https://f.test/',
      client: MockClient((r) async {
        seen = r;
        return http.Response('{"ok":true}', 200);
      }),
    );
    final json = await t.send(
      'POST',
      '/api/mobile/x',
      token: 'tok',
      body: {'a': 1},
    );
    expect(seen.url.toString(), 'https://f.test/api/mobile/x');
    expect(seen.headers['Authorization'], 'Bearer tok');
    expect(jsonDecode(seen.body), {'a': 1});
    expect(json, {'ok': true});
  });
  test('server error message becomes ApiException fromServer', () async {
    final t = ApiTransport(
      baseUrl: 'https://f.test',
      client: MockClient(
        (_) async => http.Response(
          '{"error":"Only a household admin can do that."}',
          403,
        ),
      ),
    );
    expect(
      () => t.send('GET', '/api/mobile/mcp/tokens', token: 't'),
      throwsA(
        isA<ApiException>()
            .having((e) => e.statusCode, 'status', 403)
            .having(
              (e) => e.message,
              'msg',
              'Only a household admin can do that.',
            )
            .having((e) => e.fromServer, 'fromServer', true),
      ),
    );
  });
  test('network failure is status 0', () async {
    final t = ApiTransport(
      baseUrl: 'https://f.test',
      client: MockClient((_) async => throw http.ClientException('down')),
    );
    expect(
      () => t.send('GET', '/x'),
      throwsA(isA<ApiException>().having((e) => e.statusCode, 's', 0)),
    );
  });
  test('multipart carries file and text', () async {
    late http.BaseRequest seen;
    late String body;
    final t = ApiTransport(
      baseUrl: 'https://f.test',
      client: MockClient.streaming((r, s) async {
        seen = r;
        body = utf8.decode(await s.toBytes());
        return http.StreamedResponse(Stream.value(utf8.encode('{}')), 200);
      }),
    );
    await t.sendMultipart(
      '/api/mobile/chat/message',
      token: 't',
      fields: {'text': 'hi'},
      fileField: 'file',
      filename: 'a.pdf',
      mimeType: 'application/pdf',
      bytes: [1, 2],
    );
    expect(seen.headers['Content-Type'], startsWith('multipart/form-data'));
    expect(seen.headers['Authorization'], 'Bearer t');
    expect(body, contains('name="text"'));
    expect(body, contains('hi'));
    expect(body, contains('filename="a.pdf"'));
    expect(body, contains('content-type: application/pdf'));
  });
  test('updateApprovalMode posts to /settings/mode', () async {
    late http.Request seen;
    final api = HttpKinbrainApi(
      transport: ApiTransport(
        baseUrl: 'https://f.test',
        client: MockClient((r) async {
          seen = r;
          return http.Response('{"ok":true}', 200);
        }),
      ),
    );
    await api.updateApprovalMode('t', 'strict');
    expect(seen.url.path, '/api/mobile/settings/mode');
    expect(jsonDecode(seen.body), {'mode': 'strict'});
  });
  test('base url: web uses page origin unless defined', () {
    expect(
      resolveApiBaseUrl(
        isWeb: true,
        webOrigin: 'https://kinbrain.example.com',
        defined: 'x',
        hasDefine: false,
      ),
      'https://kinbrain.example.com',
    );
    expect(
      resolveApiBaseUrl(
        isWeb: true,
        webOrigin: 'https://o',
        defined: 'https://d',
        hasDefine: true,
      ),
      'https://d',
    );
    expect(
      resolveApiBaseUrl(
        isWeb: false,
        webOrigin: 'https://o',
        defined: 'https://d',
        hasDefine: false,
      ),
      'https://d',
    );
  });

  test('briefing preview reads the preview field', () async {
    final api = HttpKinbrainApi(
      transport: ApiTransport(
        baseUrl: 'https://f.test/',
        client: MockClient(
          (r) async =>
              http.Response('{"ok":true,"preview":"Today: swimming"}', 200),
        ),
      ),
    );
    expect(await api.getBriefingPreview('tok'), 'Today: swimming');
  });
}
