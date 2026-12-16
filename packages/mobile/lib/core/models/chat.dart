import 'dart:convert';

import 'telemetry.dart';

/// 会话（与 server services/chat.ts 的 ChatSession 对齐）。
class ChatSession {
  const ChatSession({
    required this.id,
    required this.workspaceId,
    required this.createdAt,
    required this.updatedAt,
    this.title,
    this.isActive = true,
    this.provider = 'claude',
    this.providerSessionId,
    this.messages = const [],
    this.totalMessageCount = 0,
    this.contextUsage,
    this.hasMore = false,
    this.hasNewer = false,
    this.turnCount,
    this.lastMessageAt,
  });

  final String id;
  final String workspaceId;
  final String? title;
  final bool isActive;
  final String provider;
  final String? providerSessionId;
  final String createdAt;
  final String updatedAt;
  final List<ChatMessage> messages;
  final int totalMessageCount;

  /// 通讯台头的 ctx 芯片（agent 会话才有；旧 chat 域为 null）。
  final ContextUsage? contextUsage;

  /// 服务端还有比当前最早一条更早的消息（首屏只拉最新几条，
  /// 转录顶部给「↑ 加载更早的消息」）。
  final bool hasMore;

  /// 锚定窗口（轮次抽屉跳转到旧轮）：比当前窗口更新还有消息 → 「回最新」。
  final bool hasNewer;

  /// 权威轮数（服务端 `turn_count`，一次 COUNT，与加载窗口无关）。
  /// 老服务没有该字段时为 null，界面退回本地已加载的轮数。
  final int? turnCount;

  /// agent 会话的 `last_message_at`：手机空闲看门狗拿它和本地的比，
  /// 变了就说明桌面上又说了话 / 跑完了一轮，补拉最近一页。
  final String? lastMessageAt;

  String get displayTitle {
    final t = title?.trim();
    if (t == null || t.isEmpty) return '新会话';
    // v5 建舱时主会话标题落成「undefined · 舱主对话」；服务端会在舱起名后
    // 纠正一次，但历史行可能还留着占位名 —— 手机上不把 undefined 画给人看。
    return t.replaceFirst(RegExp(r'^undefined\s*·\s*'), '');
  }

  /// 换一份消息列表（尾随合并 / 上翻分页 / 残留 streaming 归一化用；
  /// 其余字段原样保留）。[hasMore] 只有显式传才改 —— 尾随拉的是最新一页，
  /// 页内有更早消息不代表本地没加载过它们。
  ChatSession withMessages(
    List<ChatMessage> next, {
    bool? hasMore,
    bool? hasNewer,
  }) => ChatSession(
        id: id,
        workspaceId: workspaceId,
        title: title,
        isActive: isActive,
        provider: provider,
        providerSessionId: providerSessionId,
        createdAt: createdAt,
        updatedAt: updatedAt,
        messages: next,
        totalMessageCount: totalMessageCount,
        contextUsage: contextUsage,
        hasMore: hasMore ?? this.hasMore,
        hasNewer: hasNewer ?? this.hasNewer,
        turnCount: turnCount,
        lastMessageAt: lastMessageAt,
      );

  /// 引擎交接完成后本地先把 provider 换过来（快照回来前芯片就不该再显示待切）。
  ChatSession withProvider(String next) => ChatSession(
        id: id,
        workspaceId: workspaceId,
        title: title,
        isActive: isActive,
        provider: next,
        providerSessionId: next == provider ? providerSessionId : null,
        createdAt: createdAt,
        updatedAt: updatedAt,
        messages: messages,
        totalMessageCount: totalMessageCount,
        contextUsage: contextUsage,
        hasMore: hasMore,
        hasNewer: hasNewer,
        turnCount: turnCount,
        lastMessageAt: lastMessageAt,
      );

  factory ChatSession.fromJson(Map<String, dynamic> json) {
    final rawMessages = json['messages'];
    return ChatSession(
      id: json['id'] as String,
      workspaceId: (json['workspaceId'] as String?) ?? '',
      title: json['title'] as String?,
      isActive: json['isActive'] as bool? ?? true,
      provider: (json['provider'] as String?) ?? 'claude',
      providerSessionId: json['providerSessionId'] as String?,
      createdAt: (json['createdAt'] as String?) ?? '',
      updatedAt: (json['updatedAt'] as String?) ?? '',
      messages: rawMessages is List
          ? rawMessages
                .whereType<Map>()
                .map((e) => ChatMessage.fromJson(e.cast<String, dynamic>()))
                .toList(growable: false)
          : const [],
      totalMessageCount: (json['totalMessageCount'] as num?)?.toInt() ?? 0,
    );
  }

