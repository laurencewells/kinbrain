import 'dart:async';
import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../../net/admin_api.dart';
import '../../net/admin_models.dart';
import '../../net/api_client.dart';
import '../../state/app_controller.dart';
import '../../theme/kinbrain_theme.dart';
import 'admin_load.dart';

const _warningCopy =
    'This backup contains everything in the household, including every '
    "member's private chats and personal items. Keep it somewhere safe.";
const _forgetCopy =
    'If you forget this passphrase, the backup cannot be opened.';
const _minPassphrase = 16;

/// A backup file chosen for restore. [open] may be called again to retry.
class PickedBackup {
  const PickedBackup({
    required this.name,
    required this.size,
    required this.open,
  });

  final String name;
  final int size;
  final Stream<Uint8List> Function() open;
}

typedef PickBackupFile = Future<PickedBackup?> Function();
typedef SaveBackupFile = Future<void> Function(String name, Uint8List bytes);

Future<PickedBackup?> _pickWithPlatform() async {
  final files = await FilePicker.pickFiles();
  if (files.isEmpty) return null;
  final file = files.first;
  return PickedBackup(
    name: file.name,
    size: await file.length() ?? 0,
    open: file.readAsByteStream,
  );
}

/// Web: starts a browser download. Mobile and desktop: opens the save dialog.
Future<void> _saveWithPlatform(String name, Uint8List bytes) async {
  await FilePicker.saveFile(fileName: name, bytes: bytes);
}

/// Household → Backup: download an encrypted backup, or restore one into an
/// empty household. Admins only (the Household hub hides the row otherwise).
/// On open it loads the recent jobs, so a backup that finished while the admin
/// was away is there to download.
class BackupScreen extends StatefulWidget {
  const BackupScreen({
    super.key,
    required this.controller,
    this.pickFile = _pickWithPlatform,
    this.saveFile = _saveWithPlatform,
    this.pollInterval = const Duration(seconds: 3),
  });

  final AppController controller;
  final PickBackupFile pickFile;
  final SaveBackupFile saveFile;
  final Duration pollInterval;

  @override
  State<BackupScreen> createState() => _BackupScreenState();
}

class _BackupScreenState extends State<BackupScreen> {
  late Future<BackupJobList> _future;

  @override
  void initState() {
    super.initState();
    _future = _load();
  }

  Future<BackupJobList> _load() => widget.controller.adminApi!.listBackupJobs(
    widget.controller.session!.token,
  );

  void _reload() => setState(() {
    _future = _load();
  });

  /// The newest job of [kind] worth showing, or null.
  static BackupJob? _latest(List<BackupJob> jobs, String kind) {
    for (final j in jobs) {
      if (j.kind != kind) continue;
      // An expired backup has nothing to resume. An unfinished restore
      // upload is kept: its file is gone, so the card offers to cancel it.
      if (j.status == 'expired') return null;
      // A cancelled upload isn't a restore worth reporting.
      if (j.status == 'failed' && j.error == 'Upload cancelled') continue;
      return j;
    }
    return null;
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Backup')),
      body: AdminLoad<BackupJobList>(
        future: _future,
        onRetry: _reload,
        builder: (list) => ListView(
          padding: EdgeInsets.fromLTRB(
            16,
            16,
            16,
            16 + MediaQuery.paddingOf(context).bottom,
          ),
          children: [
            _ExportCard(
              controller: widget.controller,
              saveFile: widget.saveFile,
              pollInterval: widget.pollInterval,
              initialJob: _latest(list.jobs, 'export'),
            ),
            const SizedBox(height: 16),
            _RestoreCard(
              controller: widget.controller,
              pickFile: widget.pickFile,
              pollInterval: widget.pollInterval,
              initialJob: _latest(list.jobs, 'import'),
              household: list,
              onRecheck: _reload,
            ),
          ],
        ),
      ),
    );
  }
}

/// Polls one job until it finishes. Cancelled on dispose. A refusal from the
/// server (4xx, other than a timeout or rate limit) stops it and is reported
/// through [onError]; anything else is retried on the next tick.
class _JobPoller {
  _JobPoller(this.interval);

  final Duration interval;
  Timer? _timer;
  bool _inFlight = false;

