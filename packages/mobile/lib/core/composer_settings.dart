/// 引擎 / 模型 / 思考强度 / 上下文窗口（桌面 `composer-settings.ts` + 引擎选择）。
///
/// v2（2026-12-05）：一个引擎一份真实模型（claude 走真实模型短名，pi 走
/// models.yaml 的完整 id），每个模型记住自己的预设；旧 pro-max / pro / se
/// 静默迁移到 claude 真实模型。真正的模型能力（efforts / contextWindow）在
/// [ModelCatalog] 里，这里只管用户选了什么。
library;

import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'models/model_catalog.dart';
import 'providers.dart';
import 'storage.dart';

enum ComposerEffort {
  low('low', '低'),
  medium('medium', '标准'),
  high('high', '高'),
  max('max', '极深');

  const ComposerEffort(this.id, this.label);

  final String id;
  final String label;

  static ComposerEffort fromId(String? id) =>
      values.firstWhere((e) => e.id == id, orElse: () => ComposerEffort.high);
}

enum ComposerContext {
  k200('200k', '200K', '默认窗口'),
  k1m('1m', '1M · 长上下文', '模型变体 [1m]');

  const ComposerContext(this.id, this.label, this.hint);

  final String id;
  final String label;
  final String hint;

  /// 行尾预设用的短名（200K / 1M）。
  String get shortLabel => this == ComposerContext.k1m ? '1M' : '200K';

  static ComposerContext fromId(String? id) =>
      values.firstWhere((e) => e.id == id, orElse: () => ComposerContext.k200);
}

/// 引擎标识：'claude' / 'pi'（与 `sessions.provider` 同一套值）。
class ComposerEngine {
  const ComposerEngine(this.id, this.label, this.hint);

  final String id;

  /// 抽屉里的名字（Claude SDK / Pi SDK）。
  final String label;

  /// 名字后面的小注（完整 / 实验）。
  final String hint;

  static const claude = ComposerEngine('claude', 'Claude SDK', '完整');
  static const pi = ComposerEngine('pi', 'Pi SDK', '实验');

  static const values = [claude, pi];

  static ComposerEngine? byId(String id) {
    for (final engine in values) {
      if (engine.id == id) return engine;
    }
    return null;
  }
}

String providerLabel(String provider) =>
    ComposerEngine.byId(provider)?.label ?? ComposerEngine.claude.label;

/// 芯片上的短名：`PI` / `CLAUDE`。
String providerShort(String provider) => provider == 'pi' ? 'PI' : 'CLAUDE';

// ── 自动压缩点（与桌面 `lib/agent/composer-settings.ts` 同一套常量）──────
//
// Claude：压缩点是**绝对 token 数**，只用 env 通道传给 CLI；CLI 预留约 33K，
// 实际触发 ≈ 设定值 − 33K。档位 200K 时没有可调空间，必须切到 1M 才能启用。
const int claudeAutoCompactMin = 200000;
const int claudeAutoCompactMax = 800000;
const int claudeAutoCompactStep = 25000;
const int claudeAutoCompactDefault = 400000;

/// CLI 自己的预留量：触发点 = 设定值 − 33K。
const int claudeAutoCompactHeadroom = 33000;

// Pi：压缩点按模型窗口百分比存，换模型时按新窗口重算，换算成 reserveTokens
// = 窗口 − 压缩点。
const int piAutoCompactMinPct = 20;
const int piAutoCompactMaxPct = 80;
const int piAutoCompactDefaultPct = 40;

/// 压缩后要保留的最近上下文（pi 的 keepRecentTokens 默认量级），百分比上限据此收紧。
const int piKeepRecentTokens = 20000;

/// pi 未设置时的默认余量（不勾选时用它，几乎等于不压）。
const int piDefaultCompactReserve = 16384;

int clampClaudeAutoCompactWindow(int value) {
  if (value < claudeAutoCompactMin) return claudeAutoCompactMin;
  if (value > claudeAutoCompactMax) return claudeAutoCompactMax;
  return value;
}

int piAutoCompactMaxPercent(int? window) {
  if (window == null || window <= 0) return piAutoCompactMaxPct;
  final roomy = ((window - piKeepRecentTokens) / window) * 100;
  final floored = roomy.floor();
  if (floored < piAutoCompactMinPct) return piAutoCompactMinPct;
  if (floored > piAutoCompactMaxPct) return piAutoCompactMaxPct;
  return floored;
}

int clampPiAutoCompactPercent(int value, {int? window}) {
  final max = piAutoCompactMaxPercent(window);
  if (value < piAutoCompactMinPct) return piAutoCompactMinPct;
  if (value > max) return max;
  return value;
}

/// 百分比 → 压缩点绝对值（token）。
int percentToTokens(int percent, int window) =>
    ((window * percent) / 100).round();

/// 压缩点绝对值 → 窗口百分比（窗口未知返回 null）。
int? tokensToPercent(int tokens, int? window) {
  if (window == null || window <= 0) return null;
  return clampPiAutoCompactPercent(
    ((tokens / window) * 100).round(),
    window: window,
  );
}

