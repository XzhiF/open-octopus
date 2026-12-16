import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:octopus_mobile/core/composer_settings.dart';
import 'package:octopus_mobile/core/model_catalog.dart';
import 'package:octopus_mobile/core/providers.dart';
import 'package:octopus_mobile/core/storage.dart';
import 'package:shared_preferences/shared_preferences.dart';

Future<ProviderContainer> _container(Map<String, Object> prefs) async {
  SharedPreferences.setMockInitialValues(prefs);
  final store = Store(await SharedPreferences.getInstance());
  final container = ProviderContainer(
    overrides: [storeProvider.overrideWithValue(store)],
  );
  addTearDown(container.dispose);
  return container;
}

const _flash = AvailableModel(
  id: 'gzmiyuan/deepseek-v4-flash',
  label: 'DeepSeek V4 Flash',
  provider: 'gzmiyuan',
  reasoning: true,
  efforts: ['low', 'high', 'max'],
  contextWindow: 1048576,
);

const _qwen = AvailableModel(
  id: 'gzmiyuan/qwen3-coder',
  label: 'Qwen3 Coder',
  provider: 'gzmiyuan',
  reasoning: false,
  contextWindow: 65536,
);

const _catalog = ModelCatalog(
  available: {
    'claude': [
      AvailableModel(id: 'sonnet', label: 'Sonnet', provider: 'claude'),
    ],
    'pi': [_flash, _qwen],
  },
  resolved: {
    'pi': {'pro': 'deepseek-v4-flash'},
    'claude': {'pro': 'sonnet'},
  },
);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('v1 迁移：档位别名 → claude 真实模型，预设跟着走', () async {
    final container = await _container({
      'octopus.composer.v1': jsonEncode({
        'model': 'pro-max',
        'presets': {
          'pro-max': {'effort': 'max', 'context': '1m'},
        },
      }),
    });
    final settings = container.read(composerSettingsProvider);
    expect(settings.provider, 'claude');
    expect(settings.model, 'opus');
    expect(settings.current.effort, ComposerEffort.max);
    expect(settings.current.context, ComposerContext.k1m);
    expect(settings.presets.containsKey('opus'), isTrue);
  });

  test('每个引擎各记一个模型；切回 claude 还是原来那个', () async {
    final container = await _container({});
    final notifier = container.read(composerSettingsProvider.notifier);

    await notifier.selectProvider('pi');
    await notifier.selectModel(_flash.id);
    expect(container.read(composerSettingsProvider).model, _flash.id);

    await notifier.selectModel(_qwen.id);
    await notifier.selectProvider('claude');
    expect(container.read(composerSettingsProvider).model, 'sonnet');

    await notifier.selectProvider('pi');
    expect(container.read(composerSettingsProvider).model, _qwen.id);
  });

  test('ensureValid：下架模型换成 resolved.pro，强度收拢到 efforts', () async {
    final container = await _container({
      'octopus.composer.v1': jsonEncode({
        'provider': 'pi',
        'models': {'claude': 'sonnet', 'pi': 'gzmiyuan/gone'},
        'presets': {
          'gzmiyuan/deepseek-v4-flash': {'effort': 'medium', 'context': '200k'},
        },
      }),
    });

    await container.read(composerSettingsProvider.notifier).ensureValid(_catalog);
    final settings = container.read(composerSettingsProvider);
    expect(settings.model, _flash.id);
    // medium 不在 low/high/max 里 → 收到 high。
    expect(settings.current.effort, ComposerEffort.high);
  });

  test('ensureValid：无目录 / 已合法时不改', () async {
    final container = await _container({});
    final before = container.read(composerSettingsProvider);
    await container
        .read(composerSettingsProvider.notifier)
        .ensureValid(const ModelCatalog());
    expect(container.read(composerSettingsProvider), same(before));

    await container.read(composerSettingsProvider.notifier).ensureValid(_catalog);
    expect(container.read(composerSettingsProvider).model, 'sonnet');
  });

  test('clampEffort：支持的保留，不支持的落到 high / 第一档', () {
    expect(
      clampEffort(ComposerEffort.medium, ['low', 'high', 'max']),
      ComposerEffort.high,
    );
    expect(clampEffort(ComposerEffort.low, ['low', 'high']), ComposerEffort.low);
    expect(clampEffort(ComposerEffort.max, null), ComposerEffort.max);
    expect(clampEffort(ComposerEffort.max, const []), ComposerEffort.max);
    expect(clampEffort(ComposerEffort.medium, ['low']), ComposerEffort.low);
  });

  test('引擎标签：Claude SDK / Pi SDK，芯片短名 PI / CLAUDE', () {
    expect(providerLabel('pi'), 'Pi SDK');
    expect(providerLabel('claude'), 'Claude SDK');
    expect(providerShort('pi'), 'PI');
    expect(providerShort('claude'), 'CLAUDE');
  });

  test('自动压缩点：勾选/取消 / 强度与上下文改动不丢压缩点', () async {
    final container = await _container({});
    final notifier = container.read(composerSettingsProvider.notifier);

    await notifier.setContext(ComposerContext.k1m);
    await notifier.setAutoCompactWindow(9999999); // 越界 → 收拢到 800K
    var current = container.read(composerSettingsProvider).current;
    expect(current.context, ComposerContext.k1m);
    expect(current.autoCompactWindow, claudeAutoCompactMax);

    await notifier.setEffort(ComposerEffort.max);
    current = container.read(composerSettingsProvider).current;
    expect(current.effort, ComposerEffort.max);
    expect(current.autoCompactWindow, claudeAutoCompactMax);

    await notifier.setAutoCompactWindow(null);
    expect(
      container.read(composerSettingsProvider).current.autoCompactWindow,
      isNull,
    );

    // Pi：百分比（越界收拢）+ 持久化键名。
    await notifier.selectProvider('pi');
    await notifier.selectModel(_flash.id);
    await notifier.setAutoCompactPercent(99);
    expect(
      container.read(composerSettingsProvider).current.autoCompactPercent,
      piAutoCompactMaxPct,
    );
    await notifier.setAutoCompactPercent(null);
    expect(
      container.read(composerSettingsProvider).current.autoCompactPercent,
      isNull,
    );
  });

  test('自动压缩点：坏值/越界输入走 clamp；Pi 百分比上限随窗口收紧', () {
    expect(clampClaudeAutoCompactWindow(1000), claudeAutoCompactMin);
    expect(clampClaudeAutoCompactWindow(400000), 400000);
    expect(clampPiAutoCompactPercent(10), piAutoCompactMinPct);
    // 64K 窗口：keepRecent 20K → 上限 69%（小于 80）。
    expect(piAutoCompactMaxPercent(65536), 69);
    expect(clampPiAutoCompactPercent(80, window: 65536), 69);
    expect(tokensToPercent(419430, 1048576), 40);
    expect(tokensToPercent(419430, null), isNull);
  });
}
