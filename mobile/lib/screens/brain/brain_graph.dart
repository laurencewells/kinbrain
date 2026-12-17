import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';

import '../../net/models.dart';
import '../../theme/kinbrain_theme.dart';

/// Colour for each kind of record, readable on the light and dark surfaces.
Color brainTypeColor(String type) {
  final dark = KinbrainColors.brightness == Brightness.dark;
  return switch (type) {
    'Person' => dark ? const Color(0xFF7CC4F2) : const Color(0xFF1D6CA3),
    'Pet' => dark ? const Color(0xFFF29BC4) : const Color(0xFFB4316F),
    'Place' => dark ? const Color(0xFF6ED3A6) : const Color(0xFF1E7A52),
    'Organization' => dark ? const Color(0xFFF2C46B) : const Color(0xFF8A5A00),
    'Vehicle' => dark ? const Color(0xFFF59A8F) : const Color(0xFFB23A2E),
    'Account' => dark ? const Color(0xFFF6B27A) : const Color(0xFFA34E0F),
    'Asset' => dark ? const Color(0xFF6FD6CC) : const Color(0xFF0F7469),
    'Project' => dark ? const Color(0xFFB9A4F5) : const Color(0xFF5B3FB0),
    _ => dark ? const Color(0xFFA9BCCB) : const Color(0xFF4F6F85),
  };
}

/// Plain words for a link, e.g. PARENT_OF -> "parent of".
String relationWords(String relation) =>
    relation.replaceAll('_', ' ').toLowerCase();

class _SimNode {
  _SimNode(this.node, this.x, this.y, this.degree);
  final BrainNode node;
  double x, y;
  double vx = 0, vy = 0;
  final int degree;
  double get radius => math.min(18, 7 + math.sqrt(degree) * 3.2);
}

class _SimEdge {
  _SimEdge(this.edge, this.src, this.tgt);
  final BrainEdge edge;
  final _SimNode src, tgt;
}

/// The household's records drawn as a web of links: a force-directed layout
/// (records repel, links pull) you can pan, pinch and tap. Tapping a record
/// highlights what it's connected to; tapping it again opens it.
class BrainGraph extends StatefulWidget {
  const BrainGraph({
    super.key,
    required this.nodes,
    required this.edges,
    required this.matches,
    required this.onOpen,
  });

  final List<BrainNode> nodes;
  final List<BrainEdge> edges;

  /// Whether a record matches the current search/type filter; others fade.
  final bool Function(BrainNode) matches;
  final ValueChanged<BrainNode> onOpen;

  @override
  State<BrainGraph> createState() => _BrainGraphState();
}

