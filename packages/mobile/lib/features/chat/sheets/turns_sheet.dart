import 'package:flutter/material.dart';

import '../../../app/theme.dart';
import '../../../core/format.dart';
import 'sheet_shell.dart';

/// 一轮真人发言（通讯台「≡ 轮次」抽屉里的一条）。
class TurnEntry {
  const TurnEntry({
    required this.id,
    required this.index,
    required this.text,
    required this.createdAt,
  });

  final String id;

  /// 从 1 开始的轮次号（服务端稳定编号 `no`）。
  final int index;
  final String text;
  final String createdAt;
}

/// 轮次索引的一页（服务端权威源：`GET /api/agent/sessions/:id/turns`）。
class TurnsPage {
  const TurnsPage({
    required this.items,
    required this.total,
    required this.hasMore,
  });

  /// 新的在前。
  final List<TurnEntry> items;

  /// 全量 COUNT（与消息加载窗口无关）。
  final int total;
  final bool hasMore;
}

typedef TurnsLoader =
    Future<TurnsPage> Function({String? cursor, String? cursorId});

/// 轮次索引（原型 E3）：一条 = 你的一句话，新的在上。
///
/// 数据来自服务端 `/turns`（全量 `total` + 游标分页，每页 50 条）；滚到底部
/// 点「加载更早」再取下一页，不随转录首屏只拉 5 条而缩水。
///
/// 返回值是用户点选的那条用户消息 id；调用方收起抽屉后把消息滚到那一行
/// 并闪一下（本地没加载就走锚点窗口，见 `ChatController.loadAtAnchor`）。
Future<String?> showTurnsSheet(
  BuildContext context, {
  required TurnsLoader loadPage,
  int? total,
}) {
  return showOctoSheet<String>(
    context,
    title: '轮次',
    num: 'TURNS',
    trailing: '${total != null ? total : '—'} 轮 · 新的在上',
    maxHeightFactor: .78,
    builder: (ctx) => _TurnsSheetBody(loadPage: loadPage),
  );
}

class _TurnsSheetBody extends StatefulWidget {
  const _TurnsSheetBody({required this.loadPage});

  final TurnsLoader loadPage;

  @override
  State<_TurnsSheetBody> createState() => _TurnsSheetBodyState();
}

class _TurnsSheetBodyState extends State<_TurnsSheetBody> {
  final List<TurnEntry> _turns = [];
  int _total = 0;
  bool _hasMore = true;
  bool _loading = true;
  bool _loadingMore = false;
  Object? _error;
  bool _loadedOnce = false;

  @override
  void initState() {
    super.initState();
    _loadMore(initial: true);
  }

  Future<void> _loadMore({bool initial = false}) async {
    if (_loadingMore && !initial) return;
    if (!_hasMore && !initial) return;
    setState(() {
      if (initial) {
        _loading = true;
        _error = null;
      } else {
        _loadingMore = true;
      }
    });
    try {
      final cursor = _turns.isEmpty ? null : _turns.last.createdAt;
      final cursorId = _turns.isEmpty ? null : _turns.last.id;
      final page = await widget.loadPage(cursor: cursor, cursorId: cursorId);
      if (!mounted) return;
      setState(() {
        final known = _turns.map((t) => t.id).toSet();
        _turns.addAll(page.items.where((t) => !known.contains(t.id)));
        _total = page.total > 0 ? page.total : _turns.length;
        _hasMore = page.hasMore;
        _loading = false;
        _loadingMore = false;
        _loadedOnce = true;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _loadingMore = false;
        if (!_loadedOnce) _error = e;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading && _turns.isEmpty) {
      return const SheetFoot('正在读取轮次…');
    }
    if (_error != null && _turns.isEmpty) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          const SheetFoot('轮次读取失败 —— 点下面重试'),
          TextButton(
            onPressed: () => _loadMore(initial: true),
            child: const Text('重试'),
          ),
        ],
      );
    }
    if (_turns.isEmpty) {
      return const SheetFoot('还没有轮次 —— 先说一句');
    }
    final ordered = [..._turns]..sort((a, b) => b.index.compareTo(a.index));
    final currentIndex = _total > 0
        ? _total
        : ordered.map((t) => t.index).reduce((a, b) => a > b ? a : b);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      mainAxisSize: MainAxisSize.min,
      children: [
        for (final turn in ordered)
          Padding(
            padding: const EdgeInsets.only(bottom: 5),
            child: _TurnRow(
              turn: turn,
              current: turn.index == currentIndex,
              onTap: () => Navigator.of(context).pop(turn.id),
            ),
          ),
        if (_hasMore)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 6),
            child: TextButton(
              onPressed: _loadingMore ? null : () => _loadMore(),
              child: Text(
                _loadingMore
                    ? '加载更早的轮次…'
                    : '加载更早的轮次（已显示 ${ordered.length}/$_total）',
                style: const TextStyle(
                  fontFamily: Octo.mono,
                  fontSize: 10.5,
                  color: Octo.teal,
                ),
              ),
            ),
          )
        else
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 6),
            child: Text(
              '已全部显示 · 共 $_total 轮',
              textAlign: TextAlign.center,
              style: const TextStyle(
                fontFamily: Octo.mono,
                fontSize: 9.5,
                color: Octo.faint,
              ),
            ),
          ),
        const SheetFoot('点一条 = 抽屉收起，消息滚到那一行并闪一下（粉）。当前轮青色，跳转目标粉色。'),
      ],
    );
  }
}

class _TurnRow extends StatelessWidget {
  const _TurnRow({
    required this.turn,
    required this.current,
    required this.onTap,
  });

  final TurnEntry turn;
  final bool current;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Colors.transparent,
      borderRadius: BorderRadius.circular(12),
      child: InkWell(
        borderRadius: BorderRadius.circular(12),
        onTap: onTap,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 10),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(12),
            border: Border(
              left: BorderSide(
                color: current ? Octo.teal : Colors.transparent,
                width: 2,
              ),
            ),
            color: current
                ? Octo.teal.withValues(alpha: .07)
                : Colors.white.withValues(alpha: .025),
          ),
          child: Row(
            children: [
              SizedBox(
                width: 26,
                child: Text(
                  '${turn.index}',
                  style: TextStyle(
                    fontFamily: Octo.mono,
                    fontSize: 11,
                    fontWeight: FontWeight.w800,
                    color: current ? Octo.teal : Octo.metal2,
                  ),
                ),
              ),
              Expanded(
                child: Text(
                  turn.text.replaceAll(RegExp(r'\s+'), ' ').trim(),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontFamily: Octo.mono,
                    fontSize: 10.5,
                    height: 1.5,
                    color: current ? Colors.white : Octo.metal,
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Text(
                formatAgoShort(turn.createdAt),
                style: const TextStyle(
                  fontFamily: Octo.mono,
                  fontSize: 9,
                  color: Octo.dim,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
