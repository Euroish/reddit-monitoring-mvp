# 核心不变量

这些规则保护账号、数据和费用，不绑定客户端、发布流程或代码命名。编号仅用于定位现行规则和测试。

| 编号 | 必须保持的行为 | 验证 |
|---|---|---|
| INV-001 | 路由声明式鉴权、默认拒绝；浏览器和 Machine Key 权限分开。机器凭证不得调用账户、后台、工作区、配额和凭证管理接口；普通内容读只接受 GET/HEAD 的读 scope，导出使用专用 scope。所有读取都取对象权限与来源约束交集。 | `check:openapi`、`platform-security*`、`content-visibility-postgres.test.ts` |
| INV-002 | 内容统一经 `commitContentBatch` 写入。重复或乱序摄入不能复制记录或覆盖较新的证据，已删除内容不能被旧记录复活。 | `content-batch.test.ts`、`kernel-postgres.test.ts`、`collection-project-transaction-postgres.test.ts` |
| INV-003 | 付费请求结果 `unknown` 或无 Run ID 的未决启动不能自动重放；已有 Run ID 续读原 Run；失效租约不能提交进度。 | `kaix-content.connector.test.ts`、`collection-postgres.test.ts` |
| INV-004 | 用户与供给配额原子预扣；并发不能超发。 | `credentials-access-postgres.test.ts` |
| INV-005 | 本支线已应用迁移保留内容与路径，新迁移顺延；一轮迁移失败时，本轮 DDL 与迁移台账一起回滚。测试或恢复只作用于明确隔离的数据库。 | `lint:policy`、`migration-assets-postgres.test.ts` |
| INV-007 | 模块依赖无环，跨域从公开门面进入；基础层与连接器不直接依赖业务写入。 | `lint:arch` |
| INV-008 | 每个业务表唯一写所有者；凭证和会话表仅所属模块可读，其余业务表允许权限受控的 SQL JOIN。 | `lint:arch`、凭证与表归属回归 |
| INV-009 | 外置采集用限来源、限 scope 的摄入接口；网络抓取、响应体和计算工作按资源限制运行。轻量运行是设计目标，不用库名黑名单代替测量。 | 连接器、平台安全、预算和 PG16 测试 |