class _BrainGraphState extends State<BrainGraph>
    with SingleTickerProviderStateMixin {
  List<_SimNode> _nodes = [];
  List<_SimEdge> _edges = [];
  double _alpha = 1;
  late final Ticker _ticker;
  Offset _cam = Offset.zero;
  double _scale = 1;
  String? _focusId;
  bool _fitted = false;

  // Gesture state.
  _SimNode? _dragging;
  Offset _gestureStartFocal = Offset.zero;
  Offset _camAtStart = Offset.zero;
  double _scaleAtStart = 1;

  @override
  void initState() {
    super.initState();
    _ticker = createTicker(_tick);
    _build();
  }

  @override
  void didUpdateWidget(covariant BrainGraph old) {
    super.didUpdateWidget(old);
    if (!identical(old.nodes, widget.nodes) ||
        !identical(old.edges, widget.edges)) {
      _build();
    }
  }

  @override
  void dispose() {
    _ticker.dispose();
    super.dispose();
  }

  void _build() {
    final prev = {for (final n in _nodes) n.node.id: n};
    final degree = <String, int>{};
    for (final e in widget.edges) {
      degree[e.sourceId] = (degree[e.sourceId] ?? 0) + 1;
      degree[e.targetId] = (degree[e.targetId] ?? 0) + 1;
    }
    final count = math.max(1, widget.nodes.length);
    _nodes = [
      for (var i = 0; i < widget.nodes.length; i++)
        () {
          final n = widget.nodes[i];
          final p = prev[n.id];
          final angle = i / count * math.pi * 2;
          final ring = 145.0 + (i % 3) * 65;
          return _SimNode(
            n,
            p?.x ?? math.cos(angle) * ring,
            p?.y ?? math.sin(angle) * ring,
            degree[n.id] ?? 0,
          );
        }(),
    ];
    final byId = {for (final n in _nodes) n.node.id: n};
    _edges = [
      for (final e in widget.edges)
        if (byId[e.sourceId] != null && byId[e.targetId] != null)
          _SimEdge(e, byId[e.sourceId]!, byId[e.targetId]!),
    ];
    _alpha = 1;
    // Settle most of the way before the first frame so it doesn't fly about.
    for (var i = 0; i < 90; i++) {
      _step();
    }
    _restart();
  }

  void _restart() {
    final reduceMotion = WidgetsBinding
        .instance
        .platformDispatcher
        .accessibilityFeatures
        .disableAnimations;
    if (reduceMotion) {
      while (_alpha > 0.02) {
        _step();
      }
      if (mounted) setState(() {});
      return;
    }
    if (!_ticker.isActive) _ticker.start();
  }

  void _tick(Duration _) {
    _step();
    if (_alpha < 0.02 && _dragging == null) _ticker.stop();
    setState(() {});
  }

  void _step() {
    final nodes = _nodes;
    if (nodes.isEmpty) return;
    final alpha = _alpha;
    for (var i = 0; i < nodes.length; i++) {
      final a = nodes[i];
      for (var j = i + 1; j < nodes.length; j++) {
        final b = nodes[j];
        final dx = a.x - b.x, dy = a.y - b.y;
        final distSq = dx * dx + dy * dy + 0.1;
        final force = 4600 * alpha / distSq;
        final dist = math.sqrt(distSq);
        final fx = dx / dist * force, fy = dy / dist * force;
        if (a != _dragging) {
          a.vx += fx;
          a.vy += fy;
        }
        if (b != _dragging) {
          b.vx -= fx;
          b.vy -= fy;
        }
      }
    }
    for (final e in _edges) {
      final dx = e.tgt.x - e.src.x, dy = e.tgt.y - e.src.y;
      final dist = math.max(1, math.sqrt(dx * dx + dy * dy));
      final diff = (dist - 150) * 0.045 * alpha;
      final fx = dx / dist * diff, fy = dy / dist * diff;
      if (e.src != _dragging) {
        e.src.vx += fx;
        e.src.vy += fy;
      }
      if (e.tgt != _dragging) {
        e.tgt.vx -= fx;
        e.tgt.vy -= fy;
      }
    }
    for (final n in nodes) {
      if (n == _dragging) continue;
      n.vx = (n.vx - n.x * 0.008 * alpha) * 0.82;
      n.vy = (n.vy - n.y * 0.008 * alpha) * 0.82;
      n.x += n.vx;
      n.y += n.vy;
    }
    _alpha *= 0.965;
  }

  Offset _toWorld(Offset local, Size size) =>
      (local - Offset(size.width / 2, size.height / 2) - _cam) / _scale;

  _SimNode? _hit(Offset world) {
    for (final n in _nodes.reversed) {
      final r = math.max(n.radius, 22 / _scale); // finger-sized target
      if ((Offset(n.x, n.y) - world).distance <= r) return n;
    }
    return null;
  }

  void _fit(Size size) {
    if (_nodes.isEmpty) return;
    var minX = double.infinity, minY = double.infinity;
    var maxX = -double.infinity, maxY = -double.infinity;
    for (final n in _nodes) {
      minX = math.min(minX, n.x);
      maxX = math.max(maxX, n.x);
      minY = math.min(minY, n.y);
      maxY = math.max(maxY, n.y);
    }
    // Room for labels under the dots and the controls along the top.
    final w = maxX - minX + 160, h = maxY - minY + 200;
    setState(() {
      _scale = math.min(2, math.min(size.width / w, size.height / h));
      _cam = Offset(
        -(minX + maxX) / 2 * _scale,
        -(minY + maxY) / 2 * _scale + 24,
      );
    });
  }

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final size = constraints.biggest;
        if (!_fitted && size.width > 0 && size.height > 0) {
          _fitted = true;
          // Settle the layout, then frame everything on first sight.
          WidgetsBinding.instance.addPostFrameCallback((_) {
            if (!mounted) return;
            for (var i = 0; i < 200 && _alpha > 0.05; i++) {
              _step();
            }
            _fit(size);
          });
        }
        final focus = _focusId == null
            ? null
            : _nodes.where((n) => n.node.id == _focusId).firstOrNull;
        return Stack(
          children: [
            Semantics(
              container: true,
              label:
                  'Graph of ${_nodes.length} records and ${_edges.length} links. '
                  'Switch to List to read them one by one.',
              child: GestureDetector(
                onTapUp: (d) {
                  final hit = _hit(_toWorld(d.localPosition, size));
                  if (hit == null) {
                    setState(() => _focusId = null);
                  } else if (hit.node.id == _focusId) {
                    widget.onOpen(hit.node);
                  } else {
                    setState(() => _focusId = hit.node.id);
                  }
                },
                onScaleStart: (d) {
                  _gestureStartFocal = d.localFocalPoint;
                  _camAtStart = _cam;
                  _scaleAtStart = _scale;
                  _dragging = d.pointerCount == 1
                      ? _hit(_toWorld(d.localFocalPoint, size))
                      : null;
                  if (_dragging != null) {
                    _alpha = math.max(_alpha, 0.3);
                    _restart();
                  }
                },
                onScaleUpdate: (d) {
                  setState(() {
                    if (_dragging != null) {
                      final w = _toWorld(d.localFocalPoint, size);
                      _dragging!
                        ..x = w.dx
                        ..y = w.dy
                        ..vx = 0
                        ..vy = 0;
                      _alpha = math.max(_alpha, 0.1);
                    } else {
                      _scale = (_scaleAtStart * d.scale).clamp(0.3, 3.0);
                      _cam =
                          _camAtStart +
                          (d.localFocalPoint - _gestureStartFocal);
                    }
                  });
                },
                onScaleEnd: (_) => _dragging = null,
                child: CustomPaint(
                  size: size,
                  painter: _GraphPainter(
                    nodes: _nodes,
                    edges: _edges,
                    cam: _cam,
                    scale: _scale,
                    focusId: _focusId,
                    matches: widget.matches,
                    textDirection: Directionality.of(context),
                  ),
                ),
              ),
            ),
            Positioned(
              right: 8,
              top: 8,
              child: Material(
                color: KinbrainColors.surface,
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(12),
                  side: BorderSide(color: KinbrainColors.border),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    IconButton(
                      tooltip: 'Zoom out',
                      icon: const Icon(Icons.remove),
                      onPressed: () => setState(
                        () => _scale = (_scale / 1.25).clamp(0.3, 3.0),
                      ),
                    ),
                    IconButton(
                      tooltip: 'Zoom in',
                      icon: const Icon(Icons.add),
                      onPressed: () => setState(
                        () => _scale = (_scale * 1.25).clamp(0.3, 3.0),
                      ),
                    ),
                    IconButton(
                      tooltip: 'Fit everything',
                      icon: const Icon(Icons.fit_screen_outlined),
                      onPressed: () => _fit(size),
                    ),
                    IconButton(
                      tooltip: 'Re-arrange',
                      icon: const Icon(Icons.scatter_plot_outlined),
                      onPressed: () {
                        for (final n in _nodes) {
                          n.vx += (math.Random().nextDouble() - 0.5) * 40;
                          n.vy += (math.Random().nextDouble() - 0.5) * 40;
                        }
                        _alpha = 1;
                        _restart();
                      },
                    ),
                  ],
                ),
              ),
            ),
            if (focus != null)
              Positioned(
                left: 12,
                right: 12,
                bottom: 12,
                child: _FocusCard(
                  node: focus.node,
                  links: [
                    for (final e in _edges)
                      if (e.src == focus)
                        (relationWords(e.edge.relation), e.tgt.node)
                      else if (e.tgt == focus)
                        (
                          '${relationWords(e.edge.relation)} (from)',
                          e.src.node,
                        ),
                  ],
                  onOpen: () => widget.onOpen(focus.node),
                  onClose: () => setState(() => _focusId = null),
                ),
              ),
          ],
        );
      },
    );
  }
}

