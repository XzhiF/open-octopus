import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'models/model_catalog.dart';
import 'providers.dart';

export 'models/model_catalog.dart';

/// 引擎模型目录（能力 + tier 解析）。随 api 重建；拿不到就是空目录，
/// 界面按档位别名兜底。ChatPane / 模型抽屉共用这一份。
final modelCatalogProvider = FutureProvider.autoDispose<ModelCatalog>((
  ref,
) async {
  final api = ref.watch(apiProvider);
  if (api == null) return const ModelCatalog();
  final available = api.availableModels();
  final resolved = api.resolvedModelTiers();
  return ModelCatalog(available: await available, resolved: await resolved);
});
