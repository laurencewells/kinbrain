import 'package:flutter/material.dart';

import '../theme/kinbrain_theme.dart';
import '../theme/layout.dart';

/// What a screen shows when its list fails to load.
///
/// Phone width (below [kRailBreakpoint]): the message, and pulling down
/// retries. Wider screens, usually a browser with a mouse where pulling
/// down isn't possible: the message and a Retry button.
///
/// Set [pullHandledByParent] when the screen already wraps this view in its
/// own pull-to-refresh scroll view; then on a phone only the message shows.
class LoadErrorView extends StatelessWidget {
  const LoadErrorView({
    super.key,
    required this.message,
    required this.onRetry,
    this.pullHandledByParent = false,
  });

  final String message;
  final Future<void> Function() onRetry;
  final bool pullHandledByParent;

  @override
  Widget build(BuildContext context) {
    // Its own node, so screen readers (and tests) find the message itself
    // rather than as the name of the whole screen.
    final text = Semantics(
      container: true,
      child: Text(
        message,
        textAlign: TextAlign.center,
        style: TextStyle(color: KinbrainColors.warning),
      ),
    );
    final wide = MediaQuery.sizeOf(context).width >= kRailBreakpoint;

    if (wide) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              text,
              const SizedBox(height: 12),
              OutlinedButton(onPressed: onRetry, child: const Text('Retry')),
            ],
          ),
        ),
      );
    }

    if (pullHandledByParent) return text;

    return RefreshIndicator(
      onRefresh: onRetry,
      child: LayoutBuilder(
        builder: (context, constraints) => ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          children: [
            ConstrainedBox(
              constraints: BoxConstraints(minHeight: constraints.maxHeight),
              child: Center(
                child: Padding(
                  padding: const EdgeInsets.all(24),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      text,
                      const SizedBox(height: 8),
                      Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(
                            Icons.arrow_downward,
                            size: 16,
                            color: KinbrainColors.inkMuted,
                          ),
                          const SizedBox(width: 6),
                          Text(
                            'Pull down to try again',
                            style: TextStyle(color: KinbrainColors.inkMuted),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
