import 'package:flutter/material.dart';

import '../../net/api_client.dart';
import '../../state/app_controller.dart';
import 'admin_load.dart';

class ProfileScreen extends StatefulWidget {
  const ProfileScreen({super.key, required this.controller});

  final AppController controller;

  @override
  State<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends State<ProfileScreen> {
  late Future<String> _future;
  final _text = TextEditingController();
  bool _busy = false;

  String get _token => widget.controller.session!.token;

  @override
  void initState() {
    super.initState();
    _future = _load();
  }

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  /// Seeds the editor from the fresh server value.
  Future<String> _load() async {
    final content = await widget.controller.adminApi!.getHouseholdProfile(
      _token,
    );
    _text.text = content;
    return content;
  }

  void _reload() {
    setState(() {
      _future = _load();
    });
  }

  void _toast(String text) =>
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));

  Future<void> _save() async {
    setState(() => _busy = true);
    try {
      await widget.controller.adminApi!.saveHouseholdProfile(
        _token,
        _text.text,
      );
      if (mounted) _toast('Saved.');
    } catch (error) {
      if (mounted) _toast(friendlyApiMessage(error));
    }
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Household profile')),
      body: AdminLoad<String>(
        future: _future,
        onRetry: _reload,
        builder: (_) => ListView(
          padding: EdgeInsets.fromLTRB(
            16,
            16,
            16,
            16 + MediaQuery.paddingOf(context).bottom,
          ),
          children: [
            const Text(
              'What $kAppName should know about your household, in your own words.',
            ),
            const SizedBox(height: 12),
            TextField(
              key: const Key('profile_field'),
              controller: _text,
              minLines: 8,
              maxLines: null,
              keyboardType: TextInputType.multiline,
              decoration: const InputDecoration(
                labelText: 'Household profile text',
                border: OutlineInputBorder(),
              ),
            ),
            const SizedBox(height: 12),
            Align(
              alignment: Alignment.centerLeft,
              child: FilledButton(
                key: const Key('profile_save'),
                onPressed: _busy ? null : _save,
                child: const Text('Save'),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
