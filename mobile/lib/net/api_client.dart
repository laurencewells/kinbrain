import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/foundation.dart' show kIsWeb;

import 'mistake_models.dart';
import 'models.dart';
import 'tidy_models.dart';
import 'transport.dart';

/// Base URL override via `--dart-define=KINBRAIN_API_BASE_URL=https://...`
const String kKinbrainApiBaseUrl = String.fromEnvironment(
  'KINBRAIN_API_BASE_URL',
  defaultValue: 'https://kinbrain.example.com',
);

/// Public app name override via `--dart-define=APP_NAME=...`
const String kAppName = String.fromEnvironment(
  'APP_NAME',
  defaultValue: 'Kinbrain',
);

/// True when `KINBRAIN_API_BASE_URL` was passed with `--dart-define`.
const bool kHasApiBaseUrlDefine = bool.hasEnvironment('KINBRAIN_API_BASE_URL');

class ApiException implements Exception {
  const ApiException(this.statusCode, this.message, {this.fromServer = true});

  final int statusCode;
  final String message;
  final bool fromServer;

  @override
  String toString() => message;
}

String friendlyApiMessage(Object error) {
  if (error is! ApiException) {
    return 'Something went wrong. Try again in a moment.';
  }
  const generic = 'Something went wrong. Try again in a moment.';
  const serversBusy =
      "$kAppName's servers are having a moment. Try again in a minute.";
  final status = error.statusCode;
  if (status == 0) {
    return "Can't reach $kAppName. Check your connection and try again.";
  }
  if (!error.fromServer) {
    if (status == 502 || status == 503 || status == 504) {
      return '$kAppName is temporarily unavailable. Try again in a few minutes.';
    }
    return status >= 500 ? serversBusy : generic;
  }
  final msg = error.message.trim();
  if (status == 401 && msg.toLowerCase().contains('session')) {
    return 'You were signed out. Sign in again to continue.';
  }
  if (msg.isEmpty || msg == 'Internal server error' || msg == 'Not found') {
    return status >= 500 ? serversBusy : generic;
  }
  return msg;
}

/// Abstract Kinbrain backend API port so every screen stays testable offline with fakes.
abstract class KinbrainApi {
  Future<void> requestCode(String email);
  Future<KinbrainSession> verifyCode(
    String email,
    String code, {
    String? deviceName,
  });
  Future<void> logout(String token, {String? pushEndpoint});

  Future<HouseholdOverview> getOverview(String token);
  Future<void> updateApprovalMode(String token, String mode);
  Future<void> setPrimaryChannel(String token, String? channel);
  Future<String> getBriefingPreview(String token);

  // Chat
  /// Your own chat, newest [limit] messages; pass [before] (a message's
  /// createdAt) to fetch the page before it.
  Future<ChatHistoryResponse> getChatHistory(
    String token, {
    int limit = 50,
    String? before,
  });

  /// Starts a fresh conversation and hides earlier messages from your chat.
  Future<void> clearChat(String token);
  Future<SendChatResponse> sendChatMessage(
    String token, {
    String? text,
    ChatAttachmentUpload? attachment,
  });
  Future<String> confirmStagedAction(String token, String actionId);
  Future<void> ignoreStagedAction(String token, String actionId);
  Future<String> undoMutation(String token, String mutationId);