  /// 舱会话走 `GET /api/agent/sessions/:id`：行本身是 snake_case，
  /// `messages` 是 `{items, total, has_more}`，一条 assistant 行里装着
  /// `thinking` / `tool_calls` / 正文。这里摊平成 TUI 的一行一条。
  factory ChatSession.fromAgentJson(Map<String, dynamic> json) {
    final raw = json['messages'];
    final rows = <ChatMessage>[];
    var total = 0;
    if (raw is Map) {
      final items = raw['items'];
      total =
          (raw['total'] as num?)?.toInt() ?? (items is List ? items.length : 0);
      if (items is List) {
        for (final item in items.whereType<Map>()) {
          rows.addAll(_agentMessageRows(item.cast<String, dynamic>()));
        }
      }
    }
    final isActiveRaw = json['is_active'];
    final rawContext = json['context_usage'];
    final hasMore = raw is Map && raw['has_more'] == true;
    final hasNewer = raw is Map && raw['has_newer'] == true;
    // 权威轮数（≡ N 轮）：服务端一次 COUNT，与加载窗口无关。
    final turnRaw = json['turn_count'] ?? json['turnCount'];
    final turnCount = turnRaw is num ? turnRaw.toInt() : null;
    final lastMessageAt = json['last_message_at'] as String?;
    return ChatSession(
      id: (json['id'] as String?) ?? '',
      workspaceId:
          (json['workspaceId'] as String?) ??
          (json['workspace_id'] as String?) ??
          '',
      title: json['title'] as String?,
      isActive:
          (json['isActive'] as bool?) ??
          (isActiveRaw is bool ? isActiveRaw : isActiveRaw != 0),
      provider: (json['provider'] as String?) ?? 'claude',
      providerSessionId:
          (json['providerSessionId'] as String?) ??
          (json['provider_session_id'] as String?),
      createdAt:
          (json['createdAt'] as String?) ??
          (json['created_at'] as String?) ??
          '',
      updatedAt:
          (json['updatedAt'] as String?) ??
          (json['updated_at'] as String?) ??
          (json['last_message_at'] as String?) ??
          '',
      messages: rows,
      totalMessageCount: total > 0 ? total : rows.length,
      contextUsage: rawContext is Map
          ? ContextUsage.fromJson(rawContext.cast<String, dynamic>())
          : null,
      hasMore: hasMore,
      hasNewer: hasNewer,
      turnCount: turnCount,
      lastMessageAt: lastMessageAt,
    );
  }

