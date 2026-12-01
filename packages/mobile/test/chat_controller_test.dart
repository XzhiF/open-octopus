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
}