  // Calendar
  Future<List<CalendarEntry>> listCalendar(
    String token, {
    required String fromIso,
    required String toIso,
  });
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
  });

  /// Edits an event. With [instanceDate] only that occurrence of a repeating
  /// event changes; otherwise the whole event (every occurrence) changes.
  /// Pass an empty [rrule] to stop an event repeating.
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
  });

  /// Deletes an event, or with [instanceDate] skips just that occurrence.
  Future<void> deleteCalendarEntry(
    String token,
    String eventId, {
    String? instanceDate,
  });

  /// A private subscribe link (https) for this household's calendar.
  Future<String> getCalendarSubscribeUrl(String token);

  // Mistake reports (👎)
  /// Reports something Kinbrain got wrong. [source] is app_chat, app_event or
  /// app_todo; [reason] one of [mistakeReasons]' keys.
  Future<void> reportMistake(
    String token, {
    required String source,
    String? targetKind,
    String? targetId,
    String? reason,
    String? comment,
  });

  /// Admins only.
  Future<List<MistakeReport>> listMistakes(String token, {String? status});
  Future<void> markMistakeReviewed(String token, String id);
  Future<void> deleteMistake(String token, String id);

  // Tidy up queue
  /// How many tidy cards are waiting.
  Future<int> tidySummary(String token);
  Future<List<TidyCard>> tidyCards(String token, {int limit = 10});

  /// [answer] is yes, no or later. Returns the plain-language line saying what
  /// changed, if any. Throws [TidyConflict] when someone else got there first.
  Future<String?> answerTidyCard(
    String token,
    String id,
    String answer, {
    String? value,
  });

  // TODOs
  Future<List<TodoItem>> listTodos(String token, {String status = 'open'});
  Future<TodoItem> createTodo(
    String token, {
    required String title,
    String? notes,
    String? assigneePersonId,
    String priority = 'normal',
    String? dueDate,
  });
  Future<void> completeTodo(String token, String todoId);
  Future<void> reopenTodo(String token, String todoId);
  Future<void> skipTodo(String token, String todoId);
  Future<void> deleteTodo(String token, String todoId);

  /// Edits a to-do. Pass an empty [dueDate] to clear the due date, and an
  /// empty [assigneePersonId] to make it shared with the whole household.
  Future<void> updateTodo(
    String token,
    String todoId, {
    String? title,
    String? notes,
    String? dueDate,
    String? priority,
    String? assigneePersonId,
  });

  /// Members with a Kinbrain account, who can be given to-dos and events.
  Future<AssignableMembers> listAssignableMembers(String token);

  // Family Brain
  Future<BrainSnapshot> getBrainSnapshot(String token);
  Future<void> updateNode(
    String token,
    String nodeId, {
    required String label,
    Map<String, dynamic>? props,
  });
  Future<void> deleteNode(String token, String nodeId);

  /// The original bytes of a stored document. The route needs the session
  /// token, so a plain link can't open it.
  Future<Uint8List> getDocumentFile(String token, String nodeId);

  /// Adds a record (a person, place, pet, ...) to the household's memory.
  Future<BrainNode> createNode(
    String token, {
    required String type,
    required String label,
    String? notes,
  });

  // Shopping
  Future<ShoppingSnapshot> getShopping(String token);
  Future<ShoppingItem> addShoppingItem(
    String token, {
    required String name,
    String? quantity,
    String? category,
    String? notes,
  });
  Future<ShoppingItem> updateShoppingItem(
    String token,
    String id, {
    String? name,
    String? quantity,
    String? category,
    String? notes,
    String? status,
  });
  Future<void> deleteShoppingItem(String token, String id);
  Future<int> clearBoughtShopping(String token);

  // Reminders
  Future<List<ReminderItem>> listReminders(
    String token, {
    String status = 'upcoming',
  });
  Future<ReminderItem> createReminder(
    String token, {
    required String title,
    String? localDate,
    String? localTime,
    int? inMinutes,
    String? rrule,
    String? recipientPersonId,
    String? notes,
  });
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
  });
  Future<ReminderItem> completeReminder(String token, String id);
  Future<ReminderItem> snoozeReminder(
    String token,
    String id, {
    int? minutes,
    bool untilTomorrow = false,
  });
  Future<void> deleteReminder(String token, String id);

  // Browser Web Push (VAPID)
  Future<PushConfig> getPushConfig(String token);
  Future<int> subscribePush(
    String token, {
    required String endpoint,
    required String p256dh,
    required String auth,
  });
  Future<int> unsubscribePush(String token, String endpoint);
  Future<PushTestResult> sendTestPush(String token);

  // Household Appearance (Theme & Custom App Icon)
  Future<String> setTheme(String token, String theme);
  Future<Uint8List?> getCustomIcon(String token);
  Future<String> uploadCustomIcon(String token, Uint8List bytes);
  Future<void> resetCustomIcon(String token);
}

class _HttpJsonResponse {
  const _HttpJsonResponse(this.json);
  final Map<String, dynamic>? json;
}

