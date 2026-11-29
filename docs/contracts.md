# 数据与 API 契约

完整端点和参数以 `GET /v1/openapi.json`、实际路由注册及 [TypeBox 契约](../packages/contracts/src/) 为准。`npm run check:openapi` 验证注册与鉴权；本文只补 schema 不能表达的语义，不手抄全量路由清册。新前端、任务轻状态和版本化分析结果属于[拟议契约](plans/analysis-and-client-contract.md#4-新客户端如何使用-api)，不要按已实现接口调用。

## 1. 内容、来源与时间

- 平台是 Reddit、X、Bluesky、Web；同平台可以有多个供应商。采集来源 `collection_source` 的身份是 `(platform_id, primary_provider, content_kind, target)`，创建后 `deliveryMode` 不变。`usageDomain` 是管理工作区，`feedLane` 是分发政策；省略可选字段的 PATCH 保留原值。
- 内容按 `(source_id, kind, external_id)` 去重。`content.source_id` 指平台命名空间表 `source`，**不是** `collection_source.id`：多个关键词或供应商命中同一帖可以共享同一条内容，但归属仍分别存到 `content_discovery`。外部 ID 为字符串；版本按照观测时间、采集时间及证据键比较。同版本冲突拒绝，旧数据不能使已删除内容复活。`textState` 区分正文完整度，摘要不冒充全文。
- 观测按内容、来源、供应商和证据键唯一；同载荷重放不更新，同键异值拒绝。发布时间、源端观测时间、采集时间分别记录，未知不填造。
- 批次型项目只读启用且已授权的批次。Viewer 只能看共享或本人批次；查询在同一个 discovery 上求批次、来源范围和过滤条件的交集。

## 2. 认证与授权

- Owner/Admin/Viewer 是浏览器角色，Machine Key 是受 scope 与来源约束的调用方。只读内容映射 `read`，导出用 `export`；账户、后台、配额、凭证管理、个人工作区和信息流行为写入拒绝 Machine Key。
- 浏览器写请求校验同源；登录/注册用同源 JSON。浏览器会话支持单独撤销、全部退出，退出浏览器不撤销 Machine Key。记住登录、空闲和绝对有效期按对应角色策略执行。
- 邮件挑战单次有效。启用 MFA 后登录 `202` 提示完成认证，完成前不签发会话。敏感写要求配置生效时近期 TOTP；恢复码不能代替 TOTP step-up。

## 3. 采集、检索与导出

- `/v1/sources/:id/collect` 和 `/ingest` 用 `Idempotency-Key`；同源同键同体复用回执，异体返回 `409`。摄入每批 `1..100` 条、解压后不超过 1 MiB。受限机器摄入还必须绑定来源。付费 `unknown` 立即阻断，只有显式确认潜在费用后才允许人工解封；已知 Run 只读原 Run。配置的切备并不是任意失败均可重试。
- 研究采集先预估选中目标、可见存量、字段权限和费用；提交与 Worker 派发时重验授权和预算。全站社媒上限当前为每日 20,000 资源预留单位，不等同独立内容数；项目批次归档保留可追溯性。
- 内容列表以 keyset 翻页，游标与 scope 签名绑定，范围变更返回 `409 cursor_scope_changed`。检索、分面及线程只读库内内容，在授权范围内执行；线程缺父节点标 `contextMissing`，不把采样评论当完整线程。
- 导出采用单槽并发（忙时 `429`），按相同对象权限和导出资格授权。JSON 的 `complete` 表示写完整；CSV 处理公式前缀。缺少 `complete` 的 JSON 流不能视为成功。

## 4. 信息流与长期监测

- Stories、Stories 洞察、Feed 和 Hot 都接受 `channelScope=info|social|all`：`info` 只选 Web，`social` 只选 Reddit/X/Bluesky；与 `platform` 取交集。Stories 的 `includeTrends` 不属于 Feed/Hot 契约。匿名流不使用个人状态；展示层只读取已采评论。独立信源数是当前候选证据，火花线来自真实观测，允许缺测。
- 曝光和行为按用户与内容记录，收藏/有用事件按语义幂等；`accepted` 返回实际接受数。个性化状态不能泄漏到其他账户或公共缓存。
- 监测支持关键词、作者组和社区包。**现行 `keyword` 监测不会根据 `subreddits` 限制 Reddit 搜索**，板块限定仍是[计划功能](plans/backend-monitoring-and-compute-refactor.md#31-板块限定关键词首个垂直功能)。修改用 `revision`。普通浏览器只访问本人监测器；管理员可跨账号处理，机器只访问本账号且所用来源须全部落在 Key 范围内。新建、改目标/周期、重新启用托管监测须管理员浏览器；停用后不得发起新采集，历史幂等结果仍可只读。
- 多监测共用托管来源时使用最短启用周期；无启用引用时停止调度并撤未发起任务，不清除来源和历史。定时、手动和自动水合共享预算；社区自动补采基于已观测 P80 并仅抓受限 Top 评论。带时间窗的搜索或回填可能受排序/截断影响，不能声明完整覆盖。
- 分析和导出以可见样本与真实观测为准；声量、分位数、GEO 和互动率均不得外推为全网结论。L1/L2 以授权项目范围计算；`batchIds` 省略与显式 `[]` 不同，后者是空选，不回退到全部批次。L3 提交返回 `202` 和任务 ID，之后读取结果、证据或显式取消；当前进程重启恢复不是已实现的保证。
