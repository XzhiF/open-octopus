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
  bool autoCompactWindowSet = false;
  int? autoCompactWindow;
  bool autoCompactPercentSet = false;
  int? autoCompactPercent;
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
            onAutoCompactWindowChanged: (v) {
              picked.autoCompactWindowSet = true;
              picked.autoCompactWindow = v;
            },
            onAutoCompactPercentChanged: (v) {
              picked.autoCompactPercentSet = true;
              picked.autoCompactPercent = v;
            },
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

  testWidgets('自动压缩（Claude）：200K 档位禁用，切 1M 后可勾选、拖滑块、点数值手输',
      (tester) async {
    final picked = await _open(tester);

    // 默认 sonnet 预设是 200K → 没有可调空间，提示先切 1M。
    expect(find.text('自动压缩'), findsOneWidget);
    expect(find.text('先切到 1M'), findsOneWidget);
    await tester.tap(find.text('启用'));
    await tester.pumpAndSettle();
    expect(picked.autoCompactWindowSet, isFalse);

    // 切到 1M 后启用 → 默认 400K。
    await tester.tap(find.text('1M · 长上下文'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('启用'));
    await tester.pumpAndSettle();
    expect(picked.autoCompactWindow, 400000);
    expect(find.text('400K'), findsOneWidget);
    expect(find.textContaining('实际触发 ≈ 367K'), findsOneWidget);

    // 点数值 → 弹输入框，输 500（= 500K）。
    await tester.tap(find.text('400K'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), '500');
    await tester.tap(find.text('确定'));
    await tester.pumpAndSettle();
    expect(picked.autoCompactWindow, 500000);
    expect(find.text('500K'), findsOneWidget);

    // 再点一次「启用」取消勾选 → null（跟随默认）。
    await tester.tap(find.text('启用'));
    await tester.pumpAndSettle();
    expect(picked.autoCompactWindowSet, isTrue);
    expect(picked.autoCompactWindow, isNull);

    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('自动压缩（Pi）：按模型窗口换算百分比，可开关 + 手输', (tester) async {
    final picked = await _open(
      tester,
      settings: const ComposerSettings(provider: 'pi'),
    );
    await tester.tap(find.text('DeepSeek V4 Flash'));
    await tester.pumpAndSettle();

    // 未设置：说明默认余量。
    expect(find.textContaining('不设置：Pi 用默认余量'), findsOneWidget);
    await tester.tap(find.text('启用'));
    await tester.pumpAndSettle();
    expect(picked.autoCompactPercent, 40);
    // 1M 窗口的 40% = 419K。
    expect(find.text('40% · 419K'), findsOneWidget);

    await tester.tap(find.text('40% · 419K'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), '50');
    await tester.tap(find.text('确定'));
    await tester.pumpAndSettle();
    expect(picked.autoCompactPercent, 50);
    expect(find.text('50% · 524K'), findsOneWidget);

    // 取消勾选 → null。
    await tester.tap(find.text('启用'));
    await tester.pumpAndSettle();
    expect(picked.autoCompactPercentSet, isTrue);
    expect(picked.autoCompactPercent, isNull);

    await tester.pumpWidget(const SizedBox.shrink());
  });
}
