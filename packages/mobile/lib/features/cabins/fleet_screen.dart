import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../app/theme.dart';
import '../../core/composer_settings.dart';
import '../../core/format.dart';
import '../../core/models/cabin.dart';
import '../../core/models/chat.dart';
import '../../core/models/device.dart';
import '../../core/models/quote.dart';
import '../../core/models/task.dart';
import '../../core/nav.dart';
import '../../core/providers.dart';
import '../../widgets/link_banner.dart';
import '../../widgets/octo_bar.dart';
import '../../widgets/panel.dart';
import '../../widgets/scene_background.dart';
import '../../widgets/states.dart';

enum CabinTab { attention, sessions, tasks }

/// E2 · 编队：主 chat 右上角「☰ 编队」进这里 —— 待你定 / 会话 / 任务（任务只读）。
/// 硬规则：界面上不出现「改状态」的按钮 —— 点待你定就回主 chat，把那一问挂到
/// 输入框上方；你用人话说，agent 去改。
class FleetScreen extends ConsumerStatefulWidget {
  const FleetScreen({super.key, required this.cabinId});

  final String cabinId;

  @override
  ConsumerState<FleetScreen> createState() => _FleetScreenState();
}

class _FleetScreenState extends ConsumerState<FleetScreen>
    with WidgetsBindingObserver {
  CabinTab _tab = CabinTab.attention;
  Timer? _refreshDebounce;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _refreshDebounce?.cancel();
    super.dispose();
  }

  /// 切后台断流后回来：先拉一次快照（SSE 在后台可能被系统掐掉）。
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _refreshNow();
  }

  /// 服务端会连发几条 cabin_view（提问 / 决策 / 委派各自一次），合并成一次拉取。
  void _scheduleRefresh() {
    _refreshDebounce?.cancel();
    _refreshDebounce = Timer(const Duration(milliseconds: 450), _refreshNow);
  }

  void _refreshNow() {
    if (!mounted) return;
    ref.invalidate(cabinDetailProvider(widget.cabinId));
  }

  @override
  Widget build(BuildContext context) {
    final detailAsync = ref.watch(cabinDetailProvider(widget.cabinId));
    final detail = detailAsync.value;
    final cabin = detail?.cabin;
    final workspaceId = cabin?.workspaceId;
    final device = ref.watch(currentDeviceProvider);
    final status = device == null
        ? DeviceStatus.unknown
        : (ref.watch(deviceStatusProvider(device.id)).value ?? DeviceStatus.unknown);

    // 舱事件：attention / 状态一变就重拉快照（见 providers.cabinEventsProvider）。
    ref.listen(cabinEventsProvider(widget.cabinId), (_, next) {
      final event = next.value;
      if (event == null) return;
      if (event.event == 'cabin_view' || event.event == 'cabin_status') {
        _scheduleRefresh();
      }
    });

    final sessionsAsync = ref.watch(cabinSessionsProvider(widget.cabinId));
    final tasksAsync = ref.watch(cabinTasksProvider(widget.cabinId));
    // 哪几条会话此刻有 agent 在跑（桌面编队同款运行态；点进会话即可看实时输出）。
    final runningAgents =
        ref.watch(runningAgentsProvider).value ?? const <RunningAgentSession>[];
    final runningIds = <String>{for (final agent in runningAgents) agent.id};

    final attention = detail?.attentionList ?? const <AttentionItem>[];
    final sessions = sessionsAsync.value ?? const <SessionRef>[];
    final tasks = tasksAsync.value ?? const <TaskItem>[];

    return Scaffold(
      backgroundColor: Octo.screen,
      body: SceneBackground(
        asset: SceneBackground.cruise,
        child: SafeArea(
          child: Column(
            children: [
              OctoBar(
                title: '编队',
                num: 'FLEET',
                subtitle: [cabin?.name, device?.name].whereType<String>().join(' · '),
                onBack: () => back(context),
                padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
              ),
              LinkBanner(
                status: status,
                onRetry: () {
                  if (device != null) ref.invalidate(deviceStatusProvider(device.id));
                  _refreshNow();
                },
              ),
              _Segmented(
                value: _tab,
                onChanged: (v) => setState(() => _tab = v),
                items: [
                  ('待你定', attention.length),
                  ('会话', sessions.length),
                  ('任务', tasks.length),
                ],
              ),
              Expanded(
                child: RefreshIndicator(
                  color: Octo.teal,
                  backgroundColor: Octo.indigo2,
                  onRefresh: () async {
                    if (device != null) ref.invalidate(deviceStatusProvider(device.id));
                    ref.invalidate(cabinDetailProvider(widget.cabinId));
                    ref.invalidate(cabinTasksProvider(widget.cabinId));
                    ref.invalidate(cabinSessionsProvider(widget.cabinId));
                    await Future<void>.delayed(const Duration(milliseconds: 500));                  },
                  child: detailAsync.when(
                    loading: () => ListView(
                      physics: const AlwaysScrollableScrollPhysics(),
                      children: const [SizedBox(height: 140), LoadingState()],
                    ),
                    error: (error, _) => ListView(
                      physics: const AlwaysScrollableScrollPhysics(),
                      children: [
                        const SizedBox(height: 20),
                        ErrorState(
                          error: error,
                          onRetry: () => ref.invalidate(cabinDetailProvider(widget.cabinId)),
                        ),
                      ],
                    ),
                    data: (_) => switch (_tab) {
                      CabinTab.attention => _AttentionList(
                          items: attention,
                          onOpen: _openAttention,
                        ),
                      CabinTab.sessions => _SessionsList(
                          workspaceId: workspaceId,
                          sessions: sessions,
                          runningIds: runningIds,
                          loading: sessionsAsync.isLoading,
                          error: sessionsAsync.error,
                          onRetry: () {
                            ref.invalidate(cabinSessionsProvider(widget.cabinId));
                          },
                          onOpen: (session) => context.push(
                            '/session/$workspaceId/${session.id}?agent=1',
                          ),
                          onNew: workspaceId == null ? null : () => _createSession(workspaceId),
                        ),
                      CabinTab.tasks => _TasksList(
                          cabinId: widget.cabinId,
                          tasks: tasks,
                          loading: tasksAsync.isLoading,
                          error: tasksAsync.error,
                          onRetry: () => ref.invalidate(cabinTasksProvider(widget.cabinId)),
                        ),
                    },
                  ),
                ),
              ),
              RailLine(
                left: '⬡ ${cabin?.name ?? '舱'}',
                middle: switch (_tab) {
                  CabinTab.attention => '待你定 ${attention.length}',
                  CabinTab.sessions => '会话 ${sessions.length}',
                  CabinTab.tasks => '任务 ${tasks.length}',
                },
                right: 'OPEN ${detail?.health.running ?? 0}',
              ),
            ],
          ),
        ),
      ),
    );
  }

  /// 点「待你定」= 回舱主 chat，带上这一问的引用（原型 E2 → E）。
  void _openAttention(AttentionItem item) {
    context.pop(SessionQuote.fromAttention(item));
  }

  Future<void> _createSession(String workspaceId) async {
    final api = ref.read(apiProvider);
    if (api == null) return;
    try {
      // 新会话继承通讯台最近选择的引擎（不另加一步选择）。
      final provider = ref.read(composerSettingsProvider).provider;
      final session = await api.createAgentSession(
        workspaceId,
        provider: provider,
      );
      await api.registerCabinSession(widget.cabinId, session.id);
      if (!mounted) return;
      ref.invalidate(cabinSessionsProvider(widget.cabinId));
      context.push('/session/$workspaceId/${session.id}?agent=1');
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(describeError(e)), backgroundColor: Octo.red.withValues(alpha: .9)),
      );
    }
  }
}

