# 后端架构 · 现行实现

源码是行为真源；本文解释数据流、事务和职责。后续变更看[后端演进](plans/backend-monitoring-and-compute-refactor.md)与[分析扩展、前后端契约](plans/analysis-and-client-contract.md)，本页不把目标架构当成现状。

## 1. 拓扑与资源

Fastify 5、TypeBox、PG16。一个 Node 进程接受 HTTP，同时运行采集 Worker、AI 同步和清理；HTTP / 后台 PG 池上限分别 8 / 4。两池隔离的是连接数量，**不是** SQL、磁盘或 CPU。Compose 将应用与 Caddy 放在内网代理链路，外部 Tunnel/Apify Relay 是独立组件，不是作业或权限真源。4 GB 是单机设计预算，不是已测 SLA。

```text
受授权客户端 → Fastify → 已授权 SQL 读 / 显式提交任务 → PG16
                                         ↑                 ↓
外置采集 → 限来源 ingest Key → commitContentBatch ← Worker ← source_collection_job
                                         │         ↕
                                         │       供应商 Run / Dataset
                                         └→ 可见性受控的内容、观测、项目批次、派生读模型
```

[应用装配](../apps/api/src/server.ts)掌控 HTTP、两池和 Worker 生命周期。项目关联可通过具名事务回调与内容一起提交；监测回算和自动水合由提交后钩子触发，目前 Worker 仍等待钩子。PG `LISTEN/NOTIFY` 用于唤醒，作业状态才是事实。应用退出取消本地等待，不等同已提交的远端 Run 已取消。

## 2. 模块与事实所有权

| 模块 | 拥有的事实 / 对外职责 |
|---|---|
| `access` | 用户、密码、会话、Machine Key、邀请、MFA、访问审计；向外提供主体与权限操作，不暴露密钥表。 |
| `content` | 内容、发现、观测、作者与搜索投影；唯一写入口 `commitContentBatch`，并提供可见范围内的内容读取。 |
| `collection` | 来源、任务与 Run、批次及批次成员、预算和供给凭证；连接器返回结构化证据，不直接持久化。 |
| `projects` | 项目及其来源/批次成员关系；定出研究的数据集与权限范围，负责 L1。 |
| `intelligence` | 监测、目标、用量、聚合、L2 和 L3 研究任务；委托 `collection` 建源与调度，不直接写其表。 |
| `feed` / `workspace` | 分别拥有曝光偏好、个人查询和标注；不改变内容归属。 |
| `ai` / `docs` | AI 发布证据、目录、候选、审核、同步与模型凭证；产品文档的正文、版本与附件元数据由 `docs` 单独拥有。 |
| `apps/api` / `platform` | 组合业务入口和平台原语，不拥有业务表。 |

跨域经公开 `index.ts`；`access`、`content` 是叶子域。普通业务表可在权限受控的 SQL 中跨域读取；业务写由所有者执行，敏感凭证和会话表不供跨域读取。[依赖规则](../.dependency-cruiser.cjs)和[表所有权检查](../scripts/check-table-ownership.ts)是机械校验，不替代数据流评审。`contracts` 不依赖业务实现；连接器只处理上游协议、传输和正常化。重型或离线采集（如 [ZST 插件](../plugins/zst-archive/)）始终走受限摄入，不接数据库。

## 3. 关键路径与事务

- **内容：** 平台级 canonical 内容与采集发现分开。一条内容可由不同任务、来源和批次命中；保留归属与观测而不复制内容。单次事务写入版本、观测和检索投影等必要状态。检索以 `pg_trgm` 和短词 bigram 为主，语言分类受数据库 locale 影响；投影不是内容真源。
- **付费采集：** 入队校验权限，派发重验并预扣预算；租约锁定写回身份。远端网络不包在业务写事务里。知道 Run ID 时续读；未决启动不是可重试的本地计算。Kaix 与 Red Crawler 共用 Apify Run 槽，当前状态下读取 Dataset 也会占槽。
- **读取：** `feed_lane` 和可见范围先选证据再排序；个人状态只作用于该用户。研究范围由项目的授权来源/启用批次解析，再由各层查询使用。L1 同步；L2 有部分独立 Worker 计算；L3 有持久记录但执行队列在内存，CPU 仍在 API 进程主线程。冷 Stories 洞察与部分监测回算也在请求路径上。
- **派生数据：** 缓存、聚合、洞察可重建，但不能替代当前授权或实测证据。采集成功与派生刷新成功分别判断；不能因后者失败重放已提交内容。当前监测聚合按所有者范围计算，权限变化和结果版本必须在演进时单独验收；见[聚合设计](plans/backend-monitoring-and-compute-refactor.md#42-计算执行同步异步预计算如何选)。
