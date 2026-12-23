import 'dart:async';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../../net/api_client.dart';
import '../../net/models.dart';
import '../../state/app_controller.dart';
import '../load_error_view.dart';
import '../../theme/kinbrain_theme.dart';
import '../feedback/report_mistake_sheet.dart';

class ChatScreen extends StatefulWidget {
  const ChatScreen({super.key, required this.controller});

  final AppController controller;

  @override
  State<ChatScreen> createState() => ChatScreenState();
}

class ChatScreenState extends State<ChatScreen> {
  final _inputController = TextEditingController();
  final _scrollController = ScrollController();

  List<ChatMessage> _messages = const [];
  List<StagedActionItem> _stagedActions = const [];
  ChatAttachmentUpload? _pendingAttachment;
  String? _undoMutationId;
  String? _undoSummary;
  Timer? _undoTimer;
  final Map<String, String> _reminderActionStatus = {};
  final Set<String> _reminderActionBusy = {};

  /// Messages whose inline Undo was used (or is in flight) in this session.
  final Set<String> _messageUndone = {};
  final Set<String> _messageUndoBusy = {};

  /// Your message while Kinbrain is replying (shown at once, before the reply).
  ChatMessage? _pendingMessage;

  /// What you last tried to send, kept when sending fails so Retry can resend.
  ({String text, ChatAttachmentUpload? attachment})? _failedSend;
  bool _showAllActions = false;