class ModelPreset {
  const ModelPreset({
    required this.effort,
    required this.context,
    this.autoCompactWindow,
    this.autoCompactPercent,
  });

  final ComposerEffort effort;
  final ComposerContext context;

  /// Claude：自动压缩点绝对值（200K–800K tokens）。null = 跟随默认
  /// （不传 env，由 CLI 自己决定）。只有 context='1m' 时才有意义。
  final int? autoCompactWindow;

  /// Pi：自动压缩点 = 模型窗口的百分比（20–80）。null = 跟随默认
  /// （不覆盖 reserveTokens，用 pi 的 16K 默认余量）。
  final int? autoCompactPercent;

  ModelPreset copyWith({
    ComposerEffort? effort,
    ComposerContext? context,
    int? autoCompactWindow,
    bool clearAutoCompactWindow = false,
    int? autoCompactPercent,
    bool clearAutoCompactPercent = false,
  }) => ModelPreset(
    effort: effort ?? this.effort,
    context: context ?? this.context,
    autoCompactWindow: clearAutoCompactWindow
        ? null
        : (autoCompactWindow ?? this.autoCompactWindow),
    autoCompactPercent: clearAutoCompactPercent
        ? null
        : (autoCompactPercent ?? this.autoCompactPercent),
  );

  Map<String, dynamic> toJson() => {
    'effort': effort.id,
    'context': context.id,
    if (autoCompactWindow != null) 'autoCompactWindow': autoCompactWindow,
    if (autoCompactPercent != null) 'autoCompactPercent': autoCompactPercent,
  };

  factory ModelPreset.fromJson(Map<String, dynamic> json) => ModelPreset(
    effort: ComposerEffort.fromId(json['effort'] as String?),
    context: ComposerContext.fromId(json['context'] as String?),
    autoCompactWindow: (json['autoCompactWindow'] as num?)?.toInt(),
    autoCompactPercent: (json['autoCompactPercent'] as num?)?.toInt(),
  );
}

/// v1 的三个档位别名 → claude 真实模型（用户拍板 ④：静默迁移）。
const _legacyModelMap = <String, String>{
  'pro-max': 'opus',
  'pro': 'sonnet',
  'se': 'haiku',
};

/// 每个引擎没选过模型时的兜底（pi 等目录到达后由 ensureValid 校准）。
const _defaultModelIds = <String, String>{'claude': 'sonnet'};

const _defaultPresets = <String, ModelPreset>{
  'opus': ModelPreset(effort: ComposerEffort.high, context: ComposerContext.k1m),
  'sonnet': ModelPreset(
    effort: ComposerEffort.high,
    context: ComposerContext.k200,
  ),
  'haiku': ModelPreset(effort: ComposerEffort.low, context: ComposerContext.k200),
};

const _fallbackPreset = ModelPreset(
  effort: ComposerEffort.high,
  context: ComposerContext.k200,
);

class ComposerSettings {
  const ComposerSettings({
    this.provider = 'claude',
    this.models = const {'claude': 'sonnet'},
    this.presets = const {},
  });

  /// 当前选中的引擎（下一次发送时由服务端做交接 / 切换）。
  final String provider;

  /// provider → 选中的模型 id。
  final Map<String, String> models;

  /// 模型 id → 用户改过的预设。
  final Map<String, ModelPreset> presets;

  String get model => models[provider] ?? _defaultModelIds[provider] ?? '';

  ModelPreset presetOf(String model) =>
      presets[model] ?? _defaultPresets[model] ?? _fallbackPreset;

  ModelPreset get current => presetOf(model);

  ComposerSettings copyWith({
    String? provider,
    Map<String, String>? models,
    Map<String, ModelPreset>? presets,
  }) => ComposerSettings(
    provider: provider ?? this.provider,
    models: models ?? this.models,
    presets: presets ?? this.presets,
  );

  Map<String, dynamic> toJson() => {
    'provider': provider,
    'models': models,
    'presets': presets.map((k, v) => MapEntry(k, v.toJson())),
  };

  factory ComposerSettings.fromJson(Map<String, dynamic> json) {
    final provider = (json['provider'] as String?) == 'pi' ? 'pi' : 'claude';

    final models = <String, String>{};
    final rawModels = json['models'];
    if (rawModels is Map) {
      for (final entry in rawModels.entries) {
        final value = entry.value;
        if (value is String && value.isNotEmpty) models['${entry.key}'] = value;
      }
    }
    // v1：只有一个档位别名，视为 claude 的选择。
    final legacy = json['model'];
    if (!models.containsKey('claude') && legacy is String && legacy.isNotEmpty) {
      models['claude'] = _legacyModelMap[legacy] ?? legacy;
    }

    final presets = <String, ModelPreset>{};
    final rawPresets = json['presets'];
    if (rawPresets is Map) {
      for (final entry in rawPresets.entries) {
        final value = entry.value;
        if (value is! Map) continue;
        final key = '${entry.key}';
        presets[_legacyModelMap[key] ?? key] = ModelPreset.fromJson(
          value.cast<String, dynamic>(),
        );
      }
    }
    return ComposerSettings(
      provider: provider,
      models: models,
      presets: presets,
    );
  }
}

