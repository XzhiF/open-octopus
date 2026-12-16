import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:octopus_mobile/app/theme.dart';
import 'package:octopus_mobile/core/api.dart';
import 'package:octopus_mobile/core/models/chat.dart';
import 'package:octopus_mobile/core/models/telemetry.dart';
import 'package:octopus_mobile/core/ask_question.dart';
import 'package:octopus_mobile/core/work_phrases.dart';
import 'package:octopus_mobile/features/chat/ask_card.dart';
import 'package:octopus_mobile/features/chat/console_bar.dart';
import 'package:octopus_mobile/widgets/tui.dart';

ChatMessage _row({
  required String id,
  required String role,
  required String displayType,
  required String content,
  String? sourceId,
  Map<String, dynamic>? extra,
}) => ChatMessage(
  id: id,
  sessionId: 's1',
  role: role,
  type: 'text',
  content: content,
  createdAt: '2026-11-27T10:00:00Z',
  meta: {
    'displayType': displayType,
    if (sourceId != null) 'sourceId': sourceId,
    ...?extra,
  },
);

void main() {
  testWidgets('回合结束把 think / 工具收进行头；点行头按顺序摊开', (tester) async {
    const thinking =
        '第一行：先核对 manifest 里的引用\n'
        '第二行：再看验收清单\n'
        '第三行：最后跑一遍 rg';
    final messages = [
      _row(id: 'u1', role: 'user', displayType: 'user', content: '一起清掉'),
      _row(
        id: 'a1-think',
        role: 'assistant',
        displayType: 'thinking',
        content: thinking,
        sourceId: 'a1',
        extra: {'thinkingContent': thinking},
      ),
      _row(
        id: 'a1-tool',
        role: 'assistant',
        displayType: 'tool_call',
        content: '',
        sourceId: 'a1',
        extra: {
          'toolName': 'Edit',
          'toolInput': '{"file_path":"spec/phase-1.md"}',
          'toolResult': 'done',
          'toolStatus': 'done',
        },
      ),
      _row(
        id: 'a1',
        role: 'assistant',
        displayType: 'text',
        content: '清完了。',
        sourceId: 'a1',
      ),
    ];
    const stats = TurnStats(
      durationMs: 9000,
      calls: 2,
      usage: TokenUsage(
        inputTokens: 900,
        outputTokens: 300,
        cacheReadTokens: 0,
      ),
      costUsd: .008,
      costComplete: true,
      models: ['pro'],
    );

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SingleChildScrollView(
            child: TuiTranscript(
              messages: messages,
              turnStats: const {'a1': stats},
            ),
          ),
        ),
      ),
    );

    // 摘要头：时长 / 步数 / 工具 / tok / 费用都在一行里。
    expect(find.textContaining('汐音', findRichText: true), findsOneWidget);
    expect(find.textContaining('已完成', findRichText: true), findsOneWidget);
    expect(find.textContaining('9s', findRichText: true), findsOneWidget);
    expect(find.textContaining('3 步', findRichText: true), findsOneWidget);
    expect(find.textContaining('工具 1', findRichText: true), findsOneWidget);
    expect(find.textContaining('1.2K tok', findRichText: true), findsOneWidget);
    expect(find.textContaining('¥0.06', findRichText: true), findsOneWidget);

    // 正文直接露出；think / 工具一起收进行头，不铺在正文上面。
    expect(find.textContaining('清完了'), findsOneWidget);
    expect(find.textContaining('第一行：先核对'), findsNothing);
    expect(find.textContaining('最后跑一遍 rg'), findsNothing);
    expect(find.textContaining('Edit'), findsNothing);

    // 点行头展开 = 按落库顺序列出思考全文 + 工具行。
    await tester.tap(find.textContaining('汐音', findRichText: true));
    await tester.pump();

    expect(find.textContaining('第一行：先核对'), findsOneWidget);
    expect(find.textContaining('最后跑一遍 rg'), findsOneWidget);
    expect(find.textContaining('Edit'), findsOneWidget);
    expect(find.textContaining('✓ 完成'), findsOneWidget);

    // 单条工具再点开 = input / result 原文小票。
    expect(find.textContaining('▸ input'), findsNothing);
    await tester.tap(find.textContaining('Edit'));
    await tester.pump();
    expect(find.textContaining('▸ input'), findsOneWidget);
    expect(find.textContaining('spec/phase-1.md'), findsWidgets);
  });

  testWidgets('运行中：工作行转字 + 计时，思考露最新三行，工具逐条打勾', (tester) async {
    final live = LiveTurn()
      ..started = true
      ..startedAt = DateTime.now()
      ..thinking = '先看 manifest\n再核对引用\n最后跑测试\n准备收口'
      ..text = '正在改…';
    live.tools.add(
      LiveTool(
        id: 't1',
        name: 'Read',
        inputText: '{"file_path":"acceptance-plan-r2.json"}',
        status: 'done',
      ),
    );
    live.tools.add(
      LiveTool(
        id: 't2',
        name: 'Edit',
        inputText: '{"file_path":"phase-1-spec.md"}',
        status: 'running',
      ),
    );

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Column(
            children: [
              Expanded(
                child: SingleChildScrollView(
                  child: TuiTranscript(messages: const [], live: live),
                ),
              ),
              // 工作行钉在输入框上沿（不在消息流里）。
              WorkStatusLine(live: live),
            ],
          ),
        ),
      ),
    );
    await tester.pump(const Duration(milliseconds: 200));

    // 行头：进行中（不是「已完成」）。
    expect(find.textContaining('进行中', findRichText: true), findsOneWidget);
    // 工作行：盲文转字 + 计时（0:00）。
    expect(
      find.textContaining(RegExp('[${kWorkSpin.join()}]')),
      findsOneWidget,
    );
    expect(find.text('0:00'), findsOneWidget);
    // 思考只露最后三行（与桌面 LiveThinking 同款）。
    expect(find.textContaining('◌ thinking'), findsOneWidget);
    expect(find.textContaining('准备收口'), findsOneWidget);
    expect(find.textContaining('最后跑测试'), findsOneWidget);
    expect(find.textContaining('先看 manifest'), findsNothing);
    // 工具：完成的打勾，在跑的写「运行中…」。
    expect(find.textContaining('✓ 完成'), findsOneWidget);
    expect(find.textContaining('运行中…'), findsOneWidget);

    // 出结果的那一刻：think / 工具一起收进行头，不再铺在下面。
    live.done = true;
    await tester.pump(const Duration(milliseconds: 200));
    expect(find.textContaining('已完成', findRichText: true), findsOneWidget);
    expect(find.textContaining('最后跑测试'), findsNothing);
    expect(find.textContaining('✓ 完成'), findsNothing);
    expect(find.textContaining('运行中…'), findsNothing);

    // 手动收掉，免得 ticker / timer 留在测试里。
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('直播按到达顺序铺开：thinking → 正文 → 工具 → 正文，正文不落到最下面', (tester) async {
    final live = LiveTurn()
      ..started = true
      ..startedAt = DateTime.now()
      ..appendThinking('先想一下')
      ..appendText('先说一句')
      ..markTool('t1')
      ..appendText('工具之后再说一句');
    live.tools.add(LiveTool(id: 't1', name: 'Read', status: 'running'));

    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: SingleChildScrollView(
          child: TuiTranscript(messages: const [], live: live),
        ),
      ),
    ));
    await tester.pump(const Duration(milliseconds: 200));

    double top(Finder finder) => tester.getTopLeft(finder.first).dy;
    final thinkY = top(find.textContaining('先想一下', findRichText: true));
    final firstTextY = top(find.textContaining('先说一句', findRichText: true));
    final toolY = top(find.textContaining('Read', findRichText: true));
    final secondTextY =
        top(find.textContaining('工具之后再说一句', findRichText: true));

    expect(thinkY, lessThan(firstTextY));
    expect(firstTextY, lessThan(toolY));
    expect(toolY, lessThan(secondTextY));

    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('远端尾随：过程按时间线铺开且只有一个活光标；收口后收进行头', (tester) async {
    Map<String, dynamic> live(Map<String, dynamic> extra) => {
      'streaming': true,
      ...extra,
    };
    Widget host(List<ChatMessage> messages) => MaterialApp(
      home: Scaffold(
        body: SingleChildScrollView(
          padding: const EdgeInsets.all(12),
          child: TuiTranscript(messages: messages),
        ),
      ),
    );

    final streamingRows = [
      _row(
        id: 'a1-th-0',
        role: 'assistant',
        displayType: 'thinking',
        content: '',
        sourceId: 'a1',
        extra: live({'thinkingContent': '第一段：先核对 manifest'}),
      ),
      _row(
        id: 't1',
        role: 'assistant',
        displayType: 'tool_call',
        content: '',
        sourceId: 'a1',
        extra: live({
          'toolName': 'Bash',
          'toolInput': '{"command":"rg todo"}',
          'toolStatus': 'done',
        }),
      ),
      _row(
        id: 'a1-tx-0',
        role: 'assistant',
        displayType: 'text',
        content: '先说明一下现状。',
        sourceId: 'a1',
        extra: live({'textFragment': true}),
      ),
      _row(
        id: 'a1-th-1',
        role: 'assistant',
        displayType: 'thinking',
        content: '',
        sourceId: 'a1',
        extra: live({'thinkingContent': '第二段：再核对引用'}),
      ),
      _row(
        id: 'a1',
        role: 'assistant',
        displayType: 'text',
        content: '',
        sourceId: 'a1',
        extra: live({}),
      ),
    ];

    await tester.pumpWidget(host(streamingRows));
    await tester.pump(const Duration(milliseconds: 100));

    // 尾随中：行头写「进行中」，thinking / 工具 / 正文按到达顺序直接铺开。
    expect(find.textContaining('进行中', findRichText: true), findsOneWidget);
    expect(find.textContaining('第一段'), findsOneWidget);
    expect(find.textContaining('第二段'), findsOneWidget);
    expect(find.textContaining('先说明一下现状'), findsOneWidget);
    expect(find.textContaining('Bash'), findsOneWidget);
    // 只有「正在长的最后一段」带活光标；前面完成的思考 / 正文不闪。
    expect(find.text('▊'), findsOneWidget);
    expect(
      tester.getTopLeft(find.textContaining('第一段')).dy,
      lessThan(tester.getTopLeft(find.textContaining('Bash')).dy),
    );
    expect(
      tester.getTopLeft(find.textContaining('Bash')).dy,
      lessThan(tester.getTopLeft(find.textContaining('先说明一下现状')).dy),
    );
    expect(
      tester.getTopLeft(find.textContaining('先说明一下现状')).dy,
      lessThan(tester.getTopLeft(find.textContaining('第二段')).dy),
    );

    // 收口：think / 工具收进行头，正文直露；点行头才摊开过程。
    final settled = [
      _row(
        id: 'a1-th-0',
        role: 'assistant',
        displayType: 'thinking',
        content: '',
        sourceId: 'a1',
        extra: {'thinkingContent': '第一段：先核对 manifest'},
      ),
      _row(
        id: 't1',
        role: 'assistant',
        displayType: 'tool_call',
        content: '',
        sourceId: 'a1',
        extra: {
          'toolName': 'Bash',
          'toolInput': '{"command":"rg todo"}',
          'toolStatus': 'done',
        },
      ),
      _row(
        id: 'a1',
        role: 'assistant',
        displayType: 'text',
        content: '先说明一下现状。',
        sourceId: 'a1',
      ),
    ];
    await tester.pumpWidget(host(settled));
    await tester.pump();

    expect(find.textContaining('已完成', findRichText: true), findsOneWidget);
    expect(find.textContaining('先说明一下现状'), findsOneWidget);
    expect(find.textContaining('第一段'), findsNothing);
    expect(find.textContaining('Bash'), findsNothing);
    expect(find.text('▊'), findsNothing);

    await tester.tap(find.textContaining('汐音', findRichText: true));
    await tester.pump();
    expect(find.textContaining('第一段'), findsOneWidget);
    expect(find.textContaining('Bash'), findsOneWidget);
  });

  testWidgets('AskUserQuestion 直接长成提问卡；答过之后收成一行', (tester) async {
    final ask = _row(
      id: 'a1-ask',
      role: 'assistant',
      displayType: 'ask_user_question',
      content: '动手前先定一件事：',
      sourceId: 'a1',
      extra: {
        'questions': [
          {
            'header': '删除范围',
            'question': 'phase 2 删掉后，引用怎么处理？',
            'multiSelect': false,
            'options': [
              {'label': '一起清掉', 'description': '全删'},
              {'label': '先别动', 'description': '等决定'},
            ],
          },
        ],
      },
    );
    final answer = _row(
      id: 'u2',
      role: 'user',
      displayType: 'user',
      content: '用户回答了以下问题：\n\n1. [删除范围] …\n   → 一起清掉',
    );

    Widget host(List<ChatMessage> messages) => MaterialApp(
      home: Scaffold(
        body: SingleChildScrollView(
          padding: const EdgeInsets.all(12),
          child: TuiTranscript(messages: messages),
        ),
      ),
    );

    expect(parseAskQuestions(ask.questions), hasLength(1));
    await tester.pumpWidget(host([ask]));
    expect(find.byType(AskQuestionCard), findsOneWidget);
    expect(find.textContaining('动手前先定一件事'), findsOneWidget);
    expect(find.text('phase 2 删掉后，引用怎么处理？'), findsOneWidget);
    expect(find.text('一起清掉'), findsOneWidget);
    expect(find.text('提交回答'), findsOneWidget);

    await tester.pumpWidget(host([ask, answer]));
    await tester.pump();
    expect(find.text('已回答'), findsOneWidget);
    expect(find.text('提交回答'), findsNothing);
    // 回答正文压成一行，不铺结构化块。
    expect(find.textContaining('已回答 · 一起清掉'), findsOneWidget);
  });

  testWidgets('通讯台头显示 model / ctx / tok / 轮次，芯片可点', (tester) async {
    var ctxTap = 0;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: ConsoleBar(
            model: 'pro',
            contextUsage: const ContextUsage(
              totalTokens: 6200,
              maxTokens: 100000,
              rawMaxTokens: 100000,
              percentage: 6.2,
            ),
            usage: const SessionUsage(
              totalCalls: 3,
              usage: TokenUsage(inputTokens: 900, outputTokens: 300),
            ),
            turns: 12,
            onCtxTap: () => ctxTap++,
          ),
        ),
      ),
    );

    expect(find.text('pro'), findsOneWidget);
    expect(find.text('6.2%'), findsOneWidget);
    expect(find.text('1.2K'), findsOneWidget);
    expect(find.text('≡ 12轮'), findsOneWidget);

    await tester.tap(find.text('6.2%'));
    expect(ctxTap, 1);
  });

  testWidgets('通讯台引擎签：PI 常驻，待切琥珀 ⇄ →PI', (tester) async {
    Widget bar({required String engine, required bool pending}) => MaterialApp(
      home: Scaffold(
        body: ConsoleBar(
          engine: engine,
          engineTone: pending ? Octo.amber : Octo.teal,
          model: 'deepseek-v4-flash',
          contextUsage: null,
          usage: const SessionUsage(),
          turns: 3,
        ),
      ),
    );

    await tester.pumpWidget(bar(engine: 'PI', pending: false));
    expect(find.text('PI'), findsOneWidget);
    expect(find.text('deepseek-v4-flash'), findsOneWidget);

    await tester.pumpWidget(bar(engine: '⇄ →CLAUDE', pending: true));
    expect(find.text('⇄ →CLAUDE'), findsOneWidget);
  });

  testWidgets('远端尾随：正文里的图片路径立刻出缩略图，不等收口', (tester) async {
    final api = OctopusApi('http://127.0.0.1:1');
    final streamingRows = [
      _row(
        id: 'a1-tx-0',
        role: 'assistant',
        displayType: 'text',
        content: '结果见图 /tmp/shot.png',
        sourceId: 'a1',
        extra: {'streaming': true, 'textFragment': true},
      ),
      _row(
        id: 'a1',
        role: 'assistant',
        displayType: 'text',
        content: '',
        sourceId: 'a1',
        extra: {'streaming': true},
      ),
    ];
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: SingleChildScrollView(
          padding: const EdgeInsets.all(12),
          child: TuiTranscript(
            messages: streamingRows,
            api: api,
            sessionId: 's1',
          ),
        ),
      ),
    ));
    await tester.pump(const Duration(milliseconds: 100));

    expect(find.textContaining('进行中', findRichText: true), findsOneWidget);
    expect(find.textContaining('结果见图'), findsOneWidget);
    expect(find.text('放大'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });
}
