import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:octopus_mobile/core/models/chat.dart';
import 'package:octopus_mobile/widgets/tui.dart';

ChatMessage _msg({
  required String role,
  required String content,
  Map<String, dynamic>? meta,
}) =>
    ChatMessage(
      id: 'm1',
      sessionId: 's1',
      role: role,
      type: 'text',
      content: content,
      createdAt: '2026-11-27T10:00:00Z',
      meta: meta,
    );

void main() {
  testWidgets('系统行不挂汐音头：单独一条暗行', (tester) async {
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: TuiTranscript(messages: [
          _msg(role: 'system', content: '「测试舱」已就绪', meta: const {'displayType': 'system'}),
        ]),
      ),
    ));

    expect(find.textContaining('已就绪'), findsOneWidget);
    expect(find.textContaining('汐音'), findsNothing);
  });

  testWidgets('assistant 正文仍然挂汐音头', (tester) async {
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: TuiTranscript(messages: [
          _msg(role: 'assistant', content: '好', meta: const {'displayType': 'text'}),
        ]),
      ),
    ));

    expect(find.textContaining('汐音', findRichText: true), findsOneWidget);
    expect(find.textContaining('好', findRichText: true), findsWidgets);
  });

  testWidgets('后台等待工作行：琥珀「后台运行中：命令」+ ▣ N，整行可点', (tester) async {
    var tapped = 0;
    final live = LiveTurn()
      ..started = true
      ..startedAt = DateTime.now().subtract(const Duration(seconds: 12));
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: WorkStatusLine(
          live: live,
          canSpeak: true,
          backgroundTasks: const [
            BackgroundTaskInfo(
              id: 'bg-1',
              description: 'npm run dev',
              taskType: 'bash',
            ),
          ],
          onActivityTap: () => tapped++,
        ),
      ),
    ));

    expect(find.textContaining('后台运行中：npm run dev'), findsOneWidget);
    expect(find.textContaining('可直接说'), findsOneWidget);
    expect(find.textContaining('▣ 1'), findsOneWidget);

    await tester.tap(find.textContaining('后台运行中：npm run dev'));
    expect(tapped, 1);

    // 收掉周期计时器（120ms tick），免得测试结束时报 pending timer。
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('交接卡：单行统计，点开看摘要；降级转金色', (tester) async {
    Map<String, dynamic> handoff({required bool fallback}) => {
      'from': 'claude',
      'to': 'pi',
      'fallback': fallback,
      'summary': '目标：把 M2 结算对账收口',
      'model': fallback ? null : 'sonnet',
      'tokens': {
        'inputTokens': 1000,
        'outputTokens': 200,
        'cacheReadTokens': 0,
        'cacheCreationTokens': 0,
      },
      'costUsd': fallback ? null : 0.001,
      'durationMs': 2100,
      'messageCount': 6,
    };

    ChatMessage card({required bool fallback}) => ChatMessage(
      id: 'h1',
      sessionId: 's1',
      role: 'system',
      type: 'text',
      content: '目标：把 M2 结算对账收口',
      createdAt: '2026-12-05T10:00:00Z',
      meta: {'displayType': 'handoff', 'handoff': handoff(fallback: fallback)},
    );

    final parsed = HandoffMeta.fromJson(handoff(fallback: false));
    expect(parsed.totalTokens, 1200);

    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: SingleChildScrollView(
          child: TuiTranscript(messages: [card(fallback: false)]),
        ),
      ),
    ));

    expect(find.textContaining('上下文交接', findRichText: true), findsOneWidget);
    expect(find.textContaining('Claude SDK → Pi SDK', findRichText: true), findsOneWidget);
    expect(find.textContaining('已完成', findRichText: true), findsOneWidget);
    expect(find.textContaining('2.1s', findRichText: true), findsOneWidget);
    expect(find.textContaining('1.2K tok', findRichText: true), findsOneWidget);
    // 摘要默认收着。
    expect(find.textContaining('把 M2 结算对账收口'), findsNothing);

    await tester.tap(find.textContaining('上下文交接', findRichText: true));
    await tester.pump();
    expect(find.textContaining('把 M2 结算对账收口'), findsOneWidget);

    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: SingleChildScrollView(
          child: TuiTranscript(messages: [card(fallback: true)]),
        ),
      ),
    ));
    expect(find.textContaining('旧引擎不可用', findRichText: true), findsOneWidget);
  });

  testWidgets('切引擎分隔线单独成行', (tester) async {
    final line = ChatMessage(
      id: 'sw1',
      sessionId: 's1',
      role: 'system',
      type: 'text',
      content: '—— 引擎已切至 Pi SDK ——',
      createdAt: '2026-12-05T10:00:00Z',
      meta: const {'displayType': 'engine_switch', 'from': 'claude', 'to': 'pi'},
    );
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: SingleChildScrollView(child: TuiTranscript(messages: [line])),
      ),
    ));
    expect(find.text('—— 引擎已切至 Pi SDK ——'), findsOneWidget);
    expect(find.textContaining('汐音', findRichText: true), findsNothing);
  });

  testWidgets('交接进行中：运行行 + 摘要随流（不画汐音行头 / 工作行）', (tester) async {
    final live = HandoffLive(
      from: 'claude',
      to: 'pi',
      text: '目标：把 M2 结算对账收口\n已定：3 处口径已统一',
    );
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: SingleChildScrollView(
          child: TuiTranscript(messages: const [], handoffLive: live),
        ),
      ),
    ));
    await tester.pump(const Duration(milliseconds: 250));

    expect(find.textContaining('整理上下文中', findRichText: true), findsOneWidget);
    expect(find.textContaining('Claude SDK → Pi SDK', findRichText: true), findsOneWidget);
    expect(find.textContaining('已定：3 处口径已统一'), findsOneWidget);
    // 交接期不冒充「汐音进行中」。
    expect(find.textContaining('汐音', findRichText: true), findsNothing);

    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('自动压缩回执：单行 meta 卡，点开看压缩点 / 用量 / 费用', (tester) async {
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: TuiTranscript(messages: [
          ChatMessage(
            id: 'ac1',
            sessionId: 's1',
            role: 'system',
            type: 'text',
            content: '',
            createdAt: '2026-12-11T10:00:00Z',
            meta: const {
              'displayType': 'auto_compact',
              'autoCompact': {
                'provider': 'claude',
                'before': 120000,
                'after': 30000,
                'durationMs': 2300,
                'model': 'anthropic/haiku-4-5',
                'usage': {'inputTokens': 115000, 'outputTokens': 2500},
                'costUsd': 0.02,
                'point': 400000,
                'mode': 'native',
              },
            },
          ),
        ]),
      ),
    ));

    expect(find.textContaining('自动压缩', findRichText: true), findsOneWidget);
    expect(find.textContaining('Claude SDK', findRichText: true), findsOneWidget);
    expect(find.textContaining('120K → 30K', findRichText: true), findsOneWidget);
    expect(find.textContaining('¥0.14', findRichText: true), findsOneWidget);
    expect(find.textContaining('实际压缩点', findRichText: true), findsNothing);

    await tester.tap(find.textContaining('自动压缩', findRichText: true));
    await tester.pump();
    expect(
      find.textContaining('实际压缩点 367K（滑块 400K）', findRichText: true),
      findsOneWidget,
    );
    expect(find.textContaining('按 haiku-4-5 价表'), findsOneWidget);
    expect(find.textContaining('不是你的 /compact'), findsOneWidget);

    await tester.pumpWidget(const SizedBox.shrink());
  });
}