  /// 一条 agent 消息 → TUI 行：thinking 一行、每个 tool 一行、正文一行。
  /// 用户 / 系统消息保持单行。
  static List<ChatMessage> _agentMessageRows(Map<String, dynamic> m) {
    final id = (m['id'] as String?) ?? '';
    final sessionId =
        (m['sessionId'] as String?) ?? (m['session_id'] as String?) ?? '';
    final role = (m['role'] as String?) ?? 'assistant';
    final createdAt =
        (m['createdAt'] as String?) ?? (m['created_at'] as String?) ?? '';
    final content = (m['content'] as String?) ?? '';
    final metadata =
        _decodeMetadata(m['metadata']) ?? const <String, dynamic>{};

    if (role == 'user' || role == 'system') {
      final autoCompact = metadata['autoCompact'];
      if (content.trim().isEmpty && autoCompact is! Map) return const [];
      return [
        ChatMessage(
          id: id,
          sessionId: sessionId,
          role: role,
          type: 'text',
          content: content,
          createdAt: createdAt,
          meta: {
            ...metadata,
            'displayType': (metadata['displayType'] as String?) ?? role,
          },
        ),
      ];
    }

    final rows = <ChatMessage>[];
    final thinking = (m['thinking'] as String?)?.trimRight() ?? '';
    final tools = m['tool_calls'];
    // 服务端这一轮还在写（partial 带 metadata.streaming）：过程 / 正文段按
    // 时间线原位铺开，不能先折叠成「已完成」再等下一次快照。
    final streaming = metadata['streaming'] == true;
    // 落库的提问卡：metadata 带 displayType=ask_user_question + questions，
    // tool_calls 里还会留一条 AskUserQuestion —— 有 metadata 时不再重复画工具行。
    final askFromMeta = metadata['questions'];
    final hasAskMetadata = askFromMeta is List && askFromMeta.isNotEmpty;

    /// 一条 tool_calls → 一行过程（提问工具长成提问卡）。跳过时返回 null。
    ChatMessage? processRow(Map<String, dynamic> tc, int index) {
      final status = (tc['status'] as String?) ?? 'result';
      final name = (tc['name'] as String?) ?? 'tool';
      if (name == 'AskUserQuestion' && hasAskMetadata) return null;
      final isAsk = name == 'AskUserQuestion';
      final input = tc['input'];
      return ChatMessage(
        id: '${tc['id'] ?? '$id-tool-$index'}',
        sessionId: sessionId,
        role: 'assistant',
        type: isAsk ? 'text' : 'tool_call',
        content: '',
        createdAt: createdAt,
        meta: {
          'displayType': isAsk ? 'ask_user_question' : 'tool_call',
          'toolName': name,
          'toolInput': input,
          'toolResult': tc['result'],
          if (isAsk) 'questions': input is Map ? input['questions'] : null,
          'toolStatus': switch (status) {
            'fail' => 'error',
            'start' => 'running',
            _ => 'done',
          },
          'sourceId': id,
          if (streaming) 'streaming': true,
        },
      );
    }

    // 服务端在 metadata.timeline 里按到达顺序记着 think 段 / 工具 / 正文段。
    // 有它就先按它排：thinking 不能被一律提到工具前面（桌面 TuiMeta 同一口径）。
    final timeline = metadata['timeline'];
    final timed =
        timeline is List &&
        timeline.whereType<Map>().any(
          (e) => e['kind'] == 'thinking' || e['kind'] == 'tool',
        );
    final timelineTexts = <String>[];
    var textFragments = 0;

    if (timed) {
      final byId = <String, Map<String, dynamic>>{};
      if (tools is List) {
        for (final tool in tools.whereType<Map>()) {
          final tc = tool.cast<String, dynamic>();
          final tid = (tc['id'] as String?) ?? '';
          if (tid.isNotEmpty) byId[tid] = tc;
        }
      }
      var toolIndex = 0;
      var thinkIndex = 0;
      for (final entry in timeline.whereType<Map>()) {
        final kind = entry['kind'];
        if (kind == 'thinking') {
          final text = ((entry['text'] as String?) ?? '').trimRight();
          if (text.trim().isEmpty) continue;
          rows.add(
            ChatMessage(
              id: '$id-th-${thinkIndex++}',
              sessionId: sessionId,
              role: 'assistant',
              type: 'thinking',
              content: '',
              createdAt: createdAt,
              meta: {
                'displayType': 'thinking',
                'thinkingContent': text,
                'sourceId': id,
                if (streaming) 'streaming': true,
              },
            ),
          );
        } else if (kind == 'tool') {
          final tc = byId[(entry['id'] as String?) ?? ''];
          if (tc == null) continue;
          final row = processRow(tc, toolIndex++);
          if (row != null) rows.add(row);
        } else if (kind == 'text') {
          final text = ((entry['text'] as String?) ?? '').trimRight();
          if (text.isEmpty) continue;
          timelineTexts.add(text);
          // 尾随中的正文段原位铺开（桌面 TuiLive 同口径）；收口后由下面
          // 的整段正文行统一画，过程里不再重复。
          if (!streaming) continue;
          rows.add(
            ChatMessage(
              id: '$id-tx-${textFragments++}',
              sessionId: sessionId,
              role: 'assistant',
              type: 'text',
              content: text,
              createdAt: createdAt,
              meta: {
                'displayType': 'text',
                'textFragment': true,
                'sourceId': id,
                'streaming': true,
              },
            ),
          );
        }
      }
    } else {
      // 老行没有时间线：退回「thinking 一段 + 工具若干」。
      if (thinking.trim().isNotEmpty) {
        rows.add(
          ChatMessage(
            id: '$id-thinking',
            sessionId: sessionId,
            role: 'assistant',
            type: 'thinking',
            content: '',
            createdAt: createdAt,
            meta: {
              'displayType': 'thinking',
              'thinkingContent': thinking,
              'sourceId': id,
              if (streaming) 'streaming': true,
            },
          ),
        );
      }
      if (tools is List) {
        var index = 0;
        for (final tool in tools.whereType<Map>()) {
          final row = processRow(tool.cast<String, dynamic>(), index++);
          if (row != null) rows.add(row);
        }
      }
    }

    // 正文行：尾随中已按时间线画过正文段时只留空壳（承载 streaming 等标记）；
    // 历史态用时间线里的全部正文段按时间序拼（桌面 displayContentFor 同口径）。
    final body = streaming
        ? (textFragments > 0 ? '' : content)
        : (timelineTexts.isNotEmpty ? timelineTexts.join('\n') : content);
    if (body.trim().isNotEmpty || metadata.isNotEmpty) {
      rows.add(
        ChatMessage(
          id: id,
          sessionId: sessionId,
          role: 'assistant',
          type: 'text',
          content: body,
          createdAt: createdAt,
          meta: {
            ...metadata,
            'displayType': (metadata['displayType'] as String?) ?? 'text',
            'sourceId': id,
          },
        ),
      );
    }
    return rows;
  }
}

/// 一条会话消息。`metadata` 在 wire 上是 JSON 字符串，这里解开成 Map 方便渲染。
class ChatMessage {
  const ChatMessage({
    required this.id,
    required this.sessionId,
    required this.role,
    required this.type,
    required this.content,
    required this.createdAt,
    this.meta,
  });

  final String id;
  final String sessionId;
  final String role;
  final String type;
  final String content;
  final String createdAt;
  final Map<String, dynamic>? meta;

  String get displayType => (meta?['displayType'] as String?) ?? type;
  bool get isUser => role == 'user';
  bool get isEvent => displayType == 'event';

  /// agent 消息摊平后，从思考 / 工具 / 正文行都能追回原 assistant 消息 id
  /// （轮次统计与折叠块归属用）。
  String get sourceId => (meta?['sourceId'] as String?) ?? id;

