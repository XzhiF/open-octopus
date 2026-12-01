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
}
