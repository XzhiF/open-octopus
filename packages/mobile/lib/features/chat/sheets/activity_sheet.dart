import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../../app/theme.dart';
import '../../../core/format.dart';
import '../../../core/http.dart';
import '../../../core/models/chat.dart';
import '../../../core/work_phrases.dart';
import '../chat_controller.dart';
import 'sheet_shell.dart';

/// 活动抽屉（原型 D2–D4，2026-12-01）。
///
/// 与桌面「活动」同口径，两类后台工作 + 留档：
///   · 后台作业：`run_in_background` 的 Bash —— 日志尾 / 端口 / 单停；
///   · 子代理：Agent 工具派生 —— 派工原文 + 步骤时间线；
///   · 已结束留档：子代理 12 条 / 后台作业 20 条（对齐桌面）。
///
/// 运行中每 3s 拉一次列表；日志尾运行中每 2s 拉一次（≤8 KiB）。整轮停止
/// 也在这里（带后台作业数 + 二次确认）—— 输入行在「等后台」阶段留给发送。
Future<void> showActivitySheet(
  BuildContext context, {
  required ChatController chat,
}) {
  return showOctoSheet<void>(
    context,
    title: '活动',
    num: 'ACTIVITY',
    trailing: '后台作业 · 子代理 · 留档',
    maxHeightFactor: .9,
    builder: (_) => _ActivityBody(chat: chat),
  );
}

/// 留档深度（与桌面 activity-model 同值）。
const _subagentEndedLimit = 12;
const _backgroundEndedLimit = 20;
const _listPoll = Duration(seconds: 3);
const _outputPoll = Duration(seconds: 2);

class _ActivityBody extends StatefulWidget {
  const _ActivityBody({required this.chat});

  final ChatController chat;

  @override
  State<_ActivityBody> createState() => _ActivityBodyState();
}

class _ActivityBodyState extends State<_ActivityBody> {
  List<BackgroundRunInfo> _runs = const [];
  List<SubagentRunSummary> _subs = const [];
  bool _loaded = false;
  String? _error;
  bool _busy = false;
  Timer? _poll;

  _Selection? _sel;

  ChatController get chat => widget.chat;

  @override
  void initState() {
    super.initState();
    chat.addListener(_onChatChanged);
    unawaited(_load());
    _poll = Timer.periodic(_listPoll, (_) => unawaited(_load()));
  }

  @override
  void dispose() {
    _poll?.cancel();
    chat.removeListener(_onChatChanged);
    super.dispose();
  }

  /// 电平（后台作业 / 阶段）由尾随看门狗更新 —— 抽屉开着时跟着重画。
  void _onChatChanged() {
    if (mounted) setState(() {});
  }

  Future<void> _load() async {
    if (_busy) return;
    _busy = true;
    try {
      final results = await Future.wait([
        chat.api.sessionBackgroundRuns(chat.sessionId),
        chat.api.sessionSubagents(chat.sessionId),
      ]);
      if (!mounted) return;
      setState(() {
        _runs = results[0] as List<BackgroundRunInfo>;
        _subs = results[1] as List<SubagentRunSummary>;
        _loaded = true;
        _error = null;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loaded = true;
        _error = describeError(e);
      });
    } finally {
      _busy = false;
    }
  }

  /// 子代理以后台方式跑（`local_agent`）：只按子代理列一次，不重复。
  bool _isSubagentTask(String taskId, String? taskType) {
    if (taskType == 'local_agent') return true;
    return _subs.any((run) => run.id == taskId);
  }

  List<BackgroundTaskInfo> get _liveBg => chat.remoteBackgroundTasks
      .where((task) => !_isSubagentTask(task.id, task.taskType))
      .toList(growable: false);

  List<BackgroundRunInfo> get _endedBg {
    final liveIds = _liveBg.map((task) => task.id).toSet();
    final ended = _runs
        .where((row) => !liveIds.contains(row.taskId))
        .where((row) => !_isSubagentTask(row.taskId, row.taskType))
        .where((row) => !row.live)
        .toList()
      ..sort((a, b) {
        final at = a.endedAt ?? a.startedAt ?? DateTime(0);
        final bt = b.endedAt ?? b.startedAt ?? DateTime(0);
        return bt.compareTo(at);
      });
    return ended.take(_backgroundEndedLimit).toList(growable: false);
  }