  /// 本轮被「停止」截断（服务端 metadata.interrupted）。
  bool get interrupted => meta?['interrupted'] == true;

  /// 服务端这一轮还在生成（partial 行的 metadata.streaming）—— 手机端在
  /// 尾随别人跑的那一轮时，整块要画成「进行中」而不是「已完成」。
  bool get streaming => meta?['streaming'] == true;

  /// 时间线里的一段正文（只在尾随中的 partial 上单独成行；收口后并入整段正文）。
  bool get textFragment => meta?['textFragment'] == true;

  /// 冷加载时服务端已不在跑、行却还挂着 streaming：按「本轮被截断」收口，
  /// 不再画成进行中（桌面的 2026-11-30 同款判定）。
  ChatMessage asInterrupted() {
    if (!streaming) return this;
    return ChatMessage(
      id: id,
      sessionId: sessionId,
      role: role,
      type: type,
      content: content,
      createdAt: createdAt,
      meta: {...?meta, 'interrupted': true}..remove('streaming'),
    );
  }

  /// 自动压缩回执（displayType='auto_compact'）：引擎自己触发的压缩，
  /// 不是用户输入的 /compact。
  AutoCompactMeta? get autoCompactMeta {
    if (displayType != 'auto_compact') return null;
    final raw = meta?['autoCompact'];
    if (raw is! Map) return null;
    return AutoCompactMeta.fromJson(raw.cast<String, dynamic>());
  }

  /// 本轮运行失败（服务端 metadata.error = { code, message }）。
  String? get errorMessage {
    final error = meta?['error'];
    if (error is Map) return error['message'] as String?;
    return null;
  }

  String? get thinkingContent => meta?['thinkingContent'] as String?;
  String? get thinkingDuration => meta?['thinkingDuration'] as String?;

  String? get toolName => meta?['toolName'] as String?;
  String? get toolInputText {
    final input = meta?['toolInput'];
    if (input == null) return null;
    if (input is String) return input;
    try {
      return jsonEncode(input);
    } catch (_) {
      return input.toString();
    }
  }

  /// 工具返回原文（服务端 `tool_calls[].result`）。没有就只画 input。
  String? get toolResultText {
    final result = meta?['toolResult'];
    if (result == null) return null;
    if (result is String) return result;
    try {
      return jsonEncode(result);
    } catch (_) {
      return result.toString();
    }
  }

  String get toolStatus => (meta?['toolStatus'] as String?) ?? 'done';
  String? get toolDuration => meta?['toolDuration'] as String?;

  /// 提问卡的题目：metadata.questions 优先，其次工具入参里的 questions。
  /// 老数据 / 流式事件两种形状都宽容读。
  Object? get questions {
    final map = meta;
    if (map == null) return null;
    final direct = map['questions'];
    if (direct != null) return direct;
    final input = map['toolInput'];
    if (input is Map) return input['questions'];
    if (input is String) {
      try {
        final decoded = jsonDecode(input);
        if (decoded is Map) return decoded['questions'];
      } catch (_) {
        // 工具入参不是 JSON：没有题目可读。
      }
    }
    return null;
  }

  Map<String, dynamic>? get usage =>
      (meta?['usage'] as Map?)?.cast<String, dynamic>();
  double? get costUsd => (meta?['costUsd'] as num?)?.toDouble();

  /// 引擎交接卡（displayType='handoff'，落库行 content = 摘要正文）。
  bool get isHandoff => displayType == 'handoff';

  /// 切引擎分隔线（displayType='engine_switch'）。
  bool get isEngineSwitch => displayType == 'engine_switch';

  HandoffMeta? get handoffMeta {
    final raw = meta?['handoff'];
    if (raw is Map) return HandoffMeta.fromJson(raw.cast<String, dynamic>());
    return null;
  }

  factory ChatMessage.fromJson(Map<String, dynamic> json) => ChatMessage(
    id: (json['id'] as String?) ?? '',
    sessionId: (json['sessionId'] as String?) ?? '',
    role: (json['role'] as String?) ?? 'assistant',
    type: (json['type'] as String?) ?? 'text',
    content: (json['content'] as String?) ?? '',
    createdAt: (json['createdAt'] as String?) ?? '',
    meta: _decodeMetadata(json['metadata']),
  );
}

/// 引擎交接的最终账（SSE `handoff_done` 与落库行 metadata.handoff 同形）。
class HandoffMeta {
  const HandoffMeta({
    required this.from,
    required this.to,
    this.fallback = false,
    this.summary = '',
    this.model,
    this.inputTokens = 0,
    this.outputTokens = 0,
    this.cacheReadTokens = 0,
    this.cacheCreationTokens = 0,
    this.costUsd,
    this.durationMs = 0,
    this.messageCount = 0,
  });

  final String from;
  final String to;

  /// 旧引擎摘要失败、走了确定性抽取（金色降级态）。
  final bool fallback;
  final String summary;