class HttpKinbrainApi implements KinbrainApi {
  HttpKinbrainApi({ApiTransport? transport})
    : _transport =
          transport ??
          ApiTransport(
            baseUrl: resolveApiBaseUrl(
              isWeb: kIsWeb,
              webOrigin: kIsWeb ? Uri.base.origin : '',
            ),
          );

  final ApiTransport _transport;

  /// A chat reply can take the server's full agent budget (60s plus a short
  /// summing-up pass), so chat requests wait longer than other calls.
  static const chatTimeout = Duration(seconds: 70);

  Future<_HttpJsonResponse> _send(
    String method,
    String path, {
    String? token,
    Map<String, String>? query,
    Map<String, dynamic>? body,
    Duration timeout = const Duration(seconds: 45),
  }) async {
    final json = await _transport.send(
      method,
      path,
      token: token,
      query: query,
      body: body,
      timeout: timeout,
    );
    return _HttpJsonResponse(json);
  }

  @override
  Future<void> requestCode(String email) async {
    await _send(
      'POST',
      '/api/mobile/auth/request-code',
      body: {'email': email.trim()},
    );
  }

  @override
  Future<KinbrainSession> verifyCode(
    String email,
    String code, {
    String? deviceName,
  }) async {
    final res = await _send(
      'POST',
      '/api/mobile/auth/verify-code',
      body: {
        'email': email.trim(),
        'code': code.trim(),
        if (deviceName != null && deviceName.isNotEmpty)
          'deviceName': deviceName,
      },
    );
    final data = res.json ?? const {};
    final user = data['user'] as Map<String, dynamic>? ?? const {};
    return KinbrainSession(
      token: data['token'] as String? ?? '',
      email: user['email'] as String? ?? email.trim(),
      familyId: user['familyId'] as String? ?? '',
      role: user['role'] as String? ?? 'member',
    );
  }

  @override
  Future<void> logout(String token, {String? pushEndpoint}) async {
    await _send(
      'POST',
      '/api/mobile/auth/logout',
      token: token,
      body: pushEndpoint != null && pushEndpoint.isNotEmpty
          ? {'endpoint': pushEndpoint}
          : null,
    );
  }

  @override
  Future<HouseholdOverview> getOverview(String token) async {
    final res = await _send('GET', '/api/mobile/me', token: token);
    return HouseholdOverview.fromJson(res.json ?? const {});
  }

  @override
  Future<void> updateApprovalMode(String token, String mode) async {
    await _send(
      'POST',
      '/api/mobile/settings/mode',
      token: token,
      body: {'mode': mode},
    );
  }

  @override
  Future<void> setPrimaryChannel(String token, String? channel) async {
    await _send(
      'POST',
      '/api/mobile/settings/primary-channel',
      token: token,
      body: {'channel': channel},
    );
  }

  @override
  Future<String> getBriefingPreview(String token) async {
    final res = await _send(
      'GET',
      '/api/mobile/briefing/preview',
      token: token,
    );
    return res.json?['preview'] as String? ??
        res.json?['briefing'] as String? ??
        res.json?['text'] as String? ??
        'No briefing items for today.';
  }

  @override
  Future<ChatHistoryResponse> getChatHistory(
    String token, {
    int limit = 50,
    String? before,
  }) async {
    final res = await _send(
      'GET',
      '/api/mobile/chat/history',
      token: token,
      query: {'limit': '$limit', 'before': ?before},
    );
    final data = res.json ?? const {};
    final msgs = (data['messages'] as List<dynamic>? ?? const [])
        .whereType<Map<String, dynamic>>()
        .map(ChatMessage.fromJson)
        .toList();
    final staged = (data['stagedActions'] as List<dynamic>? ?? const [])
        .whereType<Map<String, dynamic>>()
        .map(StagedActionItem.fromJson)
        .toList();
    return ChatHistoryResponse(
      messages: msgs,
      stagedActions: staged,
      hasMore: data['hasMore'] == true,
    );
  }

  @override
  Future<void> clearChat(String token) async {
    await _send('POST', '/api/mobile/chat/clear', token: token);
  }

