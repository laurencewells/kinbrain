import 'package:flutter/material.dart';

import '../../net/api_client.dart';
import '../../net/tidy_models.dart';
import '../../state/app_controller.dart';
import '../../theme/kinbrain_theme.dart';

/// A quiet queue of household fixes, answered one card at a time.
class TidyQueueScreen extends StatefulWidget {
  const TidyQueueScreen({super.key, required this.controller});

  final AppController controller;

  @override
  State<TidyQueueScreen> createState() => _TidyQueueScreenState();
}

class _TidyQueueScreenState extends State<TidyQueueScreen> {
  List<TidyCard>? _cards;
  String? _loadError;
  int _index = 0;
  bool _busy = false;
  String? _saveError;
  final List<String> _applied = [];
  final TextEditingController _text = TextEditingController();

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    final session = widget.controller.session;
    if (session == null) return;
    setState(() => _loadError = null);
    try {
      final cards = await widget.controller.api.tidyCards(session.token);
      if (!mounted) return;
      setState(() {
        _cards = cards;
        _index = 0;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _loadError = friendlyApiMessage(error));
    }
  }

  Future<void> _answer(String answer, {String? value}) async {
    final cards = _cards;
    final session = widget.controller.session;
    if (_busy || cards == null || session == null || _index >= cards.length) {
      return;
    }
    final card = cards[_index];
    setState(() {
      _busy = true;
      _saveError = null;
    });
    try {
      final applied = await widget.controller.api.answerTidyCard(
        session.token,
        card.id,
        answer,
        value: value,
      );
      if (!mounted) return;
      _next(applied);
    } on TidyConflict {
      // Someone else got there first: move on quietly.
      if (!mounted) return;
      _next(null);
    } on ApiException catch (e) {
      if (!mounted) return;
      if (e.statusCode == 404) {
        // The card is gone: move on quietly.
        _next(null);
      } else {
        _failedToSave();
      }
    } catch (_) {
      if (!mounted) return;
      _failedToSave();
    }
  }

  void _failedToSave() {
    setState(() {
      _busy = false;
      _saveError = "Couldn't save that — try again";
    });
  }

  void _next(String? applied) {
    setState(() {
      if (applied != null && applied.isNotEmpty) _applied.add(applied);
      _index++;
      _busy = false;
      _saveError = null;
      _text.clear();
    });
  }

  @override
  Widget build(BuildContext context) {
    final cards = _cards;
    return Scaffold(
      appBar: AppBar(title: const Text('Tidy up')),
      body: _loadError != null
          ? _message(
              _loadError!,
              action: TextButton(
                key: const Key('tidy_retry'),
                onPressed: _load,
                child: const Text('Try again'),
              ),
            )
          : cards == null
          ? const Center(child: CircularProgressIndicator())
          : _index >= cards.length
          ? _done()
          : _cardView(cards),
    );
  }