  /// 摘要真正跑在哪个模型。
  final String? model;
  final int inputTokens;
  final int outputTokens;
  final int cacheReadTokens;
  final int cacheCreationTokens;
  final double? costUsd;
  final int durationMs;
  final int messageCount;

  int get totalTokens =>
      inputTokens + outputTokens + cacheReadTokens + cacheCreationTokens;

  Map<String, dynamic> toJson() => {
    'from': from,
    'to': to,
    'fallback': fallback,
    'summary': summary,
    'model': model,
    'tokens': {
      'inputTokens': inputTokens,
      'outputTokens': outputTokens,
      'cacheReadTokens': cacheReadTokens,
      'cacheCreationTokens': cacheCreationTokens,
    },
    'costUsd': costUsd,
    'durationMs': durationMs,
    'messageCount': messageCount,
  };

  factory HandoffMeta.fromJson(Map<String, dynamic> json) {
    final tokens = json['tokens'];
    int tok(String key) =>
        tokens is Map ? ((tokens[key] as num?)?.toInt() ?? 0) : 0;
    return HandoffMeta(
      from: (json['from'] as String?) ?? 'claude',
      to: (json['to'] as String?) ?? 'pi',
      fallback: json['fallback'] == true,
      summary: (json['summary'] as String?) ?? '',
      model: json['model'] as String?,
      inputTokens: tok('inputTokens'),
      outputTokens: tok('outputTokens'),
      cacheReadTokens: tok('cacheReadTokens'),
      cacheCreationTokens: tok('cacheCreationTokens'),
      costUsd: (json['costUsd'] as num?)?.toDouble(),
      durationMs: (json['durationMs'] as num?)?.toInt() ?? 0,
      messageCount: (json['messageCount'] as num?)?.toInt() ?? 0,
    );
  }
}

/// 轮次索引的一条（`GET /api/agent/sessions/:id/turns`，新的在前）。
class AgentTurn {
  const AgentTurn({
    required this.id,
    required this.no,
    required this.text,
    required this.createdAt,
  });

  final String id;

  /// 稳定的「第几轮」（服务端 ROW_NUMBER 算好，不随加载窗口漂移）。
  final int no;
  final String text;
  final String createdAt;

  factory AgentTurn.fromJson(Map<String, dynamic> json) => AgentTurn(
    id: (json['id'] as String?) ?? '',
    no: (json['no'] as num?)?.toInt() ?? 0,
    text: (json['text'] as String?) ?? '',
    createdAt: (json['created_at'] as String?) ?? '',
  );
}

/// 轮次索引的一页：`total` 是全量 COUNT（与加载窗口无关），新的在前。
class AgentTurnsPage {
  const AgentTurnsPage({
    required this.total,
    required this.hasMore,
    required this.items,
  });

  final int total;
  final bool hasMore;
  final List<AgentTurn> items;

  factory AgentTurnsPage.fromJson(Map<String, dynamic> json) {
    final raw = json['items'];
    return AgentTurnsPage(
      total: (json['total'] as num?)?.toInt() ?? 0,
      hasMore: json['has_more'] == true,
      items: raw is List
          ? raw
                .whereType<Map>()
                .map((e) => AgentTurn.fromJson(e.cast<String, dynamic>()))
                .where((e) => e.id.isNotEmpty)
                .toList(growable: false)
          : const [],
    );
  }
}

/// 自动压缩回执（displayType='auto_compact'）：与「⇄ 上下文交接」同一套
/// 单行 meta 行样式。字段与桌面 `AgentAutoCompactMeta` 对齐。
class AutoCompactMeta {
  const AutoCompactMeta({
    required this.provider,
    required this.before,
    required this.after,
    this.dropped,
    this.durationMs,
    this.model,
    this.inputTokens,
    this.outputTokens,
    this.cacheReadTokens,
    this.cacheCreationTokens,
    this.hasUsage = false,
    this.costUsd,
    this.point,
    this.mode,
  });

  final String provider;
  final int before;
  final int after;
  final int? dropped;
  final int? durationMs;
  final String? model;
  final int? inputTokens;
  final int? outputTokens;
  final int? cacheReadTokens;
  final int? cacheCreationTokens;
  final bool hasUsage;
  final double? costUsd;
  final int? point;
  final String? mode;

  bool get isPi => provider == 'pi';

  factory AutoCompactMeta.fromJson(Map<String, dynamic> json) {
    final usage = json['usage'];
    int? tok(String key) =>
        usage is Map ? (usage[key] as num?)?.toInt() : null;
    return AutoCompactMeta(
      provider: (json['provider'] as String?) ?? 'claude',
      before: (json['before'] as num?)?.toInt() ?? 0,
      after: (json['after'] as num?)?.toInt() ?? 0,
      dropped: (json['dropped'] as num?)?.toInt(),
      durationMs: (json['durationMs'] as num?)?.toInt(),
      model: json['model'] as String?,
      inputTokens: tok('inputTokens'),
      outputTokens: tok('outputTokens'),
      cacheReadTokens: tok('cacheReadTokens'),
      cacheCreationTokens: tok('cacheCreationTokens'),
      hasUsage: usage is Map,
      costUsd: (json['costUsd'] as num?)?.toDouble(),
      point: (json['point'] as num?)?.toInt(),
      mode: json['mode'] as String?,
    );
  }
}

