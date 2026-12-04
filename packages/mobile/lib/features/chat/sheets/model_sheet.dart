import 'package:flutter/material.dart';

import '../../../app/theme.dart';
import '../../../core/composer_settings.dart';
import '../../../core/model_catalog.dart';
import 'sheet_shell.dart';

/// 模型设置（原型 mobile-pi-engine-v1）：引擎 + 真实模型 + 每个模型自己的
/// 思考强度 / 上下文窗口。引擎与会话不同时，下一次发送由服务端先压交接摘要。
///
/// 抽屉不自动收起，方便连续调；选择只改「下一条消息起」的 SDK 选项。
Future<void> showModelSheet(
  BuildContext context, {
  required ComposerSettings settings,
  required ModelCatalog catalog,
  required String sessionProvider,
  required ValueChanged<String> onProviderChanged,
  required ValueChanged<String> onModelChanged,
  required ValueChanged<ComposerEffort> onEffortChanged,
  required ValueChanged<ComposerContext> onContextChanged,
}) {
  return showOctoSheet<void>(
    context,
    title: '模型设置',
    num: 'MODEL',
    trailing: '每个模型独立预设',
    maxHeightFactor: .86,
    builder: (ctx) => _ModelSheetBody(
      settings: settings,
      catalog: catalog,
      sessionProvider: sessionProvider,
      onProviderChanged: onProviderChanged,
      onModelChanged: onModelChanged,
      onEffortChanged: onEffortChanged,
      onContextChanged: onContextChanged,
    ),
  );
}

class _ModelSheetBody extends StatefulWidget {
  const _ModelSheetBody({
    required this.settings,
    required this.catalog,
    required this.sessionProvider,
    required this.onProviderChanged,
    required this.onModelChanged,
    required this.onEffortChanged,
    required this.onContextChanged,
  });

  final ComposerSettings settings;
  final ModelCatalog catalog;
  final String sessionProvider;
  final ValueChanged<String> onProviderChanged;
  final ValueChanged<String> onModelChanged;
  final ValueChanged<ComposerEffort> onEffortChanged;
  final ValueChanged<ComposerContext> onContextChanged;

  @override
  State<_ModelSheetBody> createState() => _ModelSheetBodyState();
}

class _ModelSheetBodyState extends State<_ModelSheetBody> {
  late String _provider = widget.settings.provider;
  late final Map<String, String> _models = {...widget.settings.models};
  late final Map<String, ModelPreset> _presets = {...widget.settings.presets};

  ModelCatalog get _catalog => widget.catalog;

  String get _model =>
      _models[_provider] ?? _catalog.defaultModelFor(_provider) ?? '';

  ModelPreset _presetOf(String model) =>
      _presets[model] ?? widget.settings.presetOf(model);

  ModelPreset get _current => _presetOf(_model);

  void _pickProvider(String id) {
    if (id == _provider) return;
    setState(() => _provider = id);
    widget.onProviderChanged(id);
    final list = _catalog.modelsFor(id);
    final stored = _models[id];
    final valid = stored != null && list.any((m) => m.id == stored);
    if (list.isNotEmpty && !valid) {
      final next = _catalog.defaultModelFor(id);
      if (next != null) {
        setState(() => _models[id] = next);
        widget.onModelChanged(next);
      }
    }
  }

  void _pickModel(String id) {
    setState(() => _models[_provider] = id);
    widget.onModelChanged(id);
  }

  void _setEffort(ComposerEffort effort) {
    setState(() {
      _presets[_model] = ModelPreset(effort: effort, context: _current.context);
    });
    widget.onEffortChanged(effort);
  }

  void _setContext(ComposerContext context) {
    setState(() {
      _presets[_model] = ModelPreset(effort: _current.effort, context: context);
    });
    widget.onContextChanged(context);
  }

