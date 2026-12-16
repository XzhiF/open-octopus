import 'dart:async';
import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';

import '../../core/api.dart';
import '../../core/composer_settings.dart';
import '../../core/http.dart';
import '../../core/models/chat.dart';
import '../../core/models/sse.dart';
import '../../core/models/telemetry.dart';
import '../../core/turn_stats.dart';

/// 发一条消息时随行的通讯台设置。
class ChatSendOptions {
  const ChatSendOptions({
    this.model,
    this.effort,
    this.maxContext,
    this.provider,
    this.autoCompact,
    this.autoCompactPercent,
    this.skill,
    this.subagent,
  });

  final String? model;
  final String? effort;
  final String? maxContext;

  /// 本轮的引擎选择：与会话当前 provider 不同 → 服务端先压交接摘要再切。
  final String? provider;

  /// Claude 自动压缩点（绝对 token，200K–800K，仅 1M 档位有效）。
  /// null = 跟随默认（不传 env，由 CLI 自己决定）。
  final int? autoCompact;

  /// Pi 自动压缩点（模型窗口百分比，20–80）。null = 默认余量。
  final int? autoCompactPercent;

  /// 星核 · 技能里选中的一把：服务端按斜杠命令消费（`/skill 你的话`）。
  final String? skill;

  /// 星核 · 分身里委派的一次性身份（发送后自动摘掉）。
  final ChatSubagentRef? subagent;
}

/// 一个会话的读取 + 流式发送。跟屏幕同生命周期，不跨页面共享。
///
/// 流是 **POST 响应体内联 SSE**：开头发一句，然后逐帧追加到 [live]；
/// 流结束后重新拉一次快照，让落库的行替代临时态（也顺便拿到服务端补的
/// thinking / tool 行）。切后台断流后回来，同样以快照为准。
class ChatController extends ChangeNotifier {
  ChatController({
    required this.api,
    required this.workspaceId,
    required this.sessionId,
    this.agent = false,
    this.tailEvery = const Duration(milliseconds: 1500),
    this.idleEvery = const Duration(seconds: 3),
  });

  final OctopusApi api;
  final String? workspaceId;
  final String sessionId;

  /// 舱会话走 /api/agent（sessions 表）；单独会话仍走旧的 chat/sessions。
  final bool agent;

  /// 运行态看门狗节拍：有远端回合时追输出，否则等它开跑。
  final Duration tailEvery;
  final Duration idleEvery;

  ChatSession? session;
  Object? loadError;
  bool loading = true;
  bool sending = false;

  /// 通讯台遥测：ctx 芯片 / tok 芯片 / 轮次统计 / 当前身份。
  ContextUsage? contextUsage;
  SessionUsage usage = const SessionUsage();
  Map<String, TurnStats> turnStats = const {};
  SessionRole? role;

  /// CLI 广播过的斜杠命令（进程内缓存）。
  List<String> slashCommands = const [];

  /// 本地乐观显示的这条用户消息（流结束、快照回来后就清掉）。
  String? pendingUserText;

  LiveTurn live = LiveTurn();

  /// 引擎交接进行中（handoff_start → handoff_done）：转录尾部画运行行，
  /// 摘要正文随流增长；完成 / 收口后清空。
  HandoffLive? handoffLive;

  /// 服务端还有一轮在跑、但手机没有本地流（agent 在电脑上干活）——进会话时
  /// 接上尾巴：探测 `/running` + 轮询快照，正文随服务端 500ms 一次的 partial
  /// 落库一起长出来。桌面的「关掉再打开接着看」就是这套口径。
  bool _remoteRunning = false;
  String? _remotePhase;
  DateTime? _remoteStartedAt;

  /// 这轮正在跑的后台作业（`/running` 的 `background_tasks` 电平）——
  /// 工作行「后台运行中：…」与活动抽屉的数据源。只在远端尾随期间有值。
  List<BackgroundTaskInfo> remoteBackgroundTasks = const [];

