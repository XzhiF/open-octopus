---
name: octo-guide
description: Octopus 平台指南 — 概念介绍与操作入口，当用户提及 Octopus 相关操作或需要了解平台能力时加载
category: knowledge
tags: [guide, repos, org, mcp, env, octopus, concepts]
version: 5.1.0
priority: medium
---

# Octo Guide

Octopus 平台概念介绍与操作入口。当用户自然语言提及 Octopus 相关操作（如"帮我 pull 项目"、"查看项目索引"）时，Agent 加载此 Skill 理解平台能力并选择正确入口（桌面端 / REST API）。

## 概念

1. **org 组织隔离** — 每个 org 在 DB 里有独立记录（name / prefix / groups / clone_base），项目注册表也在 DB；所有操作基于 org。不指定时从 `~/.octopus/config.yaml` 读 `default_org`

2. **核心范式** — 5步创建流程（需求推断→按需查询→迭代确认→生成→询问验证）、按需查询（相似 Skill / 项目知识 / 知识中心 wiki）、经验进化（双层次偏好：全局 `~/.octopus/evolution/user_preference.md` + org 级 `~/.octopus/{org}/evolution/{org}_user_preference.md`）

3. **Skill 体系** — 核心 Skill 用 `octo-` 前缀（octo-skill-creator/octo-skill-evolution/octo-guide），目标 Skill 用 org 配置的前缀（如 `my-`）。所有 Skill 以 SKILL.md 为主文件，按需生成 scripts/ 和 references/ 辅助文件

4. **Agent 体系** — 3个核心 Agent：
   - skill-searcher — 搜索已有 Skill，检测重复
   - skill-evaluator — 验证 Skill（6点验证）
   - repo-knowledge — 搜索 repowiki 知识，提取业务领域知识

5. **repos 管理** — 项目注册表在 DB（`repos` 表：org / name / group / git_url / branch / local_path）；Git 克隆仍在 `~/.octopus/orgs/{org}/repos/projects/`。查询走桌面端项目面板或 `GET /api/repos?org=...`

6. **知识中心** — 项目知识、环境信息、术语统一收敛到 `~/.octopus/knowledge/wiki`（编译型 wiki），不再维护 `env/` 与 `mcp/` 目录

7. **验证体系** — 6点验证：YAML frontmatter / 结构完整性 / 生产安全 / 内容覆盖 / 自包含完整性 / 退役路径检查（不得引用 env/mcp）

## 操作入口

`octopus` CLI 已下线。平台操作走桌面端与本机 REST API（`http://localhost:3001`），Agent 不要假设存在 `octopus` 命令。

- 查看 / 修改 org 配置 → `GET /api/orgs`、`POST /api/orgs`、`PUT /api/orgs/:name`
- 项目注册表 → `GET /api/repos?org={org}`；新增项目走桌面端项目面板
- 项目 / 环境 / 领域知识 → 查 `~/.octopus/knowledge/wiki`（走 octo-wiki 查阅协议）

## org 参数规则

- REST 与脚本按 org 定位目录，不指定时从 `~/.octopus/config.yaml` 读 `default_org`
- 项目级 octopus 配置也记录 org 值
- Agent 直接读 `cat ~/.octopus/config.yaml` 获取 `default_org`，不要求用户每次手动指定

## 路径参考

| 路径 | 内容 |
|------|------|
| `~/.octopus/config.yaml` | 全局配置（default_org） |
| `~/.octopus/{org}/config.yaml` | 旧 org 配置（一次性导入 DB；不再读写） |
| `~/.octopus/orgs/{org}/repos/projects/` | 克隆的项目目录（注册表在 DB） |
| `~/.octopus/knowledge/wiki` | 知识中心（项目 / 环境 / 主题知识） |
| `~/.octopus/{org}/evolution/index.md` | 经验索引 |
| `~/.octopus/{org}/evolution/experiences/` | 经验文件目录 |
| `.claude/skills/` | 已安装的 Skills |
| `.claude/agents/` | 已安装的 Agents |