  Widget _message(String text, {Widget? action}) => Center(
    child: Padding(
      padding: const EdgeInsets.all(24),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(text, textAlign: TextAlign.center),
          ?action,
        ],
      ),
    ),
  );

  Widget _done() => ListView(
    padding: const EdgeInsets.all(24),
    children: [
      const SizedBox(height: 24),
      Icon(Icons.check_circle_outline, size: 48, color: KinbrainColors.inkMuted),
      const SizedBox(height: 12),
      const Text(
        'All tidy',
        textAlign: TextAlign.center,
        style: TextStyle(fontSize: 22, fontWeight: FontWeight.w700),
      ),
      if (_applied.isNotEmpty) ...[
        const SizedBox(height: 20),
        for (final line in _applied)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 4),
            child: Text(line, textAlign: TextAlign.center),
          ),
      ],
    ],
  );

  Widget _cardView(List<TidyCard> cards) {
    final card = cards[_index];
    final body = Card(
      key: const Key('tidy_card'),
      child: Padding(
        padding: const EdgeInsets.all(20),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              card.prompt,
              style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
            ),
            if (card.detail != null) ...[
              const SizedBox(height: 8),
              Text(
                card.detail!,
                style: TextStyle(fontSize: 14, color: KinbrainColors.inkMuted),
              ),
            ],
            if (card.input == 'yes_no') ..._compared(card),
            if (card.input == 'text') ...[
              const SizedBox(height: 16),
              TextField(
                key: const Key('tidy_text'),
                controller: _text,
                enabled: !_busy,
                textCapitalization: TextCapitalization.sentences,
                onChanged: (_) => setState(() {}),
                decoration: const InputDecoration(border: OutlineInputBorder()),
              ),
            ],
            if (_saveError != null) ...[
              const SizedBox(height: 12),
              Text(_saveError!, style: TextStyle(color: KinbrainColors.warning)),
            ],
            const SizedBox(height: 20),
            ..._buttons(card),
          ],
        ),
      ),
    );

    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Text(
          '${_index + 1} of ${cards.length}',
          style: TextStyle(fontSize: 13, color: KinbrainColors.inkMuted),
        ),
        const SizedBox(height: 8),
        if (card.input == 'yes_no')
          Dismissible(
            key: ValueKey('tidy_swipe_${card.id}'),
            // Answer, then let the next card replace this one.
            confirmDismiss: (direction) async {
              await _answer(
                direction == DismissDirection.startToEnd ? 'yes' : 'no',
              );
              return false;
            },
            child: body,
          )
        else
          body,
      ],
    );
  }

  List<Widget> _compared(TidyCard card) {
    if (card.options.isEmpty) return const [];
    return [
      const SizedBox(height: 16),
      for (final o in card.options)
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 4),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                o.label,
                style: const TextStyle(
                  fontSize: 16,
                  fontWeight: FontWeight.w600,
                ),
              ),
              if (o.hint != null)
                Text(
                  o.hint!,
                  style: TextStyle(fontSize: 13, color: KinbrainColors.inkMuted),
                ),
            ],
          ),
        ),
    ];
  }

  List<Widget> _buttons(TidyCard card) {
    final off = _busy;
    switch (card.input) {
      case 'pick':
        return [
          for (final o in card.options)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: OutlinedButton(
                key: Key('tidy_option_${o.id}'),
                onPressed: off ? null : () => _answer('yes', value: o.id),
                child: Text(
                  o.hint == null ? o.label : '${o.label} · ${o.hint}',
                ),
              ),
            ),
          Row(
            children: [
              TextButton(
                key: const Key('tidy_no'),
                onPressed: off ? null : () => _answer('no'),
                child: const Text('No'),
              ),
              TextButton(
                key: const Key('tidy_later'),
                onPressed: off ? null : () => _answer('later'),
                child: const Text('Leave for now'),
              ),
            ],
          ),
        ];
      case 'text':
        final blank = _text.text.trim().isEmpty;
        return [
          Wrap(
            spacing: 8,
            children: [
              FilledButton(
                key: const Key('tidy_save'),
                onPressed: off || blank
                    ? null
                    : () => _answer('yes', value: _text.text.trim()),
                child: const Text('Save'),
              ),
              TextButton(
                key: const Key('tidy_later'),
                onPressed: off ? null : () => _answer('later'),
                child: const Text('Skip'),
              ),
              TextButton(
                key: const Key('tidy_no'),
                onPressed: off ? null : () => _answer('no'),
                child: const Text("Don't know"),
              ),
            ],
          ),
        ];
      default:
        return [
          Row(
            children: [
              TextButton(
                key: const Key('tidy_no'),
                onPressed: off ? null : () => _answer('no'),
                child: const Text('No'),
              ),
              TextButton(
                key: const Key('tidy_later'),
                onPressed: off ? null : () => _answer('later'),
                child: const Text('Leave for now'),
              ),
              const Spacer(),
              FilledButton(
                key: const Key('tidy_yes'),
                onPressed: off ? null : () => _answer('yes'),
                child: const Text('Yes'),
              ),
            ],
          ),
        ];
    }
  }
}
