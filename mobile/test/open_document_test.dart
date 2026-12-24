import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kinbrain_mobile/net/api_client.dart';
import 'package:kinbrain_mobile/net/models.dart';
import 'package:kinbrain_mobile/net/session_storage.dart';
import 'package:kinbrain_mobile/screens/brain/brain_screen.dart';
import 'package:kinbrain_mobile/state/app_controller.dart';

import 'fake_kinbrain_api.dart';

final _png = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5E'
  'rkJggg==',
);

BrainNode _doc(String label, String mime, {String kind = 'document', bool stored = true}) => BrainNode(
  id: 'doc:$label',
  type: 'Document',
  label: label,
  props: {
    if (stored) 'r2_key': 'hartley/mobile/1/$label',
    'dek_version': 1,
    'mime_type': mime,
    'kind': kind,
    'filename': label,
    'subject': 'ferry',
  },
);

void main() {
  late FakeKinbrainApi api;
  late List<(String, Uint8List)> saved;

  Future<void> openSheet(WidgetTester tester, BrainNode node) async {
    tester.view.physicalSize = const Size(390, 1600);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    api = FakeKinbrainApi()
      ..brain = BrainSnapshot(nodes: [node], profiles: const [], playbooks: const [], edges: const []);
    saved = [];
    final controller = AppController(api: api, storage: MemorySessionStorage());
    await controller.init();
    await controller.verifyLoginCode('a@example.com', '123456');
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: BrainScreen(
            controller: controller,
            saveFile: (name, bytes) async => saved.add((name, bytes)),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text(node.label));
    await tester.pumpAndSettle();
  }

  final open = find.byKey(const Key('brain_open_document_button'));

  testWidgets('a PDF downloads under its own name', (tester) async {
    await openSheet(tester, _doc('ticket.pdf', 'application/pdf'));
    api.documentFile = Uint8List.fromList([1, 2, 3]);
    await tester.tap(open);
    await tester.pumpAndSettle();
    expect(api.openedDocuments, ['doc:ticket.pdf']);
    expect(saved.single.$1, 'ticket.pdf');
    expect(saved.single.$2, [1, 2, 3]);
  });

  testWidgets('a photo shows in the app and can be saved', (tester) async {
    await openSheet(tester, _doc('beach.png', 'image/png', kind: 'image'));
    api.documentFile = _png;
    await tester.tap(open);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('document_image')), findsOneWidget);
    expect(saved, isEmpty);
    await tester.tap(find.byKey(const Key('document_save_copy')));
    await tester.pumpAndSettle();
    expect(saved.single.$1, 'beach.png');
  });

  testWidgets('a photo that will not display says so and can still be saved', (tester) async {
    await openSheet(tester, _doc('beach.jpg', 'image/jpeg', kind: 'image'));
    api.documentFile = Uint8List.fromList([9, 9, 9]);
    await tester.tap(open);
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 100)));
    await tester.pumpAndSettle();
    expect(find.text("This photo can't be shown here. Save a copy to open it."), findsOneWidget);
    expect(find.byKey(const Key('document_save_copy')), findsOneWidget);
  });

  testWidgets('a saved email shows as text', (tester) async {
    await openSheet(tester, _doc('ferry.txt', 'text/plain'));
    api.documentFile = Uint8List.fromList(utf8.encode('café opens at noon'));
    await tester.tap(open);
    await tester.pumpAndSettle();
    expect(find.text('café opens at noon'), findsOneWidget);
    expect(saved, isEmpty);
  });

  testWidgets('no Open button for a voice note, a missing file or a person', (tester) async {
    await openSheet(tester, _doc('note.ogg', 'audio/ogg; codecs=opus', kind: 'audio'));
    expect(open, findsNothing);
    await tester.pumpWidget(const SizedBox());
    await openSheet(tester, _doc('old.pdf', 'application/pdf', stored: false));
    expect(open, findsNothing);
    await tester.pumpWidget(const SizedBox());
    await openSheet(tester, const BrainNode(id: 'person:leo', type: 'Person', label: 'Leo', props: {}));
    expect(open, findsNothing);
  });

  testWidgets('an error is shown on the sheet, and a second tap does not ask twice', (tester) async {
    await openSheet(tester, _doc('ticket.pdf', 'application/pdf'));
    final gate = Completer<void>();
    api.documentGate = gate.future;
    api.documentError = const ApiException(410, 'The file for this document is no longer stored.', fromServer: true);
    await tester.tap(open);
    await tester.pump();
    await tester.tap(open);
    await tester.pump();
    gate.complete();
    await tester.pumpAndSettle();
    expect(api.openedDocuments, hasLength(1));
    expect(find.text('The file for this document is no longer stored.'), findsOneWidget);
    expect(saved, isEmpty);
  });

  testWidgets('storage details are not shown or editable', (tester) async {
    await openSheet(tester, _doc('ticket.pdf', 'application/pdf'));
    for (final k in ['r2_key', 'dek_version', 'mime_type', 'kind']) {
      expect(find.byKey(Key('brain_edit_detail_$k')), findsNothing);
    }
    expect(find.byKey(const Key('brain_edit_detail_subject')), findsOneWidget);
    expect(find.textContaining('hartley/mobile'), findsNothing);
  });
}
