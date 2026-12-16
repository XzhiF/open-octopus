import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../app/theme.dart';
import '../../core/ask_question.dart';
import '../../core/composer_settings.dart';
import '../../core/http.dart';
import '../../core/model_catalog.dart';
import '../../core/models/chat.dart';
import '../../core/models/quote.dart';
import '../../core/models/telemetry.dart';
import '../../core/providers.dart';
import '../../widgets/composer.dart';
import '../../widgets/crew_animation.dart';
import '../../widgets/quote_bar.dart';
import '../../widgets/states.dart';
import '../../widgets/tui.dart';
import 'chat_controller.dart';
import 'console_bar.dart';
import 'identity_chip.dart';
import 'sheets/activity_sheet.dart';
import 'sheets/core_sheet.dart';
import 'sheets/ctx_sheet.dart';
import 'sheets/model_sheet.dart';
import 'sheets/sheet_shell.dart';
import 'sheets/tok_sheet.dart';
import 'sheets/turns_sheet.dart';

/// 一段会话的主体：引用条 + 通讯台头 + 聊天面板 + 输入区。
///
/// 舱内主 chat（E 屏）与普通会话（F / G 屏）共用这一份；
/// 顶栏由各自的屏幕画，[ChatPane] 只管从引用条往下。
class ChatPane extends ConsumerStatefulWidget {
  const ChatPane({
    super.key,
    required this.workspaceId,
    required this.sessionId,
    this.cabinId,
    this.cabinName,
    this.quote,
    this.onQuoteClosed,
    this.onSessionLoaded,
    this.onRoleChanged,
    this.agent = false,
    this.fleetHint = false,
    this.activityCount,
    this.placeholder = '说点什么…',
    this.quotePlaceholder = '回复上面这个问题…',
    this.quoteHelper = '说清楚就行：清掉 / 先别动 / 只删 spec 不动验收清单',
  });

  final String? workspaceId;
  final String sessionId;

  /// 舱 id：tok 抽屉底部的「本舱账本」入口（单独会话为 null）。
  final String? cabinId;
  final String? cabinName;

  /// 从「待你定」点进来的那一问（见 [SessionQuote]）。
  final SessionQuote? quote;
  final VoidCallback? onQuoteClosed;

  /// 快照换了就通知一次（顶栏标题跟着会话走）。
  final ValueChanged<ChatSession?>? onSessionLoaded;

  /// 身份（星核 · 分身）变了就通知一次 —— 顶栏的身份胶囊跟着换。
  final ValueChanged<SessionRole?>? onRoleChanged;

  /// 舱会话走 `/api/agent`（sessions 表）；单独会话仍走旧的 chat/sessions。
  final bool agent;

  /// 消息流末尾补一句「待你定 / 会话 / 任务 → 右上角『☰ 编队』」。
  final bool fleetHint;

  /// 正在跑的后台作业数（顶栏 `▣` 徽标）。由 [ChatPaneState] 每次 notify 更新，
  /// 顶栏用 ValueListenableBuilder 跟着亮 / 灭。
  final ValueNotifier<int>? activityCount;

  final String placeholder;
  final String quotePlaceholder;
  final String quoteHelper;

  @override
  ChatPaneState createState() => ChatPaneState();
}