/// 交接进行中（handoff_start → handoff_done 之间）：转录里画「整理上下文中」，
/// 摘要正文边压边流；完成后由同位置的 HandoffMeta 卡接替。
class HandoffLive {
  HandoffLive({
    required this.from,
    required this.to,
    this.text = '',
    DateTime? startedAt,
  }) : startedAt = startedAt ?? DateTime.now();

  final String from;
  final String to;

  /// 已压出的摘要正文（逐段增长；空 = 还没吐字）。
  String text;
  final DateTime startedAt;
}

/// wire 上的 metadata 是 JSON 字符串；宽容读，坏数据不拖垮整条会话。
Map<String, dynamic>? _decodeMetadata(Object? raw) {
  if (raw == null) return null;
  if (raw is Map) return raw.cast<String, dynamic>();
  if (raw is String && raw.trim().isNotEmpty && raw != 'null') {
    try {
      final decoded = jsonDecode(raw);
      if (decoded is Map) return decoded.cast<String, dynamic>();
    } catch (_) {
      // 宽容读：坏 metadata 不拖垮整条会话
    }
  }
  return null;
}

/// 一段正在流式输出的回合（SSE chunk 累积出来的临时态，不落库）。
class LiveTurn {
  String text = '';
  String thinking = '';
  bool thinkingDone = false;
  String? thinkingDuration;
  final List<LiveTool> tools = [];

  /// 过程按到达顺序（think 段 / 工具交替）—— 服务端 SSE 就是按这个顺序发的，
  /// 渲染时照原样排，不能把 thinking 一律提到工具前面。
  final List<LiveProcessItem> process = [];

  int? numTurns;
  int inputTokens = 0;
  int outputTokens = 0;
  int cacheReadTokens = 0;
  int cacheCreationTokens = 0;
  double? costUsd;

  bool started = false;
  bool done = false;
  String? errorMessage;
  String? errorCode;

  /// 本轮起点：工作行的计时与洗牌种子都从这里来（空 = 还没开始）。
  DateTime? startedAt;

  bool get hasAnything =>
      started ||
      text.isNotEmpty ||
      thinking.isNotEmpty ||
      tools.isNotEmpty ||
      errorMessage != null;

  /// 渲染用的过程列表：正常来自 [process]；直接构造出来的 LiveTurn（测试 /
  /// 老状态）退回「thinking 一段 + 工具若干 + 正文一段」。
  List<LiveProcessItem> get processItems {
    if (process.isNotEmpty) return process;
    return [
      if (thinking.trim().isNotEmpty) LiveProcessItem.thinking(thinking),
      for (final tool in tools) LiveProcessItem.tool(tool.id),
      if (text.trim().isNotEmpty) LiveProcessItem.textSegment(text),
    ];
  }

  /// 追加一段 thinking：紧挨着的合并成一段，中间夹过工具就另起一段。
  void appendThinking(String delta) {
    thinking += delta;
    if (process.isNotEmpty && process.last.kind == 'thinking') {
      process.last.text += delta;
    } else {
      process.add(LiveProcessItem.thinking(delta));
    }
  }

  /// 追加一段正文：紧挨着的合并成一段，中间夹过 thinking / 工具就另起一段。
  /// 正文必须也进 [process]，否则流式期间会被整体挤到所有过程行下面。
  void appendText(String delta) {
    if (delta.isEmpty) return;
    text += delta;
    if (process.isNotEmpty && process.last.kind == 'text') {
      process.last.text += delta;
    } else {
      process.add(LiveProcessItem.textSegment(delta));
    }
  }

  /// 工具第一次出现时记进过程时间线（幂等）。
  void markTool(String id) {
    if (id.isEmpty) return;
    if (process.any((item) => item.kind == 'tool' && item.toolId == id)) return;
    process.add(LiveProcessItem.tool(id));
  }

  int get totalTokens =>
      inputTokens + outputTokens + cacheReadTokens + cacheCreationTokens;

  void applyUsage(Map<String, dynamic>? usage) {
    if (usage == null) return;
    int n(String camel) => (usage[camel] as num?)?.toInt() ?? 0;
    final nextIn = n('inputTokens');
    final nextOut = n('outputTokens');
    final nextRead = n('cacheReadTokens');
    final nextCreate = n('cacheCreationTokens');
    if (nextIn > inputTokens) inputTokens = nextIn;
    if (nextOut > outputTokens) outputTokens = nextOut;
    if (nextRead > cacheReadTokens) cacheReadTokens = nextRead;
    if (nextCreate > cacheCreationTokens) cacheCreationTokens = nextCreate;
  }
}

