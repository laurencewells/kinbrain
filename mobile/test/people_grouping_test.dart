import 'package:flutter_test/flutter_test.dart';
import 'package:kinbrain_mobile/net/admin_models.dart';
import 'package:kinbrain_mobile/screens/household/people_grouping.dart';

PeopleDirectory _dir({
  List<Member> members = const [],
  List<PortalUser> portalUsers = const [],
  List<PersonOption> peopleNodes = const [],
}) => PeopleDirectory(
  members: members,
  invites: const [],
  portalUsers: portalUsers,
  peopleNodes: peopleNodes,
);

Member _m(
  String key, {
  String role = 'member',
  String? label,
  String? personId,
  String? email,
}) => Member(
  key: key,
  role: role,
  status: 'active',
  label: label,
  personId: personId,
  email: email,
);

PortalUser _u(String email, {String? personId}) => PortalUser(
  email: email,
  role: 'member',
  status: 'active',
  personId: personId,
);

void main() {
  test("groups a person's multiple chats into one card", () {
    final groups = groupPeople(
      _dir(
        members: [
          _m('telegram:9082', label: 'Beth', personId: 'person:beth'),
          _m('telegram:9083', label: 'Beth H', personId: 'person:beth'),
        ],
        peopleNodes: const [
          PersonOption(id: 'person:beth', label: 'Beth Harper'),
        ],
      ),
    );
    expect(groups, hasLength(1));
    expect(groups.single.name, 'Beth Harper');
    expect(groups.single.personId, 'person:beth');
    expect(groups.single.chats, hasLength(2));
  });

  test('admin on any chat makes the card admin', () {
    final groups = groupPeople(
      _dir(
        members: [
          _m('telegram:1', personId: 'person:l'),
          _m('telegram:2', role: 'admin', personId: 'person:l'),
        ],
      ),
    );
    expect(groups.single.role, 'admin');
  });

  test('unknown personId falls back to chat label', () {
    final groups = groupPeople(
      _dir(
        members: [_m('telegram:1', label: 'Ghost', personId: 'person:ghost')],
      ),
    );
    expect(groups.single.name, 'Ghost');
  });

  test('no label and no person falls back to the channel name', () {
    final groups = groupPeople(_dir(members: [_m('telegram:1')]));
    expect(groups.single.name, 'Telegram');
  });

  test(
    'unlinked rows group by label ignoring case, different labels stay apart',
    () {
      final groups = groupPeople(
        _dir(
          members: [
            _m('telegram:1', label: 'Beth'),
            _m('telegram:2', label: 'beth '),
            _m('telegram:3', label: 'Viv'),
          ],
        ),
      );
      expect(groups, hasLength(2));
      expect(groups.first.chats, hasLength(2));
      expect(groups.first.personId, isNull);
    },
  );

  test('card email is the first chat email found', () {
    final groups = groupPeople(
      _dir(
        members: [
          _m('telegram:1', personId: 'person:l'),
          _m('telegram:2', personId: 'person:l', email: 'l@x.example'),
        ],
      ),
    );
    expect(groups.single.email, 'l@x.example');
  });

  test('sign-ins attach to their person; others are ungrouped', () {
    final dir = _dir(
      members: [_m('telegram:1', personId: 'person:beth')],
      portalUsers: [
        _u('a@x', personId: 'person:beth'),
        _u('b@x'),
        _u('c@x', personId: 'person:nochats'),
      ],
    );
    final groups = groupPeople(dir);
    expect(groups.single.signIns.map((u) => u.email), ['a@x']);
    expect(ungroupedSignIns(dir).map((u) => u.email), ['b@x', 'c@x']);
  });
}