  void start(
    Future<BackupJob> Function() fetch,
    void Function(BackupJob) onJob,
    void Function(String message) onError,
  ) {
    stop();
    Future<void> tick() async {
      if (_inFlight) return;
      _inFlight = true;
      try {
        final job = await fetch();
        if (_timer == null) return;
        onJob(job);
        if (job.isFinished) stop();
      } on ApiException catch (error) {
        final refused =
            error.statusCode >= 400 &&
            error.statusCode < 500 &&
            error.statusCode != 408 &&
            error.statusCode != 429;
        if (refused && _timer != null) {
          stop();
          onError(friendlyApiMessage(error));
        }
      } catch (_) {
        // A missed poll is retried on the next tick.
      } finally {
        _inFlight = false;
      }
    }

    _timer = Timer.periodic(interval, (_) => tick());
    tick();
  }

  void stop() {
    _timer?.cancel();
    _timer = null;
  }
}

/// "Email me a code", then the code box and the final action. Calls [onSubmit]
/// with the 6-digit code; on failure shows the message and keeps the step open.
class _CodeStep extends StatefulWidget {
  const _CodeStep({
    required this.prefix,
    required this.api,
    required this.token,
    required this.enabled,
    required this.submitLabel,
    required this.onSubmit,
  });

  final String prefix;
  final HouseholdAdminApi api;
  final String token;
  final bool enabled;
  final String submitLabel;
  final Future<void> Function(String code) onSubmit;

  @override
  State<_CodeStep> createState() => _CodeStepState();
}

class _CodeStepState extends State<_CodeStep> {
  final _code = TextEditingController();
  bool _sent = false;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _code.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.api.requestBackupCode(widget.token);
      if (mounted) {
        setState(() {
          _sent = true;
          _code.clear();
        });
      }
    } catch (error) {
      if (mounted) setState(() => _error = friendlyApiMessage(error));
    }
    if (mounted) setState(() => _busy = false);
  }

  Future<void> _submit() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.onSubmit(_code.text.trim());
    } catch (error) {
      // A correct code is spent even when the step after it fails, and an
      // incorrect one only allows a few more tries. Rather than tell those
      // apart, the screen always asks for a new code after a failed submit.
      if (mounted) setState(() => _error = friendlyApiMessage(error));
    }
    if (mounted) {
      setState(() {
        _busy = false;
        _sent = false;
        _code.clear();
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = widget.prefix;
    final codeReady = RegExp(r'^\d{6}$').hasMatch(_code.text.trim());
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (!_sent)
          OutlinedButton(
            key: Key('${p}_send_code'),
            onPressed: widget.enabled && !_busy ? _send : null,
            child: const Text('Email me a code'),
          )
        else ...[
          const Text('We emailed you a 6-digit code. Enter it to continue.'),
          const SizedBox(height: 8),
          TextField(
            key: Key('${p}_code'),
            controller: _code,
            enabled: !_busy,
            keyboardType: TextInputType.number,
            maxLength: 6,
            autocorrect: false,
            decoration: const InputDecoration(labelText: '6-digit code'),
            onChanged: (_) => setState(() {}),
          ),
          Wrap(
            spacing: 8,
            children: [
              FilledButton(
                key: Key('${p}_submit'),
                onPressed: widget.enabled && codeReady && !_busy
                    ? _submit
                    : null,
                child: Text(widget.submitLabel),
              ),
              TextButton(
                key: Key('${p}_resend'),
                onPressed: _busy ? null : _send,
                child: const Text('Send a new code'),
              ),
            ],
          ),
        ],
        if (_error != null)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Text(
              _error!,
              key: Key('${p}_error'),
              style: TextStyle(color: KinbrainColors.warning),
            ),
          ),
      ],
    );
  }
}

// ---- Download ----

class _ExportCard extends StatefulWidget {
  const _ExportCard({
    required this.controller,
    required this.saveFile,
    required this.pollInterval,
    this.initialJob,
  });

  final AppController controller;
  final SaveBackupFile saveFile;
  final Duration pollInterval;
  final BackupJob? initialJob;

  @override
  State<_ExportCard> createState() => _ExportCardState();
}

class _ExportCardState extends State<_ExportCard> {
  final _pass = TextEditingController();
  final _pass2 = TextEditingController();
  late final _poller = _JobPoller(widget.pollInterval);
  bool _ack = false;
  bool _busy = false;
  String? _jobId;
  BackupJob? _job;
  String? _pollError;

  HouseholdAdminApi get _api => widget.controller.adminApi!;
  String get _token => widget.controller.session!.token;

