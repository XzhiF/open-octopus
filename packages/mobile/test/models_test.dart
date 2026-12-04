import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:octopus_mobile/core/models/cabin.dart';
import 'package:octopus_mobile/core/models/chat.dart';
import 'package:octopus_mobile/core/models/device.dart';
import 'package:octopus_mobile/core/models/task.dart';

void main() {
  group('Device', () {
    test('归一化地址：补协议、去尾斜杠', () {
      expect(normalizeBaseUrl('  https://a.ts.net/  '), 'https://a.ts.net');
      expect(
        normalizeBaseUrl('shufang-pc.tailxxxx.ts.net'),
        'https://shufang-pc.tailxxxx.ts.net',
      );
      expect(normalizeBaseUrl('10.0.2.2:3001'), 'http://10.0.2.2:3001');
      expect(
        normalizeBaseUrl('http://127.0.0.1:3001/'),
        'http://127.0.0.1:3001',
      );
    });

    test('从域名猜显示名', () {
      expect(
        guessDeviceName('https://shufang-pc.tailxxxx.ts.net'),
        'shufang-pc',
      );
    });

    test('fromJson 容忍缺名字', () {
      final d = Device.fromJson({'id': 'd1', 'baseUrl': 'https://mac.ts.net'});
      expect(d.name, 'mac');
      expect(d.baseUrl, 'https://mac.ts.net');
    });
  });

  group('CabinDetail', () {
    test('解析 cabin + view（attention / health）', () {
      final detail = CabinDetail.fromJson({
        'cabin': {
          'id': 'c1',
          'name': 'octopus-web',
          'path': r'C:\xzf\ai\open-octopus',
          'workspace_id': 'ws1',
          'main_session_id': 's1',
          'status': 'active',
        },
        'view': {
          'attention': [
            {'id': 'a1', 'stage': 'review', 'title': '待验收一条'},
            {
              'id': 'a2',
              'stage': 'answer',
              'title': '问一句',
              'question': '要不要删？',
            },
            {'id': 'a3', 'stage': 'start', 'title': '入列'},
          ],
          'health': {'running': 2, 'queued': 1},
          'open_findings': 3,
        },
      });
      expect(detail.cabin.name, 'octopus-web');
      expect(detail.cabin.workspaceId, 'ws1');
      expect(detail.reviewCount, 1);
      expect(detail.waitCount, 2);
      expect(detail.health.running, 2);
      expect(detail.openFindings, 3);
      expect(detail.attention[1].question, '要不要删？');
    });
  });

  group('ChatMessage', () {
    test('metadata 是 JSON 字符串时解析成 Map', () {
      final m = ChatMessage.fromJson({
        'id': 'm1',
        'sessionId': 's1',
        'role': 'assistant',
        'type': 'tool_call',
        'content': '',
        'createdAt': '2026-11-26T10:00:00Z',
        'metadata': '{"displayType":"tool_call","toolName":"Read","toolInput":{"file_path":"a.md"},"toolStatus":"done"}',
      });
      expect(m.displayType, 'tool_call');
      expect(m.toolName, 'Read');
      expect(m.toolStatus, 'done');
      expect(m.toolInputText, contains('file_path'));
    });

    test('坏 metadata 不抛异常', () {
      final m = ChatMessage.fromJson({
        'id': 'm2',
        'sessionId': 's1',
        'role': 'user',
        'type': 'text',
        'content': 'hi',
        'createdAt': '',
        'metadata': '{not json',
      });
      expect(m.meta, isNull);
      expect(m.content, 'hi');
    });

    test('thinking 行带内容与时长', () {
      final m = ChatMessage.fromJson({
        'id': 'm3',
        'sessionId': 's1',
        'role': 'assistant',
        'type': 'thinking',
        'content': '',
        'createdAt': '',
        'metadata': '{"displayType":"thinking","thinkingContent":"先核对","thinkingDuration":"3.2s"}',
      });
      expect(m.thinkingContent, '先核对');
      expect(m.thinkingDuration, '3.2s');
    });
  });

  group('ChatSession.fromAgentJson', () {
    test('ctx 用量 / 事件卡 / 折叠来源 / 中断标记都从 agent 行读出来', () {
      final session = ChatSession.fromAgentJson({
        'id': 's1',
        'workspace_id': 'w1',
        'created_at': '2026-11-27T10:00:00Z',
        'context_usage': {
          'totalTokens': 6200,
          'maxTokens': 100000,
          'rawMaxTokens': 100000,
          'percentage': 6.2,
          'estimated': false,
          'categories': [
            {
              'id': 'system_prompt',
              'name': 'System prompt',
              'tokens': 3100,
              'kind': 'used',
            },
            {
              'id': 'messages',
              'name': 'Messages',
              'tokens': 5600,
              'kind': 'used',
            },
            {
              'id': 'system_tools_deferred',
              'name': 'System tools (deferred)',
              'tokens': 24373,
              'kind': 'deferred',
              'isDeferred': true,
            },
          ],
        },
        'messages': {
          'items': [
            {
              'id': 'u1',
              'role': 'user',
              'content': '任务状态变更',
              'created_at': '2026-11-27T10:00:00Z',
              'metadata': '{"displayType":"event"}',
            },
            {
              'id': 'a1',
              'role': 'assistant',
              'content': '清完了。',
              'thinking': '先核对 manifest',
              'tool_calls': [
                {
                  'id': 't1',
                  'name': 'Edit',
                  'status': 'fail',
                  'input': {'file_path': 'spec/phase-1.md'},
                },
              ],
              'metadata': '{"timeline":[{"kind":"text","text":"清完了。"}],"interrupted":true}',
              'created_at': '2026-11-27T10:00:03Z',
            },
          ],
          'total': 2,
        },
      });

      expect(session.contextUsage!.percentage, 6.2);
      expect(session.contextUsage!.usedCategories.map((c) => c.id), [
        'system_prompt',
        'messages',
      ]);
      expect(session.contextUsage!.categories.last.isDeferred, isTrue);

      final user = session.messages.first;
      expect(user.isUser, isTrue);
      expect(user.isEvent, isTrue);

      final assistantRows = session.messages.skip(1).toList();
      expect(assistantRows.first.displayType, 'thinking');
      expect(assistantRows.first.sourceId, 'a1');
      expect(assistantRows[1].toolStatus, 'error');
      final text = assistantRows.last;
      expect(text.content, '清完了。');
      expect(text.interrupted, isTrue);
      expect(text.sourceId, 'a1');
    });
  });

  group('过程顺序（metadata.timeline）', () {
    test('think 段与工具按到达顺序交替，不把 thinking 一律提前', () {
      final session = ChatSession.fromAgentJson({
        'id': 's1',
        'messages': {
          'items': [
            {
              'id': 'a1',
              'role': 'assistant',
              'content': '改完了。',
              'thinking': '甲段乙段',
              'tool_calls': [
                {'id': 't1', 'name': 'Read', 'status': 'result'},
                {'id': 't2', 'name': 'Edit', 'status': 'result'},
              ],
              'metadata':
                  '{"timeline":['
                  '{"kind":"thinking","text":"甲段"},'
                  '{"kind":"tool","id":"t1"},'
                  '{"kind":"thinking","text":"乙段"},'
                  '{"kind":"tool","id":"t2"},'
                  '{"kind":"text","text":"改完了。"}'
                  ']}',
              'created_at': '2026-11-27T10:00:00Z',
            },
          ],
        },
      });

      final rows = session.messages;
      expect(rows.map((r) => r.displayType).toList(), [
        'thinking',
        'tool_call',
        'thinking',
        'tool_call',
        'text',
      ]);
      expect(rows[0].thinkingContent, '甲段');
      expect(rows[1].toolName, 'Read');
      expect(rows[2].thinkingContent, '乙段');
      expect(rows[3].toolName, 'Edit');
      expect(rows[4].content, '改完了。');
    });

    test('尾随中的 partial：正文段按时间线单独成行，整段正文不再重复', () {
      final session = ChatSession.fromAgentJson({
        'id': 's1',
        'last_message_at': '2026-12-01T10:00:09Z',
        'messages': {
          'items': [
            {
              'id': 'a1',
              'role': 'assistant',
              'content': '先说现状。再核对。',
              'thinking': '甲段',
              'tool_calls': [
                {'id': 't1', 'name': 'Read', 'status': 'result'},
              ],
              'metadata':
                  '{"streaming":true,"timeline":['
                  '{"kind":"thinking","text":"甲段"},'
                  '{"kind":"text","text":"先说现状。"},'
                  '{"kind":"tool","id":"t1"},'
                  '{"kind":"text","text":"再核对。"}'
                  ']}',
              'created_at': '2026-12-01T10:00:03Z',
            },
          ],
          'has_more': true,
        },
      });

      expect(session.hasMore, isTrue);
      expect(session.lastMessageAt, '2026-12-01T10:00:09Z');
      final rows = session.messages;
      // 时间线顺序：thinking、正文段、工具、正文段，最后一行空壳承载 streaming。
      expect(rows.map((r) => r.displayType).toList(), [
        'thinking',
        'text',
        'tool_call',
        'text',
        'text',
      ]);
      expect(rows[1].content, '先说现状。');
      expect(rows[1].textFragment, isTrue);
      expect(rows[3].content, '再核对。');
      expect(rows[3].textFragment, isTrue);
      expect(rows[4].content, isEmpty);
      expect(rows[4].streaming, isTrue);
      expect(rows[0].streaming, isTrue);
      expect(rows[2].streaming, isTrue);
    });

    test('收口后正文段回到整段（时间线全量按序拼接）', () {
      final session = ChatSession.fromAgentJson({
        'id': 's1',
        'messages': {
          'items': [
            {
              'id': 'a1',
              'role': 'assistant',
              'content': '先说现状。再核对。',
              'thinking': '甲段',
              'tool_calls': [
                {'id': 't1', 'name': 'Read', 'status': 'result'},
              ],
              'metadata':
                  '{"timeline":['
                  '{"kind":"thinking","text":"甲段"},'
                  '{"kind":"text","text":"先说现状。"},'
                  '{"kind":"tool","id":"t1"},'
                  '{"kind":"text","text":"再核对。"}'
                  ']}',
              'created_at': '2026-12-01T10:00:03Z',
            },
          ],
        },
      });

      final rows = session.messages;
      expect(rows.map((r) => r.displayType).toList(), [
        'thinking',
        'tool_call',
        'text',
      ]);
      expect(rows.last.content, '先说现状。\n再核对。');
      expect(rows.last.textFragment, isFalse);
      expect(rows.last.streaming, isFalse);
    });

    test('老行没有 timeline 时退回「thinking 一段 + 工具若干」', () {
      final session = ChatSession.fromAgentJson({
        'id': 's1',
        'messages': {
          'items': [
            {
              'id': 'a1',
              'role': 'assistant',
              'content': '好',
              'thinking': '先看看',
              'tool_calls': [
                {'id': 't1', 'name': 'Read', 'status': 'result'},
              ],
              'metadata': '{"timeline":[{"kind":"text","text":"好"}]}',
            },
          ],
        },
      });
      expect(session.messages.map((r) => r.displayType).toList(), [
        'thinking',
        'tool_call',
        'text',
      ]);
    });
  });

  group('LiveTurn 过程顺序', () {
    test('thinking 紧挨着合并成一段，工具插进来就另起一段', () {
      final live = LiveTurn()
        ..appendThinking('甲')
        ..appendThinking('甲二')
        ..markTool('t1')
        ..appendThinking('乙');

      expect(live.thinking, '甲甲二乙');
      expect(live.process.map((p) => p.kind), ['thinking', 'tool', 'thinking']);
      expect(live.process[0].text, '甲甲二');
      expect(live.process[1].toolId, 't1');
      expect(live.process[2].text, '乙');

      // 幂等：同一个工具重复上报不重复插入。
      live.markTool('t1');
      expect(live.process.where((p) => p.kind == 'tool'), hasLength(1));
    });

    test('正文按到达顺序进过程列表，夹工具就另起一段', () {
      final live = LiveTurn()
        ..appendThinking('想')
        ..appendText('先说一句')
        ..appendText('，接着说')
        ..markTool('t1')
        ..appendText('工具后再补一句');

      expect(live.text, '先说一句，接着说工具后再补一句');
      expect(
        live.process.map((p) => p.kind),
        ['thinking', 'text', 'tool', 'text'],
      );
      expect(live.process[1].text, '先说一句，接着说');
      expect(live.process[2].toolId, 't1');
      expect(live.process[3].text, '工具后再补一句');
    });

    test('直接构造的 LiveTurn 退回 thinking + 工具 + 正文三段', () {
      final live = LiveTurn()
        ..thinking = '想一下'
        ..text = '落笔'
        ..tools.add(LiveTool(id: 't1', name: 'Read'));
      expect(live.processItems.map((p) => p.kind), ['thinking', 'tool', 'text']);
    });
  });

  group('AskUserQuestion 落库行', () {
    const questions = [
      {
        'header': '删除范围',
        'question': 'phase 2 删掉后，引用怎么处理？',
        'multiSelect': false,
        'options': [
          {'label': '一起清掉'},
          {'label': '先别动'},
        ],
      },
      {
        'header': '留档',
        'question': '要留哪些档？',
        'multiSelect': true,
        'options': [
          {'label': 'diff 摘要'},
        ],
      },
    ];

    test('metadata.questions 生成提问卡；工具行不重复画', () {
      final session = ChatSession.fromAgentJson({
        'id': 's1',
        'messages': {
          'items': [
            {
              'id': 'a1',
              'role': 'assistant',
              'content': '动手前先定一件事：',
              'created_at': '2026-11-28T10:00:00Z',
              'tool_calls': [
                {
                  'id': 't1',
                  'name': 'AskUserQuestion',
                  'status': 'fail',
                  'input': {'questions': questions},
                },
              ],
              'metadata': jsonEncode({
                'displayType': 'ask_user_question',
                'questions': questions,
              }),
            },
            {
              'id': 'u2',
              'role': 'user',
              'content': '用户回答了以下问题：\n\n1. [删除范围] …\n   → 一起清掉',
              'created_at': '2026-11-28T10:00:10Z',
            },
          ],
          'total': 2,
        },
      });

      final asks = session.messages
          .where((m) => m.displayType == 'ask_user_question')
          .toList();
      expect(asks, hasLength(1));
      expect(
        session.messages.where((m) => m.displayType == 'tool_call'),
        isEmpty,
      );
      expect(asks.single.content, '动手前先定一件事：');
      expect((asks.single.questions as List), hasLength(2));
    });

    test('没有 metadata.questions 时用工具入参兜底', () {
      final session = ChatSession.fromAgentJson({
        'id': 's1',
        'messages': {
          'items': [
            {
              'id': 'a1',
              'role': 'assistant',
              'content': '',
              'tool_calls': [
                {
                  'id': 't1',
                  'name': 'AskUserQuestion',
                  'status': 'result',
                  'input': {'questions': questions},
                },
              ],
            },
          ],
        },
      });

      final ask = session.messages.single;
      expect(ask.displayType, 'ask_user_question');
      expect((ask.questions as List), hasLength(2));
    });
  });

  group('TaskItem', () {
    test('从 v4 task_spec 取 goal / phases / ac', () {
      final task = TaskItem.fromJson({
        'id': 't1',
        'name': '改版',
        'status': 'awaiting_review',
        'cabin_id': 'c1',
        'task_spec': {
          'format': 'v4',
          'goal': '把首页换掉',
          'ac': ['首屏可视', '移动端不塌'],
          'phases': [
            {'name': '规格', 'slug': 'spec', 'workflowRef': 'wf1'},
            {'name': '实现', 'slug': 'impl'},
          ],
        },
      });
      expect(task.goal, '把首页换掉');
      expect(task.phases, hasLength(2));
      expect(task.phases.first.workflowRef, 'wf1');
      expect(task.acceptance.length, 2);
      expect(taskStatusLabels[task.status], '待验收');
      expect(taskTone(task.status), TaskTone.review);
    });

    test('没有 task_spec 也不炸', () {
      final task = TaskItem.fromJson({
        'id': 't2',
        'name': 'x',
        'status': 'draft',
      });
      expect(task.goal, isNull);
      expect(task.phases, isEmpty);
    });
  });

  group('后台作业 / 子代理模型（2026-12-01）', () {
    test('SessionRunning 带出 background_tasks 列表与 phase', () {
      final running = SessionRunning.fromJson({
        'running': true,
        'partial': false,
        'phase': 'background-wait',
        'background_tasks': [
          {'id': 'bg-1', 'description': 'npm run dev', 'taskType': 'bash'},
        ],
      });
      expect(running.backgroundWait, isTrue);
      expect(running.backgroundTaskCount, 1);
      expect(running.backgroundTasks.first.description, 'npm run dev');
      expect(running.backgroundTasks.first.taskType, 'bash');
    });

    test('后台作业留档 / 日志尾', () {
      final row = BackgroundRunInfo.fromJson({
        'id': 'r1',
        'task_id': 'bg-1',
        'description': 'mvn test',
        'task_type': 'bash',
        'status': 'completed',
        'output_file': '/tmp/x.log',
        'started_at': '2026-12-01T10:00:00Z',
        'ended_at': '2026-12-01T10:02:14Z',
      });
      expect(row.live, isFalse);
      expect(row.endedAt!.isAfter(row.startedAt!), isTrue);
      final out = BackgroundTaskOutput.fromJson({
        'output': 'hello',
        'total_bytes': 2048,
        'truncated': true,
        'source': 'file',
      });
      expect(out.source, 'file');
      expect(out.totalBytes, 2048);
      expect(out.truncated, isTrue);
    });

    test('子代理摘要 / 步骤', () {
      final run = SubagentRunSummary.fromJson({
        'id': 'a1',
        'agent_type': 'general-purpose',
        'status': 'running',
        'model': 'opus',
        'input_tokens': 1200,
        'output_tokens': 300,
        'tool_uses': 4,
        'step_count': 6,
      });
      expect(run.live, isTrue);
      expect(run.totalTokens, 1500);
      final detail = SubagentRunDetail(
        run: run,
        steps: [
          SubagentLogBlock.fromJson({'kind': 'tool_use', 'toolName': 'Grep'}),
          SubagentLogBlock.fromJson({'kind': 'thinking', 'text': '想想'}),
        ],
      );
      expect(detail.steps.first.toolName, 'Grep');
      expect(detail.steps.last.kind, 'thinking');
    });
  });
}
