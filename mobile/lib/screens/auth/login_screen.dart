import 'dart:async';

import 'package:flutter/material.dart';

import '../../net/api_client.dart';
import '../../state/app_controller.dart';
import '../../theme/kinbrain_logo.dart';
import '../../theme/kinbrain_theme.dart';

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key, required this.controller});

  final AppController controller;

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _emailController = TextEditingController();
  final _codeController = TextEditingController();

  bool _codeSent = false;
  final _codeFocus = FocusNode();

  /// Seconds before another code can be sent.
  int _resendIn = 0;
  Timer? _resendTimer;

  void _startResendCooldown() {
    _resendTimer?.cancel();
    setState(() => _resendIn = 30);
    _resendTimer = Timer.periodic(const Duration(seconds: 1), (t) {
      if (!mounted) return t.cancel();
      setState(() => _resendIn--);
      if (_resendIn <= 0) t.cancel();
    });
  }

  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _emailController.dispose();
    _codeController.dispose();
    _codeFocus.dispose();
    _resendTimer?.cancel();
    super.dispose();
  }

  Future<void> _sendCode() async {
    final email = _emailController.text.trim();
    if (!email.contains('@') || !email.contains('.')) {
      setState(() => _error = 'Enter a valid email address.');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.controller.requestLoginCode(email);
      if (!mounted) return;
      setState(() {
        _codeSent = true;
        _busy = false;
      });
      _startResendCooldown();
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = friendlyApiMessage(error);
      });
    }
  }

  Future<void> _verifyCode() async {
    final email = _emailController.text.trim();
    final code = _codeController.text.trim();
    if (!RegExp(r'^\d{6}$').hasMatch(code)) {
      setState(() => _error = 'Enter the 6-digit code from your email.');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.controller.verifyLoginCode(email, code);
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = friendlyApiMessage(error);
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Card(
                // Keep the title, prompt and fields as separate nodes for screen
                // readers instead of one merged label on the email field.
                semanticContainer: false,
                child: Padding(
                  padding: const EdgeInsets.all(24),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Row(
                        children: [
                          const KinbrainLogo(size: 48),
                          const SizedBox(width: 12),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  kAppName,
                                  style: TextStyle(
                                    fontSize: 22,
                                    fontWeight: FontWeight.w700,
                                    color: KinbrainColors.ink,
                                  ),
                                ),
                                Text(
                                  'The shared second brain for family life',
                                  style: TextStyle(
                                    fontSize: 13,
                                    color: KinbrainColors.inkMuted,
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 24),
                      Text(
                        _codeSent
                            ? 'Check your email for a 6-digit sign-in code.'
                            : 'Sign in with your invited household email.',
                        style: TextStyle(fontSize: 15, color: KinbrainColors.ink),
                      ),
                      const SizedBox(height: 16),
                      TextField(
                        key: const Key('login_email_field'),
                        controller: _emailController,
                        enabled: !_busy && !_codeSent,
                        keyboardType: TextInputType.emailAddress,
                        autofillHints: const [AutofillHints.email],
                        decoration: const InputDecoration(
                          labelText: 'Email address',
                          hintText: 'you@example.com',
                        ),
                        onSubmitted: (_) => _sendCode(),
                      ),
                      if (_codeSent) ...[
                        const SizedBox(height: 12),
                        TextField(
                          key: const Key('login_code_field'),
                          controller: _codeController,
                          focusNode: _codeFocus,
                          autofocus: true,
                          enabled: !_busy,
                          keyboardType: TextInputType.number,
                          maxLength: 6,
                          autofillHints: const [AutofillHints.oneTimeCode],
                          decoration: const InputDecoration(
                            labelText: '6-digit code',
                            hintText: '123456',
                            counterText: '',
                          ),
                          onSubmitted: (_) => _verifyCode(),
                        ),
                      ],
                      if (_error != null) ...[
                        const SizedBox(height: 12),
                        Container(
                          padding: const EdgeInsets.all(10),
                          decoration: BoxDecoration(
                            color: KinbrainColors.warningSoft,
                            borderRadius: BorderRadius.circular(10),
                          ),
                          child: Text(
                            _error!,
                            style: TextStyle(
                              color: KinbrainColors.warning,
                              fontSize: 13,
                            ),
                          ),
                        ),
                      ],
                      const SizedBox(height: 18),
                      FilledButton(
                        key: Key(
                          _codeSent
                              ? 'login_verify_button'
                              : 'login_send_code_button',
                        ),
                        onPressed: _busy
                            ? null
                            : (_codeSent ? _verifyCode : _sendCode),
                        child: _busy
                            ? const SizedBox(
                                width: 18,
                                height: 18,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                  color: Colors.white,
                                ),
                              )
                            : Text(_codeSent ? 'Sign in' : 'Send sign-in code'),
                      ),
                      if (!_codeSent) ...[
                        const SizedBox(height: 14),
                        Text(
                          'Not invited yet? Ask whoever set up $kAppName for your household to add your email.',
                          style: TextStyle(
                            fontSize: 13,
                            color: KinbrainColors.inkMuted,
                          ),
                        ),
                      ],
                      if (_codeSent) ...[
                        const SizedBox(height: 12),
                        Text(
                          "Didn't get it? It can take a minute; check your spam folder too.",
                          style: TextStyle(
                            fontSize: 13,
                            color: KinbrainColors.inkMuted,
                          ),
                        ),
                        TextButton(
                          key: const Key('login_resend_button'),
                          onPressed: _busy || _resendIn > 0 ? null : _sendCode,
                          child: Text(
                            _resendIn > 0
                                ? 'Send a new code in ${_resendIn}s'
                                : 'Send a new code',
                          ),
                        ),
                        TextButton(
                          onPressed: _busy
                              ? null
                              : () {
                                  setState(() {
                                    _codeSent = false;
                                    _codeController.clear();
                                    _error = null;
                                  });
                                },
                          child: const Text('Use a different email'),
                        ),
                      ],
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
