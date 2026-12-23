import 'dart:typed_data';

import 'package:flutter/material.dart';

import '../net/api_client.dart';
import 'kinbrain_theme.dart';

/// The app icon badge. Shows the household's custom uploaded icon when set,
/// otherwise a crisp rounded-square gradient monogram matching the active theme.
class KinbrainLogo extends StatelessWidget {
  const KinbrainLogo({super.key, this.size = 32, this.customBytes});

  final double size;
  final Uint8List? customBytes;

  @override
  Widget build(BuildContext context) {
    final bytes = customBytes ?? KinbrainBranding.customIconBytes;
    if (bytes != null && bytes.isNotEmpty) {
      return ClipRRect(
        borderRadius: BorderRadius.circular(size * 0.24),
        child: Image.memory(
          bytes,
          width: size,
          height: size,
          fit: BoxFit.cover,
          gaplessPlayback: true,
          errorBuilder: (_, _, _) => _defaultLogo(),
        ),
      );
    }
    return _defaultLogo();
  }

  Widget _defaultLogo() {
    final initial = kAppName.trim().isNotEmpty
        ? kAppName.trim().substring(0, 1).toUpperCase()
        : 'K';
    return SizedBox.square(
      dimension: size,
      child: CustomPaint(
        painter: _BrandLogoPainter(
          gradient: KinbrainColors.logoGradient,
          initial: initial,
        ),
      ),
    );
  }
}

class _BrandLogoPainter extends CustomPainter {
  const _BrandLogoPainter({required this.gradient, required this.initial});

  final List<Color> gradient;
  final String initial;

  @override
  void paint(Canvas canvas, Size size) {
    canvas.scale(size.width / 100, size.height / 100);

    const tile = Rect.fromLTWH(8, 8, 84, 84);
    canvas.drawRRect(
      RRect.fromRectAndRadius(tile, const Radius.circular(24)),
      Paint()
        ..shader = LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: gradient,
        ).createShader(tile),
    );

    final stroke = Paint()
      ..color = Colors.white
      ..style = PaintingStyle.stroke
      ..strokeWidth = 9
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round;

    if (initial == 'F') {
      final f = Path()
        ..moveTo(34, 72)
        ..lineTo(34, 30)
        ..lineTo(58, 30)
        ..moveTo(34, 50)
        ..lineTo(52, 50);
      canvas.drawPath(f, stroke);

      canvas.drawRRect(
        RRect.fromRectAndRadius(
          const Rect.fromLTWH(72, 34, 7, 32),
          const Radius.circular(3.5),
        ),
        Paint()..color = Colors.white.withValues(alpha: 0.85),
      );
    } else if (initial == 'K') {
      _brainK(canvas);
      return;
    } else {
      final tp = TextPainter(
        text: TextSpan(
          text: initial,
          style: const TextStyle(
            color: Colors.white,
            fontSize: 50,
            fontWeight: FontWeight.w800,
            height: 1.0,
          ),
        ),
        textDirection: TextDirection.ltr,
      )..layout();
      tp.paint(canvas, Offset(50 - tp.width / 2, 50 - tp.height / 2));
    }

    _sparkle(canvas, const Offset(22.5, 20.5), 6.5, 1);
    _sparkle(canvas, const Offset(31, 82), 4, 0.85);
    _sparkle(canvas, const Offset(75.5, 19.5), 3.5, 0.7);
  }

  /// The Kinbrain logo: the left half of a brain whose straight edge is the
  /// K's upright, with the K's arms ending in dots. Same shape as the app icon.
  void _brainK(Canvas canvas) {
    canvas.save();
    canvas.translate(2.5, -1);
    Paint line(double width, [double opacity = 1]) => Paint()
      ..color = Colors.white.withValues(alpha: opacity)
      ..style = PaintingStyle.stroke
      ..strokeWidth = width
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round;

    final brain = Path()
      ..moveTo(47, 22)
      ..cubicTo(37, 18, 25, 23, 24, 33)
      ..cubicTo(15, 37, 14, 51, 21, 56)
      ..cubicTo(17, 66, 25, 77, 36, 75)
      ..cubicTo(39, 81, 47, 81, 47, 81);
    canvas.drawPath(brain, line(6));

    final folds = Path()
      ..moveTo(30, 40)
      ..cubicTo(35, 38, 39, 42, 37, 47)
      ..moveTo(27, 59)
      ..cubicTo(32, 56, 37, 60, 36, 65)
      ..moveTo(40, 28)
      ..cubicTo(42, 32, 41, 34, 38, 35);
    canvas.drawPath(folds, line(3.6, 0.6));

    final k = Path()
      ..moveTo(47, 22)
      ..lineTo(47, 81)
      ..moveTo(49, 52)
      ..lineTo(74, 27)
      ..moveTo(49, 52)
      ..lineTo(75, 78);
    canvas.drawPath(k, line(7.5));

    final dot = Paint()..color = Colors.white;
    canvas.drawCircle(const Offset(74, 27), 6, dot);
    canvas.drawCircle(const Offset(75, 78), 6, dot);
    canvas.restore();
  }

  void _sparkle(Canvas canvas, Offset c, double r, double opacity) {
    final k = r * 0.16;
    final p = Path()
      ..moveTo(c.dx, c.dy - r)
      ..quadraticBezierTo(c.dx + k, c.dy - k, c.dx + r, c.dy)
      ..quadraticBezierTo(c.dx + k, c.dy + k, c.dx, c.dy + r)
      ..quadraticBezierTo(c.dx - k, c.dy + k, c.dx - r, c.dy)
      ..quadraticBezierTo(c.dx - k, c.dy - k, c.dx, c.dy - r)
      ..close();
    canvas.drawPath(p, Paint()..color = Colors.white.withValues(alpha: opacity));
  }

  @override
  bool shouldRepaint(covariant _BrandLogoPainter oldDelegate) =>
      oldDelegate.initial != initial || oldDelegate.gradient != gradient;
}