  bool get remoteRunning => _remoteRunning;

  /// `generating` / `background-wait`（远端回合的阶段；空闲为 null）。
  String? get remotePhase => _remotePhase;

  /// 只等后台作业、模型空闲 —— 输入不锁，可以直接说话（走 `/chat/inject`）。
  bool get remoteBackgroundWait =>
      _remoteRunning && _remotePhase == 'background-wait';

  /// 这台手机上「看起来在跑」：本地流或远端尾随。输入键据此变成「停」。
  bool get active => sending || _remoteRunning;

  /// 运行态看门狗：有远端回合时一拍追输出，否则慢拍等它开跑。
  Timer? _watch;
  bool _watchBusy = false;
  bool _foreground = true;

  /// 快照分页（2026-12-01 用户）：首屏只拉最新 5 条 —— 手机打开会话先看
  /// 「现在在说什么」；本机实测旧会话 100 条约 10MB，走 tailscale 中继要
  /// 几十秒。历史由顶部「↑ 加载更早的消息」手动往前翻（每页 20 条）。
  /// 尾随也只拉最近 5 条，再按消息 id 合并回本地转录。
  static const _initialLimit = 5;
  static const _tailLimit = 5;
  static const _olderLimit = 20;

  CancelToken? _cancel;
  bool _disposed = false;

  /// 正在向更早翻页（转录顶部显示「加载更早的消息…」）。
  bool loadingOlder = false;

  /// 当前转录是锚定窗口（轮次抽屉跳到未加载的旧轮）：
  /// 看门狗不再往窗口里合入最新一页，界面给「回最新」。
  bool _anchored = false;
  bool get anchored => _anchored;

  /// 锚定态下发消息 / 回最新后，下一次快照直接换成最新首屏而不是合并尾页。
  bool _replaceOnNextSnapshot = false;

  Future<void> load() async {
    loading = true;
    loadingOlder = false;
    loadError = null;
    handoffLive = null;
    _anchored = false;
    _replaceOnNextSnapshot = false;
    _notify();
    try {
      session = agent
          ? await api.agentSession(sessionId, limit: _initialLimit)
          : await api.session(workspaceId, sessionId);
      contextUsage = session?.contextUsage;
    } catch (e) {
      loadError = e;
    } finally {
      loading = false;
      _notify();
    }
    // 遥测是增强项：先把会话画出来，身份 / 账本 / 命令表在后台补。
    if (agent && session != null) unawaited(_loadTelemetry());
    // 进会话先探一次运行态：agent 可能正在电脑上跑，之后按 1.5s / 3s 看门狗跟进。
    _scheduleWatch(delay: Duration.zero);
  }

  /// 前后台切换：后台停看门狗（省电 / 省流量），回前台立刻补一轮。
  void setForeground(bool value) {
    if (_foreground == value) return;
    _foreground = value;
    if (value) {
      _scheduleWatch(delay: Duration.zero);
    } else {
      _watch?.cancel();
      _watch = null;
    }
  }

  /// 身份 + 账本（tok 芯片 / 轮次统计）。失败不拖垮会话流：遥测挂掉时
  /// 芯片显示「--」，消息照常能看能发。
  Future<void> _loadTelemetry() async {
    try {
      role = await api.sessionRole(sessionId);
    } catch (_) {
      // 老服务 / 权限不足：身份贴纸退回主 Agent。
    }
    try {
      final ledger = await api.sessionLedger(sessionId);
      usage = ledger.usage;
      turnStats = buildTurnStats(session?.messages ?? const [], ledger.rows);
    } catch (_) {
      // 账本不可读时保留上一份；连上一份都没有就是 0（UI 显示 --）。
    }
    try {
      slashCommands = await api.slashCommands(sessionId);
    } catch (_) {
      // 命令表是增强项，拿不到就不提示。
    }
    _notify();
  }

