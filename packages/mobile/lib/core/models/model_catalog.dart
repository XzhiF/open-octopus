/// 引擎可选的真实模型（桌面 `model-config-api.ts` 同形）。
///
/// `GET /api/system/models/available` 给能力（reasoning / efforts / contextWindow），
/// `GET /api/system/models/resolved` 给 tier 别名 → 真实模型名。手机端只用它来
/// 出列表、收拢思考强度、把旧档位别名迁到真实模型 —— 不往服务端写。
library;

import '../format.dart';

class AvailableModel {
  const AvailableModel({
    required this.id,
    required this.label,
    required this.provider,
    this.reasoning = true,
    this.efforts,
    this.contextWindow,
  });

  /// 发给服务端的模型 id（pi 带 provider 前缀：gzmiyuan/deepseek-v4-flash）。
  final String id;

  /// 展示名（models.yaml 的 name）。
  final String label;

  /// 归属（gzmiyuan / claude）。
  final String provider;

  /// 该模型是否接受思考强度；缺省按支持处理（claude 行不带这个字段）。
  final bool reasoning;

  /// 实际支持的强度档位；null / 空 = 四档全给。
  final List<String>? efforts;

  /// 模型自己的上下文窗口（pi 走模型配置，不做 200K/1M 选择）。
  final int? contextWindow;

  /// 去掉 provider 前缀的短名（芯片 / tier 比对用）。
  String get shortId {
    final i = id.lastIndexOf('/');
    return i >= 0 ? id.substring(i + 1) : id;
  }

  String? get windowLabel =>
      contextWindow == null ? null : contextWindowLabel(contextWindow!);

  factory AvailableModel.fromJson(Map<String, dynamic> json) {
    final rawEfforts = json['efforts'];
    return AvailableModel(
      id: (json['id'] as String?) ?? '',
      label: (json['label'] as String?) ?? (json['name'] as String?) ?? '',
      provider: (json['provider'] as String?) ?? '',
      // 服务端对 pi 总是显式给 reasoning；claude 行没有这个字段 = 支持。
      reasoning: (json['reasoning'] as bool?) ?? true,
      efforts: rawEfforts is List
          ? rawEfforts.whereType<String>().toList(growable: false)
          : null,
      contextWindow: (json['contextWindow'] as num?)?.toInt(),
    );
  }
}

/// 两个接口合在一起的模型目录。拿不到（老服务 / 断网）时为空，界面退回档位别名。
class ModelCatalog {
  const ModelCatalog({
    this.available = const {},
    this.resolved = const {},
  });

  final Map<String, List<AvailableModel>> available;

  /// provider → tier → 真实模型短名。
  final Map<String, Map<String, String>> resolved;

  bool get isEmpty => available.values.every((list) => list.isEmpty);

  List<AvailableModel> modelsFor(String provider) =>
      available[provider] ?? const <AvailableModel>[];

  AvailableModel? modelById(String? id) {
    if (id == null || id.isEmpty) return null;
    for (final list in available.values) {
      for (final model in list) {
        if (model.id == id) return model;
      }
    }
    return null;
  }

  String labelFor(String? id) {
    final model = modelById(id);
    if (model != null) return model.label;
    return shortModelName(id);
  }

  /// 该引擎的默认模型：优先 resolved 的 pro 档，其次列表第一个。
  String? defaultModelFor(String provider) {
    final list = modelsFor(provider);
    if (list.isEmpty) return null;
    final pro = resolved[provider]?['pro'];
    if (pro != null && pro.isNotEmpty) {
      for (final model in list) {
        if (model.id == pro || model.shortId == pro) return model.id;
      }
    }
    return list.first.id;
  }
}

/// 模型 id → 芯片上的短名：`gzmiyuan/deepseek-v4-flash` → `deepseek-v4-flash`。
String shortModelName(String? id) {
  final value = id?.trim() ?? '';
  if (value.isEmpty) return '—';
  final i = value.lastIndexOf('/');
  return i >= 0 ? value.substring(i + 1) : value;
}