  @override
  void initState() {
    super.initState();
    final job = widget.initialJob;
    if (job == null) return;
    _jobId = job.id;
    _job = job;
    if (!job.isFinished) _watch(job.id);
  }

  void _watch(String id) {
    _pollError = null;
    _poller.start(
      () => _api.getBackupJob(_token, id),
      (job) {
        if (mounted) setState(() => _job = job);
      },
      (message) {
        if (mounted) setState(() => _pollError = message);
      },
    );
  }

  @override
  void dispose() {
    _poller.stop();
    _pass.dispose();
    _pass2.dispose();
    super.dispose();
  }

  bool get _valid =>
      _ack &&
      _pass.text.runes.length >= _minPassphrase &&
      _pass.text == _pass2.text;

  void _toast(String text) =>
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));

  Future<void> _start(String code) async {
    final id = await _api.startExport(_token, code, _pass.text);
    // The passphrase is only needed for that one call.
    _pass.clear();
    _pass2.clear();
    if (!mounted) return;
    setState(() {
      _ack = false;
      _jobId = id;
      _job = null;
    });
    _watch(id);
  }

  Future<void> _download() async {
    final job = _job;
    if (job == null || _busy) return;
    setState(() => _busy = true);
    try {
      final bytes = await _api.downloadBackup(_token, job.id);
      final at = job.snapshotAt ?? DateTime.now();
      await widget.saveFile(
        'kinbrain-backup-${DateFormat('yyyyMMdd-HHmm').format(at)}.kbk',
        bytes,
      );
    } catch (error) {
      if (mounted) _toast(friendlyApiMessage(error));
    }
    if (mounted) setState(() => _busy = false);
  }

  Future<void> _delete() async {
    final job = _job;
    if (job == null || _busy) return;
    final ok = await confirmAdminAction(
      context,
      title: 'Delete this backup?',
      body: 'The file is removed from the server now.',
      action: 'Delete',
    );
    if (!ok || !mounted) return;
    setState(() => _busy = true);
    try {
      await _api.deleteBackup(_token, job.id);
      if (mounted) {
        setState(() {
          _job = null;
          _jobId = null;
        });
      }
    } catch (error) {
      if (mounted) _toast(friendlyApiMessage(error));
    }
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('Download a backup', style: theme.textTheme.titleMedium),
            const SizedBox(height: 8),
            if (_jobId == null) ..._form() else ..._jobPanel(),
          ],
        ),
      ),
    );
  }

  List<Widget> _form() {
    final tooShort =
        _pass.text.isNotEmpty && _pass.text.runes.length < _minPassphrase;
    final mismatch = _pass2.text.isNotEmpty && _pass.text != _pass2.text;
    return [
      const Text(_warningCopy),
      CheckboxListTile(
        key: const Key('backup_ack'),
        contentPadding: EdgeInsets.zero,
        controlAffinity: ListTileControlAffinity.leading,
        value: _ack,
        onChanged: (v) => setState(() => _ack = v ?? false),
        title: const Text('I understand'),
      ),
      TextField(
        key: const Key('backup_pass'),
        controller: _pass,
        obscureText: true,
        autocorrect: false,
        enableSuggestions: false,
        decoration: InputDecoration(
          labelText: 'Passphrase',
          errorText: tooShort
              ? 'Use at least $_minPassphrase characters.'
              : null,
        ),
        onChanged: (_) => setState(() {}),
      ),
      TextField(
        key: const Key('backup_pass2'),
        controller: _pass2,
        obscureText: true,
        autocorrect: false,
        enableSuggestions: false,
        decoration: InputDecoration(
          labelText: 'Passphrase again',
          errorText: mismatch ? "The passphrases don't match." : null,
        ),
        onChanged: (_) => setState(() {}),
      ),
      const SizedBox(height: 8),
      const Text(_forgetCopy),
      const SizedBox(height: 12),
      _CodeStep(
        prefix: 'backup',
        api: _api,
        token: _token,
        enabled: _valid,
        submitLabel: 'Start backup',
        onSubmit: _start,
      ),
    ];
  }

  List<Widget> _jobPanel() {
    final job = _job;
    void again() => setState(() {
      _jobId = null;
      _job = null;
    });
    if (job == null || (!job.isFinished)) {
      final rows = job?.counts['rows'];
      final docs = job?.counts['documents'];
      return [
        const LinearProgressIndicator(key: Key('backup_progress')),
        const SizedBox(height: 8),
        Text(
          job?.status == 'snapshotting' || job == null
              ? 'Taking a snapshot of the household…'
              : 'Building your backup…'
                    '${rows is num ? ' $rows rows' : ''}'
                    '${docs is num ? ', $docs documents' : ''}',
        ),
        const Text('You can leave this screen open while it runs.'),
        if (_pollError != null)
          Text(
            _pollError!,
            key: const Key('backup_poll_error'),
            style: TextStyle(color: KinbrainColors.warning),
          ),
      ];
    }
    switch (job.status) {
      case 'ready':
        final when = job.expiresAt;
        return [
          const Text('Your backup is ready.'),
          if (when != null)
            Text('Deleted on ${DateFormat('d MMM yyyy').format(when)}'),
          const SizedBox(height: 8),
          Wrap(
            spacing: 8,
            children: [
              FilledButton(
                key: const Key('backup_download'),
                onPressed: _busy ? null : _download,
                child: const Text('Download'),
              ),
              OutlinedButton(
                key: const Key('backup_delete'),
                onPressed: _busy ? null : _delete,
                child: const Text('Delete now'),
              ),
              TextButton(
                key: const Key('backup_again'),
                onPressed: again,
                child: const Text('Start another'),
              ),
            ],
          ),
        ];
      case 'expired':
        return [
          const Text('This backup has been deleted.'),
          TextButton(
            key: const Key('backup_again'),
            onPressed: again,
            child: const Text('Start another'),
          ),
        ];
      default:
        return [
          Text(
            job.error ?? 'The backup failed.',
            key: const Key('backup_failed'),
            style: TextStyle(color: KinbrainColors.warning),
          ),
          TextButton(
            key: const Key('backup_again'),
            onPressed: again,
            child: const Text('Try again'),
          ),
        ];
    }
  }
}