  /// 切身份（null = 回主 Agent）。返回更新后的角色；失败抛出给 UI 提示。
  Future<SessionRole> setRole(String? expert) async {
    final next = await api.setSessionRole(sessionId, expert);
    role = next;
    _notify();
    return next;
  }

  Future<void> rename(String title) async {
    await api.renameAgentSession(sessionId, title);
    final current = session;
    if (current != null) {
      session = ChatSession(
        id: current.id,
        workspaceId: current.workspaceId,
        title: title,
        isActive: current.isActive,
        provider: current.provider,
        providerSessionId: current.providerSessionId,
        createdAt: current.createdAt,
        updatedAt: current.updatedAt,
        messages: current.messages,
        totalMessageCount: current.totalMessageCount,
        contextUsage: current.contextUsage,
        hasMore: current.hasMore,
        hasNewer: current.hasNewer,
        turnCount: current.turnCount,
        lastMessageAt: current.lastMessageAt,
      );
    }
    _notify();
  }

  Future<void> send(
    String text, {
    ChatSendOptions options = const ChatSendOptions(),
  }) async {
    var trimmed = text.trim();
    // 远端这一轮还在跑：服务端会 409 弹回，输入键此时也是「停」——
    // 与其发出去再报错，不如什么都不做（UI 早已禁用发送）。
    if (trimmed.isEmpty || sending || _remoteRunning) return;

    // 技能挂载与桌面同款：`/skill-name 你的话`，不覆盖用户自己写的斜杠命令。
    final skill = options.skill;
    if (skill != null &&
        skill.isNotEmpty &&
        !trimmed.startsWith('/') &&
        !trimmed.startsWith('@@')) {
      trimmed = '/$skill $trimmed';
    }

    sending = true;
    if (_anchored) {
      // 锚定窗口里发言 = 回到最新现场：收口后直接换最新一屏。
      _anchored = false;
      _replaceOnNextSnapshot = true;
    }
    pendingUserText = trimmed;
    handoffLive = null;
    live = LiveTurn()
      ..started = true
      ..startedAt = DateTime.now();
    _notify();

    final cancel = CancelToken();
    _cancel = cancel;

    try {
      final stream = agent
          ? api.sendAgentMessage(
              sessionId: sessionId,
              content: trimmed,
              model: options.model,
              effort: options.effort,
              maxContext: options.maxContext,
              provider: options.provider,
              autoCompact: options.autoCompact,
              autoCompactPercent: options.autoCompactPercent,
              subagents: options.subagent == null
                  ? const []
                  : [options.subagent!],
              cancelToken: cancel,
            )
          : api.sendMessage(
              workspaceId: workspaceId,
              sessionId: sessionId,
              content: trimmed,
              cancelToken: cancel,
            );
      await for (final event in stream) {
        if (_disposed) break;
        _apply(event);
        _notify();
      }
    } catch (e) {
      // 用户按了停止：取消流是预期结果，不画成错误行。
      final cancelled = e is ApiException && e.kind == 'cancel';
      // 409 STREAM_IN_PROGRESS：远端这一轮其实还在跑（探测慢了一拍）。
      // 不画红字，交给看门狗接上尾巴；下面的快照会把乐观行换成真行。
      final runningElsewhere = e is ApiException && e.statusCode == 409;
      if (!_disposed && !cancelled && !runningElsewhere) {
        live.errorMessage = describeError(e);
        live.errorCode = e is ApiException ? e.kind : 'error';
        _notify();
      }
    } finally {
      _cancel = null;
      if (!_disposed) {
        live.done = true;
        sending = false;
        _notify();
        // 不论流是否完整，拿一次快照：断流时它就是唯一的真相。
        await _refreshSnapshot();
        // 本轮流收口后回到「等它开跑」的慢轮询（服务端可能还有收尾）。
        _scheduleWatch(delay: idleEvery);
      }
    }
  }

  void cancelStream() {
    _cancel?.cancel('用户取消');
  }

