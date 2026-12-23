import 'package:flutter/material.dart';

import '../../net/admin_models.dart';
import '../../net/api_client.dart';
import '../../state/app_controller.dart';
import '../../theme/kinbrain_theme.dart';
import 'admin_load.dart';

const _providers = ['google', 'anthropic', 'openai', 'openrouter', 'ollama'];
const _baseUrlProviders = {'openai', 'openrouter', 'ollama'};
const _maxHeaders = 5;
final _headerName = RegExp(r'^[A-Za-z0-9-]{1,64}$');
// Printable ASCII, as the server requires.
final _headerValue = RegExp(r'^[ -~]{1,1024}$');
const _reservedHeaders = {
  'content-type',
  'content-length',
  'host',
  'transfer-encoding',
};
const _replaceNote =
    'Saving replaces all extra headers — re-add any you still need.';

class AiKeyScreen extends StatefulWidget {
  const AiKeyScreen({super.key, required this.controller});

  final AppController controller;

  @override
  State<AiKeyScreen> createState() => _AiKeyScreenState();
}

class _AiKeyScreenState extends State<AiKeyScreen> {
  late Future<AiConfig> _future;
  final _model = TextEditingController();
  final _key = TextEditingController();
  final _baseUrl = TextEditingController();
  final _headerNameField = TextEditingController();
  final _headerValueField = TextEditingController();
  String _provider = 'google';
  bool _busy = false;
  AiConfig? _saved;

  /// Saved header names still listed (values are never sent to the app).
  List<String> _savedHeaders = [];

  /// Headers added in this session, with their values.
  final Map<String, String> _newHeaders = {};

  /// Whether the admin added or removed a header since the last load.
  bool _headersTouched = false;

  String get _token => widget.controller.session!.token;

  @override
  void initState() {
    super.initState();
    _future = _load();
  }

  @override
  void dispose() {
    _model.dispose();
    _key.dispose();
    _baseUrl.dispose();
    _headerNameField.dispose();
    _headerValueField.dispose();
    super.dispose();
  }

  void _reload() {
    setState(() {
      _future = _load();
    });
  }

  void _toast(String text) {
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
  }

  /// Seeds the editable form from the fresh server values.
  Future<AiConfig> _load() async {
    final c = await widget.controller.adminApi!.getAiConfig(_token);
    _seed(c);
    return c;
  }

  void _seed(AiConfig c) {
    _saved = c;
    _provider = _providers.contains(c.provider) ? c.provider : 'google';
    _model.text = c.model;
    _baseUrl.text = c.baseUrl ?? '';
    _savedHeaders = [...c.headerNames];
    _newHeaders.clear();
    _headersTouched = false;
  }

  String? _orNull(String v) => v.trim().isEmpty ? null : v.trim();

  /// Extra headers only go to custom endpoints.
  bool get _showHeaders =>
      _provider == 'openrouter' ||
      _provider == 'ollama' ||
      (_provider == 'openai' && _baseUrl.text.trim().isNotEmpty);

  /// The saved key is kept when the field is left empty, for the same provider.
  bool get _canKeepKey =>
      _saved != null && _saved!.hasCustomKey && _saved!.provider == _provider;

  /// Saved headers only carry over for the same provider; the server drops
  /// them on a provider change.
  List<String> get _listedHeaders => [
    if (_saved?.provider == _provider) ..._savedHeaders,
    ..._newHeaders.keys,
  ];

  void _addHeader() {
    final name = _headerNameField.text.trim();
    final value = _headerValueField.text;
    if (!_headerName.hasMatch(name)) {
      _toast('Header names use only letters, numbers and dashes.');
      return;
    }
    if (_reservedHeaders.contains(name.toLowerCase())) {
      _toast("$name can't be set here.");
      return;
    }
    if (!_headerValue.hasMatch(value)) {
      _toast(
        'Enter a value for $name using plain characters '
        '(no curly quotes or hidden spaces).',
      );
      return;
    }
    final lower = name.toLowerCase();
    setState(() {
      _savedHeaders.removeWhere((n) => n.toLowerCase() == lower);
      _newHeaders.removeWhere((n, _) => n.toLowerCase() == lower);
      if (_listedHeaders.length >= _maxHeaders) {
        _toast('At most $_maxHeaders extra headers.');
        return;
      }
      _newHeaders[name] = value;
      _headersTouched = true;
      _headerNameField.clear();
      _headerValueField.clear();
    });
  }

  void _removeHeader(String name) {
    setState(() {
      _savedHeaders.remove(name);
      _newHeaders.remove(name);
      _headersTouched = true;
    });
  }