  @override
  Future<SendChatResponse> sendChatMessage(
    String token, {
    String? text,
    ChatAttachmentUpload? attachment,
  }) async {
    _HttpJsonResponse res;
    if (attachment == null) {
      res = await _send(
        'POST',
        '/api/mobile/chat/message',
        token: token,
        body: {'text': text ?? ''},
        timeout: chatTimeout,
      );
    } else {
      res = await _sendMultipartChat(token, text: text, attachment: attachment);
    }
    final data = res.json ?? const {};
    return SendChatResponse(
      reply: data['reply'] as String? ?? '',
      userMessage: ChatMessage.fromJson(
        (data['userMessage'] as Map<String, dynamic>?) ?? const {},
      ),
      assistantMessage: ChatMessage.fromJson(
        (data['assistantMessage'] as Map<String, dynamic>?) ?? const {},
      ),
      stagedActions: (data['stagedActions'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(StagedActionItem.fromJson)
          .toList(),
      undoMutationId: data['undoMutationId'] as String?,
      committedSummary: data['committedSummary'] as String?,
    );
  }

  Future<_HttpJsonResponse> _sendMultipartChat(
    String token, {
    String? text,
    required ChatAttachmentUpload attachment,
  }) async {
    final json = await _transport.sendMultipart(
      '/api/mobile/chat/message',
      token: token,
      fields: {if (text != null && text.trim().isNotEmpty) 'text': text.trim()},
      fileField: 'file',
      filename: attachment.filename,
      mimeType: attachment.mimeType,
      bytes: attachment.bytes,
      timeout: chatTimeout,
    );
    return _HttpJsonResponse(json);
  }

  @override
  Future<String> confirmStagedAction(String token, String actionId) async {
    final res = await _send(
      'POST',
      '/api/mobile/chat/actions/$actionId/confirm',
      token: token,
    );
    return res.json?['summary'] as String? ?? 'Confirmed.';
  }

  @override
  Future<void> ignoreStagedAction(String token, String actionId) async {
    await _send(
      'POST',
      '/api/mobile/chat/actions/$actionId/ignore',
      token: token,
    );
  }

  @override
  Future<String> undoMutation(String token, String mutationId) async {
    final res = await _send(
      'POST',
      '/api/mobile/chat/undo/$mutationId',
      token: token,
    );
    return res.json?['summary'] as String? ?? 'Undone.';
  }

  @override
  Future<List<CalendarEntry>> listCalendar(
    String token, {
    required String fromIso,
    required String toIso,
  }) async {
    final res = await _send(
      'GET',
      '/api/mobile/calendar',
      token: token,
      query: {'from': fromIso, 'to': toIso},
    );
    final raw =
        (res.json?['occurrences'] as List<dynamic>?) ??
        (res.json?['events'] as List<dynamic>?) ??
        const [];
    return raw
        .whereType<Map<String, dynamic>>()
        .map(CalendarEntry.fromJson)
        .toList();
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
    final res = await _send(
      'POST',
      '/api/mobile/calendar',
      token: token,
      body: {
        'title': title,
        'kind': kind,
        'start_at': startAt,
        'end_at': ?endAt,
        'all_day': allDay,
        if (location != null && location.isNotEmpty) 'location': location,
        if (notes != null && notes.isNotEmpty) 'notes': notes,
        if (rrule != null && rrule.isNotEmpty) 'rrule': rrule,
        if ((attendees ?? const []).isNotEmpty ||
            (involves ?? const []).isNotEmpty)
          'links': [
            for (final id in attendees ?? const <String>[])
              {'node_id': id, 'relation': 'ATTENDS'},
            for (final id in involves ?? const <String>[])
              {'node_id': id, 'relation': 'ABOUT'},
          ],
      },
    );
    final raw = (res.json?['event'] as Map<String, dynamic>?) ?? const {};
    return CalendarEntry.fromJson(raw);
  }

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
    final res = await _send(
      'PATCH',
      '/api/mobile/calendar/${Uri.encodeComponent(eventId)}',
      token: token,
      body: {
        'title': ?title,
        'start_at': ?startAt,
        'end_at': ?endAt,
        'all_day': ?allDay,
        if (location != null) 'location': location.isEmpty ? null : location,
        if (notes != null) 'notes': notes.isEmpty ? null : notes,
        if (rrule != null && instanceDate == null)
          'rrule': rrule.isEmpty ? null : rrule,
        'recurrenceInstanceDate': ?instanceDate,
        'attendees': ?attendees,
        'involves': ?involves,
        'kind': ?kind,
      },
    );
    final raw = (res.json?['event'] as Map<String, dynamic>?) ?? const {};
    return CalendarEntry.fromJson(raw);
  }

  @override
  Future<void> deleteCalendarEntry(
    String token,
    String eventId, {
    String? instanceDate,
  }) async {
    await _send(
      'DELETE',
      '/api/mobile/calendar/${Uri.encodeComponent(eventId)}',
      token: token,
      query: {'instanceDate': ?instanceDate},
    );
  }

  @override
  Future<String> getCalendarSubscribeUrl(String token) async {
    final existing = await _send(
      'GET',
      '/api/mobile/calendar/feeds',
      token: token,
    );
    final feeds = existing.json?['feeds'] as List<dynamic>? ?? const [];
    for (final feed in feeds.whereType<Map<String, dynamic>>()) {
      final url = feed['subscribeUrl'] as String?;
      if (url != null && url.isNotEmpty && feed['personId'] == null) return url;
    }
    final res = await _send(
      'POST',
      '/api/mobile/calendar/feeds',
      token: token,
      body: {'label': 'Family calendar'},
    );
    return res.json?['subscribeUrl'] as String? ?? '';
  }

  @override
  Future<List<TodoItem>> listTodos(
    String token, {
    String status = 'open',
  }) async {
    final res = await _send(
      'GET',
      '/api/mobile/todos',
      token: token,
      query: {'status': status},
    );
    final raw = res.json?['todos'] as List<dynamic>? ?? const [];
    return raw
        .whereType<Map<String, dynamic>>()
        .map(TodoItem.fromJson)
        .toList();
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
    final res = await _send(
      'POST',
      '/api/mobile/todos',
      token: token,
      body: {
        'title': title,
        if (notes != null && notes.isNotEmpty) 'notes': notes,
        if (assigneePersonId != null && assigneePersonId.isNotEmpty)
          'assignee_person_id': assigneePersonId,
        'priority': priority,
        if (dueDate != null && dueDate.isNotEmpty) 'due_date': dueDate,
      },
    );
    return TodoItem.fromJson(
      (res.json?['todo'] as Map<String, dynamic>?) ?? const {},
    );
  }

  @override
  Future<void> completeTodo(String token, String todoId) async {
    await _send(
      'POST',
      '/api/mobile/todos/${Uri.encodeComponent(todoId)}/complete',
      token: token,
    );
  }

  @override
  Future<void> reopenTodo(String token, String todoId) async {
    await _send(
      'POST',
      '/api/mobile/todos/${Uri.encodeComponent(todoId)}/reopen',
      token: token,
    );
  }

  @override
  Future<void> skipTodo(String token, String todoId) async {
    await _send(
      'POST',
      '/api/mobile/todos/${Uri.encodeComponent(todoId)}/skip',
      token: token,
    );
  }

  @override
  Future<void> deleteTodo(String token, String todoId) async {
    await _send(
      'DELETE',
      '/api/mobile/todos/${Uri.encodeComponent(todoId)}',
      token: token,
    );
  }

  @override
  Future<BrainSnapshot> getBrainSnapshot(String token) async {
    final res = await _send('GET', '/api/mobile/graph', token: token);
    final data = res.json ?? const {};
    final nodes = (data['nodes'] as List<dynamic>? ?? const [])
        .whereType<Map<String, dynamic>>()
        .map(BrainNode.fromJson)
        .toList();
    final profiles = (data['profiles'] as List<dynamic>? ?? const [])
        .whereType<Map<String, dynamic>>()
        .map(LivingProfile.fromJson)
        .toList();
    final playbooks = (data['playbooks'] as List<dynamic>? ?? const [])
        .whereType<Map<String, dynamic>>()
        .map(PlaybookItem.fromJson)
        .toList();
    final edges = (data['edges'] as List<dynamic>? ?? const [])
        .whereType<Map<String, dynamic>>()
        .map(BrainEdge.fromJson)
        .where((e) => e.sourceId.isNotEmpty && e.targetId.isNotEmpty)
        .toList();
    return BrainSnapshot(
      nodes: nodes,
      profiles: profiles,
      playbooks: playbooks,
      edges: edges,
    );
  }

  @override
  Future<void> updateNode(
    String token,
    String nodeId, {
    required String label,
    Map<String, dynamic>? props,
  }) async {
    await _send(
      'PATCH',
      '/api/mobile/node/${Uri.encodeComponent(nodeId)}',
      token: token,
      body: {'label': label, 'props': ?props},
    );
  }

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
    await _send(
      'PATCH',
      '/api/mobile/todos/${Uri.encodeComponent(todoId)}',
      token: token,
      body: {
        'title': ?title,
        if (notes != null) 'notes': notes.isEmpty ? null : notes,
        if (dueDate != null) 'due_date': dueDate.isEmpty ? null : dueDate,
        'priority': ?priority,
        if (assigneePersonId != null)
          'assignee_person_id':
              assigneePersonId.isEmpty ? null : assigneePersonId,
      },
    );
  }

