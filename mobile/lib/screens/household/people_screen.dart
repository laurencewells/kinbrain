import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../net/admin_models.dart';
import '../../net/api_client.dart';
import '../../state/app_controller.dart';
import '../../theme/kinbrain_theme.dart';
import 'admin_load.dart';
import 'people_grouping.dart';

const _roles = ['admin', 'member', 'child'];

class PeopleScreen extends StatefulWidget {
  const PeopleScreen({super.key, required this.controller});

  final AppController controller;

  @override
  State<PeopleScreen> createState() => _PeopleScreenState();
}

class _PeopleScreenState extends State<PeopleScreen> {
  late Future<PeopleDirectory> _future;

  String get _token => widget.controller.session!.token;

  @override
  void initState() {
    super.initState();
    _future = widget.controller.adminApi!.getPeople(_token);
  }

  void _reload() {
    setState(() {
      _future = widget.controller.adminApi!.getPeople(_token);
    });
  }

  void _toast(String text) {
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
  }

  /// Runs an admin call, then reloads; shows the friendly message on failure.
  Future<void> _act(Future<void> Function() call) async {
    try {
      await call();
    } catch (error) {
      if (mounted) _toast(friendlyApiMessage(error));
    }
    if (mounted) _reload();
  }

  Future<void> _showCode(String code) {
    return showDialog<void>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Invite code'),
        content: Semantics(
          label: code,
          excludeSemantics: true,
          child: SelectableText(
            code,
            style: const TextStyle(
              fontSize: 24,
              fontWeight: FontWeight.w700,
              letterSpacing: 2,
            ),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () async {
              await Clipboard.setData(ClipboardData(text: code));
              if (context.mounted) Navigator.of(context).pop();
            },
            child: const Text('Copy'),
          ),
          TextButton(
            onPressed: () => Navigator.of(context).pop(),
            child: const Text('Done'),
          ),
        ],
      ),
    );
  }

  Future<void> _addSomeone() async {
    final input = await showDialog<_NewPerson>(
      context: context,
      builder: (context) => const _AddPersonDialog(),
    );
    if (input == null) return;
    try {
      final result = await widget.controller.adminApi!.addMember(
        _token,
        name: input.name,
        email: input.email,
        role: input.role,
        inviteCode: input.inviteCode,
      );
      if (!mounted) return;
      _reload();
      final invite = result.invite;
      if (invite != null) {
        await _showCode(invite.code);
      } else {
        _toast('Added ${result.name}.');
      }
    } catch (error) {
      if (mounted) _toast(friendlyApiMessage(error));
    }
  }

  Future<void> _newInvite() async {
    var role = 'member';
    final picked = await showDialog<String>(
      context: context,
      builder: (context) => StatefulBuilder(
        builder: (context, setLocal) => AlertDialog(
          title: const Text('New invite code'),
          content: DropdownButtonFormField<String>(
            initialValue: role,
            decoration: const InputDecoration(labelText: 'Role'),
            items: [
              for (final r in _roles)
                DropdownMenuItem(value: r, child: Text(r)),
            ],
            onChanged: (v) => setLocal(() => role = v ?? role),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(context).pop(),
              child: const Text('Cancel'),
            ),
            FilledButton(
              key: const Key('invite_create_button'),
              onPressed: () => Navigator.of(context).pop(role),
              child: const Text('Create'),
            ),
          ],
        ),
      ),
    );
    if (picked == null) return;
    try {
      final invite = await widget.controller.adminApi!.createInvite(
        _token,
        picked,
      );
      if (!mounted) return;
      _reload();
      await _showCode(invite.code);
    } catch (error) {
      if (mounted) _toast(friendlyApiMessage(error));
    }
  }

  Future<void> _addSignIn(List<PersonOption> people) async {
    final input = await showDialog<_NewSignIn>(
      context: context,
      builder: (context) => _AddSignInDialog(people: people),
    );
    if (input == null) return;
    await _act(
      () => widget.controller.adminApi!.upsertPortalUser(
        _token,
        email: input.email,
        role: input.role,
        label: input.label,
        personId: input.personId,
      ),
    );
  }

  Future<void> _removeSignIn(PortalUser u) async {
    final ok = await confirmAdminAction(
      context,
      title: 'Remove app sign-in?',
      body: '${u.email} will no longer be able to sign in to the app.',
      action: 'Remove',
    );
    if (!ok) return;
    await _act(() => widget.controller.adminApi!.deletePortalUser(_token, u.email));
  }

  Widget? _signInTrailing(PortalUser u) {
    final ownEmail = widget.controller.session?.email.trim().toLowerCase();
    if (ownEmail == u.email.trim().toLowerCase()) return null;
    return TextButton(
      key: Key('signin_remove_${u.email}'),
      onPressed: () => _removeSignIn(u),
      child: const Text('Remove'),
    );
  }

  Widget _memberTile(Member m, List<PersonOption> people) {
    final api = widget.controller.adminApi!;
    final active = m.status == 'active';
    final name = m.label ?? channelLabel(m.key);
    return ListTile(
      dense: true,
      title: Text(channelLabel(m.key)),
      subtitle: Text(_roleWord(m.role)),
      trailing: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          ExcludeSemantics(
            child: Text(
              active ? 'Active' : 'Paused',
              style: TextStyle(fontSize: 13, color: KinbrainColors.inkMuted),
            ),
          ),
          Semantics(
            label: 'Active: $name',
            child: Switch(
              key: Key('member_active_${m.key}'),
              value: active,
              onChanged: (v) async {
                if (!v) {
                  final ok = await confirmAdminAction(
                    context,
                    title: 'Pause $name?',
                    body:
                        "$name won't be able to message $kAppName until you turn this back on.",
                    action: 'Pause',
                  );
                  if (!ok) return;
                }
                await _act(() => api.setMemberActive(_token, m.key, v));
              },
            ),
          ),
          PopupMenuButton<String>(
            key: Key('member_menu_${m.key}'),
            tooltip: 'Actions for ${m.label ?? m.key}',
            onSelected: (value) async {
              if (value == 'edit') {
                await _editMember(m, people);
              } else if (value == 'remove') {
                final ok = await confirmAdminAction(
                  context,
                  title: 'Remove ${m.label ?? m.key}?',
                  body: 'They will no longer be able to use $kAppName.',
                  action: 'Remove',
                );
                if (ok) await _act(() => api.removeMember(_token, m.key));
              } else {
                await _act(() => api.updateMember(_token, m.key, role: value));
              }
            },
            itemBuilder: (context) => [
              PopupMenuItem(
                key: Key('member_edit_${m.key}'),
                value: 'edit',
                child: const Text('Edit'),
              ),
              for (final r in _roles)
                if (r != m.role)
                  PopupMenuItem(
                    key: Key('member_role_${r}_${m.key}'),
                    value: r,
                    child: Text('Make $r'),
                  ),
              PopupMenuItem(
                key: Key('member_remove_${m.key}'),
                value: 'remove',
                child: const Text('Remove'),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _personCard(PersonGroup g, List<PersonOption> people) {
    final linked = g.personId != null;
    return Card(
      key: Key('person_card_${g.personId ?? g.key}'),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 8),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      g.name,
                      style: const TextStyle(
                        fontSize: 16,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                  Text(
                    _roleWord(g.role),
                    style: TextStyle(
                      fontSize: 13,
                      color: KinbrainColors.inkMuted,
                    ),
                  ),
                  const SizedBox(width: 8),
                  Text(
                    linked ? 'Linked' : 'Not linked',
                    style: TextStyle(
                      fontSize: 13,
                      color: linked
                          ? KinbrainColors.inkMuted
                          : Theme.of(context).colorScheme.error,
                    ),
                  ),
                ],
              ),
            ),
            if (g.email != null && !g.signIns.any((u) => u.email == g.email))
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 2, 16, 0),
                child: Text(
                  g.email!,
                  style: TextStyle(fontSize: 13, color: KinbrainColors.inkMuted),
                ),
              ),
            for (final m in g.chats) _memberTile(m, people),
            for (final u in g.signIns)
              ListTile(
                dense: true,
                title: Text(u.email),
                subtitle: Text('App sign-in • ${_roleWord(u.role)}'),
                trailing: _signInTrailing(u),
              ),
          ],
        ),
      ),
    );
  }

  Future<void> _editMember(Member m, List<PersonOption> people) async {
    final name = TextEditingController(text: m.label ?? '');
    final email = TextEditingController(text: m.email ?? '');
    var role = m.role;
    var personId = m.personId ?? '';
    final options = [
      ...people,
      if (personId.isNotEmpty && !people.any((p) => p.id == personId))
        PersonOption(id: personId, label: personId),
    ];
    final save = await showDialog<bool>(
      context: context,
      builder: (context) => StatefulBuilder(
        builder: (context, setLocal) => AlertDialog(
          title: Text('Edit ${channelLabel(m.key)}'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                TextField(
                  key: const Key('member_edit_name'),
                  controller: name,
                  decoration: const InputDecoration(labelText: 'Display name'),
                  onChanged: (_) => setLocal(() {}),
                ),
                const SizedBox(height: 12),
                DropdownButtonFormField<String>(
                  key: const Key('member_edit_role'),
                  initialValue: role,
                  decoration: const InputDecoration(labelText: 'Role'),
                  items: [
                    for (final r in _roles)
                      DropdownMenuItem(value: r, child: Text(_roleWord(r))),
                  ],
                  onChanged: (v) => role = v ?? role,
                ),
                const SizedBox(height: 12),
                DropdownButtonFormField<String>(
                  key: const Key('member_edit_person'),
                  initialValue: personId,
                  isExpanded: true,
                  decoration: const InputDecoration(labelText: 'Person'),
                  items: [
                    const DropdownMenuItem(value: '', child: Text('None')),
                    for (final p in options)
                      DropdownMenuItem(
                        value: p.id,
                        child: Text(
                          options.where((o) => o.label == p.label).length > 1
                              ? '${p.label} (${p.id})'
                              : p.label,
                        ),
                      ),
                  ],
                  onChanged: (v) => personId = v ?? '',
                ),
                const SizedBox(height: 12),
                TextField(
                  key: const Key('member_edit_email'),
                  controller: email,
                  keyboardType: TextInputType.emailAddress,
                  decoration: const InputDecoration(
                    labelText: 'Email (links their app sign-in)',
                  ),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(context).pop(false),
              child: const Text('Cancel'),
            ),
            FilledButton(
              key: const Key('member_edit_save'),
              onPressed: name.text.trim().isEmpty
                  ? null
                  : () => Navigator.of(context).pop(true),
              child: const Text('Save'),
            ),
          ],
        ),
      ),
    );
    final label = name.text.trim();
    final mail = email.text.trim();
    // Not disposed here: the dialog may still be animating out.
    if (save != true || !mounted) return;
    await _act(
      () => widget.controller.adminApi!.updateMember(
        _token,
        m.key,
        label: label,
        role: role,
        personId: personId,
        email: mail,
      ),
    );
  }

  Widget _heading(String text) => Padding(
    padding: const EdgeInsets.fromLTRB(4, 16, 4, 4),
    child: Text(
      text,
      style: TextStyle(
        fontSize: 12,
        fontWeight: FontWeight.w600,
        color: KinbrainColors.inkMuted,
      ),
    ),
  );

  Widget _body(PeopleDirectory data) {
    final api = widget.controller.adminApi!;
    return ListView(
      padding: EdgeInsets.fromLTRB(
        16,
        16,
        16,
        16 + MediaQuery.paddingOf(context).bottom,
      ),
      children: [
        Row(
          children: [
            Expanded(
              child: FilledButton(
                key: const Key('people_add_button'),
                onPressed: _addSomeone,
                child: const Text('Add someone'),
              ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: OutlinedButton(
                key: const Key('people_invite_button'),
                onPressed: _newInvite,
                child: const Text('New invite code'),
              ),
            ),
          ],
        ),
        _heading('Members'),
        if (data.members.isEmpty)
          const ListTile(title: Text('No members yet.')),
        for (final g in groupPeople(data)) _personCard(g, data.peopleNodes),
        _heading('Pending invites'),
        if (data.invites.isEmpty)
          const ListTile(title: Text('No pending invites.')),
        for (final i in data.invites)
          Card(
            child: ListTile(
              title: Text(i.code),
              subtitle: Text(i.role),
              trailing: TextButton(
                key: Key('invite_cancel_${i.code}'),
                onPressed: () async {
                  final ok = await confirmAdminAction(
                    context,
                    title: 'Cancel invite?',
                    body: 'The code ${i.code} will stop working.',
                    action: 'Cancel invite',
                  );
                  if (ok) await _act(() => api.cancelInvite(_token, i.code));
                },
                child: const Text('Cancel'),
              ),
            ),
          ),
        Row(
          children: [
            Expanded(child: _heading('Web and app sign-ins')),
            TextButton.icon(
              key: const Key('people_add_signin_button'),
              onPressed: () => _addSignIn(data.peopleNodes),
              icon: const Icon(Icons.person_add_outlined, size: 18),
              label: const Text('Add sign-in'),
            ),
          ],
        ),
        if (data.portalUsers.isEmpty)
          const ListTile(title: Text('Nobody signs in on the web or app yet.')),
        for (final u in ungroupedSignIns(data))
          Card(
            child: ListTile(
              title: Text(u.email),
              subtitle: u.personId == null
                  ? Text(
                      'Not linked to a person — edit their chat and add this email',
                      key: Key('signin_unlinked_${u.email}'),
                      style: TextStyle(
                        color: Theme.of(context).colorScheme.error,
                      ),
                    )
                  : Text(u.label == null ? u.role : '${u.label} • ${u.role}'),
              leading: u.personId == null
                  ? Icon(
                      Icons.warning_amber_rounded,
                      color: Theme.of(context).colorScheme.error,
                    )
                  : null,
              trailing: _signInTrailing(u),
            ),
          ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('People')),
      body: AdminLoad<PeopleDirectory>(
        future: _future,
        builder: _body,
        onRetry: _reload,
      ),
    );
  }
}

class _NewPerson {
  const _NewPerson({
    required this.name,
    required this.role,
    required this.inviteCode,
    this.email,
  });

  final String name;
  final String role;
  final bool inviteCode;
  final String? email;
}

class _AddPersonDialog extends StatefulWidget {
  const _AddPersonDialog();

  @override
  State<_AddPersonDialog> createState() => _AddPersonDialogState();
}

class _AddPersonDialogState extends State<_AddPersonDialog> {
  final _name = TextEditingController();
  final _email = TextEditingController();
  String _role = 'member';
  bool _inviteCode = false;
  String? _nameError;

  @override
  void dispose() {
    _name.dispose();
    _email.dispose();
    super.dispose();
  }

  void _submit() {
    final name = _name.text.trim();
    if (name.isEmpty) {
      setState(() => _nameError = 'Enter a name');
      return;
    }
    String? orNull(String v) => v.trim().isEmpty ? null : v.trim();
    Navigator.of(context).pop(
      _NewPerson(
        name: name,
        email: orNull(_email.text),
        role: _role,
        inviteCode: _inviteCode,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Add someone'),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextField(
              key: const Key('add_name_field'),
              controller: _name,
              decoration: InputDecoration(
                labelText: 'Name',
                errorText: _nameError,
              ),
            ),
            TextField(
              key: const Key('add_email_field'),
              controller: _email,
              keyboardType: TextInputType.emailAddress,
              decoration: const InputDecoration(
                labelText: 'Email (lets them sign in to the app)',
              ),
            ),
            const SizedBox(height: 8),
            DropdownButtonFormField<String>(
              initialValue: _role,
              decoration: const InputDecoration(labelText: 'Role'),
              items: [
                for (final r in _roles)
                  DropdownMenuItem(value: r, child: Text(r)),
              ],
              onChanged: (v) => setState(() => _role = v ?? _role),
            ),
            CheckboxListTile(
              key: const Key('add_invite_checkbox'),
              contentPadding: EdgeInsets.zero,
              value: _inviteCode,
              onChanged: (v) => setState(() => _inviteCode = v ?? false),
              title: const Text('Also make a chat invite code'),
              subtitle: const Text(
                'Optional Telegram link. Note: Telegram bots are not end-to-end encrypted.',
                style: TextStyle(fontSize: 12),
              ),
            ),
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('Cancel'),
        ),
        FilledButton(
          key: const Key('add_submit_button'),
          onPressed: _submit,
          child: const Text('Add'),
        ),
      ],
    );
  }
}

