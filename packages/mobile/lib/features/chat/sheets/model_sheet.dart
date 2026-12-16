import 'package:flutter/material.dart';

import '../../../app/theme.dart';
import '../../../core/composer_settings.dart';
import '../../../core/format.dart';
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
  required ValueChanged<int?> onAutoCompactWindowChanged,
  required ValueChanged<int?> onAutoCompactPercentChanged,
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
      onAutoCompactWindowChanged: onAutoCompactWindowChanged,
      onAutoCompactPercentChanged: onAutoCompactPercentChanged,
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
    required this.onAutoCompactWindowChanged,
    required this.onAutoCompactPercentChanged,
  });

  final ComposerSettings settings;
  final ModelCatalog catalog;
  final String sessionProvider;
  final ValueChanged<String> onProviderChanged;
  final ValueChanged<String> onModelChanged;
  final ValueChanged<ComposerEffort> onEffortChanged;
  final ValueChanged<ComposerContext> onContextChanged;
  final ValueChanged<int?> onAutoCompactWindowChanged;
  final ValueChanged<int?> onAutoCompactPercentChanged;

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
      _presets[_model] = _current.copyWith(effort: effort);
    });
    widget.onEffortChanged(effort);
  }

  void _setContext(ComposerContext context) {
    setState(() {
      _presets[_model] = _current.copyWith(context: context);
    });
    widget.onContextChanged(context);
  }

  void _setAutoCompactWindow(int? value) {
    setState(() {
      _presets[_model] = value == null
          ? _current.copyWith(clearAutoCompactWindow: true)
          : _current.copyWith(
              autoCompactWindow: clampClaudeAutoCompactWindow(value),
            );
    });
    widget.onAutoCompactWindowChanged(value);
  }

  void _setAutoCompactPercent(int? value) {
    final window = _catalog.modelById(_model)?.contextWindow;
    final next = value == null
        ? null
        : clampPiAutoCompactPercent(value, window: window);
    setState(() {
      _presets[_model] = next == null
          ? _current.copyWith(clearAutoCompactPercent: true)
          : _current.copyWith(autoCompactPercent: next);
    });
    widget.onAutoCompactPercentChanged(next);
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

        const SheetSec('自动压缩', trailing: '到点自动摘要历史'),
        _AutoCompactControl(
          provider: _provider,
          claudeWindow: _current.autoCompactWindow,
          piPercent: _current.autoCompactPercent,
          context: _current.context,
          modelWindow: _provider == 'pi' ? capability?.contextWindow : null,
          onClaudeWindowChange: _setAutoCompactWindow,
          onPiPercentChange: _setAutoCompactPercent,
        ),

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

/// 自动压缩点（与桌面 `auto-compact-control.tsx` 同一口径）：
///   ☑ 启用 | ─────●───── 400K
/// Claude = 绝对 token（200K–800K，仅 1M 档位可用）；Pi = 模型窗口百分比
/// （20–maxPct）。点数值可手输（Claude 认 400 / 400K / 400000；Pi 认 40% / 40 /
/// 400K）。
class _AutoCompactControl extends StatelessWidget {
  const _AutoCompactControl({
    required this.provider,
    required this.claudeWindow,
    required this.piPercent,
    required this.context,
    required this.modelWindow,
    required this.onClaudeWindowChange,
    required this.onPiPercentChange,
  });

  final String provider;
  final int? claudeWindow;
  final int? piPercent;
  final ComposerContext context;
  final int? modelWindow;
  final ValueChanged<int?> onClaudeWindowChange;
  final ValueChanged<int?> onPiPercentChange;

  bool get _isClaude => provider == 'claude';
  bool get _disabled =>
      _isClaude ? context != ComposerContext.k1m : modelWindow == null;
  bool get _enabled => _isClaude ? claudeWindow != null : piPercent != null;

  int get _claudeValue => claudeWindow ?? claudeAutoCompactDefault;
  int get _piValue => piPercent ?? piAutoCompactDefaultPct;
  int get _piMax => piAutoCompactMaxPercent(modelWindow);
  int get _pointTokens =>
      _isClaude ? _claudeValue : percentToTokens(_piValue, modelWindow ?? 0);
  int get _triggerTokens => _isClaude
      ? (_claudeValue - claudeAutoCompactHeadroom).clamp(0, 1 << 60)
      : _pointTokens;

  String get _valueText => _isClaude
      ? formatTokInt(_claudeValue)
      : '$_piValue% · ${formatTokInt(_pointTokens)}';

  String get _subline {
    if (_isClaude) {
      if (context != ComposerContext.k1m) {
        return '该档位窗口 200K，没有可调空间。切到 1M 后可设 200K–800K。';
      }
      if (_enabled) {
        return '到 ${formatTokInt(_claudeValue)} 自动摘要历史；CLI 预留约 33K，'
            '实际触发 ≈ ${formatTokInt(_triggerTokens)}。';
      }
      return '不设置：由 CLI 自己决定；1M 模型默认接近满窗才压（≈ 967K）。';
    }
    final window = modelWindow;
    if (window == null) {
      return '模型窗口未知 —— 无法换算百分比；等模型目录到达后再设。';
    }
    if (_enabled) {
      return '到 ${formatTokInt(_pointTokens)} 自动摘要历史（窗口 '
          '${contextWindowLabel(window)} 的 $_piValue%）；轮次结束后由钩子检查。';
    }
    final reserve = piDefaultCompactReserve;
    return '不设置：Pi 用默认余量 ${formatTokInt(reserve)}（窗口 '
        '${contextWindowLabel(window)} 约 ${formatTokInt(window - reserve)} 才压，'
        '几乎等于不压）。';
  }

  void _toggle() {
    if (_disabled) return;
    if (_isClaude) {
      onClaudeWindowChange(_enabled ? null : claudeAutoCompactDefault);
    } else {
      onPiPercentChange(_enabled ? null : piAutoCompactDefaultPct);
    }
  }

  Future<void> _edit(BuildContext context) async {
    if (_disabled || !_enabled) return;
    final initial = _isClaude
        ? '${(_claudeValue / 1000).round()}'
        : '$_piValue';
    final raw = await _promptValue(
      context,
      title: _isClaude ? '自动压缩点（K）' : '自动压缩点（%）',
      initial: initial,
      hint: _isClaude ? '400 = 400K' : '40 = 40%',
    );
    if (raw == null) return;
    if (_isClaude) {
      final parsed = _parseClaudeInput(raw);
      if (parsed != null) onClaudeWindowChange(parsed);
    } else {
      final parsed = _parsePiInput(raw, modelWindow);
      if (parsed != null) onPiPercentChange(parsed);
    }
  }

  @override
  Widget build(BuildContext context) {
    final active = _enabled && !_disabled;
    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.fromLTRB(10, 9, 10, 9),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(Octo.rS),
        border: Border.all(color: Octo.hairlineSoft),
        color: Colors.white.withValues(alpha: .02),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              _ToggleChip(
                enabled: _enabled,
                disabled: _disabled,
                onTap: _toggle,
              ),
              const SizedBox(width: 8),
              if (active) ...[
                Expanded(
                  child: SliderTheme(
                    data: SliderTheme.of(context).copyWith(
                      trackHeight: 2.5,
                      activeTrackColor: Octo.teal,
                      inactiveTrackColor: Octo.hairline,
                      thumbColor: Octo.teal,
                      overlayShape: const RoundSliderOverlayShape(
                        overlayRadius: 12,
                      ),
                      thumbShape: const RoundSliderThumbShape(
                        enabledThumbRadius: 6,
                      ),
                    ),
                    child: Slider(
                      value: (_isClaude ? _claudeValue : _piValue)
                          .toDouble()
                          .clamp(
                            (_isClaude
                                    ? claudeAutoCompactMin
                                    : piAutoCompactMinPct)
                                .toDouble(),
                            (_isClaude ? claudeAutoCompactMax : _piMax)
                                .toDouble(),
                          ),
                      min: (_isClaude
                              ? claudeAutoCompactMin
                              : piAutoCompactMinPct)
                          .toDouble(),
                      max: (_isClaude ? claudeAutoCompactMax : _piMax)
                          .toDouble(),
                      divisions: _isClaude
                          ? (claudeAutoCompactMax - claudeAutoCompactMin) ~/
                                claudeAutoCompactStep
                          : (_piMax - piAutoCompactMinPct).clamp(1, 100),
                      onChanged: (v) {
                        if (_isClaude) {
                          onClaudeWindowChange(
                            clampClaudeAutoCompactWindow(
                              (v / claudeAutoCompactStep).round() *
                                  claudeAutoCompactStep,
                            ),
                          );
                        } else {
                          onPiPercentChange(
                            clampPiAutoCompactPercent(
                              v.round(),
                              window: modelWindow,
                            ),
                          );
                        }
                      },
                    ),
                  ),
                ),
                InkWell(
                  onTap: () => _edit(context),
                  borderRadius: BorderRadius.circular(6),
                  child: Container(
                    height: 24,
                    constraints: const BoxConstraints(minWidth: 58),
                    padding: const EdgeInsets.symmetric(horizontal: 5),
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      borderRadius: BorderRadius.circular(6),
                      border: Border.all(color: Octo.hairline),
                      color: Colors.white.withValues(alpha: .03),
                    ),
                    child: Text(
                      _valueText,
                      style: const TextStyle(
                        fontFamily: Octo.mono,
                        fontSize: 10.5,
                        color: Octo.metal,
                      ),
                    ),
                  ),
                ),
              ] else if (_disabled)
                Text(
                  _isClaude ? '先切到 1M' : '窗口未知',
                  style: const TextStyle(
                    fontFamily: Octo.mono,
                    fontSize: 9.5,
                    color: Octo.faint,
                  ),
                ),
            ],
          ),
          Padding(
            padding: const EdgeInsets.only(top: 6),
            child: Text(
              _subline,
              style: const TextStyle(
                fontFamily: Octo.mono,
                fontSize: 9,
                height: 1.6,
                color: Octo.faint,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _ToggleChip extends StatelessWidget {
  const _ToggleChip({
    required this.enabled,
    required this.disabled,
    required this.onTap,
  });

  final bool enabled;
  final bool disabled;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final tone = disabled
        ? Octo.faint
        : enabled
        ? Octo.teal
        : Octo.dim;
    return Material(
      color: Colors.transparent,
      borderRadius: BorderRadius.circular(7),
      child: InkWell(
        borderRadius: BorderRadius.circular(7),
        onTap: disabled ? null : onTap,
        child: Container(
          height: 24,
          padding: const EdgeInsets.symmetric(horizontal: 8),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(7),
            border: Border.all(
              color: enabled && !disabled
                  ? Octo.teal.withValues(alpha: .8)
                  : Octo.hairlineSoft,
            ),
            color: enabled && !disabled
                ? Octo.teal.withValues(alpha: .1)
                : Colors.white.withValues(alpha: .02),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 13,
                height: 13,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(3),
                  border: Border.all(
                    color: enabled && !disabled ? Octo.teal : Octo.hairline,
                  ),
                  color: enabled && !disabled ? Octo.teal : Colors.transparent,
                ),
                child: enabled && !disabled
                    ? const Text(
                        '✓',
                        style: TextStyle(
                          fontSize: 9,
                          height: 1,
                          color: Color(0xFF06131A),
                          fontWeight: FontWeight.w800,
                        ),
                      )
                    : null,
              ),
              const SizedBox(width: 5),
              Text(
                '启用',
                style: TextStyle(
                  fontSize: 11,
                  fontWeight: enabled ? FontWeight.w700 : FontWeight.w500,
                  color: tone,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

Future<String?> _promptValue(
  BuildContext context, {
  required String title,
  required String initial,
  required String hint,
}) {
  return showDialog<String>(
    context: context,
    barrierColor: const Color(0x9904030A),
    builder: (ctx) =>
        _ValuePromptDialog(title: title, initial: initial, hint: hint),
  );
}

/// 手输数值的弹框：controller 由 State 持有并在路由退场后释放
/// （直接在 showDialog 返回后 dispose 会在退场动画里报 used after disposed）。
class _ValuePromptDialog extends StatefulWidget {
  const _ValuePromptDialog({
    required this.title,
    required this.initial,
    required this.hint,
  });

  final String title;
  final String initial;
  final String hint;

  @override
  State<_ValuePromptDialog> createState() => _ValuePromptDialogState();
}

class _ValuePromptDialogState extends State<_ValuePromptDialog> {
  late final TextEditingController _controller = TextEditingController(
    text: widget.initial,
  );

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      backgroundColor: const Color(0xFF141026),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(Octo.rL),
        side: BorderSide(color: Octo.teal.withValues(alpha: .35)),
      ),
      title: Text(
        widget.title,
        style: const TextStyle(
          fontSize: 14,
          fontWeight: FontWeight.w700,
          color: Colors.white,
        ),
      ),
      content: TextField(
        controller: _controller,
        autofocus: true,
        keyboardType: const TextInputType.numberWithOptions(decimal: true),
        style: const TextStyle(fontFamily: Octo.mono, color: Colors.white),
        decoration: InputDecoration(hintText: widget.hint),
        onSubmitted: (v) => Navigator.of(context).pop(v),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('取消'),
        ),
        TextButton(
          onPressed: () => Navigator.of(context).pop(_controller.text),
          child: const Text('确定'),
        ),
      ],
    );
  }
}

int? _parseClaudeInput(String raw) {
  final text = raw.trim().replaceAll(RegExp(r'[,，\s]'), '');
  if (text.isEmpty) return null;
  final m = RegExp(r'^(\d+(?:\.\d+)?)([kKmM])?$').firstMatch(text);
  if (m == null) return null;
  var value = double.parse(m.group(1)!);
  final unit = m.group(2)?.toLowerCase();
  if (unit == 'k') {
    value *= 1000;
  } else if (unit == 'm') {
    value *= 1000000;
  } else if (value < 10000) {
    value *= 1000; // 裸 400 = 400K
  }
  return clampClaudeAutoCompactWindow(value.round());
}

int? _parsePiInput(String raw, int? window) {
  final text = raw.trim().replaceAll(RegExp(r'[,，\s]'), '');
  if (text.isEmpty) return null;
  if (text.endsWith('%')) {
    final n = double.tryParse(text.substring(0, text.length - 1));
    return n == null
        ? null
        : clampPiAutoCompactPercent(n.round(), window: window);
  }
  final m = RegExp(r'^(\d+(?:\.\d+)?)([kKmM])?$').firstMatch(text);
  if (m == null) return null;
  var value = double.parse(m.group(1)!);
  final unit = m.group(2)?.toLowerCase();
  if (unit == 'k') {
    value *= 1000;
  } else if (unit == 'm') {
    value *= 1000000;
  }
  if (unit == null && value <= 100) {
    return clampPiAutoCompactPercent(value.round(), window: window); // 裸 40 = 40%
  }
  if (unit == null && value <= 10000) value *= 1000; // 裸 400 = 400K
  return tokensToPercent(value.round(), window);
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
