import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../net/api_client.dart';
import '../../net/models.dart';
import '../../state/app_controller.dart';
import '../../theme/kinbrain_theme.dart';
import '../../theme/layout.dart';
import '../load_error_view.dart';
import 'uk_grocery_lexicon.dart';

/// Shared household shopping list with quick-add autocomplete, aisle grouping,
/// 1-tap check-off into a collapsible Bought section, and an edit sheet.
class ShoppingView extends StatefulWidget {
  const ShoppingView({super.key, required this.controller});

  final AppController controller;

  @override
  State<ShoppingView> createState() => _ShoppingViewState();
}

class _ShoppingViewState extends State<ShoppingView> {
  final TextEditingController _quickAddCtrl = TextEditingController();
  final FocusNode _quickAddFocus = FocusNode();

  List<ShoppingItem> _open = const [];
  List<ShoppingItem> _bought = const [];
  List<ShoppingHistoryItem> _history = const [];
  bool _loading = true;
  bool _adding = false;
  bool _clearingBought = false;
  bool _boughtExpanded = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _quickAddCtrl.dispose();
    _quickAddFocus.dispose();
    super.dispose();
  }

  List<ShoppingItem> _sortOpen(List<ShoppingItem> items) {
    final sorted = List.of(items);
    sorted.sort((a, b) {
      final ia = kShoppingCategories.indexOf(a.category);
      final ib = kShoppingCategories.indexOf(b.category);
      final ca = ia < 0 ? kShoppingCategories.length : ia;
      final cb = ib < 0 ? kShoppingCategories.length : ib;
      if (ca != cb) return ca - cb;
      return a.name.toLowerCase().compareTo(b.name.toLowerCase());
    });
    return sorted;
  }

  Future<void> _load({bool quiet = false}) async {
    final session = widget.controller.session;
    if (session == null) return;
    if (!quiet) {
      setState(() {
        _loading = true;
        _error = null;
      });
    }
    try {
      final snap = await widget.controller.api.getShopping(session.token);
      if (!mounted) return;
      setState(() {
        _open = _sortOpen(snap.open);
        _bought = snap.bought;
        _history = snap.history;
        _loading = false;
        _error = null;
      });
    } catch (error) {
      if (!mounted) return;
      if (quiet) {
        _snack(friendlyApiMessage(error));
        return;
      }
      setState(() {
        _loading = false;
        _error = friendlyApiMessage(error);
      });
    }
  }

  void _snack(String text) {
    final messenger = ScaffoldMessenger.of(context);
    messenger.hideCurrentSnackBar();
    messenger.showSnackBar(
      SnackBar(content: Text(text), duration: const Duration(seconds: 4)),
    );
  }

  Future<void> _quickAdd() => _addItem(name: _quickAddCtrl.text);

  Future<void> _addFromSuggestion(ShoppingSuggestion suggestion) => _addItem(
    name: suggestion.name,
    quantity: suggestion.defaultQuantity,
    category: suggestion.category,
  );

  Future<void> _addItem({
    required String name,
    String? quantity,
    String? category,
  }) async {
    final session = widget.controller.session;
    final trimmed = name.trim();
    if (session == null || _adding || trimmed.isEmpty) return;
    setState(() => _adding = true);
    try {
      final added = await widget.controller.api.addShoppingItem(
        session.token,
        name: trimmed,
        quantity: quantity,
        category: category,
      );
      if (!mounted) return;
      _quickAddCtrl.clear();
      setState(() {
        _placeItem(added);
        _adding = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _adding = false);
      _snack(friendlyApiMessage(error));
    }
  }

  void _placeItem(ShoppingItem item, {bool prependBought = false}) {
    if (item.isBought) {
      _open = _open.where((x) => x.id != item.id).toList();
      final exists = _bought.any((x) => x.id == item.id);
      if (exists) {
        _bought = [for (final x in _bought) x.id == item.id ? item : x];
      } else if (prependBought) {
        _bought = [item, ..._bought];
      } else {
        _bought = [..._bought, item];
      }
      return;
    }
    _bought = _bought.where((x) => x.id != item.id).toList();
    _open = _sortOpen([
      for (final x in _open)
        if (x.id != item.id) x,
      item,
    ]);
  }

  void _upsertHistory(ShoppingItem item, String boughtAt) {
    final norm = item.normalizedName.isNotEmpty
        ? item.normalizedName
        : normalizeShoppingQuery(item.name);
    if (norm.isEmpty) return;
    final idx = _history.indexWhere((h) => h.normalizedName == norm);
    final updatedHistory = List.of(_history);
    if (idx >= 0) {
      final prev = updatedHistory[idx];
      updatedHistory[idx] = ShoppingHistoryItem(
        normalizedName: prev.normalizedName,
        displayName: item.name,
        category: item.category,
        defaultQuantity: item.quantity ?? prev.defaultQuantity,
        buyCount: prev.buyCount + 1,
        lastBoughtAt: boughtAt,
      );
    } else {
      updatedHistory.add(
        ShoppingHistoryItem(
          normalizedName: norm,
          displayName: item.name,
          category: item.category,
          defaultQuantity: item.quantity,
          buyCount: 1,
          lastBoughtAt: boughtAt,
        ),
      );
    }
    _history = updatedHistory;
  }

  Future<void> _toggleBought(ShoppingItem item) async {
    final session = widget.controller.session;
    if (session == null) return;
    final markingBought = !item.isBought;
    final nowIso = DateTime.now().toUtc().toIso8601String();
    HapticFeedback.lightImpact();

    final optimistic = item.copyWith(
      status: markingBought ? 'bought' : 'open',
      boughtAt: markingBought ? nowIso : null,
      boughtBy: markingBought ? session.email : null,
      updatedAt: nowIso,
    );

    setState(() => _placeItem(optimistic, prependBought: true));

    try {
      final updated = await widget.controller.api.updateShoppingItem(
        session.token,
        item.id,
        status: markingBought ? 'bought' : 'open',
      );
      if (!mounted) return;
      setState(() {
        _placeItem(updated, prependBought: true);
        if (updated.isBought) {
          _upsertHistory(updated, updated.boughtAt ?? nowIso);
        }
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _placeItem(item, prependBought: true));
      _snack("Couldn't save that. ${friendlyApiMessage(error)}");
    }
  }

  Future<void> _clearBought() async {
    final session = widget.controller.session;
    if (session == null || _clearingBought || _bought.isEmpty) return;
    final previousBought = List.of(_bought);
    final previousExpanded = _boughtExpanded;
    setState(() {
      _clearingBought = true;
      _bought = const [];
      _boughtExpanded = false;
    });
    try {
      await widget.controller.api.clearBoughtShopping(session.token);
      if (!mounted) return;
      setState(() => _clearingBought = false);
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _clearingBought = false;
        _bought = previousBought;
        _boughtExpanded = previousExpanded;
      });
      _snack(friendlyApiMessage(error));
    }
  }

  Future<void> _openEditSheet(ShoppingItem existing) async {
    final nameCtrl = TextEditingController(text: existing.name);
    final qtyCtrl = TextEditingController(text: existing.quantity ?? '');
    final notesCtrl = TextEditingController(text: existing.notes ?? '');
    String category = kShoppingCategories.contains(existing.category)
        ? existing.category
        : 'other';
    String? error;
    bool saving = false;

    final result = await showKinbrainSheet<Object?>(
      context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheetState) {
          Future<void> save() async {
            if (saving) return;
            final nextName = nameCtrl.text.trim();
            if (nextName.isEmpty) {
              setSheetState(() => error = 'Enter an item name.');
              return;
            }
            final session = widget.controller.session;
            if (session == null) return;
            setSheetState(() {
              saving = true;
              error = null;
            });
            try {
              final updated = await widget.controller.api.updateShoppingItem(
                session.token,
                existing.id,
                name: nextName,
                quantity: qtyCtrl.text.trim(),
                category: category,
                notes: notesCtrl.text.trim(),
              );
              if (ctx.mounted) Navigator.of(ctx).pop(updated);
            } catch (e) {
              if (!ctx.mounted) return;
              setSheetState(() {
                saving = false;
                error = friendlyApiMessage(e);
              });
            }
          }

          Future<void> delete() async {
            if (saving) return;
            final session = widget.controller.session;
            if (session == null) return;
            final ok = await confirmDestructive(
              ctx,
              title: 'Delete this item?',
              message: 'Remove "${existing.name}" from the shopping list?',
              action: 'Delete',
            );
            if (!ok || !ctx.mounted) return;
            setSheetState(() {
              saving = true;
              error = null;
            });
            try {
              await widget.controller.api.deleteShoppingItem(
                session.token,
                existing.id,
              );
              if (ctx.mounted) Navigator.of(ctx).pop('deleted');
            } catch (e) {
              if (!ctx.mounted) return;
              setSheetState(() {
                saving = false;
                error = friendlyApiMessage(e);
              });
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
                const KinbrainSheetHeader(title: 'Edit item'),
                const SizedBox(height: 8),
                Padding(
                  padding: const EdgeInsets.only(right: 8),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      TextField(
                        key: const Key('shopping_edit_name_field'),
                        controller: nameCtrl,
                        textCapitalization: TextCapitalization.sentences,
                        decoration: const InputDecoration(labelText: 'Name'),
                      ),
                      const SizedBox(height: 10),
                      TextField(
                        key: const Key('shopping_edit_quantity_field'),
                        controller: qtyCtrl,
                        decoration: const InputDecoration(
                          labelText: 'Quantity',
                          hintText: 'Optional, e.g. 2 pints, 500g',
                        ),
                      ),
                      const SizedBox(height: 10),
                      DropdownButtonFormField<String>(
                        key: const Key('shopping_edit_category_field'),
                        initialValue: category,
                        decoration: const InputDecoration(
                          labelText: 'Category',
                        ),
                        items: [
                          for (final c in kShoppingCategories)
                            DropdownMenuItem(
                              value: c,
                              child: Text(shoppingCategoryLabel(c)),
                            ),
                        ],
                        onChanged: saving
                            ? null
                            : (v) => setSheetState(
                                () => category = v ?? category,
                              ),
                      ),
                      const SizedBox(height: 10),
                      TextField(
                        key: const Key('shopping_edit_notes_field'),
                        controller: notesCtrl,
                        minLines: 1,
                        maxLines: 3,
                        decoration: const InputDecoration(
                          labelText: 'Notes',
                          hintText: 'Optional',
                        ),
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
                        key: const Key('shopping_edit_save_button'),
                        onPressed: saving ? null : save,
                        child: Text(saving ? 'Saving…' : 'Save'),
                      ),
                      const SizedBox(height: 12),
                      Align(
                        alignment: Alignment.centerLeft,
                        child: TextButton.icon(
                          key: const Key('shopping_edit_delete_button'),
                          style: TextButton.styleFrom(
                            foregroundColor: KinbrainColors.destructive,
                          ),
                          onPressed: saving ? null : delete,
                          icon: const Icon(Icons.delete_outline),
                          label: const Text('Delete item'),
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
    if (result is ShoppingItem) {
      setState(() => _placeItem(result));
    } else if (result == 'deleted') {
      setState(() {
        _open = _open.where((x) => x.id != existing.id).toList();
        _bought = _bought.where((x) => x.id != existing.id).toList();
      });
      _snack('Removed: ${existing.name}');
    }
  }

  List<({String category, List<ShoppingItem> items})> _groupedOpen() {
    final byCategory = <String, List<ShoppingItem>>{};
    for (final item in _open) {
      final cat = kShoppingCategories.contains(item.category)
          ? item.category
          : 'other';
      byCategory.putIfAbsent(cat, () => []).add(item);
    }
    return [
      for (final category in kShoppingCategories)
        if (byCategory[category] != null && byCategory[category]!.isNotEmpty)
          (category: category, items: byCategory[category]!),
    ];
  }

  @override
  Widget build(BuildContext context) {
    final openNorms = {
      for (final item in _open)
        item.normalizedName.isNotEmpty
            ? item.normalizedName
            : normalizeShoppingQuery(item.name),
    };
    final suggestions = rankShoppingSuggestions(
      query: _quickAddCtrl.text,
      history: _history,
      openNormalizedNames: openNorms,
      limit: 6,
    );
    final groups = _groupedOpen();

    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(14, 8, 14, 6),
          child: Row(
            children: [
              Expanded(
                child: TextField(
                  key: const Key('shopping_quick_add_field'),
                  controller: _quickAddCtrl,
                  focusNode: _quickAddFocus,
                  textCapitalization: TextCapitalization.sentences,
                  textInputAction: TextInputAction.done,
                  onChanged: (_) => setState(() {}),
                  onSubmitted: (_) => _quickAdd(),
                  decoration: InputDecoration(
                    hintText: 'Add to shopping list…',
                    prefixIcon: const Icon(Icons.add_shopping_cart_outlined),
                    suffixIcon: _quickAddCtrl.text.isNotEmpty
                        ? IconButton(
                            tooltip: 'Clear',
                            onPressed: () {
                              _quickAddCtrl.clear();
                              setState(() {});
                            },
                            icon: const Icon(Icons.close),
                          )
                        : null,
                  ),
                ),
              ),
              const SizedBox(width: 8),
              FilledButton(
                key: const Key('shopping_quick_add_button'),
                onPressed: _adding ? null : _quickAdd,
                child: const Text('Add'),
              ),
            ],
          ),
        ),
        Expanded(
          child: LayoutBuilder(
            builder: (context, constraints) {
              final maxSuggestHeight =
                  constraints.maxHeight < 240 ? constraints.maxHeight : 240.0;
              return Stack(
                children: [
                  _loading && _open.isEmpty && _bought.isEmpty
                      ? const Center(child: CircularProgressIndicator())
                      : _error != null
                      ? LoadErrorView(message: _error!, onRetry: _load)
                      : RefreshIndicator(
                          onRefresh: () => _load(quiet: true),
                          child: ListView(
                            physics: const AlwaysScrollableScrollPhysics(),
                            padding: EdgeInsets.fromLTRB(
                              14,
                              4,
                              14,
                              32 + MediaQuery.paddingOf(context).bottom,
                            ),
                            children: [
                              if (_open.isEmpty && _bought.isEmpty)
                                Padding(
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 24,
                                    vertical: 48,
                                  ),
                                  child: Center(
                                    child: Text(
                                      'Shopping list is empty. Add items above, or tell $kAppName in Chat, like “add oat milk to the shopping list”.',
                                      textAlign: TextAlign.center,
                                      style: TextStyle(
                                        color: KinbrainColors.inkMuted,
                                      ),
                                    ),
                                  ),
                                )
                              else ...[
                                if (_open.isEmpty)
                                  Padding(
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 16,
                                      vertical: 20,
                                    ),
                                    child: Center(
                                      child: Text(
                                        'Everything on your list is in the trolley.',
                                        textAlign: TextAlign.center,
                                        style: TextStyle(
                                          color: KinbrainColors.inkMuted,
                                        ),
                                      ),
                                    ),
                                  ),
                                for (final group in groups) ...[
                                  Padding(
                                    padding: const EdgeInsets.fromLTRB(
                                      4,
                                      10,
                                      4,
                                      6,
                                    ),
                                    child: Semantics(
                                      header: true,
                                      child: Text(
                                        shoppingCategoryLabel(group.category),
                                        style: TextStyle(
                                          fontSize: 13,
                                          fontWeight: FontWeight.w700,
                                          color: KinbrainColors.accent,
                                        ),
                                      ),
                                    ),
                                  ),
                                  for (final item in group.items)
                                    _buildItemRow(item),
                                ],
                                if (_bought.isNotEmpty) ...[
                                  const SizedBox(height: 12),
                                  Row(
                                    children: [
                                      Expanded(
                                        child: InkWell(
                                          key: const Key(
                                            'shopping_bought_toggle',
                                          ),
                                          borderRadius: BorderRadius.circular(
                                            10,
                                          ),
                                          onTap: () => setState(
                                            () => _boughtExpanded =
                                                !_boughtExpanded,
                                          ),
                                          child: ConstrainedBox(
                                            constraints: const BoxConstraints(
                                              minHeight: 48,
                                            ),
                                            child: Padding(
                                              padding:
                                                  const EdgeInsets.symmetric(
                                                    horizontal: 4,
                                                    vertical: 8,
                                                  ),
                                              child: Row(
                                                children: [
                                                  Icon(
                                                    _boughtExpanded
                                                        ? Icons.expand_more
                                                        : Icons.chevron_right,
                                                    color:
                                                        KinbrainColors.inkMuted,
                                                  ),
                                                  const SizedBox(width: 4),
                                                  Flexible(
                                                    child: Text(
                                                      'Bought (${_bought.length})',
                                                      maxLines: 1,
                                                      overflow:
                                                          TextOverflow.ellipsis,
                                                      style: TextStyle(
                                                        fontSize: 14,
                                                        fontWeight:
                                                            FontWeight.w700,
                                                        color: KinbrainColors
                                                            .inkMuted,
                                                      ),
                                                    ),
                                                  ),
                                                ],
                                              ),
                                            ),
                                          ),
                                        ),
                                      ),
                                      TextButton(
                                        key: const Key(
                                          'shopping_clear_bought_button',
                                        ),
                                        onPressed: _clearingBought
                                            ? null
                                            : _clearBought,
                                        child: const Text('Clear bought'),
                                      ),
                                    ],
                                  ),
                                  if (_boughtExpanded) ...[
                                    const SizedBox(height: 4),
                                    for (final item in _bought)
                                      _buildItemRow(item),
                                  ],
                                ],
                              ],
                            ],
                          ),
                        ),
                  if (suggestions.isNotEmpty && !_loading && _error == null)
                    Positioned(
                      top: 0,
                      left: 14,
                      right: 14,
                      child: Material(
                        elevation: 4,
                        color: KinbrainColors.surface,
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(14),
                          side: BorderSide(color: KinbrainColors.border),
                        ),
                        clipBehavior: Clip.antiAlias,
                        child: ConstrainedBox(
                          constraints: BoxConstraints(
                            maxHeight: maxSuggestHeight,
                          ),
                          child: ListView.separated(
                            shrinkWrap: true,
                            padding: EdgeInsets.zero,
                            itemCount: suggestions.length,
                            separatorBuilder: (_, _) =>
                                const Divider(height: 1),
                            itemBuilder: (context, index) {
                              final s = suggestions[index];
                              final details = <String>[
                                if (s.defaultQuantity != null &&
                                    s.defaultQuantity!.isNotEmpty)
                                  s.defaultQuantity!,
                                shoppingCategoryLabel(s.category),
                              ];
                              return ListTile(
                                key: Key('shopping_suggestion_$index'),
                                dense: true,
                                leading: Icon(
                                  s.fromHistory ? Icons.history : Icons.add,
                                  size: 20,
                                  color: s.fromHistory
                                      ? KinbrainColors.primary
                                      : KinbrainColors.inkMuted,
                                ),
                                title: Text(
                                  s.name,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: const TextStyle(
                                    fontWeight: FontWeight.w600,
                                  ),
                                ),
                                trailing: Text(
                                  details.join(' · '),
                                  style: TextStyle(
                                    fontSize: 12,
                                    color: KinbrainColors.inkMuted,
                                  ),
                                ),
                                onTap: () => _addFromSuggestion(s),
                              );
                            },
                          ),
                        ),
                      ),
                    ),
                ],
              );
            },
          ),
        ),
      ],
    );
  }

  Widget _buildItemRow(ShoppingItem item) {
    final qty = item.quantity?.trim() ?? '';
    final notes = item.notes?.trim() ?? '';
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Card(
        key: Key('shopping_item_${item.id}'),
        child: ListTile(
          contentPadding: const EdgeInsets.only(left: 4, right: 12),
          onTap: () => _openEditSheet(item),
          leading: Semantics(
            label: item.isBought
                ? 'Re-add ${item.name}'
                : 'Mark ${item.name} bought',
            child: SizedBox(
              width: 48,
              height: 48,
              child: Checkbox(
                key: Key('shopping_check_${item.id}'),
                value: item.isBought,
                activeColor: KinbrainColors.primary,
                onChanged: (_) => _toggleBought(item),
              ),
            ),
          ),
          title: Text(
            item.name,
            style: TextStyle(
              fontSize: 16,
              fontWeight: FontWeight.w600,
              color: item.isBought ? KinbrainColors.inkMuted : KinbrainColors.ink,
              decoration: item.isBought ? TextDecoration.lineThrough : null,
            ),
          ),
          subtitle: notes.isEmpty
              ? null
              : Text(
                  notes,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 13, color: KinbrainColors.inkMuted),
                ),
          trailing: qty.isEmpty
              ? null
              : Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 10,
                    vertical: 4,
                  ),
                  decoration: BoxDecoration(
                    color: KinbrainColors.surfaceAlt,
                    borderRadius: BorderRadius.circular(999),
                    border: Border.all(color: KinbrainColors.border),
                  ),
                  child: Text(
                    qty,
                    style: TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w600,
                      color: item.isBought
                          ? KinbrainColors.inkMuted
                          : KinbrainColors.ink,
                    ),
                  ),
                ),
        ),
      ),
    );
  }
}
