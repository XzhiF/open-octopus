import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:octopus_mobile/core/composer_settings.dart';
import 'package:octopus_mobile/core/model_catalog.dart';
import 'package:octopus_mobile/features/chat/sheets/model_sheet.dart';

const _catalog = ModelCatalog(
  available: {
    'claude': [
      AvailableModel(id: 'sonnet', label: 'Sonnet', provider: 'claude'),
    ],
    'pi': [
      AvailableModel(
        id: 'gzmiyuan/deepseek-v4-flash',
        label: 'DeepSeek V4 Flash',
        provider: 'gzmiyuan',
        reasoning: true,
        efforts: ['low', 'high', 'max'],
        contextWindow: 1048576,
      ),
      AvailableModel(
        id: 'gzmiyuan/qwen3-coder',
        label: 'Qwen3 Coder',
        provider: 'gzmiyuan',
        reasoning: false,
        contextWindow: 65536,
      ),
    ],
  },
  resolved: {
    'pi': {'pro': 'deepseek-v4-flash'},
  },
);

class _Picked {
  String? provider;
  String? model;
  ComposerEffort? effort;
  ComposerContext? context;
}

Future<_Picked> _open(
  WidgetTester tester, {
  ComposerSettings settings = const ComposerSettings(),
  String sessionProvider = 'claude',
}) async {
  final picked = _Picked();
  await tester.pumpWidget(MaterialApp(
    home: Scaffold(
      body: Builder(
        builder: (ctx) => TextButton(
          onPressed: () => showModelSheet(
            ctx,
            settings: settings,
            catalog: _catalog,
            sessionProvider: sessionProvider,
            onProviderChanged: (p) => picked.provider = p,
            onModelChanged: (m) => picked.model = m,
            onEffortChanged: (e) => picked.effort = e,
            onContextChanged: (c) => picked.context = c,
          ),
          child: const Text('open'),
        ),
      ),
    ),
  ));
  await tester.tap(find.text('open'));
  await tester.pumpAndSettle();
  return picked;
}

void main() {
  testWidgets('抽屉：引擎置顶，点 Pi 立即换真实模型列表并按能力出档', (tester) async {
    final picked = await _open(tester);

    // 默认 Claude：真实模型行 + 200K/1M 窗口。
    expect(find.text('Claude SDK'), findsOneWidget);
    expect(find.text('Pi SDK'), findsOneWidget);
    expect(find.text('Sonnet'), findsOneWidget);
    expect(find.text('1M · 长上下文'), findsOneWidget);

    await tester.tap(find.text('Pi SDK'));
    await tester.pumpAndSettle();

    expect(picked.provider, 'pi');
    // 目录里没有 pi 的选择 → 落到 resolved 的 pro 档。
    expect(picked.model, 'gzmiyuan/deepseek-v4-flash');
    expect(find.text('DeepSeek V4 Flash'), findsOneWidget);
    expect(find.text('Qwen3 Coder'), findsOneWidget);
    // DeepSeek 只支持 low/high/max：没有「标准」档。
    expect(find.text('低'), findsWidgets);
    expect(find.text('高'), findsOneWidget);
    expect(find.text('极深'), findsOneWidget);
    expect(find.text('标准'), findsNothing);
    // pi 的上下文窗口只读。
    expect(find.text('1M'), findsOneWidget);
    expect(find.text('模型配置 · 不可改'), findsOneWidget);

    // 换到无思考能力的模型：强度栏换成说明，不给按钮。
    await tester.tap(find.text('Qwen3 Coder'));
    await tester.pumpAndSettle();
    expect(picked.model, 'gzmiyuan/qwen3-coder');
    expect(find.text('这个模型不接受思考强度 —— 发送时不带 effort。'), findsOneWidget);
    expect(find.text('极深'), findsNothing);

    await tester.tap(find.text('DeepSeek V4 Flash'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('低'));
    await tester.pumpAndSettle();
    expect(picked.effort, ComposerEffort.low);

    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('与会话引擎不同时提示下一条先压交接摘要', (tester) async {
    await _open(
      tester,
      settings: const ComposerSettings(provider: 'pi'),
      sessionProvider: 'claude',
    );
    expect(
      find.textContaining('与会话当前引擎不同'),
      findsOneWidget,
    );
    await tester.pumpWidget(const SizedBox.shrink());
  });
}