  /// 停止本轮（发送键变成停止键时点它）。
  ///
  /// 两件事一起做：先让服务端收口（行落成「本轮被截断」），再掐掉本地这条流。
  /// 只掐本地流的话，服务端那轮会继续跑到自然结束，回头刷新还能看见它又在写。
  Future<void> stop() async {
    if (!sending && !_remoteRunning) return;
    if (agent) unawaited(api.stopAgentSession(sessionId));
    if (sending) {
      cancelStream();
      return;
    }
    // 远端尾随：不用手动掐轮询 —— 服务端收口后 running=false，
    // 下一轮探测会把「本轮被截断」的完整快照换上来。
    _scheduleWatch(delay: const Duration(seconds: 1));
  }

  /// 后台等待期直接发言（桌面 ⏎ 同一条路径）：走 `/chat/inject` 注进服务端
  /// 同一条 provider 查询 —— 不新开回合、不打断后台作业。
  ///
  /// 返回 false = 这轮已经不在等待期（通常刚好收尾 / 又开始生成）：调用方
  /// 保留草稿并提示，让用户再发一次走普通发送。
  Future<bool> inject(String text) async {
    final trimmed = text.trim();
    if (trimmed.isEmpty || !agent || sending || !_remoteRunning) return false;
    bool ok;
    try {
      ok = await api.agentSessionInject(sessionId, trimmed);
    } catch (_) {
      ok = false;
    }
    if (!ok || _disposed) return false;
    // 服务端已经落库这条用户消息；先乐观显示，下一拍快照换成真行。
    pendingUserText = trimmed;
    live = LiveTurn();
    _notify();
    _scheduleWatch(delay: const Duration(milliseconds: 400));
    return true;
  }

  Future<void> _refreshSnapshot() async {
    final replace = _replaceOnNextSnapshot;
    _replaceOnNextSnapshot = false;
    try {
      final fresh = agent
          ? (replace
                ? await api.agentSession(sessionId, limit: _initialLimit)
                : _mergeTail(
                    session,
                    await api.agentSession(sessionId, limit: _tailLimit),
                  ))
          : await api.session(workspaceId, sessionId);
      if (_disposed) return;
      session = fresh;
      contextUsage = fresh.contextUsage ?? contextUsage;
      live = LiveTurn();
      handoffLive = null;
      pendingUserText = null;
      _notify();
      if (agent) await _loadTelemetry();
    } catch (e) {
      if (_disposed) return;
      handoffLive = null;
      // 快照失败不吞掉已有内容：把错误挂到 live 上，让用户能重试。
      live.errorMessage ??= describeError(e);
      live.errorCode ??= e is ApiException ? e.kind : 'error';
      _notify();
    }
    if (agent) _scheduleWatch(delay: idleEvery);
  }

  // ── 远端回合尾随（agent 在电脑上跑，手机接上输出）──────────────────
  //
  // 口径与桌面 useAgentChat 的 resume 尾随一致：
  //   1. 探测 `/sessions/:id/running`；running=true → 进入尾随；
  //   2. 尾随期每 1.5s 拉一次会话快照（服务端每 500ms 把 partial 落库）；
  //   3. running=false 那一刻再拉一次快照（服务端先落完成行再摘流），
  //      这一拉就是最终内容；partial 上残留的 streaming 标记按「已截断」收口。
  // 空闲时每 3s 只探一次 —— 电脑上刚开跑的新一轮也能被接上。

  void _scheduleWatch({Duration? delay}) {
    _watch?.cancel();
    _watch = null;
    if (_disposed || !agent || !_foreground) return;
    _watch = Timer(delay ?? (_remoteRunning ? tailEvery : idleEvery), () {
      unawaited(_watchTick());
    });
  }

  Future<void> _watchTick() async {
    await _syncRemote();
    _scheduleWatch();
  }

