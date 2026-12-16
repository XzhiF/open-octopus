import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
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

/// 运行态切换（本地流开始 / 结束）不能改变转录面板的树形 ——
/// 否则 SingleChildScrollView 被卸载重建，滚动位置归 0：
/// 用户流式中上滑（_follow=false）后回合结束会被弹回顶部，结果看不完整。
class _Harness {
  _Harness() {
    api = apiFor(FakeHttpAdapter((options) {
      final path = options.path;
      if (path.endsWith('/running')) {
        return jsonBody({
          'running': false,
          'partial': false,
          'last_message_at': lastAt,
        });
      }
      if (path.endsWith('/chat')) {
        stream = StreamController<Uint8List>();
        return ResponseBody(
          stream!.stream,
          200,
          headers: {
            Headers.contentTypeHeader: ['text/event-stream'],
          },
        );
      }
      if (path.endsWith('/role')) return jsonBody({'error': 'no'}, status: 404);
      if (path.contains('llm-calls')) return jsonBody({});
      if (path.endsWith('/slash-commands')) return jsonBody({'commands': []});
      if (path.contains('/models')) return jsonBody({});
      return jsonBody({
        'id': 's1',
        'workspace_id': 'ws1',
        'title': 't',
        'provider': 'claude',
        'last_message_at': lastAt,
        'messages': {'items': items, 'total': items.length, 'has_more': false},
      });
    }));
  }

  late final OctopusApi api;
  StreamController<Uint8List>? stream;
  String lastAt = '2026-12-16T06:00:01Z';

  static const longText = 'Line 1 of result\nLine 2 of result\n'
      'Line 3 of result\nLine 4 of result\nLine 5 of result\n'
      'Line 6 of result\nLine 7 of result\nLine 8 of result\n'
      'Line 9 of result\nLine 10 of result\nLine 11 of result\n'
      'Line 12 of result\nLine 13 of result\nLine 14 of result\n'
      'Line 15 of result\nLine 16 of result\nLine 17 of result\n'
      'Line 18 of result\nLine 19 of result\nLine 20 of result\n'
      'Line 21 of result\nLine 22 of result\nLine 23 of result\n'
      'Line 24 of result\nLine 25 of result\nLine 26 of result\n'
      'Line 27 of result\nLine 28 of result\nLine 29 of result\n'
      'Line 30 of result\nLine 31 of result\nLine 32 of result\n'
      'Line 33 of result\nLine 34 of result\nLine 35 of result\n'
      'Line 36 of result\nLine 37 of result\nLine 38 of result\n'
      'Line 39 of result\nLine 40 of result';

  List<Map<String, dynamic>> items = [
    {
      'id': 'u0',
      'role': 'user',
      'content': '旧问题',
      'created_at': '2026-12-16T06:00:00Z',
      'metadata': '{"displayType":"user"}',
    },
    {
      'id': 'a0',
      'role': 'assistant',
      'content': '旧回答',
      'created_at': '2026-12-16T06:00:01Z',
      'metadata': '{"timeline":[{"kind":"text","text":"旧回答"}]}',
    },
  ];

  Future<void> pump(WidgetTester tester) async {
    tester.view.physicalSize = const Size(390, 760);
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
  }

  /// 发一条消息并流式吐出 thinking + 40 行正文。
  Future<void> startTurn(WidgetTester tester) async {
    await tester.enterText(find.byType(TextField), 'go');
    await tester.pump();
    await tester.tap(find.byIcon(Icons.arrow_upward));
    await tester.pump();
    for (var i = 0; i < 5; i++) {
      await tester.pump(const Duration(milliseconds: 16));
    }
    stream!.add(Uint8List.fromList(
      utf8.encode('event: thinking\ndata: {"delta":"think"}\n\n'),
    ));
    await tester.pump(const Duration(milliseconds: 16));
    final lines = longText.split('\n');
    for (var i = 0; i < lines.length; i += 10) {
      final part = lines.sublist(i, i + 10).join('\n');
      stream!.add(Uint8List.fromList(
        utf8.encode(
          'event: text_delta\ndata: ${jsonEncode({'delta': part})}\n\n',
        ),
      ));
      await tester.pump(const Duration(milliseconds: 16));
    }
    await tester.pump(const Duration(milliseconds: 16));
  }

  /// 服务端落库终稿 + done + 关流（触发快照刷新与运行态收口）。
  Future<void> finishTurn(WidgetTester tester) async {
    items = [
      ...items,
      {
        'id': 'u1',
        'role': 'user',
        'content': 'go',
        'created_at': '2026-12-16T06:01:00Z',
        'metadata': '{"displayType":"user"}',
      },
      {
        'id': 'a1',
        'role': 'assistant',
        'content': longText,
        'created_at': '2026-12-16T06:01:01Z',
        'metadata': jsonEncode({
          'timeline': [
            {'kind': 'thinking', 'text': 'think'},
            {'kind': 'text', 'text': longText},
          ],
        }),
      },
    ];
    lastAt = '2026-12-16T06:01:02Z';
    stream!.add(Uint8List.fromList(utf8.encode('event: done\ndata: {}\n\n')));
    await stream!.close();
    for (var i = 0; i < 20; i++) {
      await tester.pump(const Duration(milliseconds: 16));
    }
  }

  ScrollPosition transcriptPosition(WidgetTester tester) {
    final view = tester.widget<SingleChildScrollView>(
      find.byType(SingleChildScrollView).last,
    );
    return view.controller!.position;
  }
}

void main() {
  testWidgets('流式中上滑后回合结束：不被弹回顶部，滚动位置保持', (tester) async {
    final h = _Harness();
    await h.pump(tester);
    await h.startTurn(tester);

    var pos = h.transcriptPosition(tester);
    expect(pos.pixels, closeTo(pos.maxScrollExtent, 1));

    // 用户往上滑一点（>80 阈值 → _follow=false，正在往回看）。
    await tester.drag(
      find.byType(SingleChildScrollView).last,
      const Offset(0, 120),
    );
    await tester.pump(const Duration(milliseconds: 16));
    pos = h.transcriptPosition(tester);
    final afterDrag = pos.pixels;
    expect(afterDrag, lessThan(pos.maxScrollExtent - 80));

    await h.finishTurn(tester);

    pos = h.transcriptPosition(tester);
    // 回合收口不能卸载重建转录面板：位置留在用户看的地方，不归 0。
    expect(pos.pixels, greaterThan(0));
    expect(pos.pixels, closeTo(afterDrag, 1));

    await tester.pumpWidget(const SizedBox.shrink());
    h.api.close();
  });

  testWidgets('流式中贴着底：回合结束继续贴底', (tester) async {
    final h = _Harness();
    await h.pump(tester);
    await h.startTurn(tester);

    await h.finishTurn(tester);

    final pos = h.transcriptPosition(tester);
    expect(pos.pixels, closeTo(pos.maxScrollExtent, 1));

    await tester.pumpWidget(const SizedBox.shrink());
    h.api.close();
  });
}