class LiveTool {
  LiveTool({
    required this.id,
    required this.name,
    this.inputText,
    this.resultText,
    this.status = 'running',
    this.duration,
  });

  final String id;
  final String name;
  String? inputText;
  String? resultText;
  String status;
  String? duration;
}

/// 运行中的一条过程：一段 thinking、一段正文或一次工具调用，按到达顺序排。
class LiveProcessItem {
  LiveProcessItem.thinking(this.text) : kind = 'thinking', toolId = null;
  LiveProcessItem.textSegment(this.text) : kind = 'text', toolId = null;
  LiveProcessItem.tool(this.toolId) : kind = 'tool', text = '';

  /// `thinking` / `text` / `tool`。
  final String kind;
  String text;
  final String? toolId;
}

// ── 服务端运行态（`GET /api/agent/sessions/:id/running`）─────────────────
//
// 手机点进会话时 agent 可能正在电脑上跑：手机没有那条 SSE，只能靠探测 +
// 快照轮询接上尾巴（桌面的 resume 尾随同款口径）。partial 行每 500ms 落一次库，
// 所以轮询快照就能看到正在增长的正文。

/// 一个会话当前这一轮的服务端状态。
/// 后台作业电平里的一条（provider `background_tasks`，REPLACE 语义）。
///
/// `taskType` 是 SDK 的任务类型（bash / local_agent …）；`local_agent` 的
/// 后台任务其实是子代理，活动抽屉里只按子代理列一次（与桌面 activity-model
/// 同一口径）。
class BackgroundTaskInfo {
  const BackgroundTaskInfo({
    required this.id,
    this.description = '',
    this.taskType,
  });

  final String id;
  final String description;
  final String? taskType;

  factory BackgroundTaskInfo.fromJson(Map<String, dynamic> json) =>
      BackgroundTaskInfo(
        id: (json['id'] as String?) ?? '',
        description: (json['description'] as String?) ?? '',
        taskType: json['taskType'] as String?,
      );
}

/// 后台作业留档行（`GET /sessions/:id/background-runs`）。
///
/// 运行中的行由电平（[BackgroundTaskInfo]）说了算；留档行补充 started_at /
/// output_file / 结束状态。结束后仍可回看日志尾。
class BackgroundRunInfo {
  const BackgroundRunInfo({
    required this.id,
    required this.taskId,
    this.runId,
    this.description = '',
    this.taskType,
    this.status = 'running',
    this.summary,
    this.outputFile,
    this.startedAt,
    this.endedAt,
  });

  final String id;
  final String taskId;
  final String? runId;
  final String description;
  final String? taskType;
  final String status;
  final String? summary;
  final String? outputFile;
  final DateTime? startedAt;
  final DateTime? endedAt;

  bool get live => status == 'running';

  factory BackgroundRunInfo.fromJson(Map<String, dynamic> json) =>
      BackgroundRunInfo(
        id: (json['id'] as String?) ?? '',
        taskId: (json['task_id'] as String?) ?? '',
        runId: json['run_id'] as String?,
        description: (json['description'] as String?) ?? '',
        taskType: json['task_type'] as String?,
        status: (json['status'] as String?) ?? 'running',
        summary: json['summary'] as String?,
        outputFile: json['output_file'] as String?,
        startedAt: DateTime.tryParse((json['started_at'] as String?) ?? ''),
        endedAt: DateTime.tryParse((json['ended_at'] as String?) ?? ''),
      );
}

/// 后台作业日志尾（`GET /sessions/:id/background/:taskId/output`，≤8 KiB）。
class BackgroundTaskOutput {
  const BackgroundTaskOutput({
    this.output = '',
    this.totalBytes = 0,
    this.truncated = false,
    this.source = 'live',
  });

  final String output;
  final int totalBytes;
  final bool truncated;

  /// `live` = SDK 实时读取；`file` = 结束后读 CLI 留下的输出文件末尾。
  final String source;

  factory BackgroundTaskOutput.fromJson(Map<String, dynamic> json) =>
      BackgroundTaskOutput(
        output: (json['output'] as String?) ?? '',
        totalBytes: (json['total_bytes'] as num?)?.toInt() ?? 0,
        truncated: json['truncated'] == true,
        source: (json['source'] as String?) ?? 'live',
      );
}

/// 子代理作业摘要（`GET /sessions/:id/subagents`）。
///
/// 与桌面作业坞「子代理」同一份数据（Agent 工具派生）；详情多一个 steps。
class SubagentRunSummary {
  const SubagentRunSummary({
    required this.id,
    this.agentType,
    this.description,
    this.prompt,
    this.status = 'running',
    this.startedAt,
    this.endedAt,
    this.summary,
    this.model,
    this.inputTokens = 0,
    this.outputTokens = 0,
    this.toolUses = 0,
    this.stepCount = 0,
    this.durationMs,
    this.costUsd,
  });