  Future<void> _syncRemote() async {
    // 本地正在发：SSE 自己就是真相，别再拿快照盖掉乐观行。
    if (_disposed || !agent || sending || _watchBusy) return;
    _watchBusy = true;
    try {
      final state = await api.agentSessionRunning(sessionId);
      if (_disposed || sending) return;
      // 后台作业电平（REPLACE）：运行中以外一律清空，工作行/徽标据此退场。
      remoteBackgroundTasks =
          state.running ? state.backgroundTasks : const <BackgroundTaskInfo>[];
      if (state.running) {
        final firstAttach = !_remoteRunning;
        _remoteRunning = true;
        _remotePhase = state.phase;
        _remoteStartedAt ??= state.startedAt ?? DateTime.now();
        if (!_anchored) {
          final fresh = await api.agentSession(sessionId, limit: _tailLimit);
          if (_disposed || sending) return;
          session = _mergeTail(session, fresh);
          contextUsage = fresh.contextUsage ?? contextUsage;
          pendingUserText = null;
        }
        _notify();
        // 接上尾随的第一拍把身份 / 账本也补齐（快照里的正文已经能画）。
        if (firstAttach) unawaited(_loadTelemetry());
      } else if (_remoteRunning) {
        await _finishRemote();
      } else {
        final messages = session?.messages ?? const <ChatMessage>[];
        // 冷加载碰到残留 streaming 行：服务端已不在跑，但 finalize 可能刚好
        // 落在刚才那次快照之后 —— 再取一次，仍是 streaming 的才算真残行。
        final stale = messages.any((m) => m.streaming);
        // 桌面上又说了话 / 刚跑完一轮：last_message_at 变了就补拉最近一页。
        // 只比时间戳，不整页拉 —— 空闲一拍只有这一条极轻的探测。
        final changed = state.lastMessageAt != null &&
            state.lastMessageAt!.isNotEmpty &&
            state.lastMessageAt != session?.lastMessageAt;
        // 锚定旧窗口时不动消息（中间缺页，合进来会断层）；保持原窗口，
        // 用户点「回最新」再整屏换回。
        if (!_anchored && (stale || changed)) {
          final fresh = await api.agentSession(sessionId, limit: _tailLimit);
          if (_disposed || sending) return;
          session = _markStaleStreaming(_mergeTail(session, fresh));
          contextUsage = fresh.contextUsage ?? contextUsage;
          _notify();
        }
      }
    } catch (_) {
      // 掉线 / 超时：下一轮再试（服务端那轮不会因为手机掉线停下）。
    } finally {
      _watchBusy = false;
    }
  }

  Future<void> _finishRemote() async {
    _remoteRunning = false;
    _remotePhase = null;
    _remoteStartedAt = null;
    remoteBackgroundTasks = const [];
    if (!_anchored) {
      try {
        final fresh = await api.agentSession(sessionId, limit: _tailLimit);
        if (_disposed) return;
        session = _markStaleStreaming(_mergeTail(session, fresh));
        contextUsage = fresh.contextUsage ?? contextUsage;
      } catch (_) {
        // 快照拉不到：保留已有内容；空闲探测下一轮会再补。
      }
    }
    pendingUserText = null;
    live = LiveTurn();
    handoffLive = null;
    _notify();
    unawaited(_loadTelemetry());
  }

  /// 服务端已收口的残行不再冒充「进行中」，按「本轮被截断」画。
  ChatSession _markStaleStreaming(ChatSession fresh) {
    if (!fresh.messages.any((m) => m.streaming)) return fresh;
    return fresh.withMessages(
      fresh.messages
          .map((m) => m.streaming ? m.asInterrupted() : m)
          .toList(growable: false),
    );
  }

