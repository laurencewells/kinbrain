import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kinbrain_mobile/net/models.dart';
import 'package:kinbrain_mobile/net/session_storage.dart';
import 'package:kinbrain_mobile/screens/todos/todos_screen.dart';
import 'package:kinbrain_mobile/state/app_controller.dart';

import 'fake_kinbrain_api.dart';

Future<(FakeKinbrainApi, AppController)> _signedIn() async {
  final api = FakeKinbrainApi();
  final controller = AppController(api: api, storage: MemorySessionStorage());
  await controller.init();
  await controller.verifyLoginCode('a@example.com', '123456');
  return (api, controller);
}

Widget _host(Widget child) => MaterialApp(home: Scaffold(body: child));

Checkbox _box(WidgetTester tester, String id) =>
    tester.widget<Checkbox>(find.byKey(Key('todo_check_$id')));

void main() {
  testWidgets('ticking a to-do shows the tick before the server answers', (
    tester,
  ) async {
    final (api, controller) = await _signedIn();
    api.completeGate = Completer<void>();
    await tester.pumpWidget(_host(TodosScreen(controller: controller)));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('todo_check_todo:1')));
    await tester.pump();

    expect(_box(tester, 'todo:1').value, isTrue);
    expect(find.text('Done: Book MOT for Volvo'), findsOneWidget);
    expect(find.byType(CircularProgressIndicator), findsNothing);

    api.completeGate!.complete();
    await tester.pump(kTodoLinger + const Duration(milliseconds: 100));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('todo_check_todo:1')), findsNothing);
    expect(api.completedTodos, ['todo:1']);
  });

  testWidgets('Undo brings a ticked to-do back and reopens it', (tester) async {
    final (api, controller) = await _signedIn();
    await tester.pumpWidget(_host(TodosScreen(controller: controller)));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('todo_check_todo:1')));
    await tester.pump(const Duration(milliseconds: 800));
    tester.widget<SnackBarAction>(find.byType(SnackBarAction)).onPressed();
    await tester.pump(kTodoLinger + const Duration(milliseconds: 100));
    await tester.pumpAndSettle();

    expect(api.reopenedTodos, ['todo:1']);
    expect(_box(tester, 'todo:1').value, isFalse);
  });

  testWidgets('a failed tick puts the row back and says so', (tester) async {
    final (api, controller) = await _signedIn();
    api.failComplete = true;
    await tester.pumpWidget(_host(TodosScreen(controller: controller)));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('todo_check_todo:1')));
    await tester.pump(kTodoLinger + const Duration(milliseconds: 100));
    await tester.pumpAndSettle();

    expect(_box(tester, 'todo:1').value, isFalse);
    expect(find.textContaining("Couldn't save that."), findsOneWidget);
  });

  testWidgets('a to-do can be given to a member, who are the only choices', (
    tester,
  ) async {
    final (api, controller) = await _signedIn();
    await tester.pumpWidget(_host(TodosScreen(controller: controller)));
    await tester.pumpAndSettle();

    await tester.tap(find.text('Book MOT for Volvo'));
    await tester.pumpAndSettle();
    expect(find.text('Whole household'), findsOneWidget);
    expect(find.text('Ella'), findsNothing); // a Person, but no account
    await tester.tap(find.byKey(const Key('todo_for_person:leo')));
    await tester.tap(find.byKey(const Key('todo_save_button')));
    await tester.pumpAndSettle();

    expect(api.todoUpdates.single['assignee'], 'person:leo');
    expect(find.text('Leo'), findsOneWidget);
  });

  testWidgets('Mark done in the editor completes the to-do', (tester) async {
    final (api, controller) = await _signedIn();
    await tester.pumpWidget(_host(TodosScreen(controller: controller)));
    await tester.pumpAndSettle();

    await tester.tap(find.text('Book MOT for Volvo'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('todo_mark_done_button')));
    await tester.pump(kTodoLinger + const Duration(milliseconds: 100));
    await tester.pumpAndSettle();

    expect(api.completedTodos, ['todo:1']);
  });

  testWidgets('overdue to-dos say so and sort first', (tester) async {
    final (api, controller) = await _signedIn();
    api.todos = const [
      TodoItem(
        id: 'todo:later',
        title: 'Later thing',
        priority: 'normal',
        status: 'open',
        dueDate: '2099-01-01',
      ),
      TodoItem(
        id: 'todo:late',
        title: 'Late thing',
        priority: 'normal',
        status: 'open',
        dueDate: '2020-01-01',
      ),
    ];
    await tester.pumpWidget(_host(TodosScreen(controller: controller)));
    await tester.pumpAndSettle();

    expect(find.textContaining('Overdue'), findsOneWidget);
    final late = tester.getTopLeft(find.text('Late thing')).dy;
    final later = tester.getTopLeft(find.text('Later thing')).dy;
    expect(late, lessThan(later));
  });
}