  final String id;
  final String? agentType;
  final String? description;
  final String? prompt;
  final String status;
  final DateTime? startedAt;
  final DateTime? endedAt;
  final String? summary;
  final String? model;
  final int inputTokens;
  final int outputTokens;
  final int toolUses;
  final int stepCount;
  final int? durationMs;
  final double? costUsd;

  bool get live => status == 'running';

  int get totalTokens => inputTokens + outputTokens;

  factory SubagentRunSummary.fromJson(Map<String, dynamic> json) =>
      SubagentRunSummary(
        id: (json['id'] as String?) ?? '',
        agentType: json['agent_type'] as String?,
        description: json['description'] as String?,
        prompt: json['prompt'] as String?,
        status: (json['status'] as String?) ?? 'running',
        startedAt: DateTime.tryParse((json['started_at'] as String?) ?? ''),
        endedAt: DateTime.tryParse((json['ended_at'] as String?) ?? ''),
        summary: json['summary'] as String?,
        model: json['model'] as String?,
        inputTokens: (json['input_tokens'] as num?)?.toInt() ?? 0,
        outputTokens: (json['output_tokens'] as num?)?.toInt() ?? 0,
        toolUses: (json['tool_uses'] as num?)?.toInt() ?? 0,
        stepCount: (json['step_count'] as num?)?.toInt() ?? 0,
        durationMs: (json['duration_ms'] as num?)?.toInt(),
        costUsd: (json['cost_usd'] as num?)?.toDouble(),
      );
}

/// 子代理详情里的一步：正文 / 思考 / 工具调用 / 工具结果。
class SubagentLogBlock {
  const SubagentLogBlock({
    required this.kind,
    this.text,
    this.toolName,
    this.content,
    this.isError = false,
  });

  /// `text` / `thinking` / `tool_use` / `tool_result`。
  final String kind;
  final String? text;
  final String? toolName;
  final String? content;
  final bool isError;

  factory SubagentLogBlock.fromJson(Map<String, dynamic> json) =>
      SubagentLogBlock(
        kind: (json['kind'] as String?) ?? 'text',
        text: json['text'] as String?,
        toolName: json['toolName'] as String?,
        content: json['content'] as String?,
        isError: json['isError'] == true,
      );
}

class SubagentRunDetail {
  const SubagentRunDetail({required this.run, this.steps = const []});

  final SubagentRunSummary run;
  final List<SubagentLogBlock> steps;
}

class SessionRunning {
  const SessionRunning({
    this.running = false,
    this.partial = false,
    this.phase,
    this.startedAt,
    this.backgroundTasks = const [],
    this.lastMessageAt,
  });

  /// 内存里仍有生成流。
  final bool running;

  /// DB 里还有 metadata.streaming 的行（服务端重启后 running 会丢，partial 不会）。
  final bool partial;

  /// `generating` / `background-wait`。
  final String? phase;

  /// 本轮真实起点（服务端流的 startedAt）。
  final DateTime? startedAt;

  /// 正在跑的后台作业（provider 的 `background_tasks` 电平）。活动抽屉/工作行
  /// 的数据源；空 = 这轮没有后台作业。
  final List<BackgroundTaskInfo> backgroundTasks;

  int get backgroundTaskCount => backgroundTasks.length;

  /// 会话最后一条消息的落库时间。空闲时和本地快照比：变了说明桌面上
  /// 又说了话 / 刚跑完一轮，手机该补拉最近一页（否则一直停在旧转录）。
  final String? lastMessageAt;

  bool get backgroundWait => phase == 'background-wait';

  factory SessionRunning.fromJson(Map<String, dynamic> json) => SessionRunning(
        running: json['running'] == true,
        partial: json['partial'] == true,
        phase: json['phase'] as String?,
        startedAt: DateTime.tryParse((json['started_at'] as String?) ?? ''),
        backgroundTasks: ((json['background_tasks'] as List?) ?? const [])
            .whereType<Map>()
            .map((e) => BackgroundTaskInfo.fromJson(e.cast<String, dynamic>()))
            .where((e) => e.id.isNotEmpty)
            .toList(growable: false),
        lastMessageAt: json['last_message_at'] as String?,
      );
}

/// 全机器在跑的 agent 会话（`GET /api/agent/sessions/running`）—— 舱列表
/// 「作战中」与编队会话行的数据源。
class RunningAgentSession {
  const RunningAgentSession({
    required this.id,
    this.cabinId,
    this.title = '',
    this.startedAt,
    this.phase,
  });

  final String id;

  /// 归属舱（会话写一次不跨舱；舱外会话为 null）。
  final String? cabinId;
  final String title;
  final DateTime? startedAt;
  final String? phase;

  factory RunningAgentSession.fromJson(Map<String, dynamic> json) =>
      RunningAgentSession(
        id: (json['id'] as String?) ?? '',
        cabinId: json['cabin_id'] as String?,
        title: (json['title'] as String?) ?? '',
        startedAt: DateTime.tryParse((json['started_at'] as String?) ?? ''),
        phase: json['phase'] as String?,
      );
}