  List<SubagentRunSummary> get _liveSubs {
    final live = _subs.where((run) => run.live).toList()
      ..sort((a, b) {
        final at = a.startedAt ?? DateTime(0);
        final bt = b.startedAt ?? DateTime(0);
        return at.compareTo(bt);
      });
    return live;
  }

  List<SubagentRunSummary> get _endedSubs {
    final ended = _subs.where((run) => !run.live).toList()
      ..sort((a, b) {
        final at = a.endedAt ?? a.startedAt ?? DateTime(0);
        final bt = b.endedAt ?? b.startedAt ?? DateTime(0);
        return bt.compareTo(at);
      });
    return ended.take(_subagentEndedLimit).toList(growable: false);
  }

  BackgroundRunInfo? _recordOf(String taskId) {
    for (final row in _runs) {
      if (row.taskId == taskId) return row;
    }
    return null;
  }

  @override
  Widget build(BuildContext context) {
    final sel = _sel;
    if (sel != null) {
      final back = _BackRow(onTap: () => setState(() => _sel = null));
      if (sel.kind == _SelKind.subagent) {
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            back,
            _SubagentDetail(chat: chat, run: sel.run!),
          ],
        );
      }
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          back,
          _BackgroundDetail(
            chat: chat,
            taskId: sel.taskId!,
            description: sel.description,
            // 留档行每 3s 会刷新：状态跟着「停 / 完成」立刻变，别停在打开时那一刻。
            record: _recordOf(sel.taskId!) ?? sel.record,
          ),
        ],
      );
    }

    final liveBg = _liveBg;
    final liveSubs = _liveSubs;
    final endedBg = _endedBg;
    final endedSubs = _endedSubs;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (chat.active) _TurnStopBar(chat: chat),
        if (!_loaded)
          const Padding(
            padding: EdgeInsets.symmetric(vertical: 18),
            child: Center(
              child: SizedBox(
                width: 16,
                height: 16,
                child: CircularProgressIndicator(
                  strokeWidth: 1.6,
                  color: Octo.teal,
                ),
              ),
            ),
          )
        else ...[
          if (_error != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Text(
                '活动列表不可读 · $_error',
                style: const TextStyle(
                  fontFamily: Octo.mono,
                  fontSize: 9.5,
                  color: Octo.red,
                ),
              ),
            ),
          if (liveBg.isEmpty && liveSubs.isEmpty)
            const Padding(
              padding: EdgeInsets.fromLTRB(2, 6, 2, 4),
              child: Text(
                '现在没有在跑的后台作业或子代理',
                style: TextStyle(
                  fontFamily: Octo.mono,
                  fontSize: 10.5,
                  height: 1.6,
                  color: Octo.dim,
                ),
              ),
            ),
          if (liveBg.isNotEmpty) ...[
            const SheetSec('运行中 · 后台作业'),
            for (final task in liveBg)
              SheetRow(
                icon: '▦',
                title: task.description.isEmpty ? task.id : task.description,
                description: _bgMeta(
                  taskType: task.taskType,
                  record: _recordOf(task.id),
                ),
                trailing: const _StatusPill(live: true),
                onTap: () => setState(() {
                  _sel = _Selection.background(
                    taskId: task.id,
                    description: task.description,
                    record: _recordOf(task.id),
                  );
                }),
              ),
          ],
          if (liveSubs.isNotEmpty) ...[
            const SheetSec('运行中 · 子代理'),
            for (final run in liveSubs)
              SheetRow(
                icon: '✦',
                iconColor: Octo.purple,
                title: _subTitle(run),
                description: _subMeta(run),
                trailing: const _StatusPill(live: true),
                onTap: () => setState(() {
                  _sel = _Selection.subagent(run);
                }),
              ),
          ],
          if (endedBg.isNotEmpty || endedSubs.isNotEmpty)
            const SheetSec('已结束 · 最近留档'),
          for (final row in endedBg)
            SheetRow(
              icon: '▦',
              iconColor: Octo.metal2,
              title: row.description.isEmpty ? row.taskId : row.description,
              description: _bgMeta(taskType: row.taskType, record: row),
              trailing: _StatusPill(status: row.status),
              onTap: () => setState(() {
                _sel = _Selection.background(
                  taskId: row.taskId,
                  description: row.description,
                  record: row,
                );
              }),
            ),
          for (final run in endedSubs)
            SheetRow(
              icon: '✦',
              iconColor: Octo.metal2,
              title: _subTitle(run),
              description: _subMeta(run),
              trailing: _StatusPill(status: run.status),
              onTap: () => setState(() {
                _sel = _Selection.subagent(run);
              }),
            ),
          const SheetFoot(
            '点一条进详情：后台作业看日志尾 / 端口 / 单停；子代理看步骤时间线。'
            '运行中每 3s 刷新；以后台方式跑的子代理只按子代理列一次。',
          ),
        ],
      ],
    );
  }

  static String _bgMeta({
    String? taskType,
    BackgroundRunInfo? record,
  }) {
    final parts = <String>[taskType ?? 'bash'];
    final elapsed = _elapsedLabel(record?.startedAt, record?.endedAt);
    if (elapsed != null) parts.add(elapsed);
    return parts.join(' · ');
  }

  static String _subTitle(SubagentRunSummary run) {
    final type = (run.agentType ?? 'agent').trim();
    final desc = (run.description ?? '').trim();
    if (desc.isEmpty) return type;
    return '$type · $desc';
  }

  static String _subMeta(SubagentRunSummary run) {
    final parts = <String>[];
    if (run.model != null && run.model!.isNotEmpty) parts.add(run.model!);
    final elapsed = _elapsedLabel(run.startedAt, run.endedAt);
    if (elapsed != null) parts.add(elapsed);
    if (run.totalTokens > 0) parts.add('${formatTokNum(run.totalTokens)} tok');
    if (run.costUsd != null) parts.add(formatCny(run.costUsd));
    if (run.toolUses > 0) parts.add('工具 ${run.toolUses}');
    return parts.join(' · ');
  }
}

