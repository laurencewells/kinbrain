import 'package:flutter/material.dart';

/// Below this width: phone layout (bottom bar). At or above: side rail.
const double kRailBreakpoint = 600;

/// Below this width sheets slide up from the bottom; at or above they open
/// as a side panel.
const double kPanelBreakpoint = 1100;

const double kContentMaxWidth = 840;
const double kPanelWidth = 420;

/// Shows [builder] as a bottom sheet on narrow screens and as a right-hand
/// side panel on wide ones. Returns the popped value either way.
Future<T?> showKinbrainSheet<T>(
  BuildContext context, {
  required WidgetBuilder builder,
  bool isScrollControlled = true,
}) {
  if (MediaQuery.of(context).size.width < kPanelBreakpoint) {
    return showModalBottomSheet<T>(
      context: context,
      isScrollControlled: isScrollControlled,
      useSafeArea: true,
      showDragHandle: true,
      // Tall forms scroll instead of overflowing on short phones or when the
      // keyboard is up. SafeArea keeps bottom actions (e.g. Forget/Delete)
      // above the system navigation bar while letting the sheet surface extend
      // behind it.
      builder: (ctx) => SafeArea(
        top: false,
        child: SingleChildScrollView(child: Builder(builder: builder)),
      ),
    );
  }
  return showGeneralDialog<T>(
    context: context,
    barrierDismissible: true,
    barrierLabel: MaterialLocalizations.of(context).modalBarrierDismissLabel,
    barrierColor: Colors.black54,
    transitionDuration: const Duration(milliseconds: 250),
    pageBuilder: (ctx, _, _) => Align(
      alignment: Alignment.centerRight,
      child: SizedBox(
        width: kPanelWidth,
        height: double.infinity,
        child: Material(
          elevation: 8,
          child: SafeArea(
            child: SingleChildScrollView(child: Builder(builder: builder)),
          ),
        ),
      ),
    ),
    transitionBuilder: (ctx, animation, _, child) => SlideTransition(
      position: Tween(
        begin: const Offset(1, 0),
        end: Offset.zero,
      ).animate(CurvedAnimation(parent: animation, curve: Curves.easeOutCubic)),
      child: child,
    ),
  );
}

/// Title row for a sheet or side panel, with a close button so it can always
/// be dismissed without knowing to swipe down or press Esc.
class KinbrainSheetHeader extends StatelessWidget {
  const KinbrainSheetHeader({
    super.key,
    required this.title,
    this.onClose,
    this.actions = const [],
  });

  final String title;

  /// Extra buttons shown before the close button.
  final List<Widget> actions;

  /// Defaults to popping the sheet with no result.
  final VoidCallback? onClose;

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        Expanded(
          child: Semantics(
            header: true,
            child: Text(
              title,
              style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
            ),
          ),
        ),
        ...actions,
        IconButton(
          tooltip: 'Close',
          onPressed: onClose ?? () => Navigator.of(context).maybePop(),
          icon: const Icon(Icons.close),
        ),
      ],
    );
  }
}
