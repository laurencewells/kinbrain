import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:http/http.dart' as http;
import 'package:http_parser/http_parser.dart' show MediaType;

import 'api_client.dart';

/// On the web the app is served from the same origin as the API, so default to
/// the page origin unless `KINBRAIN_API_BASE_URL` was defined at build time.
String resolveApiBaseUrl({
  required bool isWeb,
  required String webOrigin,
  String defined = kKinbrainApiBaseUrl,
  bool hasDefine = kHasApiBaseUrlDefine,
}) => (hasDefine || !isWeb) ? defined : webOrigin;

/// JSON-over-HTTP transport shared by the Kinbrain API clients. Works on mobile
/// and web (package:http, no dart:io).
class ApiTransport {
  ApiTransport({
    String? baseUrl,
    http.Client? client,
  }) : _baseUri = Uri.parse(_trimSlash(baseUrl ?? kKinbrainApiBaseUrl)),
       _client = client ?? http.Client();

  final Uri _baseUri;
  final http.Client _client;

  static String _trimSlash(String s) =>
      s.endsWith('/') ? s.substring(0, s.length - 1) : s;

  Uri _uri(String path, [Map<String, String>? query]) {
    final fullPath = path.startsWith('/') ? path : '/$path';
    return _baseUri.replace(
      path: '${_baseUri.path}$fullPath',
      queryParameters: (query == null || query.isEmpty) ? null : query,
    );
  }

  Future<Map<String, String>> _headers(String? token) async {
    final headers = <String, String>{'Accept': 'application/json'};
    if (token != null && token.isNotEmpty) {
      headers['Authorization'] = 'Bearer $token';
    }
    return headers;
  }

  Future<Map<String, dynamic>?> send(
    String method,
    String path, {
    String? token,
    Map<String, String>? query,
    Map<String, dynamic>? body,
    Duration timeout = const Duration(seconds: 45),
  }) {
    return _execute(() async {
      final request = http.Request(method, _uri(path, query));
      request.headers.addAll(await _headers(token));
      if (body != null) {
        request.headers['Content-Type'] = 'application/json';
        request.bodyBytes = utf8.encode(jsonEncode(body));
      }
      return request;
    }, timeout);
  }

  /// Sends [bytes] as the raw request body (Content-Length is set from it).
  Future<Map<String, dynamic>?> sendBytes(
    String method,
    String path, {
    required String token,
    required Uint8List bytes,
    Duration timeout = const Duration(minutes: 5),
  }) {
    return _execute(() async {
      final request = http.Request(method, _uri(path));
      request.headers.addAll(await _headers(token));
      request.headers['Content-Type'] = 'application/octet-stream';
      request.bodyBytes = bytes;
      return request;
    }, timeout);
  }

  Future<Map<String, dynamic>?> sendMultipart(
    String path, {
    required String token,
    Map<String, String> fields = const {},
    required String fileField,
    required String filename,
    required String mimeType,
    required List<int> bytes,
    Duration timeout = const Duration(seconds: 70),
  }) {
    return _execute(() async {
      final request = http.MultipartRequest('POST', _uri(path));
      request.headers.addAll(await _headers(token));
      request.fields.addAll(fields);
      final slash = mimeType.indexOf('/');
      request.files.add(
        http.MultipartFile.fromBytes(
          fileField,
          bytes,
          filename: filename.replaceAll('"', '_'),
          contentType: slash > 0 ? MediaType.parse(mimeType) : null,
        ),
      );
      return request;
    }, timeout);
  }

  /// Builds, sends and parses one request. A single [timeout] covers the whole
  /// exchange (sending and reading the response); all failures map to
  /// [ApiException].
  Future<Map<String, dynamic>?> _execute(
    Future<http.BaseRequest> Function() build,
    Duration timeout,
  ) async {
    try {
      return await (() async {
        final request = await build();
        final streamed = await _client.send(request);
        return _parse(await http.Response.fromStream(streamed));
      })().timeout(timeout);
    } on ApiException {
      rethrow;
    } on http.ClientException {
      throw const ApiException(0, 'Network unreachable', fromServer: false);
    } catch (error) {
      throw ApiException(0, error.toString(), fromServer: false);
    }
  }

  /// Fetches raw bytes (e.g. a household custom icon). Returns null on 404.
  Future<Uint8List?> getBytes(
    String path, {
    String? token,
    Duration timeout = const Duration(seconds: 30),
  }) async {
    final uri = _uri(path);
    final headers = <String, String>{
      if (token != null && token.isNotEmpty) 'Authorization': 'Bearer $token',
    };
    try {
      final response = await _client.get(uri, headers: headers).timeout(timeout);
      if (response.statusCode == 404) return null;
      if (response.statusCode >= 200 && response.statusCode < 300) {
        return response.bodyBytes;
      }
      _parse(response);
      return null;
    } on ApiException {
      rethrow;
    } on http.ClientException {
      throw const ApiException(0, 'Network unreachable', fromServer: false);
    } catch (error) {
      throw ApiException(0, error.toString(), fromServer: false);
    }
  }

  Map<String, dynamic>? _parse(http.Response response) {
    Map<String, dynamic>? parsed;
    final rawText = utf8.decode(response.bodyBytes, allowMalformed: true);
    if (rawText.trim().isNotEmpty) {
      try {
        final decoded = jsonDecode(rawText);
        if (decoded is Map<String, dynamic>) parsed = decoded;
      } catch (_) {}
    }
    if (response.statusCode >= 200 && response.statusCode < 300) return parsed;
    final serverMessage = parsed?['error'] as String?;
    throw ApiException(
      response.statusCode,
      serverMessage ?? 'HTTP ${response.statusCode}',
      fromServer: serverMessage != null,
    );
  }
}