  bool _loading = true;
  bool _sending = false;
  bool _hasMore = false;
  bool _loadingEarlier = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _loadHistory();
  }

  @override
  void dispose() {
    _undoTimer?.cancel();
    _inputController.dispose();
    _scrollController.dispose();
    super.dispose();
  }

  Future<void> _loadHistory() async {
    final session = widget.controller.session;
    if (session == null) return;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final res = await widget.controller.api.getChatHistory(session.token);
      if (!mounted) return;
      setState(() {
        _messages = res.messages;
        _stagedActions = res.stagedActions;
        _hasMore = res.hasMore;
        _loading = false;
      });
      _scrollToBottom();
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = friendlyApiMessage(error);
      });
    }
  }

  /// Fetches the page of messages before the oldest one shown.
  Future<void> _loadEarlier() async {
    final session = widget.controller.session;
    if (session == null || _messages.isEmpty || _loadingEarlier) return;
    setState(() => _loadingEarlier = true);
    try {
      final res = await widget.controller.api.getChatHistory(
        session.token,
        before: _messages.first.createdAt,
      );
      if (!mounted) return;
      setState(() {
        _messages = [...res.messages, ..._messages];
        _hasMore = res.hasMore;
        _loadingEarlier = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _loadingEarlier = false);
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(friendlyApiMessage(error))));
    }
  }

  /// Asks, then starts a fresh conversation with an empty chat.
  Future<void> clearChat() async {
    final session = widget.controller.session;
    if (session == null) return;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Clear chat?'),
        content: const Text(
          'Starts a fresh conversation. Anything $kAppName saved, like events, '
          'to-dos and people, stays saved.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            key: const Key('chat_clear_confirm'),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('Clear'),
          ),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await widget.controller.api.clearChat(session.token);
      if (!mounted) return;
      setState(() {
        _messages = const [];
        _hasMore = false;
        _undoMutationId = null;
        _undoSummary = null;
      });
      _undoTimer?.cancel();
    } catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(friendlyApiMessage(error))));
    }
  }

  void _snack(String text) {
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(text)));
  }

  void _scrollToBottom() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!_scrollController.hasClients) return;
      _scrollController.animateTo(
        _scrollController.position.maxScrollExtent,
        duration: const Duration(milliseconds: 220),
        curve: Curves.easeOut,
      );
    });
  }

  Future<void> _pickAttachment() async {
    try {
      final files = await FilePicker.pickFiles();
      if (files.isEmpty) return;
      final file = files.first;
      final bytes = await file.readAsBytes();
      final ext = (file.extension ?? '').toLowerCase();
      final mime = switch (ext) {
        'jpg' || 'jpeg' => 'image/jpeg',
        'png' => 'image/png',
        'pdf' => 'application/pdf',
        'ics' => 'text/calendar',
        'txt' => 'text/plain',
        'csv' => 'text/csv',
        'ogg' || 'opus' => 'audio/ogg',
        'm4a' => 'audio/mp4',
        'mp3' => 'audio/mpeg',
        _ => 'application/octet-stream',
      };
      setState(() {
        _pendingAttachment = ChatAttachmentUpload(
          filename: file.name,
          mimeType: mime,
          bytes: bytes,
        );
      });
    } catch (error) {
      if (!mounted) return;
      _snack("Couldn't attach that file. ${friendlyApiMessage(error)}");
    }
  }

  Future<void> _send({
    String? retryText,
    ChatAttachmentUpload? retryFile,
  }) async {
    final session = widget.controller.session;
    if (session == null || _sending) return;
    final text = (retryText ?? _inputController.text).trim();
    final attachment = retryText != null ? retryFile : _pendingAttachment;
    if (text.isEmpty && attachment == null) return;

    setState(() {
      _sending = true;
      _error = null;
      _failedSend = null;
      // Show your message straight away; the server's copy replaces it.
      _pendingMessage = ChatMessage(
        id: 'pending',
        role: 'user',
        senderName: 'You',
        text: text.isEmpty ? 'Attachment: ${attachment!.filename}' : text,
        createdAt: DateTime.now().toUtc().toIso8601String(),
      );
      _pendingAttachment = null;
    });
    if (retryText == null) _inputController.clear();
    _scrollToBottom();

    try {
      final res = await widget.controller.api.sendChatMessage(
        session.token,
        text: text.isEmpty ? null : text,
        attachment: attachment,
      );
      if (!mounted) return;
      setState(() {
        _pendingMessage = null;
        _messages = [..._messages, res.userMessage, res.assistantMessage];
        if (res.stagedActions.isNotEmpty) {
          final existingIds = _stagedActions.map((a) => a.id).toSet();
          _stagedActions = [
            ..._stagedActions,
            ...res.stagedActions.where((a) => !existingIds.contains(a.id)),
          ];
        }
        _undoMutationId = res.undoMutationId;
        _undoSummary = res.committedSummary;
        _sending = false;
      });
      _startUndoTimer();
      _scrollToBottom();
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _pendingMessage = null;
        _sending = false;
        _error = friendlyApiMessage(error);
        _failedSend = (text: text, attachment: attachment);
        // Put what you wrote back so nothing is lost.
        if (_inputController.text.trim().isEmpty) {
          _inputController.text = text;
        }
        _pendingAttachment ??= attachment;
      });
    }
  }

  /// The undo bar stays for a while after Kinbrain saves something, then goes.
  void _startUndoTimer() {
    _undoTimer?.cancel();
    if (_undoMutationId == null) return;
    _undoTimer = Timer(const Duration(seconds: 20), () {
      if (!mounted) return;
      setState(() {
        _undoMutationId = null;
        _undoSummary = null;
      });
    });
  }

  Future<void> _resolveAction(StagedActionItem item, bool confirm) async {
    final session = widget.controller.session;
    if (session == null) return;
    try {
      if (confirm) {
        final summary = await widget.controller.api.confirmStagedAction(
          session.token,
          item.id,
        );
        if (!mounted) return;
        _snack('Done: $summary');
      } else {
        await widget.controller.api.ignoreStagedAction(session.token, item.id);
        if (!mounted) return;
        _snack("Ignored. $kAppName won't make that change.");
      }
      if (!mounted) return;
      setState(() {
        _stagedActions = _stagedActions.where((a) => a.id != item.id).toList();
      });
    } catch (error) {
      if (!mounted) return;
      _snack(friendlyApiMessage(error));
    }
  }

  String? _parseReminderId(String messageId) {
    // `reminder:<reminderId>:<firedAtMs>:<recipientId>`. Both ids can contain
    // colons (e.g. `rem:take-bottles-out`), so anchor on the numeric timestamp.
    return RegExp(r'^reminder:(.+?):\d+:.').firstMatch(messageId)?.group(1);
  }

  /// The answer saved with a reminder message, or null if it still needs one.
  String? _savedReminderAnswer(ChatMessage msg) {
    if (msg.reminderStatus == 'done') return 'Done';
    if (msg.reminderStatus != 'snoozed') return null;
    final until = DateTime.tryParse(msg.reminderSnoozedUntil ?? '')?.toLocal();
    return until == null
        ? 'Snoozed'
        : 'Snoozed until ${DateFormat('EEE d MMM, HH:mm').format(until)}';
  }

  Future<void> _handleReminderDone(String messageId, String reminderId) async {
    final session = widget.controller.session;
    if (session == null || _reminderActionBusy.contains(messageId)) return;
    setState(() => _reminderActionBusy.add(messageId));
    try {
      await widget.controller.api.completeReminder(session.token, reminderId);
      if (!mounted) return;
      setState(() => _reminderActionStatus[messageId] = 'Done');
      _snack('Reminder marked done.');
    } catch (error) {
      if (!mounted) return;
      _snack(friendlyApiMessage(error));
    } finally {
      if (mounted) setState(() => _reminderActionBusy.remove(messageId));
    }
  }

  Future<void> _handleReminderSnooze(
    String messageId,
    String reminderId, {
    int? minutes,
    bool untilTomorrow = false,
  }) async {
    final session = widget.controller.session;
    if (session == null || _reminderActionBusy.contains(messageId)) return;
    setState(() => _reminderActionBusy.add(messageId));
    try {
      await widget.controller.api.snoozeReminder(
        session.token,
        reminderId,
        minutes: minutes,
        untilTomorrow: untilTomorrow,
      );
      if (!mounted) return;
      final label = untilTomorrow ? 'Snoozed until tomorrow 9am' : 'Snoozed 1h';
      setState(() => _reminderActionStatus[messageId] = label);
      _snack('$label.');
    } catch (error) {
      if (!mounted) return;
      _snack(friendlyApiMessage(error));
    } finally {
      if (mounted) setState(() => _reminderActionBusy.remove(messageId));
    }
  }

  Future<void> _undoFromMessage(ChatMessage msg) async {
    final session = widget.controller.session;
    final mutationId = msg.undoMutationId;
    if (session == null || mutationId == null) return;
    setState(() => _messageUndoBusy.add(msg.id));
    try {
      final summary = await widget.controller.api.undoMutation(
        session.token,
        mutationId,
      );
      if (!mounted) return;
      setState(() => _messageUndone.add(msg.id));
      _snack('Undone: $summary');
    } catch (error) {
      if (!mounted) return;
      _snack(friendlyApiMessage(error));
    } finally {
      if (mounted) setState(() => _messageUndoBusy.remove(msg.id));
    }
  }

  Widget? _messageUndoFooter(ChatMessage msg) {
    if (msg.isUser || msg.undoMutationId == null) return null;
    if (_messageUndone.contains(msg.id)) {
      return Padding(
        padding: const EdgeInsets.only(top: 8),
        child: Text(
          'Undone',
          key: Key('chat_message_undone_${msg.id}'),
          style: TextStyle(
            fontSize: 12,
            fontWeight: FontWeight.w600,
            color: KinbrainColors.accent,
          ),
        ),
      );
    }
    return Padding(
      padding: const EdgeInsets.only(top: 8),
      child: OutlinedButton(
        key: Key('chat_message_undo_${msg.id}'),
        style: OutlinedButton.styleFrom(
          visualDensity: VisualDensity.compact,
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
        ),
        onPressed: _messageUndoBusy.contains(msg.id)
            ? null
            : () => _undoFromMessage(msg),
        child: const Text('Undo'),
      ),
    );
  }

  Future<void> _triggerUndo() async {
    final session = widget.controller.session;
    final mutationId = _undoMutationId;
    if (session == null || mutationId == null) return;
    try {
      final summary = await widget.controller.api.undoMutation(
        session.token,
        mutationId,
      );
      if (!mounted) return;
      _undoTimer?.cancel();
      setState(() {
        _undoMutationId = null;
        _undoSummary = null;
      });
      _snack('Undone: $summary');
    } catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(friendlyApiMessage(error))));
    }
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        if (_stagedActions.isNotEmpty)
          Container(
            width: double.infinity,
            padding: const EdgeInsets.fromLTRB(12, 8, 12, 4),
            child: Column(
              children: [
                for (final action
                    in _showAllActions
                        ? _stagedActions
                        : _stagedActions.take(1))
                  Padding(
                    padding: const EdgeInsets.only(bottom: 8),
                    child: _StagedActionCard(
                      action: action,
                      onIgnore: () => _resolveAction(action, false),
                      onConfirm: () => _resolveAction(action, true),
                    ),
                  ),
                if (_stagedActions.length > 1)
                  Align(
                    alignment: Alignment.centerLeft,
                    child: TextButton.icon(
                      key: const Key('chat_more_actions'),
                      onPressed: () =>
                          setState(() => _showAllActions = !_showAllActions),
                      icon: Icon(
                        _showAllActions ? Icons.expand_less : Icons.expand_more,
                      ),
                      label: Text(
                        _showAllActions
                            ? 'Show fewer'
                            : '${_stagedActions.length - 1} more waiting for you',
                      ),
                    ),
                  ),
              ],
            ),
          ),
        if (_undoMutationId != null)
          Container(
            margin: const EdgeInsets.fromLTRB(12, 4, 12, 4),
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            decoration: BoxDecoration(
              color: KinbrainColors.surfaceAlt,
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: KinbrainColors.border),
            ),
            child: Row(
              children: [
                Icon(
                  Icons.check_circle_outline,
                  size: 18,
                  color: KinbrainColors.primary,
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    _undoSummary ?? 'Saved to $kAppName',
                    style: const TextStyle(fontSize: 13),
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                TextButton(
                  key: const Key('chat_undo_button'),
                  onPressed: _triggerUndo,
                  child: const Text('Undo'),
                ),
              ],
            ),
          ),
        Expanded(
          child: _loading
              ? const Center(child: CircularProgressIndicator())
              : _error != null && _messages.isEmpty
              ? LoadErrorView(message: _error!, onRetry: _loadHistory)
              : _messages.isEmpty && _pendingMessage == null
              ? Center(
                  child: Padding(
                    padding: EdgeInsets.all(24),
                    child: Semantics(
                      container: true,
                      child: Text(
                        'Ask $kAppName anything about your family calendar and to-dos, or attach a photo or PDF for it to read.',
                        textAlign: TextAlign.center,
                        style: TextStyle(
                          color: KinbrainColors.inkMuted,
                          fontSize: 15,
                        ),
                      ),
                    ),
                  ),
                )
              : RefreshIndicator(
                  onRefresh: _loadHistory,
                  child: ListView.builder(
                    controller: _scrollController,
                    padding: const EdgeInsets.all(14),
                    itemCount:
                        _messages.length +
                        (_hasMore ? 1 : 0) +
                        (_pendingMessage != null ? 2 : 0),
                    itemBuilder: (context, index) {
                      final shown = _messages.length + (_hasMore ? 1 : 0);
                      if (index == shown) {
                        return _ChatBubble(message: _pendingMessage!);
                      }
                      if (index == shown + 1) return const _ThinkingBubble();
                      if (_hasMore && index == 0) {
                        return Center(
                          child: TextButton.icon(
                            key: const Key('chat_load_earlier'),
                            onPressed: _loadingEarlier ? null : _loadEarlier,
                            icon: const Icon(Icons.arrow_upward, size: 16),
                            label: Text(
                              _loadingEarlier
                                  ? 'Loading…'
                                  : 'Load earlier messages',
                            ),
                          ),
                        );
                      }
                      final msg = _messages[index - (_hasMore ? 1 : 0)];
                      final reminderId =
                          msg.isUser ? null : _parseReminderId(msg.id);
                      final reminderStatus =
                          _reminderActionStatus[msg.id] ??
                              _savedReminderAnswer(msg);
                      final reminderBusy = _reminderActionBusy.contains(msg.id);
                      return _ChatBubble(
                        message: msg,
                        footer: reminderId == null
                            ? _messageUndoFooter(msg)
                            : reminderStatus != null
                                ? Padding(
                                    padding: const EdgeInsets.only(top: 8),
                                    child: Text(
                                      reminderStatus,
                                      key: Key('chat_reminder_status_${msg.id}'),
                                      style: TextStyle(
                                        fontSize: 12,
                                        fontWeight: FontWeight.w600,
                                        color: KinbrainColors.accent,
                                      ),
                                    ),
                                  )
                                : Padding(
                                    padding: const EdgeInsets.only(top: 8),
                                    child: Wrap(
                                      spacing: 6,
                                      runSpacing: 6,
                                      children: [
                                        OutlinedButton(
                                          key: Key('chat_reminder_done_${msg.id}'),
                                          style: OutlinedButton.styleFrom(
                                            visualDensity: VisualDensity.compact,
                                            padding: const EdgeInsets.symmetric(
                                              horizontal: 10,
                                              vertical: 4,
                                            ),
                                          ),
                                          onPressed: reminderBusy
                                              ? null
                                              : () => _handleReminderDone(
                                                  msg.id,
                                                  reminderId,
                                                ),
                                          child: const Text('Done'),
                                        ),
                                        OutlinedButton(
                                          key: Key('chat_reminder_snooze1h_${msg.id}'),
                                          style: OutlinedButton.styleFrom(
                                            visualDensity: VisualDensity.compact,
                                            padding: const EdgeInsets.symmetric(
                                              horizontal: 10,
                                              vertical: 4,
                                            ),
                                          ),
                                          onPressed: reminderBusy
                                              ? null
                                              : () => _handleReminderSnooze(
                                                  msg.id,
                                                  reminderId,
                                                  minutes: 60,
                                                ),
                                          child: const Text('Snooze 1h'),
                                        ),
                                        OutlinedButton(
                                          key: Key('chat_reminder_tomorrow_${msg.id}'),
                                          style: OutlinedButton.styleFrom(
                                            visualDensity: VisualDensity.compact,
                                            padding: const EdgeInsets.symmetric(
                                              horizontal: 10,
                                              vertical: 4,
                                            ),
                                          ),
                                          onPressed: reminderBusy
                                              ? null
                                              : () => _handleReminderSnooze(
                                                  msg.id,
                                                  reminderId,
                                                  untilTomorrow: true,
                                                ),
                                          child: const Text('Tomorrow 9am'),
                                        ),
                                      ],
                                    ),
                                  ),
                        onReport: msg.isUser
                            ? null
                            : () => showReportMistakeSheet(
                                context,
                                controller: widget.controller,
                                source: 'app_chat',
                                targetKind: 'message',
                                targetId: msg.id,
                              ),
                      );
                    },
                  ),
                ),
        ),
        if (_error != null && (_messages.isNotEmpty || _failedSend != null))
          Padding(
            padding: const EdgeInsets.fromLTRB(14, 4, 8, 0),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    _failedSend != null ? 'Not sent. $_error' : _error!,
                    style: TextStyle(color: KinbrainColors.warning, fontSize: 13),
                  ),
                ),
                if (_failedSend != null)
                  TextButton(
                    key: const Key('chat_retry_button'),
                    onPressed: () {
                      _inputController.clear();
                      setState(() => _pendingAttachment = null);
                      _send(
                        retryText: _failedSend!.text,
                        retryFile: _failedSend!.attachment,
                      );
                    },
                    child: const Text('Retry'),
                  ),
              ],
            ),
          ),
        if (_pendingAttachment != null)
          Container(
            margin: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
            decoration: BoxDecoration(
              color: KinbrainColors.primarySoft,
              borderRadius: BorderRadius.circular(10),
            ),
            child: Row(
              children: [
                Icon(Icons.attach_file, size: 16, color: KinbrainColors.primary),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    _pendingAttachment!.filename,
                    style: const TextStyle(fontSize: 13),
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                IconButton(
                  tooltip: 'Remove attachment',
                  icon: const Icon(Icons.close, size: 18),
                  onPressed: () => setState(() => _pendingAttachment = null),
                ),
              ],
            ),
          ),
        Container(
          padding: const EdgeInsets.fromLTRB(10, 8, 10, 10),
          decoration: BoxDecoration(
            color: KinbrainColors.surface,
            border: Border(top: BorderSide(color: KinbrainColors.border)),
          ),
          child: SafeArea(
            top: false,
            child: Row(
              children: [
                IconButton(
                  tooltip: 'Attach file or photo',
                  onPressed: _sending ? null : _pickAttachment,
                  icon: Icon(Icons.attach_file, color: KinbrainColors.inkMuted),
                ),
                Expanded(
                  child: TextField(
                    key: const Key('chat_input_field'),
                    controller: _inputController,
                    minLines: 1,
                    maxLines: 4,
                    textInputAction: TextInputAction.send,
                    decoration: const InputDecoration(
                      hintText: 'Message $kAppName...',
                      isDense: true,
                    ),
                    onSubmitted: (_) {
                      if (!_sending) _send();
                    },
                  ),
                ),
                const SizedBox(width: 8),
                IconButton.filled(
                  key: const Key('chat_send_button'),
                  tooltip: 'Send',
                  style: IconButton.styleFrom(
                    backgroundColor: KinbrainColors.primary,
                    foregroundColor: Colors.white,
                  ),
                  onPressed: _sending ? null : _send,
                  icon: _sending
                      ? const SizedBox(
                          width: 16,
                          height: 16,
                          child: CircularProgressIndicator(
                            strokeWidth: 2,
                            color: Colors.white,
                          ),
                        )
                      : const Icon(Icons.arrow_upward),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

class _ChatBubble extends StatelessWidget {
  const _ChatBubble({required this.message, this.onReport, this.footer});

  final ChatMessage message;

  /// Kinbrain's replies only: opens "Report a mistake".
  final VoidCallback? onReport;

  /// Optional inline action row (e.g. Done / Snooze on in-app reminders).
  final Widget? footer;

  @override
  Widget build(BuildContext context) {
    final isUser = message.isUser;
    final bubble = _bubble(isUser);
    if (onReport == null) {
      return Align(
        alignment: isUser ? Alignment.centerRight : Alignment.centerLeft,
        child: bubble,
      );
    }
    return Align(
      alignment: Alignment.centerLeft,
      child: Row(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          // Keeps the message readable as text, not folded into a group
          // label with the button beside it.
          Flexible(
            child: Semantics(
              container: true,
              explicitChildNodes: true,
              child: bubble,
            ),
          ),
          Padding(
            padding: const EdgeInsets.only(bottom: 6),
            child: ReportMistakeButton(
              key: Key('chat_report_${message.id}'),
              onPressed: onReport!,
            ),
          ),
        ],
      ),
    );
  }

  Widget _bubble(bool isUser) {
    return Container(
        constraints: const BoxConstraints(maxWidth: 320),
        margin: const EdgeInsets.only(bottom: 10),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
        decoration: BoxDecoration(
          color: isUser ? KinbrainColors.primary : KinbrainColors.surface,
          borderRadius: BorderRadius.circular(14),
          border: isUser ? null : Border.all(color: KinbrainColors.border),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (!isUser)
              Padding(
                padding: const EdgeInsets.only(bottom: 4),
                child: Text(
                  message.senderName,
                  style: TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w700,
                    color: KinbrainColors.accent,
                  ),
                ),
              ),
            Text.rich(
              TextSpan(children: chatTextSpans(message.text)),
              style: TextStyle(
                fontSize: 14.5,
                height: 1.4,
                color: isUser ? Colors.white : KinbrainColors.ink,
              ),
            ),
            if (footer != null) footer!,
          ],
        ),
    );
  }
}

/// Light formatting for Kinbrain's replies: **bold** and "- " / "* " bullets.
/// Everything else is shown as plain text.
List<InlineSpan> chatTextSpans(String text) {
  final spans = <InlineSpan>[];
  final lines = text.split('\n');
  final bulletPattern = RegExp(r'^(\s*)[-*] ');
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    final bullet = bulletPattern.firstMatch(line);
    if (bullet != null) {
      line = '${bullet.group(1)}•  ${line.substring(bullet.end)}';
    }
    final parts = line.split('**');
    // An odd number of parts means every ** has a partner.
    final paired = parts.length.isOdd;
    for (var j = 0; j < parts.length; j++) {
      final bold = paired && j.isOdd;
      final text = !paired && j > 0 ? '**${parts[j]}' : parts[j];
      if (text.isEmpty) continue;
      spans.add(
        TextSpan(
          text: text,
          style: bold ? const TextStyle(fontWeight: FontWeight.w700) : null,
        ),
      );
    }
    if (i < lines.length - 1) spans.add(const TextSpan(text: '\n'));
  }
  return spans;
}

/// "Kinbrain is thinking…" while a reply is on its way.
class _ThinkingBubble extends StatelessWidget {
  const _ThinkingBubble();

  @override
  Widget build(BuildContext context) {
    return Align(
      alignment: Alignment.centerLeft,
      child: Semantics(
        liveRegion: true,
        label: '$kAppName is thinking',
        child: Container(
          margin: const EdgeInsets.only(bottom: 10),
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
          decoration: BoxDecoration(
            color: KinbrainColors.surface,
            borderRadius: BorderRadius.circular(14),
            border: Border.all(color: KinbrainColors.border),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              SizedBox(
                width: 14,
                height: 14,
                child: CircularProgressIndicator(
                  strokeWidth: 2,
                  color: KinbrainColors.accent,
                ),
              ),
              const SizedBox(width: 10),
              Text(
                '$kAppName is thinking…',
                style: TextStyle(color: KinbrainColors.inkMuted, fontSize: 14),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// A change Kinbrain wants to make, waiting for a yes or no: its summary and,
/// when it can tell, exactly what would be added or changed.
class _StagedActionCard extends StatelessWidget {
  const _StagedActionCard({
    required this.action,
    required this.onIgnore,
    required this.onConfirm,
  });

  final StagedActionItem action;
  final VoidCallback onIgnore;
  final VoidCallback onConfirm;

  String _when(BuildContext context, String iso) {
    final d = DateTime.tryParse(iso);
    if (d == null) return iso;
    if (iso.length <= 10) return DateFormat('EEE d MMM').format(d);
    final local = d.toLocal();
    return '${DateFormat('EEE d MMM').format(local)} '
        '${TimeOfDay.fromDateTime(local).format(context)}';
  }

  @override
  Widget build(BuildContext context) {
    return Card(
      color: KinbrainColors.primarySoft,
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Icon(
                      Icons.pending_actions,
                      size: 18,
                      color: KinbrainColors.accent,
                    ),
                    const SizedBox(width: 6),
                    Text(
                      'Awaiting approval',
                      style: TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.w700,
                        color: KinbrainColors.accent,
                      ),
                    ),
                    if (action.sourceChannelLabel != null) ...[
                      const Spacer(),
                      Container(
                        key: Key('staged_source_${action.id}'),
                        padding: const EdgeInsets.symmetric(
                          horizontal: 8,
                          vertical: 2,
                        ),
                        decoration: BoxDecoration(
                          color: KinbrainColors.surface,
                          borderRadius: BorderRadius.circular(999),
                        ),
                        child: Text(
                          action.sourceChannelLabel!,
                          style: TextStyle(
                            fontSize: 11,
                            fontWeight: FontWeight.w600,
                            color: KinbrainColors.inkMuted,
                          ),
                        ),
                      ),
                    ],
                  ],
                ),
                const SizedBox(height: 6),
                Text(
                  action.summary,
                  style: TextStyle(fontSize: 14, color: KinbrainColors.ink),
                ),
              ],
            ),
            if (action.changes.isNotEmpty) ...[
              const SizedBox(height: 8),
              for (final c in action.changes.take(5))
                Semantics(
                  container: true,
                  child: Padding(
                    padding: const EdgeInsets.only(top: 4),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Icon(
                          switch (c.kind) {
                            'event' => Icons.event_outlined,
                            'todo' => Icons.check_box_outlined,
                            _ => Icons.hub_outlined,
                          },
                          size: 18,
                          color: KinbrainColors.inkMuted,
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            [
                              '${c.verb}: ${c.title}',
                              if (c.when != null) _when(context, c.when!),
                            ].join(' · '),
                            style: TextStyle(
                              fontSize: 13,
                              color: KinbrainColors.ink,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              if (action.changes.length > 5)
                Padding(
                  padding: const EdgeInsets.only(top: 4),
                  child: Text(
                    'and ${action.changes.length - 5} more',
                    style: TextStyle(
                      fontSize: 13,
                      color: KinbrainColors.inkMuted,
                    ),
                  ),
                ),
            ],
            const SizedBox(height: 10),
            Row(
              mainAxisAlignment: MainAxisAlignment.end,
              children: [
                OutlinedButton(
                  key: Key('ignore_action_${action.id}'),
                  onPressed: onIgnore,
                  child: const Text('Ignore'),
                ),
                const SizedBox(width: 8),
                FilledButton(
                  key: Key('confirm_action_${action.id}'),
                  onPressed: onConfirm,
                  child: const Text('Confirm'),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