class _FocusCard extends StatelessWidget {
  const _FocusCard({
    required this.node,
    required this.links,
    required this.onOpen,
    required this.onClose,
  });

  final BrainNode node;
  final List<(String, BrainNode)> links;
  final VoidCallback onOpen;
  final VoidCallback onClose;

  @override
  Widget build(BuildContext context) {
    return Card(
      elevation: 3,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(14, 6, 6, 10),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(Icons.circle, size: 12, color: brainTypeColor(node.type)),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    node.label,
                    style: const TextStyle(
                      fontSize: 16,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
                TextButton(onPressed: onOpen, child: const Text('Open')),
                IconButton(
                  tooltip: 'Close',
                  icon: const Icon(Icons.close),
                  onPressed: onClose,
                ),
              ],
            ),
            Text(
              links.isEmpty
                  ? 'Not linked to anything yet.'
                  : links
                        .take(6)
                        .map((l) => '${l.$1} ${l.$2.label}')
                        .join(' · '),
              maxLines: 3,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: 13, color: KinbrainColors.inkMuted),
            ),
          ],
        ),
      ),
    );
  }
}

class _GraphPainter extends CustomPainter {
  _GraphPainter({
    required this.nodes,
    required this.edges,
    required this.cam,
    required this.scale,
    required this.focusId,
    required this.matches,
    required this.textDirection,
  });