  Future<void> _save() async {
    final apiKey = _key.text.trim();
    if (apiKey.isEmpty && !_canKeepKey) {
      _toast('Enter an API key.');
      return;
    }
    setState(() => _busy = true);
    try {
      await widget.controller.adminApi!.saveAiKey(
        _token,
        provider: _provider,
        model: _orNull(_model.text),
        apiKey: apiKey.isEmpty ? null : apiKey,
        baseUrl: _baseUrlProviders.contains(_provider)
            ? _orNull(_baseUrl.text)
            : null,
        // The app never knows saved values, so an edited list is sent whole.
        headers: _showHeaders && _headersTouched
            ? Map<String, String>.of(_newHeaders)
            : null,
      );
      _key.clear();
      if (mounted) _toast('Key saved.');
    } catch (error) {
      if (mounted) _toast(friendlyApiMessage(error));
    }
    if (mounted) {
      setState(() => _busy = false);
      _reload();
    }
  }

  Future<void> _remove() async {
    final ok = await confirmAdminAction(
      context,
      title: 'Remove the AI key?',
      body: '$kAppName will go back to its default model.',
      action: 'Remove',
    );
    if (!ok) return;
    try {
      await widget.controller.adminApi!.removeAiKey(_token);
    } catch (error) {
      if (mounted) _toast(friendlyApiMessage(error));
    }
    if (mounted) _reload();
  }

  Widget _body(AiConfig c) {
    return ListView(
      padding: EdgeInsets.fromLTRB(
        16,
        16,
        16,
        16 + MediaQuery.paddingOf(context).bottom,
      ),
      children: [
        Card(
          child: ListTile(
            title: Text(
              c.hasCustomKey ? 'Using your own key' : 'Using the default key',
            ),
            subtitle: c.hasCustomKey
                ? Text(
                    'Key ${c.keyHint ?? ''} • ${c.provider}',
                    key: const Key('ai_key_hint'),
                    style: TextStyle(color: KinbrainColors.inkMuted),
                  )
                : null,
            trailing: c.hasCustomKey
                ? TextButton(
                    key: const Key('ai_remove_button'),
                    onPressed: _remove,
                    child: const Text('Remove'),
                  )
                : null,
          ),
        ),
        const SizedBox(height: 12),
        DropdownButtonFormField<String>(
          key: const Key('ai_provider_dropdown'),
          initialValue: _provider,
          decoration: const InputDecoration(labelText: 'Provider'),
          items: [
            for (final p in _providers)
              DropdownMenuItem(value: p, child: Text(p)),
          ],
          onChanged: (v) => setState(() => _provider = v ?? _provider),
        ),
        TextField(
          key: const Key('ai_model_field'),
          controller: _model,
          decoration: const InputDecoration(labelText: 'Model (optional)'),
        ),
        TextField(
          key: const Key('ai_key_field'),
          controller: _key,
          obscureText: true,
          autocorrect: false,
          enableSuggestions: false,
          decoration: InputDecoration(
            labelText: 'API key',
            hintText: _canKeepKey ? 'Leave empty to keep the saved key' : null,
          ),
        ),
        if (_baseUrlProviders.contains(_provider))
          TextField(
            key: const Key('ai_base_url_field'),
            controller: _baseUrl,
            keyboardType: TextInputType.url,
            onChanged: (_) => setState(() {}),
            decoration: InputDecoration(
              labelText: 'Base URL',
              hintText: _provider == 'openai'
                  ? 'Leave empty for api.openai.com'
                  : null,
            ),
          ),
        if (_showHeaders) ..._headersSection(),
        const SizedBox(height: 16),
        FilledButton(
          key: const Key('ai_save_button'),
          onPressed: _busy ? null : _save,
          child: const Text('Save key'),
        ),
      ],
    );
  }

  List<Widget> _headersSection() {
    final muted = TextStyle(color: KinbrainColors.inkMuted);
    return [
      const SizedBox(height: 20),
      Text('Extra headers', style: Theme.of(context).textTheme.titleSmall),
      Text(
        'Sent with every request to this endpoint. Values stay hidden once saved.',
        style: muted,
      ),
      for (final name in _listedHeaders)
        ListTile(
          contentPadding: EdgeInsets.zero,
          title: Text(name),
          subtitle: _newHeaders.containsKey(name)
              ? Text('New', style: muted)
              : (_headersTouched
                    ? Text('Saved value will be removed', style: muted)
                    : null),
          trailing: IconButton(
            key: Key('ai_header_remove_$name'),
            tooltip: 'Remove $name',
            icon: const Icon(Icons.close),
            onPressed: () => _removeHeader(name),
          ),
        ),
      if (_headersTouched) Text(_replaceNote, style: muted),
      Row(
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          Expanded(
            child: TextField(
              key: const Key('ai_header_name_field'),
              controller: _headerNameField,
              autocorrect: false,
              decoration: const InputDecoration(labelText: 'Header name'),
            ),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: TextField(
              key: const Key('ai_header_value_field'),
              controller: _headerValueField,
              obscureText: true,
              autocorrect: false,
              enableSuggestions: false,
              decoration: const InputDecoration(labelText: 'Value'),
            ),
          ),
          TextButton(
            key: const Key('ai_header_add_button'),
            onPressed: _addHeader,
            child: const Text('Add header'),
          ),
        ],
      ),
    ];
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('AI key')),
      body: AdminLoad<AiConfig>(
        future: _future,
        builder: _body,
        onRetry: _reload,
      ),
    );
  }
}