  /// 尾随只拉最近 [ChatController._tailLimit] 条：把新窗口盖回已加载的转录上
  /// （同 id 的行用新的，其余保留在更早的位置），而不是整段替换 ——
  /// 否则每次 1.5s 刷新都会把首屏拉下来的历史丢光。
  ///
  /// `has_more` 仍按本地的算：尾随页里「还有更早」只说明库里有历史，
  /// 不代表这些历史还没被上面翻页加载过。
  ChatSession _mergeTail(ChatSession? base, ChatSession fresh) {
    if (base == null || base.messages.isEmpty) return fresh;
    final freshIds = fresh.messages.map((m) => m.id).toSet();
    // 新窗口第一行的 created_at 是保留下限：比它新的旧行交给新窗口，避免
    // 中间夹着已删 / 已替换的行时顺序错乱。
    final cutoff = fresh.messages.isEmpty ? null : fresh.messages.first.createdAt;
    final kept = base.messages
        .where(
          (m) =>
              !freshIds.contains(m.id) &&
              (cutoff == null ||
                  cutoff.isEmpty ||
                  m.createdAt.isEmpty ||
                  m.createdAt.compareTo(cutoff) < 0),
        )
        .toList(growable: false);
    if (kept.isEmpty) {
      return fresh.withMessages(
        fresh.messages,
        hasMore: base.hasMore,
        hasNewer: base.hasNewer,
      );
    }
    return fresh.withMessages(
      [...kept, ...fresh.messages],
      hasMore: base.hasMore,
      hasNewer: base.hasNewer,
    );
  }

  /// 向更早翻一页（转录顶部「↑ 加载更早的消息」）。
  ///
  /// 游标 = 本地最早一条的 created_at（服务端取 `created_at < cursor`、页内
  /// 正序返回）。只并入本地没有的行，避免同秒并列时整页重复。
  Future<void> loadOlder() async {
    final base = session;
    if (!agent || base == null || loadingOlder || !base.hasMore) return;
    String? oldest;
    String? oldestId;
    for (final m in base.messages) {
      if (m.createdAt.isEmpty) continue;
      final id = m.sourceId;
      if (oldest == null ||
          m.createdAt.compareTo(oldest) < 0 ||
          (m.createdAt == oldest && id.compareTo(oldestId ?? '') < 0)) {
        oldest = m.createdAt;
        oldestId = id;
      }
    }
    if (oldest == null) return;
    loadingOlder = true;
    _notify();
    try {
      final older = await api.agentSession(
        sessionId,
        limit: _olderLimit,
        cursor: oldest,
        cursorId: oldestId,
      );
      if (_disposed) return;
      final known = base.messages.map((m) => m.id).toSet();
      final add = older.messages
          .where((m) => !known.contains(m.id))
          .toList(growable: false);
      session = older.withMessages(
        [...add, ...base.messages],
        hasMore: older.hasMore,
        hasNewer: base.hasNewer,
      );
      contextUsage = older.contextUsage ?? contextUsage;
      // 老轮次的时长 / tok / 费用来自账本：新页进来后补一次，行头才有统计。
      unawaited(_loadTelemetry());
    } catch (_) {
      // 网络抖动：按钮留着，用户再拉一次。
    } finally {
      loadingOlder = false;
      _notify();
    }
  }

  /// 跳到一个本地还没加载的旧轮：按锚点取它前后一小段（服务端 rowid 窗口），
  /// 换掉当前转录并进入「锚定态」（hasNewer=true → 顶部给「回最新」）。
  /// 返回 false = 没找到这条消息 / 请求失败。
  Future<bool> loadAtAnchor(
    String messageId, {
    int before = 20,
    int after = 20,
  }) async {
    if (!agent || messageId.isEmpty) return false;
    try {
      final fresh = await api.agentSession(
        sessionId,
        anchor: messageId,
        before: before,
        after: after,
      );
      if (_disposed) return false;
      session = fresh;
      contextUsage = fresh.contextUsage ?? contextUsage;
      _anchored = fresh.hasNewer;
      live = LiveTurn();
      pendingUserText = null;
      _notify();
      unawaited(_loadTelemetry());
      return true;
    } catch (_) {
      return false;
    }
  }