  final List<_SimNode> nodes;
  final List<_SimEdge> edges;
  final Offset cam;
  final double scale;
  final String? focusId;
  final bool Function(BrainNode) matches;
  final TextDirection textDirection;

  @override
  void paint(Canvas canvas, Size size) {
    if (nodes.isEmpty) return;
    final neighbours = <String>{};
    if (focusId != null) {
      neighbours.add(focusId!);
      for (final e in edges) {
        if (e.src.node.id == focusId) neighbours.add(e.tgt.node.id);
        if (e.tgt.node.id == focusId) neighbours.add(e.src.node.id);
      }
    }
    canvas.save();
    canvas.translate(size.width / 2 + cam.dx, size.height / 2 + cam.dy);
    canvas.scale(scale);

    final line = Paint()..style = PaintingStyle.stroke;
    for (final e in edges) {
      final lit =
          focusId != null &&
          (e.src.node.id == focusId || e.tgt.node.id == focusId);
      final faded =
          (focusId != null && !lit) ||
          !(matches(e.src.node) && matches(e.tgt.node));
      line
        ..color = lit
            ? KinbrainColors.accent
            : KinbrainColors.inkMuted.withValues(alpha: faded ? 0.12 : 0.35)
        ..strokeWidth = (lit ? 2 : 1.1) / scale;
      final a = Offset(e.src.x, e.src.y), b = Offset(e.tgt.x, e.tgt.y);
      canvas.drawLine(a, b, line);
      if (lit) {
        _label(
          canvas,
          relationWords(e.edge.relation),
          (a + b) / 2,
          11 / scale,
          KinbrainColors.accent,
          background: KinbrainColors.surface,
        );
      }
    }

    final showAllLabels = nodes.length <= 40 || scale >= 1.2;
    for (final n in nodes) {
      final dim =
          !matches(n.node) ||
          (focusId != null && !neighbours.contains(n.node.id));
      final colour = brainTypeColor(n.node.type);
      final c = Offset(n.x, n.y);
      final fill = Paint()..color = colour.withValues(alpha: dim ? 0.18 : 1);
      canvas.drawCircle(c, n.radius, fill);
      if (n.node.id == focusId) {
        canvas.drawCircle(
          c,
          n.radius + 4 / scale,
          Paint()
            ..style = PaintingStyle.stroke
            ..strokeWidth = 2.5 / scale
            ..color = KinbrainColors.accent,
        );
      }
      if (!dim &&
          (showAllLabels || n.degree >= 3 || neighbours.contains(n.node.id))) {
        _label(
          canvas,
          n.node.label,
          c + Offset(0, n.radius + 9 / scale),
          12.5 / scale,
          KinbrainColors.ink,
        );
      }
    }
    canvas.restore();
  }

  void _label(
    Canvas canvas,
    String text,
    Offset centre,
    double fontSize,
    Color colour, {
    Color? background,
  }) {
    final tp = TextPainter(
      text: TextSpan(
        text: text,
        style: TextStyle(
          fontSize: fontSize,
          color: colour,
          fontWeight: FontWeight.w600,
        ),
      ),
      textDirection: textDirection,
      maxLines: 1,
    )..layout();
    final topLeft = centre - Offset(tp.width / 2, tp.height / 2);
    if (background != null) {
      final pad = 3 / scale;
      canvas.drawRRect(
        RRect.fromRectAndRadius(
          Rect.fromLTWH(
            topLeft.dx - pad,
            topLeft.dy - pad,
            tp.width + pad * 2,
            tp.height + pad * 2,
          ),
          Radius.circular(4 / scale),
        ),
        Paint()..color = background,
      );
    }
    tp.paint(canvas, topLeft);
  }

  @override
  bool shouldRepaint(covariant _GraphPainter old) => true;
}