// ---- Restore ----

enum _RestoreStage {
  idle,
  uploading,
  uploadFailed,
  uploaded,
  importing,
  abandoned,
}

class _RestoreCard extends StatefulWidget {
  const _RestoreCard({
    required this.controller,
    required this.pickFile,
    required this.pollInterval,
    required this.household,
    required this.onRecheck,
    this.initialJob,
  });

  final AppController controller;
  final PickBackupFile pickFile;
  final Duration pollInterval;
  final BackupJob? initialJob;

  /// Whether a restore can go in (as the screen last loaded it).
  final BackupJobList household;

  /// Loads the household's state again.
  final VoidCallback onRecheck;

  @override
  State<_RestoreCard> createState() => _RestoreCardState();
}

class _RestoreCardState extends State<_RestoreCard> {
  final _pass = TextEditingController();
  late final _poller = _JobPoller(widget.pollInterval);
  _RestoreStage _stage = _RestoreStage.idle;
  PickedBackup? _file;
  RestoreUpload? _upload;
  double _progress = 0;
  String? _message;
  String? _pollError;
  BackupJob? _job;

  HouseholdAdminApi get _api => widget.controller.adminApi!;
  String get _token => widget.controller.session!.token;

  @override
  void initState() {
    super.initState();
    final job = widget.initialJob;
    if (job == null) return;
    _upload = RestoreUpload(jobId: job.id, partBytes: 0);
    if (job.status == 'uploading') {
      // All parts in: only the passphrase and code are left. Otherwise the
      // file is gone from this screen, so the upload can only be cancelled.
      _stage = job.uploaded ? _RestoreStage.uploaded : _RestoreStage.abandoned;
      return;
    }
    _stage = _RestoreStage.importing;
    _job = job;
    if (!job.isFinished) _watch(job.id);
  }

  void _watch(String id) {
    _pollError = null;
    _poller.start(
      () => _api.getBackupJob(_token, id),
      (job) {
        if (mounted) setState(() => _job = job);
      },
      (message) {
        if (mounted) setState(() => _pollError = message);
      },
    );
  }

  @override
  void dispose() {
    _poller.stop();
    _pass.dispose();
    super.dispose();
  }

  void _reset() => setState(() {
    _stage = _RestoreStage.idle;
    _file = null;
    _upload = null;
    _job = null;
    _message = null;
    _pollError = null;
    _progress = 0;
    _pass.clear();
    _poller.stop();
  });