class _Segmented extends StatelessWidget {
  const _Segmented({required this.value, required this.onChanged, required this.items});

  final CabinTab value;
  final ValueChanged<CabinTab> onChanged;

  /// (label, count)
  final List<(String, int)> items;

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.fromLTRB(16, 8, 16, 12),
      padding: const EdgeInsets.all(4),
      decoration: BoxDecoration(
        color: const Color(0xA80A0818),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: Octo.hairlineSoft),
      ),
      child: Row(
        children: [
          for (var i = 0; i < items.length; i++) ...[
            if (i > 0) const SizedBox(width: 4),
            Expanded(
              child: _SegItem(
                label: items[i].$1,
                count: items[i].$2,
                active: CabinTab.values[i] == value,
                onTap: () => onChanged(CabinTab.values[i]),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _SegItem extends StatelessWidget {
  const _SegItem({
    required this.label,
    required this.count,
    required this.active,
    required this.onTap,
  });

  final String label;
  final int count;
  final bool active;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      behavior: HitTestBehavior.opaque,
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: 10),
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(12),
          gradient: active ? Octo.accentGradient : null,
        ),
        alignment: Alignment.center,
        child: Text.rich(
          TextSpan(
            children: [
              TextSpan(
                text: label,
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: active ? FontWeight.w700 : FontWeight.w600,
                  letterSpacing: .2,
                  color: active ? const Color(0xFF06131A) : Octo.dim,
                ),
              ),
              if (count > 0)
                TextSpan(
                  text: ' $count',
                  style: TextStyle(
                    fontFamily: Octo.mono,
                    fontSize: 9,
                    fontWeight: FontWeight.w800,
                    color: active ? const Color(0xFF06131A) : Octo.dim,
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

class _AttentionList extends StatelessWidget {
  const _AttentionList({required this.items, this.onOpen});

  final List<AttentionItem> items;
  final ValueChanged<AttentionItem>? onOpen;

  @override
  Widget build(BuildContext context) {
    if (items.isEmpty) {
      return ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        children: const [
          SizedBox(height: 80),
          EmptyState(
            title: '这儿没有等你的事',
            detail: '有待你定 / 待验收的时候会出现在这里\n状态由 agent 改，你只管说话',
          ),
        ],
      );
    }
    return ListView(
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(16, 2, 16, 16),
      children: [
        for (final item in items) ...[
          _AttentionCard(
            item: item,
            onTap: onOpen == null ? null : () => onOpen!(item),
          ),
          const SizedBox(height: 10),
        ],
        const Padding(
          padding: EdgeInsets.fromLTRB(4, 4, 4, 0),
          child: Text(
            '点任意一条 = 回到主 chat，把这个问题引用进输入框',
            style: TextStyle(
              fontFamily: Octo.mono,
              fontSize: 10,
              height: 1.6,
              color: Octo.faint,
            ),
          ),
        ),
      ],
    );
  }
}

class _AttentionCard extends StatelessWidget {
  const _AttentionCard({required this.item, this.onTap});

  final AttentionItem item;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final color = switch (item.stage) {
      AttentionStage.review => Octo.pink,
      AttentionStage.blocked => Octo.red,
      AttentionStage.notice => Octo.teal,
      _ => Octo.amber,
    };
    final body = item.quoteText;
    final showBody = body.trim().isNotEmpty && body.trim() != item.subjectName.trim();

    return AccentPanel(
      accent: color,
      onTap: onTap,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              StatusPill(label: item.stage.label, color: color),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  item.sourceLine,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    fontFamily: Octo.mono,
                    fontSize: 9.5,
                    letterSpacing: .3,
                    color: Octo.dim,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Text(
            item.subjectName,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(
              fontSize: 13,
              fontWeight: FontWeight.w600,
              height: 1.5,
              color: Colors.white,
            ),
          ),
          if (showBody) ...[
            const SizedBox(height: 6),
            Text(
              body,
              maxLines: 3,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(
                fontFamily: Octo.mono,
                fontSize: 10.5,
                height: 1.65,
                color: Octo.ink2,
              ),
            ),
          ],
          if (onTap != null) ...[
            const SizedBox(height: 10),
            const Align(
              alignment: Alignment.centerRight,
              child: Text(
                '去会话里说 ›',
                style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: Octo.teal),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _SessionsList extends StatelessWidget {
  const _SessionsList({
    required this.workspaceId,
    required this.sessions,
    required this.runningIds,
    required this.loading,
    required this.error,
    required this.onRetry,
    required this.onOpen,
    required this.onNew,
  });

  final String? workspaceId;
  final List<SessionRef> sessions;

  /// 有 agent 正在跑的会话 id —— 行尾标「作战中」。
  final Set<String> runningIds;
  final bool loading;
  final Object? error;
  final VoidCallback onRetry;
  final ValueChanged<ChatSession> onOpen;
  final VoidCallback? onNew;

  @override
  Widget build(BuildContext context) {
    if (workspaceId == null) {
      return ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        children: const [
          SizedBox(height: 80),
          EmptyState(
            title: '这个舱还没有绑定工作区',
            detail: '舱的会话挂在它的工作区上；先在电脑上初始化这个舱',
          ),
        ],
      );
    }
    if (loading && sessions.isEmpty) {
      return ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        children: const [SizedBox(height: 120), LoadingState()],
      );
    }
    if (error != null && sessions.isEmpty) {
      return ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        children: [const SizedBox(height: 20), ErrorState(error: error!, onRetry: onRetry)],
      );
    }
    // 编队会话分组：主 chat 置顶，下面才是舱里的其他会话（委派 / 用户自开）。
    SessionRef? main;
    final others = <SessionRef>[];
    for (final entry in sessions) {
      if (entry.isMain && main == null) {
        main = entry;
      } else {
        others.add(entry);
      }
    }

    return ListView(
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(16, 2, 16, 16),
      children: [
        if (onNew != null) ...[
          GhostButton(label: '＋ 新建会话', onTap: onNew),
          const SizedBox(height: 12),
        ],
        if (sessions.isEmpty)
          const Padding(
            padding: EdgeInsets.symmetric(vertical: 26),
            child: EmptyState(
              title: '还没有会话',
              detail: '新建一个，说第一句话',
            ),
          )
        else ...[
          if (main != null) ...[
            const _SessionGroupLabel(label: '主 CHAT'),
            _SessionRow(
              entry: main,
              live: runningIds.contains(main.session.id),
              onTap: () => onOpen(main!.session),
            ),
            if (others.isNotEmpty) const SizedBox(height: 16),
          ],
          if (others.isNotEmpty) ...[
            _SessionGroupLabel(label: '舱内会话', count: others.length),
            for (final entry in others) ...[
              _SessionRow(
                entry: entry,
                live: runningIds.contains(entry.session.id),
                onTap: () => onOpen(entry.session),
              ),
              const SizedBox(height: 10),
            ],
          ],
        ],
      ],
    );
  }
}

/// 分组小标题（主 CHAT / 舱内会话 · N）。
class _SessionGroupLabel extends StatelessWidget {
  const _SessionGroupLabel({required this.label, this.count});

  final String label;
  final int? count;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(4, 2, 4, 8),
      child: Row(
        children: [
          Text(
            label,
            style: const TextStyle(
              fontFamily: Octo.mono,
              fontSize: 10,
              fontWeight: FontWeight.w700,
              letterSpacing: 1.1,
              color: Octo.dim,
            ),
          ),
          if (count != null) ...[
            const SizedBox(width: 6),
            Text(
              '$count',
              style: const TextStyle(
                fontFamily: Octo.mono,
                fontSize: 9.5,
                fontWeight: FontWeight.w700,
                color: Octo.faint,
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _SessionRow extends StatelessWidget {
  const _SessionRow({
    required this.entry,
    required this.live,
    required this.onTap,
  });

  final SessionRef entry;

  /// 这条会话有 agent 正在跑：点进去能看到实时输出。
  final bool live;
  final VoidCallback onTap;

  static String _stateLabel(String? state) => switch (state) {
        'queued' => '排队中',
        'running' => '进行中',
        'waiting_input' => '待你回',
        'done' => '已完成',
        'failed' => '失败',
        'cancelled' => '已取消',
        _ => '',
      };

  @override
  Widget build(BuildContext context) {
    final isMain = entry.isMain;
    final stateText = _stateLabel(entry.state);
    final meta = isMain
        ? '${formatStamp(entry.session.updatedAt)} · ${entry.session.totalMessageCount} 条'
        : [
            formatStamp(entry.session.updatedAt),
            if (!live && stateText.isNotEmpty) stateText,
          ].join(' · ');
    return RoundedPanel(
      padding: const EdgeInsets.fromLTRB(14, 13, 14, 13),
      gradient: Octo.cardGradient,
      onTap: onTap,
      child: Row(
        children: [
          Container(
            width: 32,
            height: 32,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(11),
              border: Border.all(
                color: (isMain ? Octo.pink : Octo.teal)
                    .withValues(alpha: live ? .55 : .25),
              ),
              color: (isMain ? Octo.pink : Octo.teal)
                  .withValues(alpha: live ? .14 : .06),
            ),
            child: Text(
              isMain ? '✦' : '❯',
              style: const TextStyle(
                fontFamily: Octo.mono,
                fontSize: 13,
                fontWeight: FontWeight.w800,
                color: Octo.pink,
              ),
            ),
          ),
          const SizedBox(width: 11),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        entry.session.displayTitle,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          fontSize: 13.5,
                          fontWeight: FontWeight.w600,
                          color: Colors.white,
                        ),
                      ),
                    ),
                    const SizedBox(width: 6),
                    if (isMain)
                      const _TypeBadge(label: '主', color: Octo.pink)
                    else ...[
                      if (entry.handle != null && entry.handle!.trim().isNotEmpty) ...[
                        _TypeBadge(label: entry.handle!, color: Octo.amber),
                        const SizedBox(width: 4),
                      ],
                      _TypeBadge(
                        label: entry.typeLabel,
                        color: entry.origin == 'xiyin' ? Octo.violet : Octo.teal,
                      ),
                    ],
                  ],
                ),
                const SizedBox(height: 4),
                Text.rich(
                  TextSpan(
                    children: [
                      if (live)
                        const TextSpan(
                          text: '● 作战中 · ',
                          style: TextStyle(
                            color: Octo.teal,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                      TextSpan(text: meta),
                    ],
                  ),
                  style: const TextStyle(
                    fontFamily: Octo.mono,
                    fontSize: 9.5,
                    color: Octo.dim,
                  ),
                ),
              ],
            ),
          ),
          const Icon(Icons.chevron_right, size: 17, color: Octo.metal2),
        ],
      ),
    );
  }
}

class _TypeBadge extends StatelessWidget {
  const _TypeBadge({required this.label, required this.color});

  final String label;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1.5),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(5),
        border: Border.all(color: color.withValues(alpha: .45)),
        color: color.withValues(alpha: .10),
      ),
      child: Text(
        label,
        style: TextStyle(
          fontFamily: Octo.mono,
          fontSize: 8.5,
          fontWeight: FontWeight.w700,
          height: 1.2,
          color: color,
        ),
      ),
    );
  }
}

class _TasksList extends StatelessWidget {
  const _TasksList({
    required this.cabinId,
    required this.tasks,
    required this.loading,
    required this.error,
    required this.onRetry,
  });

  final String cabinId;
  final List<TaskItem> tasks;
  final bool loading;
  final Object? error;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    if (loading && tasks.isEmpty) {
      return ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        children: const [SizedBox(height: 120), LoadingState()],
      );
    }
    if (error != null && tasks.isEmpty) {
      return ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        children: [const SizedBox(height: 20), ErrorState(error: error!, onRetry: onRetry)],
      );
    }
    if (tasks.isEmpty) {
      return ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        children: const [
          SizedBox(height: 80),
          EmptyState(
            title: '这个舱里还没有任务',
            detail: '任务是在会话里谈出来的；手机端只读',
          ),
        ],
      );
    }
    return ListView(
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(16, 2, 16, 16),
      children: [
        for (final task in tasks) ...[
          RoundedPanel(
            padding: const EdgeInsets.fromLTRB(14, 13, 14, 13),
            gradient: Octo.cardGradient,
            onTap: () => context.push('/cabin/$cabinId/task/${task.id}'),
            child: Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(
                        task.name,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          fontSize: 13.5,
                          fontWeight: FontWeight.w600,
                          height: 1.4,
                          color: Colors.white,
                        ),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        '${taskStatusLabels[task.status] ?? task.status} · ${formatStamp(task.updatedAt)}',
                        style: const TextStyle(
                          fontFamily: Octo.mono,
                          fontSize: 9.5,
                          color: Octo.dim,
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(width: 8),
                StatusPill(
                  label: taskStatusLabels[task.status] ?? task.status,
                  color: _toneColor(task.status),
                ),
              ],
            ),
          ),
          const SizedBox(height: 10),
        ],
        const Padding(
          padding: EdgeInsets.fromLTRB(4, 4, 4, 0),
          child: Text(
            '任务只读：触发 / 验收 / 归档都在电脑上',
            style: TextStyle(
              fontFamily: Octo.mono,
              fontSize: 10,
              height: 1.6,
              color: Octo.faint,
            ),
          ),
        ),
      ],
    );
  }

  static Color _toneColor(String status) => switch (taskTone(status)) {
        TaskTone.run => Octo.teal,
        TaskTone.wait => Octo.amber,
        TaskTone.review => Octo.pink,
        TaskTone.bad => Octo.red,
        TaskTone.neutral => Octo.metal2,
      };
}