class _NewSignIn {
  const _NewSignIn({
    required this.email,
    required this.role,
    this.label,
    this.personId,
  });

  final String email;
  final String role;
  final String? label;
  final String? personId;
}

class _AddSignInDialog extends StatefulWidget {
  const _AddSignInDialog({required this.people});

  final List<PersonOption> people;

  @override
  State<_AddSignInDialog> createState() => _AddSignInDialogState();
}

class _AddSignInDialogState extends State<_AddSignInDialog> {
  final _email = TextEditingController();
  final _label = TextEditingController();
  String _role = 'member';
  String _personId = '';
  String? _emailError;

  @override
  void dispose() {
    _email.dispose();
    _label.dispose();
    super.dispose();
  }

  void _submit() {
    final raw = _email.text.trim().toLowerCase();
    if (!raw.contains('@') || !raw.contains('.')) {
      setState(() => _emailError = 'Enter a valid email');
      return;
    }
    final label = _label.text.trim();
    Navigator.of(context).pop(
      _NewSignIn(
        email: raw,
        role: _role,
        label: label.isEmpty ? null : label,
        personId: _personId.isEmpty ? null : _personId,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Add app sign-in'),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextField(
              key: const Key('signin_add_email'),
              controller: _email,
              keyboardType: TextInputType.emailAddress,
              decoration: InputDecoration(
                labelText: 'Email address',
                errorText: _emailError,
              ),
            ),
            const SizedBox(height: 10),
            TextField(
              key: const Key('signin_add_label'),
              controller: _label,
              decoration: const InputDecoration(labelText: 'Name (optional)'),
            ),
            const SizedBox(height: 10),
            DropdownButtonFormField<String>(
              key: const Key('signin_add_role'),
              initialValue: _role,
              decoration: const InputDecoration(labelText: 'Role'),
              items: const [
                DropdownMenuItem(value: 'member', child: Text('Member')),
                DropdownMenuItem(value: 'admin', child: Text('Admin')),
              ],
              onChanged: (v) => setState(() => _role = v ?? _role),
            ),
            if (widget.people.isNotEmpty) ...[
              const SizedBox(height: 10),
              DropdownButtonFormField<String>(
                key: const Key('signin_add_person'),
                initialValue: _personId,
                decoration: const InputDecoration(
                  labelText: 'Link to person (optional)',
                ),
                items: [
                  const DropdownMenuItem(
                    value: '',
                    child: Text('Not linked yet'),
                  ),
                  for (final p in widget.people)
                    DropdownMenuItem(value: p.id, child: Text(p.label)),
                ],
                onChanged: (v) => setState(() => _personId = v ?? ''),
              ),
            ],
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('Cancel'),
        ),
        FilledButton(
          key: const Key('signin_add_submit'),
          onPressed: _submit,
          child: const Text('Add'),
        ),
      ],
    );
  }
}

String _roleWord(String role) => switch (role) {
  'admin' => 'Admin',
  'child' => 'Child',
  _ => 'Member',
};