  /// 从锚定窗口回到最新一屏（首屏 5 条）。
  Future<void> backToLatest() async {
    _anchored = false;
    _replaceOnNextSnapshot = false;
    await load();
  }

  /// 远端回合给底部工作行（短语 / 计时）用的投影。本机 `live` 不掺远端内容
  /// —— 正文由快照里的 partial 行直接画，这里只借阶段决定显示「在想 / 在跑工具」。
  LiveTurn remoteStatusTurn() {
    final turn = LiveTurn()
      ..started = true
      ..startedAt = _remoteStartedAt ?? DateTime.now();
    for (final message in session?.messages ?? const <ChatMessage>[]) {
      if (!message.streaming) continue;
      if (message.displayType == 'thinking') {
        turn.appendThinking(message.thinkingContent ?? message.content);
      } else if (message.displayType == 'tool_call') {
        final id = message.id;
        turn.tools.add(
          LiveTool(
            id: id,
            name: message.toolName ?? 'tool',
            status: message.toolStatus,
          ),
        );
        turn.markTool(id);
      } else if (message.displayType == 'text') {
        turn.text = message.content;
      }
    }
    if (turn.thinking.trim().isNotEmpty) turn.thinkingDone = true;
    return turn;
  }

  void _apply(SseEvent event) {
    final data = event.json;
    final l = live;
    switch (event.event) {
      case 'message_start':
      case 'turn_phase':
        l.started = true;
        break;
      case 'text_delta':
      case 'local_command_output':
        l.started = true;
        // agent 域是 {delta, content(累计)}；旧 chat 域只有 {content}(增量)。
        // 正文进到达顺序列表 —— 直播时才能插在 thinking / 工具之间。
        l.appendText(
          (data?['delta'] as String?) ?? (data?['content'] as String?) ?? '',
        );
        break;
      case 'assistant_continue':
        // 后台任务唤醒的续轮：服务端用 separator 把两段话分开。
        final separator = data?['separator'] as String?;
        if (separator != null && separator.isNotEmpty) l.appendText(separator);
        break;
      case 'thinking':
        l.appendThinking(
          (data?['delta'] as String?) ?? (data?['content'] as String?) ?? '',
        );
        break;
      case 'thinking_done':
        l.thinkingDone = true;
        l.thinkingDuration = data?['thinkingDuration'] as String?;
        break;
      case 'ask_user_question':
        final askId = (data?['tool_call_id'] as String?) ?? '';
        if (askId.isNotEmpty && l.tools.every((t) => t.id != askId)) {
          l.tools.add(
            LiveTool(id: askId, name: 'AskUserQuestion', status: 'done'),
          );
        }
        l.markTool(askId);
        break;
      case 'tool_call':
        _applyToolCall(data);
        break;
      case 'tool_result':
        final resultId = (data?['toolCallId'] as String?) ?? '';
        final index = l.tools.indexWhere((t) => t.id == resultId);
        if (index >= 0) {
          l.tools[index]
            ..status = (data?['isError'] == true) ? 'error' : 'done'
            ..duration = data?['toolDuration'] as String?;
        }
        break;
      case 'result':
      case 'done':
        l.done = true;
        l.numTurns = (data?['numTurns'] as num?)?.toInt();
        l.applyUsage((data?['usage'] as Map?)?.cast<String, dynamic>());
        l.costUsd = (data?['costUsd'] as num?)?.toDouble();
        final content = data?['content'] as String?;
        if (l.text.isEmpty && content != null && content.isNotEmpty) {
          l.appendText(content);
        }
        break;
      case 'context_usage':
        // 通讯台 ctx 芯片的实时源：SDK 每轮上报一次（含构成 categories）。
        if (data != null) {
          contextUsage = ContextUsage.fromJson(data);
        }
        break;
      case 'handoff_start':
        handoffLive = HandoffLive(
          from: (data?['from'] as String?) ?? 'claude',
          to: (data?['to'] as String?) ?? 'pi',
        );
        l.started = true;
        break;
      case 'handoff_progress':
        final text = (data?['text'] as String?) ?? '';
        final handoff = handoffLive;
        if (handoff != null) {
          handoff.text = text;
        } else {
          handoffLive = HandoffLive(
            from: (data?['from'] as String?) ?? 'claude',
            to: (data?['to'] as String?) ?? 'pi',
            text: text,
          );
        }
        break;
      case 'handoff_done':
        // 落库两行（交接卡 + 分隔线）要等下一次快照才回来；本地先插上，
        // 新引擎的正文进来时它们已经在正确的位置上。
        final meta = data == null ? null : HandoffMeta.fromJson(data);
        handoffLive = null;
        if (meta != null) _insertHandoffRows(meta);
        break;
      case 'slash_commands':
        final commands = data?['commands'];
        if (commands is List) {
          slashCommands = commands.whereType<String>().toList(growable: false);
        }
        break;
      case 'error':
        l.errorMessage = (data?['message'] as String?) ?? '出错了';
        l.errorCode = data?['code'] as String?;
        l.done = true;
        break;
      default:
        // heartbeat / context_usage / status / background_tasks … 手机端不需要
        break;
    }
  }

