import '../../net/admin_models.dart';

/// One household person on the People screen: their chats and app sign-ins.
class PersonGroup {
  PersonGroup({
    required this.key,
    required this.name,
    required this.personId,
    required this.role,
    required this.email,
    required this.chats,
    required this.signIns,
  });

  /// Stable and unique per card: `pid:<id>`, `name:<label>` or `key:<chat key>`.
  final String key;
  final String name;
  final String? personId;
  final String role;
  final String? email;
  final List<Member> chats;
  final List<PortalUser> signIns;
}

/// Groups chat memberships per person, as the old web portal did: by linked
/// person first, else by display name (case-insensitive), else by chat key.
List<PersonGroup> groupPeople(PeopleDirectory dir) {
  final names = {for (final p in dir.peopleNodes) p.id: p.label};
  final order = <String>[];
  final chatsByKey = <String, List<Member>>{};
  for (final m in dir.members) {
    final label = (m.label ?? '').trim().toLowerCase();
    final key = m.personId != null
        ? 'pid:${m.personId}'
        : label.isNotEmpty
        ? 'name:$label'
        : 'key:${m.key}';
    if (!chatsByKey.containsKey(key)) order.add(key);
    (chatsByKey[key] ??= []).add(m);
  }
  return [
    for (final key in order)
      _group(key, chatsByKey[key]!, names, dir.portalUsers),
  ];
}

PersonGroup _group(
  String key,
  List<Member> chats,
  Map<String, String> names,
  List<PortalUser> portalUsers,
) {
  final first = chats.first;
  final personId = first.personId;
  final label = (first.label ?? '').trim();
  return PersonGroup(
    key: key,
    name:
        (personId != null ? names[personId] : null) ??
        (label.isNotEmpty ? label : channelLabel(first.key)),
    personId: personId,
    role: chats.any((m) => m.role == 'admin') ? 'admin' : first.role,
    email: chats.map((m) => m.email).whereType<String>().firstOrNull,
    chats: chats,
    signIns: personId == null
        ? const []
        : portalUsers.where((u) => u.personId == personId).toList(),
  );
}

/// Sign-ins that no person card shows: unlinked, or linked to someone with no chats.
List<PortalUser> ungroupedSignIns(PeopleDirectory dir) {
  final shown = {
    for (final m in dir.members)
      if (m.personId != null) m.personId!,
  };
  return dir.portalUsers
      .where((u) => u.personId == null || !shown.contains(u.personId))
      .toList();
}

/// "telegram:111111" -> "Telegram", "email:a@b" -> "a@b".
String channelLabel(String key) {
  final i = key.indexOf(':');
  if (i < 0) return key;
  final channel = key.substring(0, i);
  final id = key.substring(i + 1);
  return switch (channel) {
    'telegram' => 'Telegram',
    'email' => id,
    'mobile' => 'App',
    _ => channel[0].toUpperCase() + channel.substring(1),
  };
}
