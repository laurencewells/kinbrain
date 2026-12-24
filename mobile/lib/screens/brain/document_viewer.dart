import 'dart:convert';
import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';

import '../../net/models.dart';

typedef SaveDocumentFile = Future<void> Function(String name, Uint8List bytes);

/// Web: starts a browser download. Mobile and desktop: opens the save dialog.
Future<void> saveDocumentWithPlatform(String name, Uint8List bytes) async {
  await FilePicker.saveFile(fileName: name, bytes: bytes);
}

/// Where and how a document's file is stored: never shown, never edited. The
/// server refuses changes to these too.
const lockedFileProps = {'r2_key', 'dek_version', 'mime_type', 'kind'};

const _shownImages = {'image/jpeg', 'image/png', 'image/gif', 'image/webp'};

String _mime(BrainNode node) =>
    '${node.props['mime_type'] ?? ''}'.split(';').first.trim().toLowerCase();

/// Whether [node] is a stored file that opens. Voice notes don't.
bool canOpenDocument(BrainNode node) =>
    node.type == 'Document' &&
    '${node.props['r2_key'] ?? ''}'.isNotEmpty &&
    node.props['kind'] != 'audio' &&
    !_mime(node).startsWith('audio/');

String _fileName(BrainNode node) {
  final name = '${node.props['filename'] ?? ''}'.trim();
  return (name.isEmpty ? node.label : name).replaceAll(RegExp(r'[/\\\x00-\x1f]+'), ' ');
}

/// Shows a photo or plain text in the app; saves any other file.
Future<void> openDocumentFile(
  BuildContext context,
  BrainNode node,
  Uint8List bytes,
  SaveDocumentFile saveFile,
) async {
  final mime = _mime(node);
  final isImage = _shownImages.contains(mime);
  if (!isImage && mime != 'text/plain') return saveFile(_fileName(node), bytes);
  await Navigator.of(context, rootNavigator: true).push(
    MaterialPageRoute<void>(
      fullscreenDialog: true,
      builder: (_) => _DocumentViewer(
        title: node.label,
        bytes: bytes,
        isImage: isImage,
        onSave: () => saveFile(_fileName(node), bytes),
      ),
    ),
  );
}

class _DocumentViewer extends StatelessWidget {
  const _DocumentViewer({
    required this.title,
    required this.bytes,
    required this.isImage,
    required this.onSave,
  });

  final String title;
  final Uint8List bytes;
  final bool isImage;
  final Future<void> Function() onSave;

  Future<void> _save(BuildContext context) async {
    try {
      await onSave();
    } catch (_) {
      if (!context.mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text("Couldn't save a copy. Try again.")),
      );
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Text(title, overflow: TextOverflow.ellipsis),
      actions: [
        IconButton(
          key: const Key('document_save_copy'),
          tooltip: 'Save a copy',
          onPressed: () => _save(context),
          icon: const Icon(Icons.download_outlined),
        ),
      ],
    ),
    body: SafeArea(
      child: isImage
          ? InteractiveViewer(
              maxScale: 6,
              child: Center(
                child: Image.memory(
                  bytes,
                  key: const Key('document_image'),
                  semanticLabel: title,
                  errorBuilder: (_, _, _) => const Padding(
                    padding: EdgeInsets.all(24),
                    child: Text("This photo can't be shown here. Save a copy to open it."),
                  ),
                ),
              ),
            )
          : SingleChildScrollView(
              padding: const EdgeInsets.all(20),
              child: SelectableText(utf8.decode(bytes, allowMalformed: true)),
            ),
    ),
  );
}