/// 把用户选的强度收拢到模型支持的档位里（不支持就落到 high / 第一档）。
ComposerEffort clampEffort(ComposerEffort effort, List<String>? supported) {
  if (supported == null || supported.isEmpty) return effort;
  if (supported.contains(effort.id)) return effort;
  return ComposerEffort.fromId(supported.contains('high') ? 'high' : supported.first);
}

class ComposerSettingsNotifier extends Notifier<ComposerSettings> {
  static const _key = 'octopus.composer.v1';

  Store get _store => ref.read(storeProvider);

  @override
  ComposerSettings build() {
    final raw = _store.prefs.getString(_key);
    if (raw == null || raw.isEmpty) return const ComposerSettings();
    try {
      final decoded = jsonDecode(raw);
      if (decoded is Map) {
        return ComposerSettings.fromJson(decoded.cast<String, dynamic>());
      }
    } catch (_) {
      // 坏偏好不拖垮聊天：按默认模型开。
    }
    return const ComposerSettings();
  }

  Future<void> _persist(ComposerSettings next) async {
    state = next;
    await _store.prefs.setString(_key, jsonEncode(next.toJson()));
  }

  Future<void> selectProvider(String provider) =>
      _persist(state.copyWith(provider: provider == 'pi' ? 'pi' : 'claude'));

  Future<void> selectModel(String model) => _persist(
    state.copyWith(models: {...state.models, state.provider: model}),
  );

  Future<void> setEffort(ComposerEffort effort) {
    final model = state.model;
    if (model.isEmpty) return Future.value();
    final current = state.current;
    final presets = {
      ...state.presets,
      model: current.copyWith(effort: effort),
    };
    return _persist(state.copyWith(presets: presets));
  }

  Future<void> setContext(ComposerContext context) {
    final model = state.model;
    if (model.isEmpty) return Future.value();
    final current = state.current;
    final presets = {
      ...state.presets,
      model: current.copyWith(context: context),
    };
    return _persist(state.copyWith(presets: presets));
  }

  /// Claude 自动压缩点（null = 跟随默认）。
  Future<void> setAutoCompactWindow(int? value) {
    final model = state.model;
    if (model.isEmpty) return Future.value();
    final current = state.current;
    final presets = {
      ...state.presets,
      model: value == null
          ? current.copyWith(clearAutoCompactWindow: true)
          : current.copyWith(
              autoCompactWindow: clampClaudeAutoCompactWindow(value),
            ),
    };
    return _persist(state.copyWith(presets: presets));
  }

  /// Pi 自动压缩点百分比（null = 跟随默认）。
  Future<void> setAutoCompactPercent(int? value) {
    final model = state.model;
    if (model.isEmpty) return Future.value();
    final current = state.current;
    final presets = {
      ...state.presets,
      model: value == null
          ? current.copyWith(clearAutoCompactPercent: true)
          : current.copyWith(
              autoCompactPercent: clampPiAutoCompactPercent(value),
            ),
    };
    return _persist(state.copyWith(presets: presets));
  }

  /// 模型目录到达后校准：下架的模型换成该引擎的默认模型，强度收拢到
  /// 当前模型支持的档位。只在真的变了才写盘。
  Future<void> ensureValid(ModelCatalog catalog) async {
    if (catalog.isEmpty) return;
    final models = {...state.models};
    final presets = {...state.presets};
    var changed = false;

    for (final engine in ComposerEngine.values) {
      final list = catalog.modelsFor(engine.id);
      if (list.isEmpty) continue;
      final current = models[engine.id] ?? _defaultModelIds[engine.id];
      final valid = current != null && list.any((m) => m.id == current);
      if (valid) continue;
      final next = catalog.defaultModelFor(engine.id);
      if (next != null && next != current) {
        models[engine.id] = next;
        changed = true;
      }
    }

    final model = models[state.provider] ?? _defaultModelIds[state.provider];
    final capability = catalog.modelById(model);
    final efforts = capability?.efforts;
    if (model != null &&
        model.isNotEmpty &&
        capability != null &&
        capability.reasoning &&
        efforts != null &&
        efforts.isNotEmpty) {
      final preset = presets[model] ?? _defaultPresets[model] ?? _fallbackPreset;
      if (!efforts.contains(preset.effort.id)) {
        presets[model] = preset.copyWith(
          effort: clampEffort(preset.effort, efforts),
        );
        changed = true;
      }
    }

    if (!changed) return;
    await _persist(state.copyWith(models: models, presets: presets));
  }
}

final composerSettingsProvider =
    NotifierProvider<ComposerSettingsNotifier, ComposerSettings>(
      ComposerSettingsNotifier.new,
    );
