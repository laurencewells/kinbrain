import 'package:flutter/material.dart';

import '../../net/api_client.dart';
import '../../net/models.dart';
import '../../state/app_controller.dart';
import '../load_error_view.dart';
import '../../theme/kinbrain_theme.dart';
import '../../theme/layout.dart';
import 'brain_graph.dart';
import 'document_viewer.dart';

class BrainScreen extends StatefulWidget {
  const BrainScreen({
    super.key,
    required this.controller,
    this.saveFile = saveDocumentWithPlatform,
  });

  final AppController controller;
  final SaveDocumentFile saveFile;

  @override
  State<BrainScreen> createState() => _BrainScreenState();
}

class _BrainScreenState extends State<BrainScreen> {
  final _searchCtrl = TextEditingController();
  String _selectedType = 'All';
  BrainSnapshot? _snapshot;
  bool _loading = true;
  String? _error;

  /// null until chosen: graph on wide screens, list on phones.
  bool? _graphView;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _searchCtrl.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    final session = widget.controller.session;
    if (session == null) return;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final snap = await widget.controller.api.getBrainSnapshot(session.token);
      if (!mounted) return;
      setState(() {
        _snapshot = snap;
        _loading = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = friendlyApiMessage(error);
      });
    }
  }

  Future<void> _openEditNodeSheet(BrainNode node) async {
    final labelCtrl = TextEditingController(text: node.label);
    final notesCtrl = TextEditingController(
      text: (node.props['notes'] ?? '').toString(),
    );
    final detailKeys = node.props.keys
        .where(
          (k) =>
              k != 'notes' &&
              !k.startsWith('_') &&
              !lockedFileProps.contains(k),
        )
        .toList();
    final detailCtrls = {
      for (final k in detailKeys)
        k: TextEditingController(text: '${node.props[k] ?? ''}'),
    };
    final snap = _snapshot;
    final byId = {for (final n in snap?.nodes ?? const <BrainNode>[]) n.id: n};
    final links = <(String, BrainNode)>[
      for (final e in snap?.edges ?? const <BrainEdge>[])
        if (e.sourceId == node.id && byId[e.targetId] != null)
          (relationWords(e.relation), byId[e.targetId]!)
        else if (e.targetId == node.id && byId[e.sourceId] != null)
          (_inverseWords(e.relation), byId[e.sourceId]!),
    ];
    String? error;
    bool saving = false;
    bool opening = false;

    final result = await showKinbrainSheet<Object>(
      context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheet) {
          Future<void> save() async {
            final nextLabel = labelCtrl.text.trim();
            if (nextLabel.isEmpty) {
              setSheet(() => error = 'Give it a name.');
              return;
            }
            final session = widget.controller.session;
            if (session == null) return;
            setSheet(() {
              saving = true;
              error = null;
            });
            try {
              await widget.controller.api.updateNode(
                session.token,
                node.id,
                label: nextLabel,
                props: {
                  'notes': notesCtrl.text.trim(),
                  for (final e in detailCtrls.entries)
                    if (e.value.text.trim() != '${node.props[e.key] ?? ''}')
                      e.key: e.value.text.trim(),
                },
              );
              if (ctx.mounted) Navigator.of(ctx).pop('saved');
            } catch (e) {
              setSheet(() {
                saving = false;
                error = friendlyApiMessage(e);
              });
            }
          }

          Future<void> open() async {
            final session = widget.controller.session;
            if (session == null || opening) return;
            setSheet(() {
              opening = true;
              error = null;
            });
            try {
              final bytes = await widget.controller.api.getDocumentFile(
                session.token,
                node.id,
              );
              // If the sheet was closed while it loaded, don't open or save anything.
              if (!ctx.mounted) return;
              setSheet(() => opening = false);
              await openDocumentFile(ctx, node, bytes, widget.saveFile);
            } catch (e) {
              if (!ctx.mounted) return;
              setSheet(() {
                opening = false;
                error = friendlyApiMessage(e);
              });
            }
          }

          Future<void> forget() async {
            final ok = await confirmDestructive(
              ctx,
              title: 'Forget ${node.label}?',
              message: '$kAppName will forget this record and how it links to everything else.',
              action: 'Forget',
            );
            if (!ok) return;
            final session = widget.controller.session;
            if (session == null) return;
            try {
              await widget.controller.api.deleteNode(session.token, node.id);
              if (ctx.mounted) Navigator.of(ctx).pop('forgotten');
            } catch (e) {
              setSheet(() => error = friendlyApiMessage(e));
            }
          }

          return Padding(
            padding: EdgeInsets.fromLTRB(
              20,
              12,
              12,
              MediaQuery.of(ctx).viewInsets.bottom + 20,
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                KinbrainSheetHeader(title: node.label),
                Padding(
                  padding: const EdgeInsets.only(right: 8),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Text(
                        _typeName(node.type),
                        style: TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.w600,
                          color: brainTypeColor(node.type),
                        ),
                      ),
                      const SizedBox(height: 12),
                      if (canOpenDocument(node)) ...[
                        FilledButton.tonalIcon(
                          key: const Key('brain_open_document_button'),
                          onPressed: opening ? null : open,
                          icon: const Icon(Icons.open_in_new),
                          label: Text(opening ? 'Opening…' : 'Open'),
                        ),
                        const SizedBox(height: 16),
                      ],
                      TextField(
                        key: const Key('brain_edit_label_field'),
                        controller: labelCtrl,
                        decoration: const InputDecoration(labelText: 'Name'),
                      ),
                      const SizedBox(height: 10),
                      TextField(
                        key: const Key('brain_edit_notes_field'),
                        controller: notesCtrl,
                        minLines: 1,
                        maxLines: 4,
                        decoration: const InputDecoration(labelText: 'Notes'),
                      ),
                      for (final k in detailKeys) ...[
                        const SizedBox(height: 10),
                        TextField(
                          key: Key('brain_edit_detail_$k'),
                          controller: detailCtrls[k],
                          decoration: InputDecoration(
                            labelText: humanizeKey(k),
                          ),
                        ),
                      ],
                      const SizedBox(height: 16),
                      Text(
                        'Connected to',
                        style: TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.w600,
                          color: KinbrainColors.inkMuted,
                        ),
                      ),
                      const SizedBox(height: 4),
                      if (links.isEmpty)
                        Text(
                          'Nothing yet. Mention ${node.label} in Chat and $kAppName links it up.',
                          style: TextStyle(color: KinbrainColors.inkMuted),
                        )
                      else
                        for (final l in links)
                          ListTile(
                            contentPadding: EdgeInsets.zero,
                            leading: Icon(
                              Icons.circle,
                              size: 12,
                              color: brainTypeColor(l.$2.type),
                            ),
                            title: Text(
                              '${l.$1[0].toUpperCase()}${l.$1.substring(1)} ${l.$2.label}',
                            ),
                            trailing: const Icon(Icons.chevron_right),
                            onTap: () => Navigator.of(ctx).pop(l.$2),
                          ),
                      if (error != null) ...[
                        const SizedBox(height: 10),
                        Text(
                          error!,
                          style: TextStyle(color: KinbrainColors.warning),
                        ),
                      ],
                      const SizedBox(height: 16),
                      FilledButton(
                        key: const Key('brain_save_node_button'),
                        onPressed: saving ? null : save,
                        child: Text(saving ? 'Saving…' : 'Save'),
                      ),
                      const SizedBox(height: 12),
                      Align(
                        alignment: Alignment.centerLeft,
                        child: TextButton.icon(
                          key: const Key('brain_forget_button'),
                          style: TextButton.styleFrom(
                            foregroundColor: KinbrainColors.destructive,
                          ),
                          onPressed: saving ? null : forget,
                          icon: const Icon(Icons.delete_outline),
                          label: const Text('Forget'),
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          );
        },
      ),
    );

    if (!mounted) return;
    if (result is BrainNode) {
      await _openEditNodeSheet(result);
      return;
    }
    if (result == 'saved' || result == 'forgotten') {
      if (result == 'forgotten') {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text('Forgot ${node.label}.')));
      }
      await _load();
    }
  }

  static const _addableTypes = [
    ('Person', 'Person'),
    ('Pet', 'Pet'),
    ('Place', 'Place'),
    ('Organization', 'School, club or business'),
    ('Vehicle', 'Vehicle'),
    ('Account', 'Account or policy'),
    ('Asset', 'Thing (boiler, laptop...)'),
  ];

  Future<void> _openAddSheet() async {
    final labelCtrl = TextEditingController();
    final notesCtrl = TextEditingController();
    String type =
        _selectedType != 'All' &&
            _addableTypes.any((t) => t.$1 == _selectedType)
        ? _selectedType
        : 'Person';
    String? error;
    bool saving = false;

    final added = await showKinbrainSheet<bool>(
      context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheet) => Padding(
          padding: EdgeInsets.fromLTRB(
            20,
            12,
            20,
            MediaQuery.of(ctx).viewInsets.bottom + 20,
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const KinbrainSheetHeader(title: 'Add to $kAppName'),
              const SizedBox(height: 8),
              DropdownButtonFormField<String>(
                key: const Key('brain_add_type_field'),
                initialValue: type,
                decoration: const InputDecoration(labelText: 'What is it?'),
                items: _addableTypes
                    .map(
                      (t) => DropdownMenuItem(value: t.$1, child: Text(t.$2)),
                    )
                    .toList(),
                onChanged: (v) => setSheet(() => type = v ?? 'Person'),
              ),
              const SizedBox(height: 10),
              TextField(
                key: const Key('brain_add_label_field'),
                controller: labelCtrl,
                textCapitalization: TextCapitalization.words,
                decoration: const InputDecoration(labelText: 'Name'),
              ),
              const SizedBox(height: 10),
              TextField(
                controller: notesCtrl,
                minLines: 1,
                maxLines: 4,
                decoration: const InputDecoration(
                  labelText: 'Notes (optional)',
                  hintText: 'e.g. Ella\'s best friend, mum is Sarah',
                ),
              ),
              if (error != null) ...[
                const SizedBox(height: 10),
                Text(error!, style: TextStyle(color: KinbrainColors.warning)),
              ],
              const SizedBox(height: 16),
              FilledButton(
                key: const Key('brain_add_save_button'),
                onPressed: saving
                    ? null
                    : () async {
                        final label = labelCtrl.text.trim();
                        if (label.isEmpty) {
                          setSheet(() => error = 'Give it a name.');
                          return;
                        }
                        final session = widget.controller.session;
                        if (session == null) return;
                        setSheet(() => saving = true);
                        try {
                          await widget.controller.api.createNode(
                            session.token,
                            type: type,
                            label: label,
                            notes: notesCtrl.text.trim(),
                          );
                          if (ctx.mounted) Navigator.of(ctx).pop(true);
                        } catch (e) {
                          setSheet(() {
                            saving = false;
                            error = friendlyApiMessage(e);
                          });
                        }
                      },
                child: Text(saving ? 'Adding…' : 'Add'),
              ),
            ],
          ),
        ),
      ),
    );
    if (added == true) await _load();
  }

  bool _matches(BrainNode n, String query) {
    if (_selectedType != 'All' && n.type != _selectedType) return false;
    if (query.isEmpty) return true;
    return n.label.toLowerCase().contains(query) ||
        n.props.values.any((v) => '$v'.toLowerCase().contains(query));
  }

  @override
  Widget build(BuildContext context) {
    final query = _searchCtrl.text.trim().toLowerCase();
    final snap = _snapshot;
    final allNodes = snap?.nodes ?? const <BrainNode>[];
    final filteredNodes = allNodes.where((n) => _matches(n, query)).toList()
      ..sort((a, b) => a.label.toLowerCase().compareTo(b.label.toLowerCase()));
    final present = allNodes.map((n) => n.type).toSet();
    final types = ['All', ..._typeOrder.where(present.contains)];
    final wide = MediaQuery.of(context).size.width >= kRailBreakpoint;
    final graph = _graphView ?? wide;

    return Scaffold(
      backgroundColor: Colors.transparent,
      floatingActionButton: FloatingActionButton.extended(
        key: const Key('brain_add_fab'),
        heroTag: 'brain_add_fab',
        backgroundColor: KinbrainColors.primary,
        foregroundColor: Colors.white,
        onPressed: _openAddSheet,
        icon: const Icon(Icons.add),
        label: const Text('Add'),
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(14, 10, 14, 6),
            child: Row(
              children: [
                Expanded(
                  child: TextField(
                    key: const Key('brain_search_field'),
                    controller: _searchCtrl,
                    onChanged: (_) => setState(() {}),
                    decoration: const InputDecoration(
                      prefixIcon: Icon(Icons.search),
                      hintText: 'Search people, pets, places…',
                    ),
                  ),
                ),
                const SizedBox(width: 10),
                SegmentedButton<bool>(
                  key: const Key('brain_view_toggle'),
                  showSelectedIcon: false,
                  segments: [
                    ButtonSegment(
                      value: false,
                      icon: const Icon(Icons.view_list_outlined),
                      // Icon-only on phones so the search keeps its room.
                      tooltip: wide ? null : 'List',
                      label: wide ? const Text('List') : null,
                    ),
                    ButtonSegment(
                      value: true,
                      icon: const Icon(Icons.hub_outlined),
                      tooltip: wide ? null : 'Graph',
                      label: wide ? const Text('Graph') : null,
                    ),
                  ],
                  selected: {graph},
                  onSelectionChanged: (v) =>
                      setState(() => _graphView = v.first),
                ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(14, 2, 14, 6),
            child: Align(
              alignment: Alignment.centerLeft,
              child: Wrap(
                spacing: 8,
                runSpacing: 4,
                children: [
                  for (final t in types)
                    ChoiceChip(
                      label: Text(t == 'All' ? 'All' : _typePlural(t)),
                      selected: _selectedType == t,
                      onSelected: (_) => setState(() => _selectedType = t),
                    ),
                ],
              ),
            ),
          ),
          Expanded(
            child: _loading && snap == null
                ? const Center(child: CircularProgressIndicator())
                : _error != null
                ? LoadErrorView(message: _error!, onRetry: _load)
                : graph
                ? Padding(
                    padding: const EdgeInsets.fromLTRB(14, 4, 14, 80),
                    child: Card(
                      clipBehavior: Clip.antiAlias,
                      child: allNodes.isEmpty
                          ? _emptyBrain()
                          : BrainGraph(
                              nodes: allNodes,
                              edges: snap?.edges ?? const [],
                              matches: (n) => _matches(n, query),
                              onOpen: _openEditNodeSheet,
                            ),
                    ),
                  )
                : RefreshIndicator(
                    onRefresh: _load,
                    child: ListView(
                      padding: const EdgeInsets.fromLTRB(14, 6, 14, 88),
                      children: [
                        if (allNodes.isEmpty)
                          _emptyBrain()
                        else if (filteredNodes.isEmpty)
                          Padding(
                            padding: const EdgeInsets.all(24),
                            child: Center(
                              child: Text(
                                'Nothing saved matches that.',
                                style: TextStyle(color: KinbrainColors.inkMuted),
                              ),
                            ),
                          )
                        else
                          ...filteredNodes.map(
                            (node) => Padding(
                              padding: const EdgeInsets.only(bottom: 8),
                              child: Card(
                                child: ListTile(
                                  leading: Icon(
                                    _typeIcon(node.type),
                                    color: brainTypeColor(node.type),
                                  ),
                                  title: Text(
                                    node.label,
                                    style: const TextStyle(
                                      fontWeight: FontWeight.w600,
                                    ),
                                  ),
                                  subtitle: Text(
                                    _summary(node, snap),
                                    maxLines: 2,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(
                                      fontSize: 13,
                                      color: KinbrainColors.inkMuted,
                                    ),
                                  ),
                                  trailing: Icon(
                                    Icons.chevron_right,
                                    color: KinbrainColors.inkMuted,
                                  ),
                                  onTap: () => _openEditNodeSheet(node),
                                ),
                              ),
                            ),
                          ),
                        if ((snap?.profiles.isNotEmpty ?? false) &&
                            _selectedType == 'All' &&
                            query.isEmpty) ...[
                          const SizedBox(height: 16),
                          const _SectionHeading('About your household'),
                          const SizedBox(height: 8),
                          ...snap!.profiles.map(
                            (p) => Padding(
                              padding: const EdgeInsets.only(bottom: 8),
                              child: Card(
                                child: Padding(
                                  padding: const EdgeInsets.all(14),
                                  child: Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      if (p.key != 'household') ...[
                                        Text(
                                          humanizeKey(p.key),
                                          style: TextStyle(
                                            fontSize: 13,
                                            fontWeight: FontWeight.w700,
                                            color: KinbrainColors.accent,
                                          ),
                                        ),
                                        const SizedBox(height: 4),
                                      ],
                                      Text(
                                        p.content,
                                        style: const TextStyle(
                                          fontSize: 14,
                                          height: 1.45,
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ],
                        if ((snap?.playbooks.isNotEmpty ?? false) &&
                            _selectedType == 'All' &&
                            query.isEmpty) ...[
                          const SizedBox(height: 16),
                          const _SectionHeading('Checklists'),
                          const SizedBox(height: 8),
                          ...snap!.playbooks.map(
                            (pb) => Padding(
                              padding: const EdgeInsets.only(bottom: 8),
                              child: Card(
                                child: Padding(
                                  padding: const EdgeInsets.all(14),
                                  child: Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      Text(
                                        pb.title,
                                        style: const TextStyle(
                                          fontWeight: FontWeight.w600,
                                        ),
                                      ),
                                      if (pb.body.isNotEmpty) ...[
                                        const SizedBox(height: 4),
                                        Text(
                                          pb.body,
                                          style: TextStyle(
                                            fontSize: 13,
                                            color: KinbrainColors.inkMuted,
                                          ),
                                        ),
                                      ],
                                    ],
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
          ),
        ],
      ),
    );
  }

  Widget _emptyBrain() => Padding(
    padding: const EdgeInsets.all(24),
    child: Center(
      child: Text(
        'Nothing saved yet. Tell $kAppName about your people, pets and places in Chat, and they show up here.',
        textAlign: TextAlign.center,
        style: TextStyle(color: KinbrainColors.inkMuted),
      ),
    ),
  );

  /// One useful line about a record: its notes, else its first detail, plus
  /// how many things it links to.
  String _summary(BrainNode node, BrainSnapshot? snap) {
    final parts = <String>[_typeName(node.type)];
    final notes = '${node.props['notes'] ?? ''}'.trim();
    if (notes.isNotEmpty) {
      parts.add(notes);
    } else {
      final detail = node.props.entries
          .where(
            (e) =>
                !e.key.startsWith('_') &&
                !lockedFileProps.contains(e.key) &&
                '${e.value}'.isNotEmpty,
          )
          .firstOrNull;
      if (detail != null) {
        parts.add('${humanizeKey(detail.key)} ${detail.value}');
      }
    }
    final links = (snap?.edges ?? const <BrainEdge>[])
        .where((e) => e.sourceId == node.id || e.targetId == node.id)
        .length;
    if (links > 0) parts.add(links == 1 ? '1 link' : '$links links');
    return parts.join(' · ');
  }
}

const _typeOrder = [
  'Person',
  'Pet',
  'Place',
  'Organization',
  'Vehicle',
  'Account',
  'Asset',
  'Document',
  'Item',
  'Project',
];

String _typeName(String type) => switch (type) {
  'Organization' => 'School, club or business',
  'Asset' => 'Thing',
  'Account' => 'Account or policy',
  _ => type,
};

String _typePlural(String type) => switch (type) {
  'Person' => 'People',
  'Organization' => 'Groups',
  'Asset' => 'Things',
  'Account' => 'Accounts',
  _ => '${type}s',
};

IconData _typeIcon(String type) => switch (type) {
  'Person' => Icons.person_outline,
  'Pet' => Icons.pets_outlined,
  'Place' => Icons.place_outlined,
  'Organization' => Icons.school_outlined,
  'Vehicle' => Icons.directions_car_outlined,
  'Account' => Icons.receipt_long_outlined,
  'Asset' => Icons.home_repair_service_outlined,
  'Document' => Icons.description_outlined,
  'Project' => Icons.folder_outlined,
  _ => Icons.category_outlined,
};

const _acronyms = {
  'mot': 'MOT',
  'nhs': 'NHS',
  'dob': 'Date of birth',
  'id': 'ID',
  'ni': 'NI',
  'vin': 'VIN',
};

/// "mot_due" -> "MOT due", "renews" -> "Renews".
String humanizeKey(String key) {
  final words = key
      .replaceAllMapped(RegExp(r'([a-z])([A-Z])'), (m) => '${m[1]} ${m[2]}')
      .split(RegExp(r'[_\s-]+'))
      .where((w) => w.isNotEmpty)
      .map((w) => _acronyms[w.toLowerCase()] ?? w.toLowerCase())
      .toList();
  if (words.isEmpty) return key;
  final first = words.first;
  words[0] = first == first.toUpperCase()
      ? first
      : first[0].toUpperCase() + first.substring(1);
  return words.join(' ');
}

/// Words for a link read from the other end, e.g. Ella's side of
/// "Tessa PARENT_OF Ella" is "child of".
String _inverseWords(String relation) => switch (relation) {
  'PARENT_OF' => 'child of',
  'OWNS' => 'owned by',
  'ATTENDS' => 'attended by',
  'WORKS_AT' => 'employs',
  'ENROLLED_AT' => 'has enrolled',
  'CARES_FOR' => 'cared for by',
  'COVERS' => 'covered by',
  'INSURED_BY' => 'insures',
  'SERVICED_BY' => 'services',
  'BILLED_BY' => 'bills',
  'LIVES_AT' => 'home of',
  'ASSIGNED_TO' => 'has assigned',
  _ => relationWords(relation),
};

class _SectionHeading extends StatelessWidget {
  const _SectionHeading(this.text);
  final String text;

  @override
  Widget build(BuildContext context) => Semantics(
    header: true,
    child: Text(
      text,
      style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
    ),
  );
}