enum _SelKind { background, subagent }

class _Selection {
  const _Selection._({
    required this.kind,
    this.taskId,
    this.description = '',
    this.record,
    this.run,
  });

  factory _Selection.background({
    required String taskId,
    required String description,
    BackgroundRunInfo? record,
  }) => _Selection._(
    kind: _SelKind.background,
    taskId: taskId,
    description: description,
    record: record,
  );

  factory _Selection.subagent(SubagentRunSummary run) =>
      _Selection._(kind: _SelKind.subagent, run: run);

  final _SelKind kind;
  final String? taskId;
  final String description;
  final BackgroundRunInfo? record;
  final SubagentRunSummary? run;
}

/// 详情页顶部的「‹ 活动」返回行。
class _BackRow extends StatelessWidget {
  const _BackRow({required this.onTap});

  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: InkWell(
        borderRadius: BorderRadius.circular(8),
        onTap: onTap,
        child: const Padding(
          padding: EdgeInsets.symmetric(vertical: 6, horizontal: 2),
          child: Text(
            '‹ 活动',
            style: TextStyle(
              fontFamily: Octo.mono,
              fontSize: 10.5,
              height: 1,
              color: Octo.teal,
            ),
          ),
        ),
      ),
    );
  }
}

/// 输入行在等后台时留给「直接发送」—— 整轮停止放这里（带后台数 + 确认）。
class _TurnStopBar extends StatelessWidget {
  const _TurnStopBar({required this.chat});

  final ChatController chat;

