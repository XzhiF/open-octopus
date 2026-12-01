import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../../app/theme.dart';
import '../../widgets/panel.dart';

/// 顶栏「活动」图标（原型 D1 / D2 的 `▣`）。
///
/// 常驻在「编队」左侧；有运行中的后台作业时变琥珀 + 计数徽标。点开活动
/// 抽屉（后台作业 / 子代理 / 留档）—— 与工作行右侧的 `▣ N` 同一入口。
class ActivityButton extends StatelessWidget {
  const ActivityButton({super.key, required this.count, this.onTap});

  /// 运行中的后台作业数（ChatPaneState 每次 notify 更新）。
  final ValueListenable<int> count;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<int>(
      valueListenable: count,
      builder: (context, live, _) {
        final on = live > 0;
        return BarIconButton(
          onTap: onTap,
          child: Stack(
            clipBehavior: Clip.none,
            alignment: Alignment.center,
            children: [
              Text(
                '▣',
                style: TextStyle(
                  fontSize: 13,
                  height: 1,
                  color: on ? Octo.amber : Octo.metal2,
                ),
              ),
              if (on)
                Positioned(
                  top: -8,
                  right: -10,
                  child: Container(
                    constraints: const BoxConstraints(minWidth: 15),
                    height: 15,
                    padding: const EdgeInsets.symmetric(horizontal: 3),
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      color: Octo.amber,
                      borderRadius: BorderRadius.circular(999),
                    ),
                    child: Text(
                      '$live',
                      style: const TextStyle(
                        fontFamily: Octo.mono,
                        fontSize: 8.5,
                        height: 1,
                        fontWeight: FontWeight.w800,
                        color: Color(0xFF1A1206),
                      ),
                    ),
                  ),
                ),
            ],
          ),
        );
      },
    );
  }
}