  @override
  Future<AssignableMembers> listAssignableMembers(String token) async {
    final res = await _send(
      'GET',
      '/api/mobile/members/assignable',
      token: token,
    );
    final data = res.json ?? const {};
    return AssignableMembers(
      members: (data['members'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(AssignableMember.fromJson)
          .where((m) => m.personId.isNotEmpty)
          .toList(),
      me: data['me'] as String?,
    );
  }

  @override
  Future<BrainNode> createNode(
    String token, {
    required String type,
    required String label,
    String? notes,
  }) async {
    final res = await _send(
      'POST',
      '/api/mobile/node',
      token: token,
      body: {
        'type': type,
        'label': label,
        if (notes != null && notes.isNotEmpty) 'notes': notes,
      },
    );
    final raw = (res.json?['node'] as Map<String, dynamic>?) ?? const {};
    return BrainNode.fromJson(raw);
  }

  @override
  Future<void> deleteNode(String token, String nodeId) async {
    await _send(
      'DELETE',
      '/api/mobile/node/${Uri.encodeComponent(nodeId)}',
      token: token,
    );
  }

  @override
  Future<Uint8List> getDocumentFile(String token, String nodeId) async {
    final bytes = await _transport.getBytes(
      '/api/mobile/node/${Uri.encodeComponent(nodeId)}/file',
      token: token,
      timeout: const Duration(minutes: 5),
    );
    if (bytes == null) {
      throw const ApiException(
        404,
        'This document is no longer available.',
        fromServer: true,
      );
    }
    return bytes;
  }

  @override
  Future<void> reportMistake(
    String token, {
    required String source,
    String? targetKind,
    String? targetId,
    String? reason,
    String? comment,
  }) async {
    final trimmed = comment?.trim();
    await _send(
      'POST',
      '/api/mobile/mistakes',
      token: token,
      body: {
        'source': source,
        'targetKind': ?targetKind,
        'targetId': ?targetId,
        'reason': ?reason,
        if (trimmed != null && trimmed.isNotEmpty) 'comment': trimmed,
      },
    );
  }

  @override
  Future<List<MistakeReport>> listMistakes(
    String token, {
    String? status,
  }) async {
    final res = await _send(
      'GET',
      '/api/mobile/mistakes',
      token: token,
      query: {'status': ?status},
    );
    return (res.json?['reports'] as List? ?? const [])
        .whereType<Map>()
        .map((e) => MistakeReport.fromJson(Map<String, dynamic>.from(e)))
        .toList();
  }

  @override
  Future<void> markMistakeReviewed(String token, String id) async {
    await _send(
      'POST',
      '/api/mobile/mistakes/${Uri.encodeComponent(id)}/reviewed',
      token: token,
    );
  }

  @override
  Future<void> deleteMistake(String token, String id) async {
    await _send(
      'DELETE',
      '/api/mobile/mistakes/${Uri.encodeComponent(id)}',
      token: token,
    );
  }

  @override
  Future<int> tidySummary(String token) async {
    final res = await _send('GET', '/api/mobile/tidy/summary', token: token);
    final n = res.json?['waiting'];
    return n is num ? n.toInt() : 0;
  }

  @override
  Future<List<TidyCard>> tidyCards(String token, {int limit = 10}) async {
    final res = await _send(
      'GET',
      '/api/mobile/tidy/cards',
      token: token,
      query: {'limit': '$limit'},
    );
    return (res.json?['cards'] as List? ?? const [])
        .whereType<Map>()
        .map((e) => TidyCard.fromJson(Map<String, dynamic>.from(e)))
        .toList();
  }

  @override
  Future<String?> answerTidyCard(
    String token,
    String id,
    String answer, {
    String? value,
  }) async {
    try {
      final res = await _send(
        'POST',
        '/api/mobile/tidy/cards/${Uri.encodeComponent(id)}/answer',
        token: token,
        body: {'answer': answer, 'value': ?value},
      );
      final applied = res.json?['applied'];
      return applied is String && applied.isNotEmpty ? applied : null;
    } on ApiException catch (e) {
      if (e.statusCode == 409) throw const TidyConflict();
      rethrow;
    }
  }

  @override
  Future<ShoppingSnapshot> getShopping(String token) async {
    final res = await _send('GET', '/api/mobile/shopping', token: token);
    return ShoppingSnapshot.fromJson(res.json ?? const {});
  }

  @override
  Future<ShoppingItem> addShoppingItem(
    String token, {
    required String name,
    String? quantity,
    String? category,
    String? notes,
  }) async {
    final res = await _send(
      'POST',
      '/api/mobile/shopping',
      token: token,
      body: {
        'name': name,
        if (quantity != null && quantity.isNotEmpty) 'quantity': quantity,
        'category': ?category,
        if (notes != null && notes.isNotEmpty) 'notes': notes,
      },
    );
    return ShoppingItem.fromJson(
      (res.json?['item'] as Map<String, dynamic>?) ?? const {},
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
    final res = await _send(
      'PATCH',
      '/api/mobile/shopping/${Uri.encodeComponent(id)}',
      token: token,
      body: {
        'name': ?name,
        if (quantity != null) 'quantity': quantity.isEmpty ? null : quantity,
        'category': ?category,
        if (notes != null) 'notes': notes.isEmpty ? null : notes,
        'status': ?status,
      },
    );
    return ShoppingItem.fromJson(
      (res.json?['item'] as Map<String, dynamic>?) ?? const {},
    );
  }

  @override
  Future<void> deleteShoppingItem(String token, String id) async {
    await _send(
      'DELETE',
      '/api/mobile/shopping/${Uri.encodeComponent(id)}',
      token: token,
    );
  }

  @override
  Future<int> clearBoughtShopping(String token) async {
    final res = await _send(
      'POST',
      '/api/mobile/shopping/clear-bought',
      token: token,
    );
    return (res.json?['deletedCount'] as num?)?.toInt() ?? 0;
  }

  @override
  Future<List<ReminderItem>> listReminders(
    String token, {
    String status = 'upcoming',
  }) async {
    final res = await _send(
      'GET',
      '/api/mobile/reminders?status=${Uri.encodeQueryComponent(status)}',
      token: token,
    );
    final raw = (res.json?['reminders'] as List<dynamic>?) ?? const [];
    return raw
        .whereType<Map<String, dynamic>>()
        .map(ReminderItem.fromJson)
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
    final res = await _send(
      'POST',
      '/api/mobile/reminders',
      token: token,
      body: {
        'title': title,
        if (localDate != null && localDate.isNotEmpty) 'local_date': localDate,
        if (localTime != null && localTime.isNotEmpty) 'local_time': localTime,
        'in_minutes': ?inMinutes,
        if (rrule != null && rrule.isNotEmpty) 'rrule': rrule,
        'recipient_person_id': recipientPersonId,
        if (notes != null && notes.isNotEmpty) 'notes': notes,
      },
    );
    return ReminderItem.fromJson(
      (res.json?['reminder'] as Map<String, dynamic>?) ?? const {},
    );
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
    final res = await _send(
      'PATCH',
      '/api/mobile/reminders/${Uri.encodeComponent(id)}',
      token: token,
      body: {
        'title': ?title,
        if (localDate != null && localDate.isNotEmpty) 'local_date': localDate,
        if (localTime != null && localTime.isNotEmpty) 'local_time': localTime,
        if (clearRrule) 'rrule': null else 'rrule': ?rrule,
        if (clearRecipient)
          'recipient_person_id': null
        else
          'recipient_person_id': ?recipientPersonId,
        if (clearNotes) 'notes': null else 'notes': ?notes,
      },
    );
    return ReminderItem.fromJson(
      (res.json?['reminder'] as Map<String, dynamic>?) ?? const {},
    );
  }

  @override
  Future<ReminderItem> completeReminder(String token, String id) async {
    final res = await _send(
      'POST',
      '/api/mobile/reminders/${Uri.encodeComponent(id)}/done',
      token: token,
    );
    return ReminderItem.fromJson(
      (res.json?['reminder'] as Map<String, dynamic>?) ?? const {},
    );
  }

  @override
  Future<ReminderItem> snoozeReminder(
    String token,
    String id, {
    int? minutes,
    bool untilTomorrow = false,
  }) async {
    final res = await _send(
      'POST',
      '/api/mobile/reminders/${Uri.encodeComponent(id)}/snooze',
      token: token,
      body: {
        'minutes': ?minutes,
        if (untilTomorrow) 'until_tomorrow': true,
      },
    );
    return ReminderItem.fromJson(
      (res.json?['reminder'] as Map<String, dynamic>?) ?? const {},
    );
  }

  @override
  Future<void> deleteReminder(String token, String id) async {
    await _send(
      'DELETE',
      '/api/mobile/reminders/${Uri.encodeComponent(id)}',
      token: token,
    );
  }

  @override
  Future<PushConfig> getPushConfig(String token) async {
    final res = await _send('GET', '/api/mobile/push/config', token: token);
    return PushConfig.fromJson(res.json ?? const {});
  }

  @override
  Future<int> subscribePush(
    String token, {
    required String endpoint,
    required String p256dh,
    required String auth,
  }) async {
    final res = await _send(
      'POST',
      '/api/mobile/push/subscribe',
      token: token,
      body: {
        'endpoint': endpoint,
        'keys': {'p256dh': p256dh, 'auth': auth},
      },
    );
    return (res.json?['subscribedCount'] as num?)?.toInt() ?? 1;
  }

  @override
  Future<int> unsubscribePush(String token, String endpoint) async {
    final res = await _send(
      'POST',
      '/api/mobile/push/unsubscribe',
      token: token,
      body: {'endpoint': endpoint},
    );
    return (res.json?['subscribedCount'] as num?)?.toInt() ?? 0;
  }

  @override
  Future<PushTestResult> sendTestPush(String token) async {
    final res = await _send('POST', '/api/mobile/push/test', token: token);
    return PushTestResult.fromJson(res.json ?? const {});
  }

  @override
  Future<String> setTheme(String token, String theme) async {
    final res = await _send(
      'PATCH',
      '/api/mobile/settings/appearance',
      token: token,
      body: {'theme': theme},
    );
    return res.json?['theme'] as String? ?? theme;
  }

  @override
  Future<Uint8List?> getCustomIcon(String token) {
    return _transport.getBytes('/api/mobile/brand/icon', token: token);
  }

  @override
  Future<String> uploadCustomIcon(String token, Uint8List bytes) async {
    final res = await _send(
      'PUT',
      '/api/mobile/settings/icon',
      token: token,
      body: {'dataBase64': base64Encode(bytes)},
    );
    return res.json?['updatedAt'] as String? ?? DateTime.now().toUtc().toIso8601String();
  }

  @override
  Future<void> resetCustomIcon(String token) async {
    await _send('DELETE', '/api/mobile/settings/icon', token: token);
  }
}