  Future<void> _confirm(BuildContext context) async {
    final live = chat.remoteBackgroundTasks.length;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: const Color(0xFF151132),
        title: const Text(
          '停止整轮？',
          style: TextStyle(fontSize: 15, color: Colors.white),
        ),
        content: Text(
          live > 0
              ? '这一轮还在等 $live 个后台作业 —— 停止整轮会把它们一并结束。\n'
                    '只想停其中一个作业，就点进那条详情单独停。'
              : '停止这一轮生成。',
          style: const TextStyle(
            fontFamily: Octo.mono,
            fontSize: 11,
            height: 1.7,
            color: Octo.metal,
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('继续跑着', style: TextStyle(color: Octo.metal)),
          ),
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('停整轮', style: TextStyle(color: Octo.red)),
          ),
        ],
      ),
    );
    if (ok == true) await chat.stop();
  }

  @override
  Widget build(BuildContext context) {
    final live = chat.remoteBackgroundTasks.length;
    return Padding(
      padding: const EdgeInsets.only(bottom: 9),
      child: Material(
        color: Colors.transparent,
        borderRadius: BorderRadius.circular(12),
        child: InkWell(
          borderRadius: BorderRadius.circular(12),
          onTap: () => unawaited(_confirm(context)),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 9),
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: Octo.red.withValues(alpha: .35)),
              color: Octo.red.withValues(alpha: .06),
            ),
            child: Row(
              children: [
                const Text(
                  '■ 停整轮',
                  style: TextStyle(
                    fontFamily: Octo.mono,
                    fontSize: 10,
                    height: 1,
                    fontWeight: FontWeight.w800,
                    color: Octo.red,
                  ),
                ),
                const SizedBox(width: 9),
                Expanded(
                  child: Text(
                    live > 0 ? '会一并结束 $live 个后台作业' : '停止这一轮生成',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      fontFamily: Octo.mono,
                      fontSize: 9.5,
                      height: 1.4,
                      color: Octo.dim,
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// 后台作业详情（原型 D3）：命令 / 端口 / 单停 / 日志尾。
class _BackgroundDetail extends StatefulWidget {
  const _BackgroundDetail({
    required this.chat,
    required this.taskId,
    required this.description,
    this.record,
  });

  final ChatController chat;
  final String taskId;
  final String description;
  final BackgroundRunInfo? record;

  @override
  State<_BackgroundDetail> createState() => _BackgroundDetailState();
}

class _BackgroundDetailState extends State<_BackgroundDetail> {
  BackgroundTaskOutput? _output;
  String? _error;
  bool _confirming = false;
  bool _stopping = false;
  bool _stopRequested = false;
  Timer? _poll;

  bool get _live => !_stopRequested && (widget.record?.live ?? true);

  @override
  void didUpdateWidget(covariant _BackgroundDetail oldWidget) {
    super.didUpdateWidget(oldWidget);
    // 父级每 3s 刷新留档行：作业被别处停掉 / 自然结束时，本地也收口。
    if (oldWidget.record?.status != widget.record?.status && !_live) {
      _poll?.cancel();
      _poll = null;
      unawaited(_fetch());
    }
  }

  @override
  void initState() {
    super.initState();
    unawaited(_fetch());
  }

  @override
  void dispose() {
    _poll?.cancel();
    super.dispose();
  }

  Future<void> _fetch() async {
    try {
      final out = await widget.chat.api.backgroundOutput(
        widget.chat.sessionId,
        widget.taskId,
      );
      if (!mounted) return;
      setState(() {
        _output = out;
        _error = null;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = describeError(e));
    }
    if (mounted && _live) {
      _poll = Timer(_outputPoll, () => unawaited(_fetch()));
    }
  }

  Future<void> _stop() async {
    if (_stopping) return;
    setState(() => _stopping = true);
    try {
      await widget.chat.api.stopBackgroundTask(
        widget.chat.sessionId,
        widget.taskId,
      );
      if (!mounted) return;
      _poll?.cancel();
      _poll = null;
      setState(() {
        _stopRequested = true;
        _confirming = false;
        _stopping = false;
      });
      // 电平要等下一拍看门狗才会摘掉；先把日志再拉一次（服务端会回退读文件）。
      unawaited(_fetch());
    } catch (e) {
      if (!mounted) return;
      setState(() => _stopping = false);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('停止失败 · ${describeError(e)}'),
          backgroundColor: Octo.red.withValues(alpha: .92),
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final record = widget.record;
    final output = _output;
    final ports = _detectPorts(widget.description, output?.output ?? '');
    final elapsed = _elapsedLabel(record?.startedAt, record?.endedAt);

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Wrap(
          spacing: 5,
          runSpacing: 5,
          children: [
            _StatusPill(
              live: _live,
              status: _stopRequested ? 'stopped' : record?.status,
            ),
            _MetaChip(record?.taskType ?? 'bash'),
            const _MetaChip('run_in_background'),
            if (elapsed != null) _MetaChip(elapsed),
            _MetaChip('id ${_shortId(widget.taskId)}'),
          ],
        ),
        const SheetSec('⌁ 启动命令'),
        _CodeBox(widget.description.isEmpty ? widget.taskId : widget.description),
        if (ports.isNotEmpty) ...[
          SheetSec('↗ 识别到的端口', trailing: '来自命令 + 日志尾'),
          Wrap(
            spacing: 7,
            runSpacing: 7,
            children: [
              for (final port in ports)
                _PortChip(port: port),
            ],
          ),
        ],
        const SizedBox(height: 10),
        if (_live) ...[
          Row(
            children: [
              SheetPill(
                label: _stopping ? '停止中…' : '■ 停止作业',
                tone: SheetPillTone.red,
                onTap: _stopping
                    ? null
                    : () => setState(() => _confirming = !_confirming),
              ),
              const SizedBox(width: 9),
              const Expanded(
                child: Text(
                  '只停这一个 · 主对话继续跑',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontFamily: Octo.mono,
                    fontSize: 9.5,
                    height: 1.5,
                    color: Octo.dim,
                  ),
                ),
              ),
            ],
          ),
          if (_confirming) ...[
            const SizedBox(height: 9),
            Container(
              padding: const EdgeInsets.fromLTRB(11, 10, 11, 10),
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: Octo.red.withValues(alpha: .35)),
                color: Octo.red.withValues(alpha: .06),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const Text(
                    '⚠ 确认停止这个后台作业？',
                    style: TextStyle(
                      fontFamily: Octo.mono,
                      fontSize: 10.5,
                      height: 1.4,
                      fontWeight: FontWeight.w800,
                      color: Octo.red,
                    ),
                  ),
                  const SizedBox(height: 6),
                  Text(
                    '只停「${widget.description}」，本轮对话不受影响；'
                    '停止后以「已停止」留档。',
                    style: const TextStyle(
                      fontFamily: Octo.mono,
                      fontSize: 10,
                      height: 1.7,
                      color: Octo.metal,
                    ),
                  ),
                  const SizedBox(height: 9),
                  Row(
                    children: [
                      Expanded(
                        child: OutlinedButton(
                          onPressed: () =>
                              setState(() => _confirming = false),
                          style: OutlinedButton.styleFrom(
                            side: const BorderSide(color: Octo.hairline),
                            foregroundColor: Octo.metal,
                            padding: const EdgeInsets.symmetric(vertical: 10),
                          ),
                          child: const Text(
                            '继续跑着',
                            style: TextStyle(
                              fontFamily: Octo.mono,
                              fontSize: 10,
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: OutlinedButton(
                          onPressed: _stopping ? null : () => unawaited(_stop()),
                          style: OutlinedButton.styleFrom(
                            side: BorderSide(
                              color: Octo.red.withValues(alpha: .5),
                            ),
                            foregroundColor: Octo.red,
                            backgroundColor: Octo.red.withValues(alpha: .12),
                            padding: const EdgeInsets.symmetric(vertical: 10),
                          ),
                          child: Text(
                            _stopping ? '停止中…' : '停止作业',
                            style: const TextStyle(
                              fontFamily: Octo.mono,
                              fontSize: 10,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ],
        ],
        SheetSec(
          '日志尾',
          trailing: output == null
              ? null
              : _live
              ? '实时 · 2s'
              : output.source == 'file'
              ? '已结束 · output_file'
              : '已结束',
        ),
        _LogTail(output: output, error: _error, live: _live),
        const SheetFoot(
          '运行中每 2s 拉一次 get_task_output（≤8 KiB）；结束后回退读 '
          'output_file 末尾，仍可回看。',
        ),
      ],
    );
  }
}

/// 子代理详情（原型 D4）：派工原文 + 步骤时间线。
class _SubagentDetail extends StatefulWidget {
  const _SubagentDetail({required this.chat, required this.run});

  final ChatController chat;
  final SubagentRunSummary run;

  @override
  State<_SubagentDetail> createState() => _SubagentDetailState();
}

class _SubagentDetailState extends State<_SubagentDetail> {
  SubagentRunDetail? _detail;
  String? _error;
  Timer? _poll;

  bool get _live => widget.run.live;

  @override
  void initState() {
    super.initState();
    unawaited(_fetch());
  }

  @override
  void dispose() {
    _poll?.cancel();
    super.dispose();
  }

  Future<void> _fetch() async {
    try {
      final detail = await widget.chat.api.sessionSubagent(
        widget.chat.sessionId,
        widget.run.id,
      );
      if (!mounted) return;
      setState(() {
        _detail = detail;
        _error = null;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = describeError(e));
    }
    if (mounted && _live) {
      _poll = Timer(_listPoll, () => unawaited(_fetch()));
    }
  }

  @override
  Widget build(BuildContext context) {
    final run = _detail?.run ?? widget.run;
    final steps = _detail?.steps ?? const <SubagentLogBlock>[];
    final elapsed = _elapsedLabel(run.startedAt, run.endedAt);

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Wrap(
          spacing: 5,
          runSpacing: 5,
          children: [
            _StatusPill(live: run.live, status: run.status),
            if (run.agentType != null) _MetaChip('agent · ${run.agentType}'),
            if (run.model != null && run.model!.isNotEmpty)
              _MetaChip(run.model!),
            if (run.totalTokens > 0)
              _MetaChip('${formatTokNum(run.totalTokens)} tok'),
            if (run.costUsd != null) _MetaChip(formatCny(run.costUsd)),
            if (elapsed != null) _MetaChip(elapsed),
          ],
        ),
        if (run.prompt != null && run.prompt!.trim().isNotEmpty) ...[
          const SheetSec('⌁ 派工原文'),
          _CodeBox(run.prompt!.trim()),
        ],
        SheetSec(
          '步骤 · ${steps.isEmpty ? run.stepCount : steps.length}',
          trailing: _live ? '运行中 3s 刷新' : '留档只读',
        ),
        if (_error != null)
          Text(
            '步骤不可读 · $_error',
            style: const TextStyle(
              fontFamily: Octo.mono,
              fontSize: 9.5,
              color: Octo.red,
            ),
          )
        else if (steps.isEmpty)
          const Text(
            '还没有可显示的步骤',
            style: TextStyle(
              fontFamily: Octo.mono,
              fontSize: 10.5,
              color: Octo.dim,
            ),
          )
        else
          for (final step in steps) _SubagentStep(step: step),
        if (run.summary != null && run.summary!.trim().isNotEmpty)
          SheetFoot('总结：${run.summary!.trim()}'),
      ],
    );
  }
}

/// 子代理一步：与主转录同一套 TUI 语法（正文 / 思考 / 工具）。
class _SubagentStep extends StatelessWidget {
  const _SubagentStep({required this.step});

  final SubagentLogBlock step;

  @override
  Widget build(BuildContext context) {
    switch (step.kind) {
      case 'thinking':
        final text = (step.text ?? '').trim();
        if (text.isEmpty) return const SizedBox.shrink();
        return Container(
          margin: const EdgeInsets.only(bottom: 5),
          padding: const EdgeInsets.only(left: 8),
          decoration: BoxDecoration(
            border: Border(
              left: BorderSide(color: Octo.metal.withValues(alpha: .28)),
            ),
          ),
          child: Text(
            text,
            maxLines: 6,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(
              fontFamily: Octo.mono,
              fontSize: 10,
              height: 1.65,
              color: Octo.dim,
            ),
          ),
        );
      case 'tool_use':
        final name = (step.toolName ?? 'tool').trim();
        final input = (step.text ?? step.content ?? '').trim();
        return Padding(
          padding: const EdgeInsets.only(bottom: 4),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text(
                '▸ ',
                style: TextStyle(
                  fontFamily: Octo.mono,
                  fontSize: 10.5,
                  height: 1.6,
                  color: Octo.teal,
                ),
              ),
              Text(
                name,
                style: const TextStyle(
                  fontFamily: Octo.mono,
                  fontSize: 10.5,
                  height: 1.6,
                  fontWeight: FontWeight.w700,
                  color: Color(0xFF7FB7FF),
                ),
              ),
              if (input.isNotEmpty) ...[
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    _oneLine(input),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      fontFamily: Octo.mono,
                      fontSize: 10,
                      height: 1.6,
                      color: Octo.dim,
                    ),
                  ),
                ),
              ] else
                const Spacer(),
            ],
          ),
        );
      case 'tool_result':
        final text = (step.content ?? step.text ?? '').trim();
        if (text.isEmpty) return const SizedBox.shrink();
        return Padding(
          padding: const EdgeInsets.only(left: 12, bottom: 5),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                step.isError ? '✗ ' : '✓ ',
                style: TextStyle(
                  fontFamily: Octo.mono,
                  fontSize: 9.5,
                  height: 1.6,
                  fontWeight: FontWeight.w800,
                  color: step.isError ? Octo.red : Octo.green,
                ),
              ),
              Expanded(
                child: Text(
                  _oneLine(text),
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    fontFamily: Octo.mono,
                    fontSize: 9.5,
                    height: 1.6,
                    color: Octo.dim,
                  ),
                ),
              ),
            ],
          ),
        );
      default:
        final text = (step.text ?? step.content ?? '').trim();
        if (text.isEmpty) return const SizedBox.shrink();
        return Padding(
          padding: const EdgeInsets.only(bottom: 6),
          child: Text.rich(
            TextSpan(
              children: [
                const TextSpan(
                  text: '✳ ',
                  style: TextStyle(
                    color: Color(0xD9FF6FB5),
                    fontWeight: FontWeight.w700,
                  ),
                ),
                TextSpan(text: text),
              ],
            ),
            maxLines: 8,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(
              fontFamily: Octo.mono,
              fontSize: 10.5,
              height: 1.7,
              color: Octo.ink,
            ),
          ),
        );
    }
  }
}

/// 状态药丸：运行中琥珀 / 已完成绿 / 失败红 / 已停止灰。
class _StatusPill extends StatelessWidget {
  const _StatusPill({this.live = false, this.status});

  final bool live;
  final String? status;

  @override
  Widget build(BuildContext context) {
    final (label, color) = live
        ? ('● 运行中', Octo.amber)
        : switch (status) {
            'completed' => ('✓ 已完成', Octo.green),
            'failed' => ('✗ 失败', Octo.red),
            'killed' => ('■ 已终止', Octo.metal2),
            'stopped' => ('■ 已停止', Octo.metal2),
            _ => ('■ 已结束', Octo.metal2),
          };
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: color.withValues(alpha: .45)),
        color: color.withValues(alpha: .08),
      ),
      child: Text(
        label,
        style: TextStyle(
          fontFamily: Octo.mono,
          fontSize: 9,
          height: 1,
          fontWeight: FontWeight.w800,
          letterSpacing: .3,
          color: color,
        ),
      ),
    );
  }
}