  /// Cancels the server's upload job (so a new pick isn't refused as busy),
  /// then goes back to the start.
  Future<void> _cancelUpload() async {
    final id = _upload?.jobId;
    if (id == null) return _reset();
    try {
      await _api.deleteBackup(_token, id);
      if (mounted) _reset();
    } catch (error) {
      if (mounted) setState(() => _message = friendlyApiMessage(error));
    }
  }

  Future<void> _pick() async {
    final file = await widget.pickFile();
    if (file == null || !mounted) return;
    if (file.size <= 0) {
      setState(() => _message = 'That file is empty.');
      return;
    }
    setState(() {
      _file = file;
      _message = null;
      _stage = _RestoreStage.uploading;
      _progress = 0;
    });
    try {
      // Opened only now: a household with data answers 409 here, before any
      // part is sent.
      _upload = await _api.startRestoreUpload(_token);
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _stage = _RestoreStage.idle;
        _file = null;
        _message = friendlyApiMessage(error);
      });
      return;
    }
    await _send();
  }

  /// Sends every part, then completes. A retry re-sends from part 1 into the
  /// same upload.
  Future<void> _send() async {
    final file = _file!;
    final upload = _upload!;
    setState(() {
      _stage = _RestoreStage.uploading;
      _message = null;
      _progress = 0;
    });
    try {
      var part = 0;
      var sent = 0;
      var pending = BytesBuilder(copy: false);
      Future<void> flush(Uint8List bytes) async {
        part++;
        await _api.uploadRestorePart(_token, upload.jobId, part, bytes);
        sent += bytes.length;
        if (mounted) setState(() => _progress = sent / file.size);
      }

      await for (final chunk in file.open()) {
        pending.add(chunk);
        while (pending.length >= upload.partBytes) {
          final all = pending.takeBytes();
          await flush(Uint8List.sublistView(all, 0, upload.partBytes));
          pending = BytesBuilder(copy: false)
            ..add(Uint8List.sublistView(all, upload.partBytes));
        }
      }
      if (pending.length > 0) await flush(pending.takeBytes());
      await _api.completeRestoreUpload(_token, upload.jobId);
      if (mounted) setState(() => _stage = _RestoreStage.uploaded);
    } catch (error) {
      if (mounted) {
        setState(() {
          _stage = _RestoreStage.uploadFailed;
          _message = friendlyApiMessage(error);
        });
      }
    }
  }

  Future<void> _import(String code) async {
    final id = _upload!.jobId;
    try {
      await _api.startImport(_token, id, code, _pass.text);
    } finally {
      // Used once; a wrong passphrase is typed again, not re-sent.
      _pass.clear();
      // Rebuild so the code step sees the empty field.
      if (mounted) setState(() {});
    }
    if (!mounted) return;
    setState(() {
      _stage = _RestoreStage.importing;
      _job = null;
    });
    _watch(id);
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('Restore a backup', style: theme.textTheme.titleMedium),
            const SizedBox(height: 8),
            const Text(
              'Restore works only into an empty household, such as a new one.',
            ),
            const SizedBox(height: 12),
            ..._body(),
            if (_message != null && _stage != _RestoreStage.importing)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text(
                  _message!,
                  key: const Key('restore_message'),
                  style: TextStyle(color: KinbrainColors.warning),
                ),
              ),
          ],
        ),
      ),
    );
  }

  List<Widget> _body() {
    switch (_stage) {
      case _RestoreStage.idle:
        final household = widget.household;
        if (household.rollbackPending || !household.empty) {
          return [
            Text(
              household.rollbackPending
                  ? 'A failed restore is being undone — try again in a few '
                        'minutes.'
                  : household.emptyReason ??
                        'Restore only works into an empty household.',
              key: const Key('restore_unavailable'),
            ),
            const SizedBox(height: 8),
            TextButton(
              key: const Key('restore_recheck'),
              onPressed: widget.onRecheck,
              child: const Text('Check again'),
            ),
          ];
        }
        return [
          OutlinedButton(
            key: const Key('restore_pick'),
            onPressed: _pick,
            child: const Text('Choose a backup file'),
          ),
        ];
      case _RestoreStage.uploading:
        return [
          LinearProgressIndicator(
            key: const Key('restore_upload_progress'),
            value: _progress,
          ),
          const SizedBox(height: 8),
          Text(
            'Uploading ${_file?.name ?? 'backup'}… '
            '${(_progress * 100).round()}%',
          ),
        ];
      case _RestoreStage.uploadFailed:
        return [
          Row(
            children: [
              FilledButton(
                key: const Key('restore_retry_upload'),
                onPressed: _send,
                child: const Text('Try again'),
              ),
              const SizedBox(width: 8),
              TextButton(
                key: const Key('restore_cancel'),
                onPressed: _cancelUpload,
                child: const Text('Start over'),
              ),
            ],
          ),
        ];
      case _RestoreStage.uploaded:
        return [
          const Text('Upload finished. Enter the passphrase for this backup.'),
          TextField(
            key: const Key('restore_pass'),
            controller: _pass,
            obscureText: true,
            autocorrect: false,
            enableSuggestions: false,
            decoration: const InputDecoration(labelText: 'Passphrase'),
            onChanged: (_) => setState(() {}),
          ),
          const SizedBox(height: 12),
          _CodeStep(
            prefix: 'restore',
            api: _api,
            token: _token,
            enabled: _pass.text.isNotEmpty,
            submitLabel: 'Restore',
            onSubmit: _import,
          ),
          TextButton(
            key: const Key('restore_different_file'),
            onPressed: _cancelUpload,
            child: const Text('Choose a different file'),
          ),
        ];
      case _RestoreStage.importing:
        return _importPanel();
      case _RestoreStage.abandoned:
        return [
          const Text("An earlier restore upload didn't finish."),
          const SizedBox(height: 8),
          OutlinedButton(
            key: const Key('restore_cancel_earlier'),
            onPressed: _cancelUpload,
            child: const Text('Cancel it'),
          ),
        ];
    }
  }

  List<Widget> _importPanel() {
    final job = _job;
    if (job == null || !job.isFinished) {
      return [
        const LinearProgressIndicator(key: Key('restore_progress')),
        const SizedBox(height: 8),
        const Text('Restoring… you can leave this screen open while it runs.'),
        if (_pollError != null)
          Text(
            _pollError!,
            key: const Key('restore_poll_error'),
            style: TextStyle(color: KinbrainColors.warning),
          ),
      ];
    }
    if (job.status != 'ready') {
      return [
        Text(
          job.error ?? 'The restore failed.',
          key: const Key('restore_failed'),
          style: TextStyle(color: KinbrainColors.warning),
        ),
        TextButton(
          key: const Key('restore_cancel'),
          onPressed: _reset,
          child: const Text('Start over'),
        ),
      ];
    }
    return [Text(restoreReport(job.counts), key: const Key('restore_report'))];
  }
}

