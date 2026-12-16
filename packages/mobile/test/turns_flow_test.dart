import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:octopus_mobile/app/theme.dart';
import 'package:octopus_mobile/core/api.dart';
import 'package:octopus_mobile/core/providers.dart';
import 'package:octopus_mobile/core/storage.dart';
import 'package:octopus_mobile/features/chat/session_screen.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'support/fake_api.dart';

Map<String, dynamic> _user(String id, String text, String at) => {
  'id': id,
  'role': 'user',
  'content': text,
  'created_at': at,
  'metadata': '{"displayType":"user"}',
};

Map<String, dynamic> _assistant(String id, String text, String at) => {
  'id': id,
  'role': 'assistant',
  'content': text,
  'created_at': at,
  'metadata': '{"timeline":[{"kind":"text","text":"$text"}]}',
};

/// 会话页有 3s 空闲看门狗定时器：pumpAndSettle 会一直等不完，改用固定时长泵帧。
Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 30; i++) {
    await tester.pump(const Duration(milliseconds: 20));
  }
}

void main() {
  testWidgets(
      '≡ N轮 用服务端 turn_count；轮次抽屉点旧轮 → 锚点窗口 + 回最新',
      (tester) async {
    final queries = <Map<String, String>>[];
    final api = apiFor(FakeHttpAdapter((options) {
      final path = options.path;
      if (path.endsWith('/running')) {
        return jsonBody({
          'running': false,
          'partial': false,
          'last_message_at': '2026-12-16T06:00:10Z',
        });
      }
      if (path.endsWith('/turns')) {
        return jsonBody({
          'total': 42,
          'has_more': true,
          'items': [
            {
              'id': 'u_latest',
              'no': 42,
              'text': '最新一问',
              'created_at': '2026-12-16T06:00:09Z',
            },
            {
              'id': 'u_old',
              'no': 1,
              'text': '很早那一轮',
              'created_at': '2026-12-15T06:00:00Z',
            },
          ],
        });
      }
      if (path.endsWith('/role')) return jsonBody({'error': 'no'}, status: 404);
      if (path.contains('llm-calls')) return jsonBody({});
      if (path.endsWith('/slash-commands')) return jsonBody({'commands': []});
      if (path.contains('/models')) return jsonBody({});
      // 会话快照：anchor 窗口 / 正常窗口。
      final q = options.queryParameters.map((k, v) => MapEntry(k, '$v'));
      queries.add(q);
      if (q['anchor'] == 'u_old') {
        return jsonBody({
          'id': 's1',
          'workspace_id': 'ws1',
          'title': 't',
          'provider': 'claude',
          'turn_count': 42,
          'last_message_at': '2026-12-16T06:00:10Z',
          'messages': {
            'items': [
              _user('u_prev', '上一轮旧问', '2026-12-15T05:59:00Z'),
              _user('u_old', '很早那一轮', '2026-12-15T06:00:00Z'),
              _assistant('a_old', '很早那轮的回答', '2026-12-15T06:00:01Z'),
              _user('u_next', '下一轮', '2026-12-15T06:00:02Z'),
            ],
            'total': 4,
            'has_more': true,
            'has_newer': true,
          },
        });
      }
      return jsonBody({
        'id': 's1',
        'workspace_id': 'ws1',
        'title': 't',
        'provider': 'claude',
        'turn_count': 42,
        'last_message_at': '2026-12-16T06:00:10Z',
        'messages': {
          'items': [
            _user('u_latest', '最新一问', '2026-12-16T06:00:09Z'),
            _assistant('a_latest', '最新回答', '2026-12-16T06:00:10Z'),
          ],
          'total': 2,
          'has_more': true,
        },
      });
    }));

    tester.view.physicalSize = const Size(390, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    await tester.pumpWidget(ProviderScope(
      overrides: [
        storeProvider.overrideWithValue(Store(prefs)),
        apiProvider.overrideWithValue(api),
      ],
      child: MaterialApp(
        theme: buildOctoTheme(),
        home: const SessionScreen(
          workspaceId: 'ws1',
          sessionId: 's1',
          agent: true,
        ),
      ),
    ));
    for (var i = 0; i < 10; i++) {
      await tester.pump(const Duration(milliseconds: 16));
    }

    // 首屏只加载 2 条消息，但芯片显示服务端权威总数 42（不带 +）。
    expect(find.text('≡ 42轮'), findsOneWidget);
    expect(find.text('≡ 2+轮'), findsNothing);

    // 打开轮次抽屉：来自 /turns 的服务端索引（含还没加载的旧轮）。
    await tester.tap(find.text('≡ 42轮'));
    await _settle(tester);
    expect(find.text('42 轮 · 新的在上'), findsOneWidget);
    expect(find.text('很早那一轮'), findsOneWidget);

    // 点旧轮：本地没加载 → 走 anchor 窗口换屏。
    await tester.tap(find.text('很早那一轮').last);
    await _settle(tester);
    expect(queries.any((q) => q['anchor'] == 'u_old'), isTrue);
    expect(find.text('↓ 正在看旧轮次 · 回最新'), findsOneWidget);
    expect(find.text('很早那轮的回答'), findsOneWidget);
    expect(find.text('最新回答'), findsNothing);

    // 回最新：重新按首屏 5 条拉最新窗口，横幅消失。
    await tester.tap(find.text('↓ 正在看旧轮次 · 回最新'));
    await _settle(tester);
    expect(find.text('↓ 正在看旧轮次 · 回最新'), findsNothing);
    expect(find.text('最新回答'), findsOneWidget);
    expect(find.text('很早那轮的回答'), findsNothing);
    final lastSessionQuery = queries.last;
    expect(lastSessionQuery.containsKey('anchor'), isFalse);
    expect(lastSessionQuery['limit'], '5');

    await tester.pumpWidget(const SizedBox.shrink());
    api.close();
  });
}