/// 详情页的身份小 chip（`.apill`）。
class _MetaChip extends StatelessWidget {
  const _MetaChip(this.label);

  final String label;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: Octo.metal.withValues(alpha: .2)),
      ),
      child: Text(
        label,
        style: const TextStyle(
          fontFamily: Octo.mono,
          fontSize: 9,
          height: 1,
          letterSpacing: .3,
          fontWeight: FontWeight.w700,
          color: Octo.dim,
        ),
      ),
    );
  }
}

/// 启动命令 / 派工原文的等宽块（原型 `.code`）。
class _CodeBox extends StatelessWidget {
  const _CodeBox(this.text);

  final String text;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: Octo.hairlineSoft),
        color: const Color(0xB8100D28),
      ),
      child: SelectableText(
        text,
        style: const TextStyle(
          fontFamily: Octo.mono,
          fontSize: 10,
          height: 1.7,
          color: Octo.metal,
        ),
      ),
    );
  }
}

/// 端口 chip：手机上没有 localhost，点一下复制（粘到电脑浏览器用）。
class _PortChip extends StatelessWidget {
  const _PortChip({required this.port});

  final int port;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      borderRadius: BorderRadius.circular(999),
      onTap: () async {
        await Clipboard.setData(ClipboardData(text: 'localhost:$port'));
        if (!context.mounted) return;
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('已复制 localhost:$port')),
        );
      },
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 5),
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(999),
          border: Border.all(color: Octo.teal.withValues(alpha: .4)),
          color: Octo.teal.withValues(alpha: .07),
        ),
        child: Text(
          'localhost:$port',
          style: const TextStyle(
            fontFamily: Octo.mono,
            fontSize: 9.5,
            height: 1,
            fontWeight: FontWeight.w700,
            color: Octo.teal,
          ),
        ),
      ),
    );
  }
}

