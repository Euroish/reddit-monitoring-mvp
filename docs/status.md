# 独立支线 · 证据与未决项

只记录本仓后端的验证结果和未决项。实现看[契约](contracts.md)，下一步按[切片表](plans/backend-monitoring-and-compute-refactor.md#7-交付顺序与最少必要验证)。表中数字是当次本地结果，不是门禁阈值。

| 实际证据 | 适用边界 |
|---|---|
| Node 24：快速检查 83 项通过；OpenAPI 149 条路径、173 个操作。 | 本地装配、规则与确定性行为，不代替对象级权限测试。 |
| 隔离 PostgreSQL 16.13 / ICU：72 项集成通过；编译产物从空库应用 71 个 SQL 文件，通过 `/readyz`、登录和受保护读取。 | 不使用本机应用库；Windows 编译冒烟未证明优雅关闭。未实跑 GitHub 托管 CI 或 Caddy/镜像整栈。 |
| PG16 对照：`libc/C` 下两个中文短词检索场景失败；同代码在 ICU 初始化的库通过。另修复一处 AI 发现测试的固定日期超出 lookback。 | 不削弱中文搜索或 AI 发布时间断言。运行前在目标数据库检查中文两字查询，不能假定旧数据库 locale 与 CI 相同。 |
| 上轮本机 Relay 实跑 12 个轻量 Reddit Actor Run；L3 合成主题模型出现秒级主线程间隔。 | 条件和数据见[决策证据](plans/backend-monitoring-and-compute-refactor.md#2-决策证据)。没有应用级 2/4 槽基线、评论重负载或线上 p95。 |

板块关键词、L3 Worker/持久认领、信息流减负均未实施。未变更业务代码和已应用 SQL；没有付费复测、部署或线上配置变更。公开运行前另验账号恢复、代理镜像、备份恢复和付费回执处置，见[运行手册](plans/production-readiness.md)。
