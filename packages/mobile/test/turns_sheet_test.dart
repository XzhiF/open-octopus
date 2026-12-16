import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:octopus_mobile/features/chat/sheets/turns_sheet.dart';

void main() {
  testWidgets('轮次抽屉：服务端分页（每页 50）总额权威，底部加载更早，点行返回 id',
      (tester) async {
    final calls = <Map<String, String?>>[];
    final pages = <TurnsPage>[
      const TurnsPage(
        total: 120,
        hasMore: true,
        items: [
          TurnEntry(
            id: 't120',
            index: 120,
            text: '最新一问',
            createdAt: '2026-12-01T10:00:03Z',
          ),
          TurnEntry(
            id: 't119',
            index: 119,
            text: '上一问',
            createdAt: '2026-12-01T10:00:02Z',
          ),
        ],
      ),
      const TurnsPage(
        total: 120,
        hasMore: false,
        items: [
          TurnEntry(
            id: 't118',
            index: 118,
            text: '很早一问',
            createdAt: '2026-12-01T10:00:01Z',
          ),
        ],
      ),
    ];
    Future<TurnsPage> loadPage({String? cursor, String? cursorId}) async {
      calls.add({'cursor': cursor, 'cursorId': cursorId});
      return pages[calls.length - 1];
    }

    String? picked;
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: Builder(
          builder: (ctx) => TextButton(
            onPressed: () async {
              picked = await showTurnsSheet(
                ctx,
                total: 120,
                loadPage: loadPage,
              );
            },
            child: const Text('open'),
          ),
        ),
      ),
    ));
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();

    // 标题栏用权威总数；当前轮（120）青色高亮；底部还有更早的。
    expect(find.text('120 轮 · 新的在上'), findsOneWidget);
    expect(find.text('最新一问'), findsOneWidget);
    expect(find.text('上一问'), findsOneWidget);
    expect(find.text('加载更早的轮次（已显示 2/120）'), findsOneWidget);
    expect(calls.single, {'cursor': null, 'cursorId': null});

    await tester.tap(find.text('加载更早的轮次（已显示 2/120）'));
    await tester.pumpAndSettle();
    // 下一页游标 = 当前页最旧一条的 (created_at, id)。
    expect(calls.last, {
      'cursor': '2026-12-01T10:00:02Z',
      'cursorId': 't119',
    });
    expect(find.text('很早一问'), findsOneWidget);
    expect(find.text('已全部显示 · 共 120 轮'), findsOneWidget);

    await tester.tap(find.text('很早一问'));
    await tester.pumpAndSettle();
    expect(picked, 't118');

    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('轮次抽屉：空 / 报错给提示与重试', (tester) async {
    var attempts = 0;
    Future<TurnsPage> loadPage({String? cursor, String? cursorId}) async {
      attempts++;
      if (attempts == 1) throw Exception('network');
      return const TurnsPage(total: 0, hasMore: false, items: []);
    }

    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: Builder(
          builder: (ctx) => TextButton(
            onPressed: () =>
                showTurnsSheet(ctx, total: 0, loadPage: loadPage),
            child: const Text('open'),
          ),
        ),
      ),
    ));
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(find.text('轮次读取失败 —— 点下面重试'), findsOneWidget);

    await tester.tap(find.text('重试'));
    await tester.pumpAndSettle();
    expect(attempts, 2);
    expect(find.text('还没有轮次 —— 先说一句'), findsOneWidget);

    await tester.pumpWidget(const SizedBox.shrink());
  });
}