/// 日志尾：运行中提示每 2s 刷新；结束后提示读自 output_file。
class _LogTail extends StatelessWidget {
  const _LogTail({required this.output, required this.error, required this.live});

  final BackgroundTaskOutput? output;
  final String? error;
  final bool live;

  @override
  Widget build(BuildContext context) {
    final out = output;
    final String text;
    if (out == null) {
      text = error != null
          ? '日志不可读 · $error'
          : (live ? '（还没有输出 · 每 2s 刷新）' : '（这个作业没有留下输出）');
    } else if (out.output.trim().isEmpty) {
      text = live ? '（还没有输出 · 每 2s 刷新）' : '（这个作业没有留下输出）';
    } else {
      text = out.output;
    }
    final bytesHint = out != null && out.totalBytes > 0
        ? '${(out.totalBytes / 1024).toStringAsFixed(1)} KiB'
              '${out.truncated ? ' · 只显示末尾' : ''}'
        : null;
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
      constraints: const BoxConstraints(maxHeight: 170),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: Octo.hairlineSoft),
        color: const Color(0xC9060510),
      ),
      child: SingleChildScrollView(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (bytesHint != null)
              Text(
                bytesHint,
                style: const TextStyle(
                  fontFamily: Octo.mono,
                  fontSize: 8.5,
                  height: 1.4,
                  color: Octo.faint,
                ),
              ),
            SelectableText(
              text,
              style: TextStyle(
                fontFamily: Octo.mono,
                fontSize: 9,
                height: 1.7,
                color: error != null && out == null ? Octo.red : Octo.metal,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

// ── 小工具 ─────────────────────────────────────────────────────────

String? _elapsedLabel(DateTime? start, DateTime? end) {
  if (start == null) return null;
  final e = end ?? DateTime.now();
  final seconds = e.difference(start).inSeconds;
  if (seconds < 0) return null;
  return formatWorkElapsed(seconds);
}

String _oneLine(String text) =>
    text.replaceAll(RegExp(r'\s+'), ' ').trim();

String _shortId(String id) =>
    id.length <= 8 ? id : id.substring(0, 8);

/// 从启动命令 + 日志尾里认端口（与桌面 activity-model 同口径的简化版）。
List<int> _detectPorts(String description, String output) {
  final tail = output.length > 4000
      ? output.substring(output.length - 4000)
      : output;
  final text = '$description\n$tail';
  final found = <int>{};
  final patterns = <RegExp>[
    RegExp(r'(?:localhost|127\.0\.0\.1)[:=](\d{2,5})'),
    RegExp(r'--port[= ](\d{2,5})'),
    RegExp(r'listening on[^\n]*?:(\d{2,5})', caseSensitive: false),
    RegExp(r'\bport[= :](\d{2,5})', caseSensitive: false),
  ];
  for (final re in patterns) {
    for (final match in re.allMatches(text)) {
      final port = int.tryParse(match.group(1) ?? '');
      if (port != null && port > 0 && port < 65536) found.add(port);
    }
  }
  final list = found.toList()..sort();
  return list;
}