  /// 引擎交接完成：把服务端已落库的两行先画进本地转录（快照回来时按 id 换成真行）。
  void _insertHandoffRows(HandoffMeta meta) {
    final base = session;
    if (base == null) return;
    final at = DateTime.now().toUtc().toIso8601String();
    final rows = [...base.messages];
    if (meta.summary.trim().isNotEmpty) {
      rows.add(
        ChatMessage(
          id: '__handoff__',
          sessionId: sessionId,
          role: 'system',
          type: 'text',
          content: meta.summary,
          createdAt: at,
          meta: {'displayType': 'handoff', 'handoff': meta.toJson()},
        ),
      );
    }
    rows.add(
      ChatMessage(
        id: '__engine_switch__',
        sessionId: sessionId,
        role: 'system',
        type: 'text',
        content: '—— 引擎已切至 ${providerLabel(meta.to)} ——',
        createdAt: at,
        meta: {'displayType': 'engine_switch', 'from': meta.from, 'to': meta.to},
      ),
    );
    session = base.withMessages(rows).withProvider(meta.to);
  }

  /// agent 域的 tool_call 是一条事件带三种 `type`：start / input / result。
  void _applyToolCall(Map<String, dynamic>? data) {
    final l = live;
    final type = data?['type'] as String?;
    final id =
        (data?['tool_call_id'] as String?) ??
        (data?['toolCallId'] as String?) ??
        '';
    if (id.isEmpty) return;
    final name =
        (data?['tool_name'] as String?) ??
        (data?['toolName'] as String?) ??
        'tool';
    final index = l.tools.indexWhere((t) => t.id == id);

    if (type == 'result') {
      if (index >= 0) {
        l.tools[index].status = data?['is_error'] == true ? 'error' : 'done';
        final content = data?['content'];
        if (content is String && content.isNotEmpty) {
          l.tools[index].resultText = content;
        }
      }
      return;
    }

    final input = data?['input'] ?? data?['toolInput'];
    final inputText = input == null ? null : _encode(input);
    if (index >= 0) {
      l.tools[index]
        ..inputText = inputText ?? l.tools[index].inputText
        ..status = type == 'start' ? 'running' : l.tools[index].status;
    } else {
      l.tools.add(
        LiveTool(id: id, name: name, inputText: inputText, status: 'running'),
      );
    }
    // 过程时间线：工具跟当前 thinking 段交替排，而不是全部堆到最后。
    l.markTool(id);
    l.started = true;
  }

  static String _encode(Object value) {
    try {
      return jsonEncode(value);
    } catch (_) {
      return value.toString();
    }
  }

  void _notify() {
    if (!_disposed) notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    _watch?.cancel();
    _watch = null;
    _cancel?.cancel('dispose');
    super.dispose();
  }
}
