# 产品边界与文档索引

SIFTLINE 从外部来源收集可追溯证据，服务四个入口：资讯/社交信息流、持续监测、研究与内容查询、AI 发布情报。重点是发现变化并能回到来源，不做通用新闻搬运、SEO 排位或无法核验的 AI 评分。

- 读取只访问库内已有证据，不暗中触发付费。付费采集先估价、核对授权与预算。
- 分开发布时间、源端观测时间和采集时间；样本量或样本内份额不称为全网覆盖，缺测不当作零。
- 热榜和火花线基于真实观测，跨平台不直接混加原始互动；分析、提醒和 AI 摘要能回到授权范围内的原文或评论。

| 文档 | 用途 |
|---|---|
| [开工顺序](plans/backend-monitoring-and-compute-refactor.md#7-交付顺序与最少必要验证) | A 采集证据 → B 板块关键词；C1 算力与 F1 信息流可独立推进 |
| [开发手册](development.md) | 本地启动、快速检查、PG16 和 CI |
| [架构](architecture.md) | 模块和表所有权、拓扑与 IO 边界 |
| [核心不变量](invariants.md) | 必须保留的业务与安全行为 |
| [数据与 API 契约](contracts.md) | 语义、兼容性与路由发现 |
| [状态与证据](status.md) | 独立支线的已知事实和验证缺口 |
| [信息流、监测与算力规格](plans/backend-monitoring-and-compute-refactor.md) | 采集、监测、算力隔离和混合负载验收 |
| [分析扩展与前后端契约](plans/analysis-and-client-contract.md) | 版本化分析、任务与证据、词云/图表、新客户端请求和 Agent 权限 |
| [独立运行手册](plans/production-readiness.md) | 账号生命周期、故障处置、恢复放量和 AI 质量；非日常门禁 |