class ChatPaneState extends ConsumerState<ChatPane>
    with WidgetsBindingObserver {
  ChatController? _chat;
  final ScrollController _scroll = ScrollController();

  /// inject 被 409 打回时把草稿塞回输入框（不丢用户打的字）。
  final GlobalKey<ComposerState> _composerKey = GlobalKey<ComposerState>();

  /// 跟不跟着新消息贴底。距离底部 [_followThreshold] 以内算「在最新」；
  /// 用户向上翻、或自己摊开过程行之后就脱离，直到他把滚动条拉回最新。
  bool _follow = true;
  static const double _followThreshold = 80;

  /// 程序自己滚的时候（贴底 / 锚点补偿）不算「用户翻走了」。
  bool _programmaticScroll = false;

  /// 到顶自动翻页的闩：拉完一页后要离开顶部再回来才拉下一页。
  bool _olderLatch = false;

  bool _bootError = false;

  /// 模型目录（能力 / tier 解析）已经校准过的那一版 —— 只用它决定要不要
  /// 把旧设置迁到真实模型，避免每帧都写盘。
  String? _catalogSyncedFor;

  /// 星核里挂到下一条消息的技能 / 一次性委派。
  String? _attachedSkill;
  ChatSubagentRef? _attachedSubagent;

  /// 轮次抽屉跳转后的粉闪。
  String? _flashUserId;
  Timer? _flashTimer;
  final Map<String, GlobalKey> _userKeys = {};

  /// 顶栏「刷新」按这里。
  void reload() => _chat?.load();

  /// 顶栏身份胶囊点这里：打开星核 · 分身（第 2 栏）。
  void openRoleSheet() {
    final chat = _chat;
    if (chat != null) _openCore(chat, 1);
  }

  /// 顶栏 `▣` / 工作行点这里：活动抽屉（后台作业 · 子代理 · 留档）。
  void openActivitySheet() {
    final chat = _chat;
    if (chat == null) return;
    unawaited(showActivitySheet(context, chat: chat));
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _scroll.addListener(_onScroll);
    final api = ref.read(apiProvider);
    if (api == null) {
      _bootError = true;
      return;
    }
    _chat = ChatController(
      api: api,
      workspaceId: widget.workspaceId,
      sessionId: widget.sessionId,
      agent: widget.agent,
    )..addListener(_onChanged);
    _chat!.load();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _flashTimer?.cancel();
    _chat?.removeListener(_onChanged);
    _chat?.dispose();
    _scroll.dispose();
    super.dispose();
  }

  /// 切后台断流后回来：先拉一次快照（流里丢的帧以服务端为准）。
  /// 后台期间停掉运行态看门狗（省电），回前台由 load() 立刻补探一轮。
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final chat = _chat;
    if (chat == null) return;
    if (state == AppLifecycleState.resumed) {
      chat.setForeground(true);
      if (chat.sending) return;
      chat.load();
    } else if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.inactive) {
      chat.setForeground(false);
    }
  }

  /// 键盘弹起 / 收起会改视口高度：本来贴着底就继续贴着底。
  @override
  void didChangeMetrics() {
    if (!_follow) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      _pinToBottom();
    });
  }

  /// 用户自己滚了（拖 / 甩 / 拉滚动条）才重判是否跟着最新走。
  /// 程序贴底与锚点补偿都挂着 [_programmaticScroll]，不会被当成翻走。
  ///
  /// 滚到最顶 = 手动上翻一页更早的消息（2026-12-01 用户口径）。拉完一页
  /// 要离开顶部再回来才拉下一页，免得一次拽到底把全部历史都拉下来。
  void _onScroll() {
    if (_programmaticScroll || !_scroll.hasClients) return;
    final position = _scroll.position;
    _follow = (position.maxScrollExtent - position.pixels) < _followThreshold;
    if (position.pixels > 48) _olderLatch = false;
    final chat = _chat;
    if (position.pixels <= 8 &&
        !_olderLatch &&
        chat != null &&
        chat.agent &&
        chat.session?.hasMore == true &&
        !chat.loadingOlder) {
      _loadOlder();
    }
  }

  /// 上翻一页更早的消息：从这一刻起不再自动贴底（他正在往回看）。
  void _loadOlder() {
    final chat = _chat;
    if (chat == null || chat.loadingOlder || chat.session?.hasMore != true) {
      return;
    }
    _olderLatch = true;
    _follow = false;
    unawaited(chat.loadOlder());
  }

  /// 滚到底；这次位移是程序做的。
  void _pinToBottom() {
    if (!_scroll.hasClients) return;
    _programmaticScroll = true;
    try {
      _scroll.jumpTo(_scroll.position.maxScrollExtent);
    } finally {
      _programmaticScroll = false;
    }
  }

  /// 用户摊开 / 收起过程行（行头、思考窗口、工具小票）：
  /// 从这一刻起锚点留在当前，新消息不再把页面翻到底。
  late final TuiScrollAnchor _anchor = TuiScrollAnchor(
    onDetach: () => _follow = false,
    onProgrammaticScroll: (active) => _programmaticScroll = active,
  );

  void _onChanged() {
    if (!mounted) return;
    // 顶栏 `▣` 徽标：后台作业电平变了就跟着亮 / 灭。
    final count = _chat?.remoteBackgroundTasks.length ?? 0;
    final notifier = widget.activityCount;
    if (notifier != null && notifier.value != count) notifier.value = count;
    setState(() {});
    widget.onSessionLoaded?.call(_chat?.session);
    widget.onRoleChanged?.call(_chat?.role);
    if (!_follow) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      _pinToBottom();
    });
  }

  /// 发出消息后把镜头钉回底部：先立刻钉一次（乐观显示的那条），
  /// 键盘收起的动画（~280ms）结束后再钉一次，免得面板停在半路。
  /// 期间用户要是自己翻上去了，就不再拽他回来。
  void _stickToBottom() {
    _follow = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !_follow) return;
      _pinToBottom();
    });
    Future<void>.delayed(const Duration(milliseconds: 300), () {
      if (!mounted || !_follow) return;
      _pinToBottom();
    });
  }

  void _snack(String message, {bool error = false}) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(message),
        backgroundColor: error
            ? Octo.red.withValues(alpha: .92)
            : const Color(0xF21B1638),
      ),
    );
  }

  /// 通讯台的设置 → 单条消息的选项：引擎随发送带上（服务端做交接 / 切换），
  /// 强度按模型能力收拢，pi 不发 200K/1M（窗口由模型配置决定）。
  ChatSendOptions _sendOptions(ComposerSettings settings, ModelCatalog catalog) {
    final model = settings.model;
    final capability = catalog.modelById(model);
    final reasoning = capability?.reasoning ?? true;
    final effort = reasoning
        ? clampEffort(settings.current.effort, capability?.efforts)
        : null;
    // 自动压缩点随每次发送带上（与桌面同口径）：Claude 只在 1M 档位且勾选时
    // 给绝对值；Pi 勾选时给窗口百分比（服务端换算成 reserveTokens）。
    final preset = settings.current;
    final autoCompact =
        settings.provider == 'claude' && preset.context == ComposerContext.k1m
        ? preset.autoCompactWindow
        : null;
    final autoCompactPercent = settings.provider == 'pi'
        ? preset.autoCompactPercent
        : null;
    return ChatSendOptions(
      model: model.isEmpty ? null : model,
      effort: effort?.id,
      maxContext: settings.provider == 'claude' ? preset.context.id : null,
      provider: settings.provider,
      autoCompact: autoCompact,
      autoCompactPercent: autoCompactPercent,
      skill: _attachedSkill,
      subagent: _attachedSubagent,
    );
  }

  Future<void> _send(String text) async {
    final chat = _chat;
    if (chat == null) return;
    // 后台等待期：直接注进服务端同一条查询（桌面 ⏎ 同口径），不打断后台作业。
    // 注入失败（这轮刚好收尾）时把草稿还回去，让用户再发一次走新回合。
    if (chat.agent && chat.remoteBackgroundWait && !chat.sending) {
      if (_attachedSubagent != null) {
        _composerKey.currentState?.setText(text);
        _snack('后台等待期不能挂一次性委派 —— 等这轮结束再发', error: true);
        return;
      }
      _stickToBottom();
      final skill = _attachedSkill;
      final payload =
          skill != null &&
              skill.isNotEmpty &&
              !text.startsWith('/') &&
              !text.startsWith('@@')
          ? '/$skill $text'
          : text;
      final ok = await chat.inject(payload);
      if (!mounted) return;
      if (!ok) {
        _composerKey.currentState?.setText(text);
        _snack('这一轮刚收尾 —— 再发一次就是新回合', error: true);
        return;
      }
      if (_attachedSkill != null) setState(() => _attachedSkill = null);
      return;
    }
    final settings = ref.read(composerSettingsProvider);
    final catalog = ref.read(modelCatalogProvider).value ?? const ModelCatalog();
    // 键盘马上收，面板立刻贴底 —— 最新一条和运行态都在眼前。
    _stickToBottom();
    await chat.send(text, options: _sendOptions(settings, catalog));
    if (!mounted) return;
    // 挂载与委派都是一次性的：随这条消息消费掉。
    if (_attachedSkill != null || _attachedSubagent != null) {
      setState(() {
        _attachedSkill = null;
        _attachedSubagent = null;
      });
    }
  }

  /// 会话命令（/compact、/clear、/autocompact）不携带技能与委派。
  Future<void> _sendCommand(String command) async {
    final chat = _chat;
    if (chat == null) return;
    final settings = ref.read(composerSettingsProvider);
    final catalog = ref.read(modelCatalogProvider).value ?? const ModelCatalog();
    await chat.send(command, options: _sendOptions(settings, catalog));
  }

  @override
  Widget build(BuildContext context) {
    final chat = _chat;
    final quote = widget.quote;
    final videoEnabled = ref.watch(crewVideoProvider);
    final settings = ref.watch(composerSettingsProvider);
    final catalogAsync = ref.watch(modelCatalogProvider);
    final catalog = catalogAsync.value ?? const ModelCatalog();
    _syncCatalog(catalog);
    final engineChip = chat == null ? null : _engineChip(chat, settings);
    final evidenceCount = quote == null
        ? null
        : countEvidence(chat?.session?.messages ?? const [], quote.messageId);

    return Column(
      children: [
        if (quote != null)
          QuoteBar(
            quote: quote,
            evidenceCount: evidenceCount,
            onClose: widget.onQuoteClosed,
          ),
        if (widget.agent && chat != null)
          ConsoleBar(
            engine: engineChip?.label,
            engineTone: engineChip?.tone ?? Octo.teal,
            onEngineTap: () => _openModel(settings, catalog),
            model: shortModelName(settings.model),
            contextUsage: chat.contextUsage,
            usage: chat.usage,
            // ≡ N 轮：服务端 turn_count 是权威全量 COUNT，与首屏 5 条的
            // 加载窗口无关；老服务没这字段时才退回本地已加载轮数（带 +）。
            turns: chat.session?.turnCount ?? _turnsOf(chat).length,
            turnsMore:
                chat.session?.turnCount == null &&
                chat.session?.hasMore == true,
            onCoreTap: () => _openCore(chat, 0),
            onModelTap: () => _openModel(settings, catalog),
            onCtxTap: () => _openCtx(chat, settings.model),
            onTokTap: () => _openTok(chat),
            onTurnsTap: () => _openTurns(chat),
          ),
        Expanded(child: _buildBody(chat, videoEnabled)),
        Composer(
          key: _composerKey,
          // 后台等待期输入不锁：⏎ = 直接发送（inject，不打断后台）。
          placeholder: chat?.remoteBackgroundWait == true
              ? '后台在跑 —— 直接发，不打断'
              : quote == null
              ? widget.placeholder
              : widget.quotePlaceholder,
          helper: quote == null ? null : widget.quoteHelper,
          // 生成中 / 本机流式 = 停止键；只等后台时留发送键。
          sending: chat == null
              ? false
              : (chat.sending ||
                    (chat.remoteRunning && !chat.remoteBackgroundWait)),
          enabled: chat != null && !_bootError,
          // 身份已经在顶栏了：这里只在挂了技能 / 一次性委派时临时冒一行贴纸。
          controls:
              widget.agent &&
                  (_attachedSkill != null || _attachedSubagent != null)
              ? ChatAttachmentChips(
                  skill: _attachedSkill,
                  subagent: _attachedSubagent,
                  onSkillClear: () => setState(() => _attachedSkill = null),
                  onSubagentClear: () =>
                      setState(() => _attachedSubagent = null),
                )
              : null,
          onSend: _send,
          onStop: () async => chat?.stop(),
        ),
      ],
    );
  }

  Widget _buildBody(ChatController? chat, bool videoEnabled) {
    if (chat == null) {
      return const Padding(
        padding: EdgeInsets.all(16),
        child: ErrorState(error: '还没选设备 —— 回设备列表挑一台机器'),
      );
    }
    if (chat.loading && chat.session == null) {
      return const LoadingState(label: '正在拉会话…');
    }
    if (chat.loadError != null && chat.session == null) {
      return Center(
        child: ErrorState(
          error: '${chat.loadError}',
          onRetry: () => chat.load(),
        ),
      );
    }

    final session = chat.session;
    final messages = <ChatMessage>[...?session?.messages];
    final pending = chat.pendingUserText;
    if (pending != null && pending.isNotEmpty) {
      messages.add(
        ChatMessage(
          id: '__pending__',
          sessionId: chat.sessionId,
          role: 'user',
          type: 'text',
          content: pending,
          createdAt: '',
          meta: const {'displayType': 'user'},
        ),
      );
    }
    final live = chat.live;
    final showEmpty = messages.isEmpty && !live.hasAnything && !chat.remoteRunning;

    // 运行态工作行（转字 / 短语 / 计时）钉在面板底部、输入框上面 ——
    // 不跟着消息流滚，跑多久都能一眼看到它此刻在干什么。
    // 远端尾随（agent 在电脑上跑）用快照里的 streaming 行投出阶段。
    // 交接期间让位给转录尾部的交接运行行（不叠两条）。
    final running =
        ((live.started && !live.done) || chat.remoteRunning) &&
        chat.handoffLive == null;
    final panel = showEmpty
        ? _emptyPanel(videoEnabled)
        : _transcriptPanel(chat, messages, live);
    final statusLive =
        (live.started && !live.done) ? live : chat.remoteStatusTurn();
    final bgTasks = chat.remoteBackgroundTasks;

    // 树形必须恒定：之前 running 时才把 panel 包进 Column、回合结束又换回
    // 裸 LayoutBuilder —— 同一位置 widget 类型从 Column 变 LayoutBuilder，
    // Flutter 无法复用 Element，整棵转录子树（含 SingleChildScrollView 及
    // 其 ScrollPosition）被卸载重建，滚动位置归 0。用户上滑 / 摊开过程行
    // （_follow=false）时回合结束就被弹回顶部，排在末尾的结果与图片全在
    // 视口外，直到再次发消息 _stickToBottom 才看见。
    // 现在工作行永远占最后一格（不跑时是 SizedBox.shrink），滚动位置跨
    // 运行态切换保持不动。
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 10, 12, 0),
      child: _ChatPanel(
        child: Column(
          children: [
            Expanded(child: panel),
            if (running)
              WorkStatusLine(
                live: statusLive,
                backgroundTasks: bgTasks,
                canSpeak: chat.remoteBackgroundWait,
                onActivityTap: bgTasks.isEmpty ? null : openActivitySheet,
              )
            else
              const SizedBox.shrink(),
          ],
        ),
      ),
    );
  }

  Widget _emptyPanel(bool videoEnabled) {
    // 大立绘只留在空态（原型 E14：她不再站在消息后面）。
    final artwork = !videoEnabled
        ? null
        : const CrewFigure(height: 230, initialIndex: 2, cycleOnTap: false);
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 16),
        child: EmptyState(
          title: '在这儿说点什么',
          detail: '机器上的文件、舱里的状态都能问\n说清楚要干什么，它自己找路',
          artwork: artwork,
        ),
      ),
    );
  }

  Widget _transcriptPanel(
    ChatController chat,
    List<ChatMessage> messages,
    LiveTurn live,
  ) {
    final userKeys = <String, GlobalKey>{};
    for (final message in messages) {
      if (!message.isUser || message.isEvent || message.id == '__pending__') {
        continue;
      }
      userKeys[message.id] = _userKeys.putIfAbsent(
        message.id,
        () => GlobalKey(),
      );
    }

    return LayoutBuilder(
      builder: (context, constraints) {
        return SingleChildScrollView(
          controller: _scroll,
          physics: const AlwaysScrollableScrollPhysics(),
          child: ConstrainedBox(
            constraints: BoxConstraints(minHeight: constraints.maxHeight),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(12, 13, 12, 13),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                // 消息不满一屏时贴着面板底（原型 justify-content:flex-end）。
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  // 轮次抽屉跳到未加载的旧轮 → 锚定窗口，顶部给「回最新」。
                  if (chat.agent && chat.session?.hasNewer == true)
                    Center(
                      child: Padding(
                        padding: const EdgeInsets.only(bottom: 10),
                        child: InkWell(
                          onTap: () => _backToLatest(chat),
                          borderRadius: BorderRadius.circular(999),
                          child: Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 12,
                              vertical: 5,
                            ),
                            decoration: BoxDecoration(
                              borderRadius: BorderRadius.circular(999),
                              border: Border.all(
                                color: Octo.teal.withValues(alpha: .55),
                              ),
                              color: Octo.teal.withValues(alpha: .1),
                            ),
                            child: const Text(
                              '↓ 正在看旧轮次 · 回最新',
                              style: TextStyle(
                                fontFamily: Octo.mono,
                                fontSize: 10.5,
                                color: Octo.teal,
                              ),
                            ),
                          ),
                        ),
                      ),
                    ),
                  if (live.errorMessage != null && !chat.sending) ...[
                    ErrorState(
                      error: live.errorMessage!,
                      compact: true,
                      onRetry: () => chat.load(),
                    ),
                    const SizedBox(height: 10),
                  ],
                  // 首屏只拉最新几条：更早的历史在顶部手动往前翻
                  // （2026-12-01 用户：「要历史我自己向上拉取」）。
                  if (chat.agent &&
                      (chat.session?.hasMore == true || chat.loadingOlder))
                    InkWell(
                      onTap: chat.loadingOlder ? null : _loadOlder,
                      borderRadius: BorderRadius.circular(6),
                      child: Padding(
                        padding: const EdgeInsets.only(bottom: 10),
                        child: Text(
                          chat.loadingOlder ? '加载更早的消息…' : '↑ 加载更早的消息',
                          textAlign: TextAlign.center,
                          style: const TextStyle(
                            fontFamily: Octo.mono,
                            fontSize: 10.5,
                            height: 1.6,
                            color: Octo.faint,
                          ),
                        ),
                      ),
                    ),
                  TuiTranscript(
                    messages: messages,
                    live: live.hasAnything ? live : null,
                    handoffLive: chat.handoffLive,
                    turnStats: chat.turnStats,
                    userKeys: userKeys,
                    flashUserId: _flashUserId,
                    sessionId: chat.sessionId,
                    api: chat.api,
                    onAskAnswer: (text) => unawaited(_sendCommand(text)),
                    askEnabled: !chat.active,
                    anchor: _anchor,
                  ),
                  // 跑动中的提示已经由面板底部的工作行给出，不再额外挂「流式输出中」。
                  if (widget.fleetHint)
                    const Padding(
                      padding: EdgeInsets.only(top: 2),
                      child: Text(
                        '待你定 / 会话 / 任务 → 右上角「☰ 编队」',
                        style: TextStyle(
                          fontFamily: Octo.mono,
                          fontSize: 10,
                          height: 1.6,
                          color: Octo.faint,
                        ),
                      ),
                    ),
                ],
              ),
            ),
          ),
        );
      },
    );
  }

  // ── 通讯台抽屉 ──────────────────────────────────────────────────────

  List<TurnEntry> _turnsOf(ChatController chat) {
    final entries = <TurnEntry>[];
    final messages = chat.session?.messages ?? const <ChatMessage>[];
    for (final message in messages) {
      if (!message.isUser || message.isEvent) continue;
      entries.add(
        TurnEntry(
          id: message.id,
          index: entries.length + 1,
          text: _turnText(message.content),
          createdAt: message.createdAt,
        ),
      );
    }
    return entries;
  }

  Future<void> _openCore(ChatController chat, int initialTab) async {
    if (!mounted) return;
    await showCoreSheet(
      context,
      chat: chat,
      initialTab: initialTab,
      attachedSkill: _attachedSkill,
      attachedSubagent: _attachedSubagent,
      onSkillChanged: (skill) => setState(() => _attachedSkill = skill),
      onSubagentChanged: (subagent) =>
          setState(() => _attachedSubagent = subagent),
      onCompact: () => _sendCommand('/compact'),
      onClear: () => _sendCommand('/clear'),
      // 自动压缩是模型设置抽屉里的开关（与桌面同口径），不再发假的
      // `/autocompact` 命令（服务端 / Pi 都不认）。
      onAutocompact: () async {
        await Future<void>.delayed(const Duration(milliseconds: 80));
        if (!mounted) return;
        await _openModel(
          ref.read(composerSettingsProvider),
          ref.read(modelCatalogProvider).value ?? const ModelCatalog(),
        );
      },
      onRename: _rename,
      onExport: _export,
    );
  }

  Future<void> _openModel(ComposerSettings settings, ModelCatalog catalog) async {
    if (!mounted) return;
    final notifier = ref.read(composerSettingsProvider.notifier);
    await showModelSheet(
      context,
      settings: settings,
      catalog: catalog,
      sessionProvider: _chat?.session?.provider ?? 'claude',
      onProviderChanged: (provider) => notifier.selectProvider(provider),
      onModelChanged: (model) => notifier.selectModel(model),
      onEffortChanged: (effort) => notifier.setEffort(effort),
      onContextChanged: (mode) => notifier.setContext(mode),
      onAutoCompactWindowChanged: (value) =>
          notifier.setAutoCompactWindow(value),
      onAutoCompactPercentChanged: (value) =>
          notifier.setAutoCompactPercent(value),
    );
  }

  /// 模型目录一到就把旧设置校准一次（下架模型换默认、强度收拢到支持档）。
  void _syncCatalog(ModelCatalog catalog) {
    if (catalog.isEmpty) return;
    final key = catalog.available.values
        .expand((list) => list.map((m) => m.id))
        .join('|');
    if (key == _catalogSyncedFor) return;
    _catalogSyncedFor = key;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      unawaited(
        ref.read(composerSettingsProvider.notifier).ensureValid(catalog),
      );
    });
  }

  /// 引擎签：交接中显示 `⇄ CLAUDE→PI`（琥珀），待切 `⇄ →PI`，否则 `PI` / `CLAUDE`。
  ({String label, Color tone}) _engineChip(
    ChatController chat,
    ComposerSettings settings,
  ) {
    final handoff = chat.handoffLive;
    if (handoff != null) {
      return (
        label: '⇄ ${providerShort(handoff.from)}→${providerShort(handoff.to)}',
        tone: Octo.amber,
      );
    }
    final current = chat.session?.provider ?? 'claude';
    if (settings.provider != current) {
      return (label: '⇄ →${providerShort(settings.provider)}', tone: Octo.amber);
    }
    return (label: providerShort(current), tone: Octo.teal);
  }

  Future<void> _openCtx(ChatController chat, String aliasModel) async {
    final ctx = chat.contextUsage;
    if (ctx == null) {
      _snack('还没有上下文读数 —— 发一条消息后由 SDK 校准');
      return;
    }
    await showCtxSheet(
      context,
      usage: ctx,
      session: chat.usage,
      aliasModel: aliasModel,
      onCompact: () => _sendCommand('/compact'),
    );
  }

  Future<void> _openTok(ChatController chat) async {
    final cabinId = widget.cabinId;
    await showTokSheet(
      context,
      usage: chat.usage,
      onCabinLedger: cabinId == null
          ? null
          : () async {
              try {
                final usage = await chat.api.cabinUsage(cabinId);
                if (!mounted) return;
                await showCabinLedgerSheet(
                  context,
                  usage: usage,
                  cabinName: widget.cabinName,
                );
              } catch (e) {
                _snack(describeError(e), error: true);
              }
            },
    );
  }

  Future<void> _openTurns(ChatController chat) async {
    final total = chat.session?.turnCount;
    final local = _turnsOf(chat);
    if (total == 0 || (total == null && local.isEmpty)) {
      _snack('还没有轮次 —— 先说一句');
      return;
    }
    final id = await showTurnsSheet(
      context,
      total: total,
      loadPage: ({String? cursor, String? cursorId}) async {
        try {
          final page = await chat.api.agentSessionTurns(
            chat.sessionId,
            limit: 50,
            cursor: cursor,
            cursorId: cursorId,
          );
          return TurnsPage(
            total: page.total,
            hasMore: page.hasMore,
            items: [
              for (final turn in page.items)
                TurnEntry(
                  id: turn.id,
                  index: turn.no,
                  text: _turnText(turn.text),
                  createdAt: turn.createdAt,
                ),
            ],
          );
        } on ApiException {
          // 老服务没有 /turns（或翻页失败）：首页退回本地已加载的轮次。
          if (cursor != null) {
            return const TurnsPage(items: [], total: 0, hasMore: false);
          }
          return TurnsPage(
            items: local,
            total: total ?? local.length,
            hasMore: false,
          );
        }
      },
    );
    if (id == null || !mounted) return;
    await _jumpToTurn(chat, id);
  }

  Future<void> _backToLatest(ChatController chat) async {
    _follow = true;
    await chat.backToLatest();
    if (!mounted) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && _follow) _pinToBottom();
    });
  }

  Future<void> _jumpToTurn(ChatController chat, String messageId) async {
    if (_userKeys[messageId]?.currentContext == null) {
      // 本地首屏只拉 5 条：目标轮不在窗口里 → 按锚点取它前后一小段。
      _follow = false;
      final ok = await chat.loadAtAnchor(messageId);
      if (!mounted) return;
      if (!ok) {
        _snack('没找到这一轮 —— 可能已被删除', error: true);
        return;
      }
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) unawaited(_scrollToUser(messageId));
      });
      return;
    }
    await _scrollToUser(messageId);
  }

  Future<void> _scrollToUser(String messageId) async {
    final target = _userKeys[messageId]?.currentContext;
    if (target == null) return;
    await Scrollable.ensureVisible(
      target,
      alignment: .32,
      duration: const Duration(milliseconds: 380),
      curve: Curves.easeOutCubic,
    );
    if (!mounted) return;
    _flashTimer?.cancel();
    setState(() => _flashUserId = messageId);
    _flashTimer = Timer(const Duration(milliseconds: 1100), () {
      if (!mounted) return;
      setState(() => _flashUserId = null);
    });
  }

  Future<void> _rename(String title) async {
    final chat = _chat;
    if (chat == null) return;
    try {
      await chat.rename(title);
      _snack('已改名为「$title」');
    } catch (e) {
      _snack(describeError(e), error: true);
    }
  }

  Future<void> _export() async {
    final messages = _chat?.session?.messages ?? const <ChatMessage>[];
    final lines = <String>[];
    // 从后往前数 20 条真人发言，再按原顺序输出。
    var users = 0;
    var start = messages.length;
    for (var i = messages.length - 1; i >= 0; i--) {
      if (messages[i].isUser && !messages[i].isEvent) {
        users++;
        if (users > 20) break;
        start = i;
      }
    }
    for (final message in messages.skip(start)) {
      if (message.isUser && !message.isEvent) {
        lines.add('❯ ${_turnText(message.content)}');
      } else if (message.displayType == 'text' &&
          message.content.trim().isNotEmpty) {
        lines.add('✦ 汐音：${message.content}');
      }
    }
    await copyToClipboard(lines.join('\n\n'));
    _snack('已复制最近 ${users.clamp(0, 20)} 轮到剪贴板');
  }

  /// 轮次索引 / 导出里，提问卡的结构化回答压成一行。
  static String _turnText(String content) {
    final summary = askAnswerSummary(content);
    if (summary == null) return content;
    return summary == '先讨论' ? '先讨论 · 让 agent 解释' : '已回答 · $summary';
  }
}

/// 聊天面板：圆角玻璃 + 青边 + 顶缘渐隐（原型 `.stream`）。
class _ChatPanel extends StatelessWidget {
  const _ChatPanel({required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    return ShaderMask(
      blendMode: BlendMode.dstIn,
      shaderCallback: (rect) => const LinearGradient(
        begin: Alignment.topCenter,
        end: Alignment.bottomCenter,
        stops: [0, .14],
        colors: [Colors.transparent, Colors.black],
      ).createShader(rect),
      child: Container(
        clipBehavior: Clip.antiAlias,
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(Octo.rL),
          border: Border.all(color: const Color(0x242EE6D6)),
          gradient: const LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter,
            colors: [Color(0x6B0A0818), Color(0xA30A0818)],
          ),
        ),
        child: child,
      ),
    );
  }
}
