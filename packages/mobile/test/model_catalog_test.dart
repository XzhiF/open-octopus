import 'package:flutter_test/flutter_test.dart';
import 'package:octopus_mobile/core/model_catalog.dart';

import 'support/fake_api.dart';

void main() {
  test('available/resolved：按 provider 解析能力、tier 与默认模型', () async {
    final api = apiFor(FakeHttpAdapter((options) {
      if (options.path.endsWith('/models/available')) {
        return jsonBody({
          'claude': [
            {'id': 'opus', 'label': 'Opus', 'provider': 'claude'},
            {'id': 'sonnet', 'label': 'Sonnet', 'provider': 'claude'},
          ],
          'pi': [
            {
              'id': 'gzmiyuan/deepseek-v4-flash',
              'label': 'DeepSeek V4 Flash',
              'provider': 'gzmiyuan',
              'reasoning': true,
              'efforts': ['low', 'high', 'max'],
              'contextWindow': 1048576,
            },
            {
              'id': 'gzmiyuan/qwen3-coder',
              'label': 'Qwen3 Coder',
              'provider': 'gzmiyuan',
              'reasoning': false,
              'contextWindow': 65536,
            },
          ],
        });
      }
      if (options.path.endsWith('/models/resolved')) {
        return jsonBody({
          'pi': {'pro': 'deepseek-v4-flash'},
          'claude': {'pro': 'sonnet'},
        });
      }
      return jsonBody({}, status: 404);
    }));

    final available = await api.availableModels();
    final resolved = await api.resolvedModelTiers();
    final catalog = ModelCatalog(available: available, resolved: resolved);

    expect(catalog.modelsFor('pi').map((m) => m.label), [
      'DeepSeek V4 Flash',
      'Qwen3 Coder',
    ]);
    final flash = catalog.modelById('gzmiyuan/deepseek-v4-flash')!;
    expect(flash.reasoning, isTrue);
    expect(flash.efforts, ['low', 'high', 'max']);
    expect(flash.windowLabel, '1M');
    expect(flash.shortId, 'deepseek-v4-flash');

    final qwen = catalog.modelById('gzmiyuan/qwen3-coder')!;
    expect(qwen.reasoning, isFalse);
    expect(qwen.windowLabel, '64K');

    // resolved 里 tier 存的是去前缀短名；默认模型仍要能命中完整 id。
    expect(catalog.defaultModelFor('pi'), 'gzmiyuan/deepseek-v4-flash');
    expect(catalog.defaultModelFor('claude'), 'sonnet');
    expect(catalog.labelFor('gzmiyuan/qwen3-coder'), 'Qwen3 Coder');
    expect(shortModelName('gzmiyuan/deepseek-v4-flash'), 'deepseek-v4-flash');
    expect(shortModelName(null), '—');
  });

  test('老服务没有能力接口：返回空表，不抛', () async {
    final api = apiFor(FakeHttpAdapter(
      (options) => jsonBody({
        'error': {'code': 'NOT_FOUND', 'message': 'no route'},
      }, status: 404),
    ));
    expect(await api.availableModels(), isEmpty);
    expect(await api.resolvedModelTiers(), isEmpty);
    expect(const ModelCatalog().defaultModelFor('pi'), isNull);
  });

  test('chat 请求：provider 只在本轮选了引擎时才带', () async {
    final bodies = <Map<String, dynamic>>[];
    final api = apiFor(FakeHttpAdapter((options) {
      final data = options.data;
      if (data is Map) bodies.add(Map<String, dynamic>.from(data));
      return sseBody(['event: done\ndata: {}\n\n']);
    }));

    await api
        .sendAgentMessage(
          sessionId: 's1',
          content: '换引擎',
          provider: 'pi',
          model: 'gzmiyuan/deepseek-v4-flash',
        )
        .toList();
    await api.sendAgentMessage(sessionId: 's1', content: '普通一句').toList();

    expect(bodies[0]['provider'], 'pi');
    expect(bodies[0]['model'], 'gzmiyuan/deepseek-v4-flash');
    expect(bodies[0].containsKey('maxContext'), isFalse);
    expect(bodies[1].containsKey('provider'), isFalse);
  });

  test('新建会话：带 provider，并把返回值里的引擎读回来', () async {
    Map<String, dynamic>? body;
    final api = apiFor(FakeHttpAdapter((options) {
      body = Map<String, dynamic>.from(options.data as Map);
      return jsonBody({
        'id': 's1',
        'provider': 'pi',
        'messages': {
          'items': <Object>[],
          'total': 0,
        },
      });
    }));

    final session = await api.createAgentSession('w1', provider: 'pi');
    expect(body!['provider'], 'pi');
    expect(body!['workspace_id'], 'w1');
    expect(session.provider, 'pi');
  });

  test('握手失败（401）时 still 返回空表', () async {
    final api = apiFor(FakeHttpAdapter(
      (options) => jsonBody({'error': 'unauthorized'}, status: 401),
    ));
    expect(await api.availableModels(), isEmpty);
  });
}
