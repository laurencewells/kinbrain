import 'package:flutter/material.dart';

import '../../net/api_client.dart';
import '../../theme/kinbrain_theme.dart';

/// Shows a spinner while [future] loads the first time (later reloads keep
/// the previous data on screen), then [builder]; on error shows the
/// friendly message with a Retry button. Used by every admin screen.
class AdminLoad<T> extends StatelessWidget {
  const AdminLoad({
    super.key,
    required this.future,
    required this.builder,
    required this.onRetry,
  });

  final Future<T> future;
  final Widget Function(T data) builder;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<T>(
      future: future,
      builder: (context, snapshot) {
        final loading = snapshot.connectionState != ConnectionState.done;
        // Reloading: keep showing the previous data instead of a spinner.
        if (loading && snapshot.hasData) return builder(snapshot.data as T);
        if (loading) return const Center(child: CircularProgressIndicator());
        if (snapshot.hasError) {
          return Center(
            child: Padding(
              padding: const EdgeInsets.all(24),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    friendlyApiMessage(snapshot.error!),
                    key: const Key('admin_error'),
                    textAlign: TextAlign.center,
                    style: TextStyle(color: KinbrainColors.warning),
                  ),
                  const SizedBox(height: 12),
                  OutlinedButton(
                    onPressed: onRetry,
                    child: const Text('Retry'),
                  ),
                ],
              ),
            ),
          );
        }
        return builder(snapshot.data as T);
      },
    );
  }
}

/// Confirm dialog for destructive admin actions. The action button has key
/// `confirm_yes`; returns true only if it is pressed.
Future<bool> confirmAdminAction(
  BuildContext context, {
  required String title,
  required String body,
  required String action,
}) async {
  final ok = await showDialog<bool>(
    context: context,
    builder: (context) => AlertDialog(
      title: Text(title),
      content: Text(body),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(false),
          child: const Text('Keep'),
        ),
        FilledButton(
          key: const Key('confirm_yes'),
          style: kinbrainDestructiveStyle(),
          onPressed: () => Navigator.of(context).pop(true),
          child: Text(action),
        ),
      ],
    ),
  );
  return ok == true;
}
