import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:octopus_mobile/features/chat/chat_controller.dart';

import 'support/fake_api.dart';

/// 一段 agent 会话快照（最小形状：只有用户消息，摊平后一行一条）。
Map<String, dynamic> _snapshot({
  required List<Map<String, dynamic>> items,
  bool hasMore = false,
  String? lastMessageAt,
}) => {
  'id': 's1',
  'last_message_at': lastMessageAt,
  'messages': {
    'items': items,
    'total': items.length,
    'has_more': hasMore,
  },
};

Map<String, dynamic> _user(String id, String text, String at) => {
  'id': id,
  'role': 'user',
  'content': text,
  'created_at': at,
  'metadata': '{"displayType":"user"}',
};

void main() {
  test('loadOlder：按最早一条的 created_at 取更早一页并前插', () async {
    final requests = <Map<String, String>>[];
    final api = apiFor(FakeHttpAdapter((options) {
      if (options.path.endsWith('/running')) {
        return jsonBody({
          'running': false,
          'partial': false,
          'last_message_at': '2026-12-01T10:00:08Z',
        });
      }
      final query = options.queryParameters.map(
        (k, v) => MapEntry(k, '$v'),
      );
      requests.add(query);
      final cursor = query['cursor'];
      if (cursor == null) {
        return jsonBody(_snapshot(
          hasMore: true,
          lastMessageAt: '2026-12-01T10:00:08Z',
          items: [
            _user('u3', '最新一问', '2026-12-01T10:00:07Z'),
            _user('u4', '最新一答', '2026-12-01T10:00:08Z'),
          ],
        ));
      }
      expect(cursor, '2026-12-01T10:00:07Z');
      return jsonBody(_snapshot(
        lastMessageAt: '2026-12-01T10:00:08Z',
        items: [
          _user('u1', '很早的一问', '2026-12-01T10:00:01Z'),
          _user('u2', '较早的一问', '2026-12-01T10:00:03Z'),
        ],
      ));
    }));
    final chat = ChatController(
      api: api,
      workspaceId: null,
      sessionId: 's1',
      agent: true,
      idleEvery: const Duration(minutes: 5),
    );
    addTearDown(() {
      chat.dispose();
      api.close();
    });

    await chat.load();
    expect(chat.session!.messages.map((m) => m.id), ['u3', 'u4']);
    expect(chat.session!.hasMore, isTrue);
    // 首屏只拉最近几条（limit=5）。
    expect(requests.first['limit'], '5');

    await chat.loadOlder();
    expect(requests.last['cursor'], '2026-12-01T10:00:07Z');
    expect(requests.last['limit'], '20');
    expect(chat.session!.messages.map((m) => m.id), ['u1', 'u2', 'u3', 'u4']);
    expect(chat.session!.hasMore, isFalse);
    expect(chat.loadingOlder, isFalse);
  });

  test('桌面又发言：空闲看门狗发现 last_message_at 变了就补拉最近一页', () async {
    var lastMessageAt = '2026-12-01T10:00:01Z';
    var items = [_user('u1', '第一问', '2026-12-01T10:00:01Z')];
    final api = apiFor(FakeHttpAdapter((options) {
      if (options.path.endsWith('/running')) {
        return jsonBody({
          'running': false,
          'partial': false,
          'last_message_at': lastMessageAt,
        });
      }
      return jsonBody(_snapshot(items: items, lastMessageAt: lastMessageAt));
    }));
    final chat = ChatController(
      api: api,
      workspaceId: null,
      sessionId: 's1',
      agent: true,
      idleEvery: const Duration(milliseconds: 20),
    );
    addTearDown(() {
      chat.dispose();
      api.close();
    });

    await chat.load();
    expect(chat.session!.messages.map((m) => m.id), ['u1']);

    // 桌面端在这一轮里说了话：会话 last_message_at 前进。
    items = [
      _user('u1', '第一问', '2026-12-01T10:00:01Z'),
      _user('u2', '桌面又问了一句', '2026-12-01T10:00:07Z'),
    ];
    lastMessageAt = '2026-12-01T10:00:07Z';

    // 空闲拍（20ms）应该在一两拍内把这页补上。
    final deadline = DateTime.now().add(const Duration(seconds: 2));
    while (chat.session!.messages.length < 2 && DateTime.now().isBefore(deadline)) {
      await Future<void>.delayed(const Duration(milliseconds: 15));
    }
    expect(chat.session!.messages.map((m) => m.id), ['u1', 'u2']);
    expect(chat.session!.lastMessageAt, '2026-12-01T10:00:07Z');
  });

  test('后台等待：/running 带出后台作业电平，inject 走 /chat/inject', () async {
    final paths = <String>[];
    final api = apiFor(FakeHttpAdapter((options) {
      paths.add('${options.method} ${options.path}');
      if (options.path.endsWith('/running')) {
        return jsonBody({
          'running': true,
          'partial': false,
          'started_at': '2026-12-01T10:00:00Z',
          'phase': 'background-wait',
          'background_tasks': [
            {'id': 'bg-1', 'description': 'npm run dev', 'taskType': 'bash'},
          ],
          'last_message_at': '2026-12-01T10:00:01Z',
        });
      }
      if (options.path.endsWith('/chat/inject')) {
        return jsonBody({'injected': true, 'session_id': 's1'}, status: 202);
      }
      return jsonBody(
        _snapshot(
          items: [_user('u1', '跑着', '2026-12-01T10:00:01Z')],
          lastMessageAt: '2026-12-01T10:00:01Z',
        ),
      );
    }));
    final chat = ChatController(
      api: api,
      workspaceId: null,
      sessionId: 's1',
      agent: true,
      tailEvery: const Duration(milliseconds: 20),
      idleEvery: const Duration(milliseconds: 20),
    );
    addTearDown(() {
      chat.dispose();
      api.close();
    });

    await chat.load();
    final deadline = DateTime.now().add(const Duration(seconds: 2));
    while (!chat.remoteBackgroundWait && DateTime.now().isBefore(deadline)) {
      await Future<void>.delayed(const Duration(milliseconds: 10));
    }
    expect(chat.remoteBackgroundWait, isTrue);
    expect(chat.remoteBackgroundTasks.map((t) => t.id), ['bg-1']);

    final ok = await chat.inject('继续盯一下日志');
    expect(ok, isTrue);
    expect(paths.any((p) => p.contains('/chat/inject')), isTrue);
  });

  test('inject：不在等待期（409）返回 false，草稿交给调用方恢复', () async {
    final api = apiFor(FakeHttpAdapter((options) {
      if (options.path.endsWith('/running')) {
        return jsonBody({
          'running': true,
          'partial': false,
          'phase': 'generating',
          'background_tasks': [
            {'id': 'bg-1', 'description': 'npm run dev'},
          ],
        });
      }
      if (options.path.endsWith('/chat/inject')) {
        return jsonBody({
          'error': {'code': 'STREAM_IN_PROGRESS', 'message': '不在等待阶段'},
        }, status: 409);
      }
      return jsonBody(
        _snapshot(items: [_user('u1', '跑着', '2026-12-01T10:00:01Z')]),
      );
    }));
    final chat = ChatController(
      api: api,
      workspaceId: null,
      sessionId: 's1',
      agent: true,
      tailEvery: const Duration(milliseconds: 20),
      idleEvery: const Duration(milliseconds: 20),
    );
    addTearDown(() {
      chat.dispose();
      api.close();
    });

    await chat.load();
    final deadline = DateTime.now().add(const Duration(seconds: 2));
    while (!chat.remoteRunning && DateTime.now().isBefore(deadline)) {
      await Future<void>.delayed(const Duration(milliseconds: 10));
    }
    expect(chat.remoteRunning, isTrue);
    expect(chat.remoteBackgroundWait, isFalse);

    final ok = await chat.inject('发不出去');
    expect(ok, isFalse);
  });

  test('引擎交接：start/progress/done → 运行态、本地两行、session.provider 切到 pi', () async {
    final bodies = <Map<String, dynamic>>[];
    StreamController<Uint8List>? chatStream;
    var provider = 'claude';
    final api = apiFor(FakeHttpAdapter((options) {
      if (options.path.endsWith('/chat')) {
        bodies.add(Map<String, dynamic>.from(options.data as Map));
        chatStream = StreamController<Uint8List>();
        return ResponseBody(
          chatStream!.stream,
          200,
          headers: {
            Headers.contentTypeHeader: ['text/event-stream'],
          },
        );
      }
      if (options.path.endsWith('/running')) {
        return jsonBody({'running': false, 'partial': false});
      }
      return jsonBody({
        'id': 's1',
        'provider': provider,
        'last_message_at': '2026-12-05T10:00:00Z',
        'messages': {
          'items': [_user('u1', '换个引擎', '2026-12-05T10:00:00Z')],
          'total': 1,
          'has_more': false,
        },
      });
    }));
    final chat = ChatController(
      api: api,
      workspaceId: null,
      sessionId: 's1',
      agent: true,
      idleEvery: const Duration(minutes: 5),
    );
    addTearDown(() {
      chat.dispose();
      api.close();
    });

    await chat.load();
    expect(chat.session!.provider, 'claude');

    final sending = chat.send(
      '换个引擎',
      options: const ChatSendOptions(
        provider: 'pi',
        model: 'gzmiyuan/deepseek-v4-flash',
      ),
    );
    await _waitFor(() => bodies.isNotEmpty && chatStream != null);
    // 交接只在本轮真实发送时由服务端触发：请求带上本轮引擎。
    expect(bodies.single['provider'], 'pi');
    expect(bodies.single['model'], 'gzmiyuan/deepseek-v4-flash');

    _feed(
      chatStream!,
      'event: handoff_start\ndata: {"from":"claude","to":"pi"}\n\n',
    );
    await _waitFor(() => chat.handoffLive != null);
    expect(chat.handoffLive!.from, 'claude');
    expect(chat.handoffLive!.to, 'pi');

    _feed(
      chatStream!,
      'event: handoff_progress\ndata: {"from":"claude","to":"pi","text":"目标：收口"}\n\n',
    );
    await _waitFor(() => chat.handoffLive?.text == '目标：收口');

    _feed(
      chatStream!,
      'event: handoff_done\ndata: '
      '{"from":"claude","to":"pi","fallback":false,"summary":"目标：收口",'
      '"model":"sonnet","tokens":{"inputTokens":900,"outputTokens":120},'
      '"costUsd":0.001,"durationMs":2100,"messageCount":6}\n\n',
    );
    await _waitFor(() => chat.handoffLive == null);

    expect(chat.session!.provider, 'pi');
    final handoff = chat.session!.messages.firstWhere((m) => m.isHandoff);
    expect(handoff.content, '目标：收口');
    expect(handoff.handoffMeta!.totalTokens, 1020);
    expect(handoff.handoffMeta!.fallback, isFalse);
    final switchLine = chat.session!.messages.firstWhere((m) => m.isEngineSwitch);
    expect(switchLine.content, '—— 引擎已切至 Pi SDK ——');

    // 新引擎的正文接着落进本轮 live；快照回来清掉临时行。
    provider = 'pi';
    _feed(chatStream!, 'event: text_delta\ndata: {"delta":"新引擎接上了"}\n\n');
    _feed(chatStream!, 'event: done\ndata: {}\n\n');
    await chatStream!.close();
    await sending;
  });

  test('交接降级：fallback 交接卡也落两行，状态可读', () async {
    StreamController<Uint8List>? chatStream;
    final api = apiFor(FakeHttpAdapter((options) {
      if (options.path.endsWith('/chat')) {
        chatStream = StreamController<Uint8List>();
        return ResponseBody(
          chatStream!.stream,
          200,
          headers: {
            Headers.contentTypeHeader: ['text/event-stream'],
          },
        );
      }
      if (options.path.endsWith('/running')) {
        return jsonBody({'running': false, 'partial': false});
      }
      return jsonBody({
        'id': 's1',
        'provider': 'claude',
        'messages': {
          'items': [_user('u1', '换回去', '2026-12-05T10:00:00Z')],
          'total': 1,
        },
      });
    }));
    final chat = ChatController(
      api: api,
      workspaceId: null,
      sessionId: 's1',
      agent: true,
      idleEvery: const Duration(minutes: 5),
    );
    addTearDown(() {
      chat.dispose();
      api.close();
    });
    await chat.load();

    final sending = chat.send(
      '换回去',
      options: const ChatSendOptions(provider: 'claude'),
    );
    await _waitFor(() => chatStream != null);
    _feed(
      chatStream!,
      'event: handoff_done\ndata: '
      '{"from":"pi","to":"claude","fallback":true,'
      '"summary":"已按确定性抽取整理最近 8 条对话","tokens":null,'
      '"durationMs":0,"messageCount":8}\n\n',
    );
    await _waitFor(() => chat.session!.messages.any((m) => m.isHandoff));
    final handoff = chat.session!.messages.firstWhere((m) => m.isHandoff);
    expect(handoff.handoffMeta!.fallback, isTrue);
    expect(handoff.handoffMeta!.totalTokens, 0);
    expect(chat.session!.provider, 'claude');

    _feed(chatStream!, 'event: done\ndata: {}\n\n');
    await chatStream!.close();
    await sending;
  });

  test('自动压缩点：随发送 body 带上 autoCompact / autoCompactPercent', () async {
    final bodies = <Map<String, dynamic>>[];
    StreamController<Uint8List>? chatStream;
    final api = apiFor(FakeHttpAdapter((options) {
      if (options.path.endsWith('/chat')) {
        bodies.add(Map<String, dynamic>.from(options.data as Map));
        chatStream = StreamController<Uint8List>();
        return ResponseBody(
          chatStream!.stream,
          200,
          headers: {
            Headers.contentTypeHeader: ['text/event-stream'],
          },
        );
      }
      if (options.path.endsWith('/running')) {
        return jsonBody({'running': false, 'partial': false});
      }
      return jsonBody(_snapshot(items: [_user('u1', '问', '2026-12-01T10:00:00Z')]));
    }));
    final chat = ChatController(
      api: api,
      workspaceId: null,
      sessionId: 's1',
      agent: true,
      idleEvery: const Duration(minutes: 5),
    );
    addTearDown(() {
      chat.dispose();
      api.close();
    });
    await chat.load();

    final sending = chat.send(
      'claude 1m',
      options: const ChatSendOptions(
        provider: 'claude',
        maxContext: '1m',
        autoCompact: 400000,
      ),
    );
    await _waitFor(() => chatStream != null);
    _feed(chatStream!, 'event: done\ndata: {}\n\n');
    await chatStream!.close();
    await sending;
    expect(bodies.single['autoCompact'], 400000);
    expect(bodies.single.containsKey('autoCompactPercent'), isFalse);

    final second = chat.send(
      'pi 40%',
      options: const ChatSendOptions(
        provider: 'pi',
        autoCompactPercent: 40,
      ),
    );
    await _waitFor(() => chatStream != null && bodies.length == 2);
    // claude 字段仍在（null = 清掉服务端记忆的本轮选择），与桌面同口径。
    expect(bodies.last.containsKey('autoCompact'), isTrue);
    expect(bodies.last['autoCompact'], isNull);
    expect(bodies.last['autoCompactPercent'], 40);
    _feed(chatStream!, 'event: done\ndata: {}\n\n');
    await chatStream!.close();
    await second;
  });

  test('锚点窗口：loadAtAnchor 取旧轮前后一段 + 回最新换回首屏 5 条', () async {
    final queries = <Map<String, String>>[];
    final api = apiFor(FakeHttpAdapter((options) {
      if (options.path.endsWith('/running')) {
        return jsonBody({'running': false, 'partial': false});
      }
      final q = options.queryParameters.map((k, v) => MapEntry(k, '$v'));
      queries.add(q);
      if (q['anchor'] == 'u_old') {
        return jsonBody({
          'id': 's1',
          'turn_count': 42,
          'last_message_at': '2026-12-01T10:00:10Z',
          'messages': {
            'items': [
              _user('u_prev', '上一轮', '2026-12-01T09:00:00Z'),
              _user('u_old', '很早那一轮', '2026-12-01T09:01:00Z'),
              _user('u_next', '下一轮', '2026-12-01T09:02:00Z'),
            ],
            'total': 3,
            'has_more': true,
            'has_newer': true,
          },
        });
      }
      return jsonBody({
        'id': 's1',
        'turn_count': 42,
        'last_message_at': '2026-12-01T10:00:10Z',
        'messages': {
          'items': [_user('u_latest', '最新一问', '2026-12-01T10:00:09Z')],
          'total': 1,
          'has_more': true,
        },
      });
    }));
    final chat = ChatController(
      api: api,
      workspaceId: null,
      sessionId: 's1',
      agent: true,
      idleEvery: const Duration(minutes: 5),
    );
    addTearDown(() {
      chat.dispose();
      api.close();
    });
    await chat.load();
    expect(chat.session!.turnCount, 42);
    expect(queries.first['limit'], '5');

    final ok = await chat.loadAtAnchor('u_old');
    expect(ok, isTrue);
    expect(queries.last['anchor'], 'u_old');
    expect(queries.last['before'], '20');
    expect(queries.last['after'], '20');
    expect(chat.anchored, isTrue);
    expect(chat.session!.hasNewer, isTrue);
    expect(chat.session!.messages.map((m) => m.id), ['u_prev', 'u_old', 'u_next']);
    expect(chat.session!.turnCount, 42);

    await chat.backToLatest();
    expect(chat.anchored, isFalse);
    expect(chat.session!.hasNewer, isFalse);
    expect(queries.last.containsKey('anchor'), isFalse);
    expect(queries.last['limit'], '5');
    expect(chat.session!.messages.map((m) => m.id), ['u_latest']);
  });
}

void _feed(StreamController<Uint8List> stream, String frame) =>
    stream.add(Uint8List.fromList(utf8.encode(frame)));

Future<void> _waitFor(bool Function() condition) async {
  final deadline = DateTime.now().add(const Duration(seconds: 2));
  while (!condition() && DateTime.now().isBefore(deadline)) {
    await Future<void>.delayed(const Duration(milliseconds: 10));
  }
  expect(condition(), isTrue);
}