  @override
  Widget build(BuildContext context) {
    final models = _catalog.modelsFor(_provider);
    final capability = _catalog.modelById(_model);
    final supportsReasoning = capability?.reasoning ?? true;
    final efforts = capability?.efforts;
    final pending = _provider != widget.sessionProvider;

    // 强度档位：模型显式给的 efforts 说了算，缺省 = 四档全给。
    final declared = efforts == null || efforts.isEmpty
        ? ComposerEffort.values
        : ComposerEffort.values.where((e) => efforts.contains(e.id)).toList();
    // efforts 里全是手机不认识的档位时退回四档，宁可多给也不留空选择器。
    final effortOptions = declared.isEmpty
        ? ComposerEffort.values
        : declared;
    final effort = clampEffort(_current.effort, efforts);

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      mainAxisSize: MainAxisSize.min,
      children: [
        const SheetSec('运行引擎', trailing: '发送后生效'),
        Row(
          children: [
            for (final engine in ComposerEngine.values) ...[
              if (engine != ComposerEngine.values.first)
                const SizedBox(width: 6),
              Expanded(
                child: _EngineOption(
                  engine: engine,
                  selected: engine.id == _provider,
                  onTap: () => _pickProvider(engine.id),
                ),
              ),
            ],
          ],
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(2, 7, 2, 4),
          child: Text(
            pending
                ? '与会话当前引擎不同 → 下一条发送先压交接摘要，再换引擎；摘要几秒，聊天里能看到过程。'
                : '同引擎内换模型不重启会话，只影响下一条消息。',
            style: TextStyle(
              fontFamily: Octo.mono,
              fontSize: 9.5,
              height: 1.7,
              color: pending ? Octo.amber : Octo.faint,
            ),
          ),
        ),

        SheetSec(
          '模型 · ${providerLabel(_provider)}',
          trailing: _provider == 'pi' ? '来自 models.yaml' : null,
        ),
        if (models.isEmpty)
          const SheetFoot('服务端没有返回模型列表 —— 仍按当前设置发送。')
        else
          for (final model in models)
            SheetRow(
              icon: '◆',
              title: model.label.isEmpty ? model.shortId : model.label,
              description: model.id,
              selected: model.id == _model,
              onTap: () => _pickModel(model.id),
              trailing: Column(
                crossAxisAlignment: CrossAxisAlignment.end,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    _capabilityText(model, _presetOf(model.id)),
                    style: const TextStyle(
                      fontFamily: Octo.mono,
                      fontSize: 9.5,
                      color: Octo.dim,
                    ),
                  ),
                  const SizedBox(height: 3),
                  Text(
                    model.id == _model ? '当前' : '预设',
                    style: TextStyle(
                      fontFamily: Octo.mono,
                      fontSize: 9,
                      color: model.id == _model ? Octo.teal : Octo.faint,
                    ),
                  ),
                ],
              ),
            ),

        if (supportsReasoning) ...[
          SheetSec(
            '思考强度',
            trailing: efforts == null || efforts.isEmpty ? null : '按模型能力出档',
          ),
          SheetTabs(
            compact: true,
            tabs: [for (final e in effortOptions) e.label],
            index: effortOptions.indexOf(effort).clamp(0, effortOptions.length - 1),
            onChanged: (index) => _setEffort(effortOptions[index]),
          ),
        ] else ...[
          const SheetSec('思考强度', trailing: '该模型不支持'),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 10),
            margin: const EdgeInsets.only(bottom: 10),
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(Octo.rS),
              border: Border.all(color: Octo.hairlineSoft),
              color: Colors.white.withValues(alpha: .02),
            ),
            child: const Text(
              '这个模型不接受思考强度 —— 发送时不带 effort。',
              style: TextStyle(
                fontFamily: Octo.mono,
                fontSize: 10,
                height: 1.6,
                color: Octo.faint,
              ),
            ),
          ),
        ],

        if (capability?.contextWindow != null) ...[
          const SheetSec('上下文窗口', trailing: 'pi 走模型配置'),
          SheetRow(
            icon: '▣',
            title: capability!.windowLabel ?? '—',
            description: '模型配置 · 不可改',
            locked: true,
            trailing: const Text(
              '只读',
              style: TextStyle(
                fontFamily: Octo.mono,
                fontSize: 9,
                color: Octo.faint,
              ),
            ),
          ),
        ] else ...[
          const SheetSec('上下文窗口'),
          SheetTabs(
            compact: true,
            tabs: [for (final c in ComposerContext.values) c.label],
            index: ComposerContext.values.indexOf(_current.context),
            onChanged: (index) =>
                _setContext(ComposerContext.values[index]),
          ),
        ],

        const SheetFoot(
          '只影响下一条消息起；跑动中换模型要等这一轮跑完。换引擎时下一条发送先压交接摘要，聊天里能看到过程。',
        ),
      ],
    );
  }

  /// 模型行右侧的能力摘要：强度 · 窗口。
  String _capabilityText(AvailableModel model, ModelPreset preset) {
    final window = model.windowLabel;
    if (!model.reasoning) return '— · ${window ?? '—'}';
    final effort = clampEffort(preset.effort, model.efforts).label;
    return '$effort · ${window ?? preset.context.shortLabel}';
  }
}

/// 引擎选项（原型 `.engOpt`）：40 高小卡，选中青底。
class _EngineOption extends StatelessWidget {
  const _EngineOption({
    required this.engine,
    required this.selected,
    required this.onTap,
  });

  final ComposerEngine engine;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final tone = selected ? Octo.teal : Octo.dim;
    return Material(
      color: Colors.transparent,
      borderRadius: BorderRadius.circular(11),
      child: InkWell(
        borderRadius: BorderRadius.circular(11),
        onTap: onTap,
        child: Container(
          height: 40,
          alignment: Alignment.center,
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(11),
            border: Border.all(
              color: selected
                  ? Octo.teal.withValues(alpha: .8)
                  : Octo.hairlineSoft,
            ),
            color: selected
                ? Octo.teal.withValues(alpha: .1)
                : Colors.white.withValues(alpha: .03),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                engine.label,
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: selected ? FontWeight.w700 : FontWeight.w500,
                  color: tone,
                ),
              ),
              const SizedBox(width: 6),
              Text(
                engine.hint,
                style: TextStyle(
                  fontSize: 9,
                  color: selected
                      ? Octo.teal.withValues(alpha: .75)
                      : Octo.faint,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