List<String> _names(Object? v) =>
    v is List ? [for (final n in v) n.toString()] : const [];

/// The finished restore's report as readable text.
String restoreReport(Map<String, dynamic> counts) {
  final rows = counts.entries
      .where((e) => e.key.startsWith('rows:'))
      .fold<int>(
        0,
        (n, e) => n + (e.value is num ? (e.value as num).toInt() : 0),
      );
  final docs = (counts['documents_restored'] as num?)?.toInt() ?? 0;
  final lines = [
    'Restore finished: $rows ${rows == 1 ? 'row' : 'rows'} and '
        '$docs ${docs == 1 ? 'document' : 'documents'} restored.',
  ];
  final skipped = _names(counts['skipped_members']);
  if (skipped.isNotEmpty) {
    lines.add(
      'Not moved, as they belong to another household: ${skipped.join(', ')}.',
    );
  }
  final unlinked = _names(counts['unlinked_members']);
  if (unlinked.isNotEmpty) {
    lines.add(
      'Not linked to anyone in the restored household, so link them again: '
      '${unlinked.join(', ')}.',
    );
  }
  final recipients = (counts['dropped_recipients'] as num?)?.toInt() ?? 0;
  if (recipients > 0) {
    lines.add(
      'Dropped $recipients notification '
      '${recipients == 1 ? 'recipient' : 'recipients'} — pair Telegram again.',
    );
  }
  final tables = _names(counts['skipped_tables']);
  if (tables.isNotEmpty) {
    lines.add(
      "Left out, as this version doesn't know them: ${tables.join(', ')}.",
    );
  }
  final dropped = [
    for (final k in counts.keys)
      if (k.startsWith('dropped:')) k.substring('dropped:'.length),
  ];
  if (dropped.isNotEmpty) {
    lines.add(
      "Left out, as this version doesn't have them: ${dropped.join(', ')}.",
    );
  }
  final next = counts['next_steps'];
  if (next is String && next.isNotEmpty) lines.add('Still to do: $next');
  return lines.join('\n');
}
