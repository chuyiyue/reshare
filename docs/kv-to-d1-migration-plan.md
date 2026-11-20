# Reshare 数据层迁移方案：KV → D1（Phase 1）

> 状态：设计方案，未修改代码。基于 `chuyiyue/reshare` 的 `main` 分支现有 README、`wrangler.toml`、`src/worker.js`、`src/repositories/{resumes,shares}.js`、`src/schema/resume.js`、`src/adapters/index.js` 和 `docs/{architecture,compatibility}.md`。

## 1. 目标与边界

本阶段将 **D1 建立为核心业务数据的权威来源**，KV 作为可选缓存/短期状态与迁移期兼容设施，保持现有单管理员、简历管理、分享链接、密码、有效期、渲染与魔方 JSON 兼容行为。为个人资料库、多简历版本、Agent/API 授权、审计、PDF/HTML 导出预留合理扩展点，但**不在本阶段实现**这些产品功能。

验收重点：现有简历和分享无损迁移；原 `/api/resumes`、`/api/shares`、`/s/:token`、导入/导出和预览行为不变；旧分享 token 不变；可验证、可回退。

## 2. 当前代码事实

- Worker 绑定 `RESUME_KV`，未配置 D1；简历按 `resume:{id}`、分享按 `share:{token}` 保存。
- 两个 Repository 通过 `kv.list({prefix, cursor})` 枚举 key，并逐条读取 JSON。
- `src/worker.js` 直接构造 `resumeService(env.RESUME_KV)` 和 `shareService(env.RESUME_KV)`；HTTP/API、业务服务与渲染器已有分层。
- 简历保存包含 `id/schemaVersion/createdAt/updatedAt/resume/presentation`；`sanitizeCanonical` 规范化数据。`extras.mofang` 承载未映射的魔方字段。
- 分享数据包含 `token/resumeId/passwordHash/expiresAt/revoked/presentation/label/createdAt` 等；分享可能引用已删除简历，当前公开页面返回“简历不存在”。
- 分享密码存在 PBKDF2 哈希与旧 SHA-256 哈希兼容逻辑；迁移时不得重新哈希既有哈希，也不得把明文写入数据库或日志。
- PDF 仍未实现；现有 HTML/打印渲染器与数据存储应保持解耦。

## 3. 架构决策

### 3.1 数据归属

| 数据 | 本阶段权威存储 | 备注 |
|---|---|---|
| 简历正文、展示配置 | D1 | JSON 字段原样保留，暂不拆分每条经历 |
| 分享 Token、密码哈希、到期、撤销 | D1 | 强一致授权读取，不依赖 KV 缓存 |
| 未来个人资料、履历条目、版本 | D1 | 后续迁移建立实体 |
| 未来 Agent 凭据、授权与审计 | D1 | 凭据仅存不可逆摘要 |
| 缓存、非关键临时状态 | KV（可选） | 缓存失效不影响权限与正确性 |
| 附件、头像、导出产物 | R2（未来） | 本阶段只预留资源引用模型 |

**重要约束**：禁止缓存授权判定结果作为唯一依据。撤销、到期、密码保护和访问次数上限必须以权威存储/原子操作为准。

### 3.2 兼容现有架构

保留 `API → Service → Repository` 分层；只替换 Repository 的持久化实现并注入 `env.DB`。不让 Renderer、Adapter、Domain 直接访问 D1。迁移期使用单独的 KV 读取工具，不在每次正常请求中长期双读。

## 4. D1 初始表结构（建议）

使用 D1 SQLite；所有时间统一为 Unix 毫秒 INTEGER，避免时区解析歧义。保留业务 ID 和 token 的原值；JSON 列保存完整数据，避免 `extras` 丢失。

```sql
CREATE TABLE IF NOT EXISTS resumes (
  id TEXT PRIMARY KEY,
  schema_version INTEGER NOT NULL DEFAULT 1,
  resume_json TEXT NOT NULL CHECK (json_valid(resume_json)),
  presentation_json TEXT NOT NULL CHECK (json_valid(presentation_json)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_resumes_updated_at ON resumes(updated_at DESC);

CREATE TABLE IF NOT EXISTS shares (
  token TEXT PRIMARY KEY,
  resume_id TEXT NOT NULL,
  password_hash TEXT,
  expires_at INTEGER,
  revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0,1)),
  presentation_json TEXT NOT NULL CHECK (json_valid(presentation_json)),
  label TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER,
  legacy_json TEXT CHECK (legacy_json IS NULL OR json_valid(legacy_json))
);
CREATE INDEX IF NOT EXISTS idx_shares_resume_id ON shares(resume_id);
CREATE INDEX IF NOT EXISTS idx_shares_created_at ON shares(created_at DESC);

CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS migration_imports (
  source_key TEXT PRIMARY KEY,
  source_sha256 TEXT NOT NULL,
  imported_at INTEGER NOT NULL,
  result TEXT NOT NULL
);
```

**暂不对 `shares.resume_id` 设置强制外键**：现有业务允许简历删除后分享保留、成为悬空分享；强制外键会改变语义或阻止导入。后续可改成软删除简历并引入 FK，须另立需求。

**扩展字段处理**：旧分享记录可能含有未列出的字段；`legacy_json` 保留原始 JSON。读取时从标准列还原并兼容未知字段。建议后续定义明确的 `Share` schema 和迁移版本。对于简历，迁移时应保存原始 `resume`/`presentation` JSON；正常业务写入仍遵循现有 `sanitizeCanonical` 规则。

## 5. API 与 Repository 兼容策略

保持以下路由和返回结构：

- `GET/POST /api/resumes`；`GET/PUT/DELETE /api/resumes/:id`
- `GET /api/resumes/:id/mofang`；`GET /api/resumes/:id/project`
- `GET/POST /api/shares`；`PATCH/DELETE /api/shares/:token`
- `/admin/preview/:id`、`/s/:token`、`/s/:token/unlock`

建立 `d1ResumeRepository(db)` 和 `d1ShareRepository(db)`，对 Service 暴露与旧 Repository 一致的 `get/save/list/remove` 等接口。注意：`list()` 的排序、缺失数据行为、错误码、公开链接 `href` 构造和 `inherit` 展示配置必须通过回归测试锁定。

并发写入使用 `revision` 乐观锁（例如 `UPDATE ... WHERE id=? AND revision=?`），避免 Agent 接入后发生静默覆盖。初期可在 Service 内兼容旧 API，但应逐步暴露冲突错误 `409`。

## 6. 迁移执行流程

### 6.1 准备

1. 冻结迁移基准 Git commit、备份 KV 命名空间中所有 `resume:*` 和 `share:*` 数据（完整分页）。
2. 备份文件保存在受限位置，记录总数、每个 key 的 SHA-256 和导出时间；不得提交 Git。
3. 创建 D1 数据库和独立预发布环境；在 Wrangler 中增加 `[[d1_databases]]` 绑定 `DB`，保留 `RESUME_KV`。
4. 应用 SQL schema migration；准备一次性导入脚本和校验脚本。

### 6.2 数据导入

1. 分页读取 KV，不依赖 `resume:index`/`share:index`。
2. 每条 JSON 做语法校验、必需字段校验和 ID/token 校验；错误项进入异常清单，不静默丢弃。
3. 通过 D1 预编译语句导入，按 `source_key + source_sha256` 实现可重复执行和可审计；不要用会误覆盖新数据的无条件 `INSERT OR REPLACE`。
4. 保留原时间戳、密码哈希、token、revoked、expiresAt、presentation 覆盖和 extras。
5. 对悬空分享原样导入并标记在核验报告中，不自动删除。

### 6.3 切换（推荐短暂维护窗口）

1. 在预发布环境跑完整迁移及回归测试。
2. 生产进入只读维护状态：禁止新增/编辑/删除简历、创建/修改/撤销分享；公开访问可按维护策略继续使用旧 KV，但需避免跨库授权状态不一致。
3. 从 KV 做最终增量核对/导入，重新校验数据数量和哈希。
4. 部署 D1 Repository 版本，所有业务读写切至 D1；`RESUME_KV` 暂时保留作只读备份来源。
5. 逐项进行冒烟测试后恢复写入。

**不建议未经设计就长期双写 KV+D1**：缺少跨存储事务，可能出现一边成功一边失败。若要求零停机，需要另做变更日志、幂等重放和冲突解决设计。

## 7. 校验与验收

| 检查项 | 通过标准 |
|---|---|
| 记录总数 | KV 与 D1 简历数、分享数一致；异常项逐条解释 |
| 内容一致性 | 标准化对比 JSON，`extras.mofang`、展示配置、原始时间戳无损 |
| 分享有效性 | 所有旧 `/s/:token` 可按原规则访问；撤销/过期/密码状态不变 |
| 安全边界 | 未登录无法访问管理 API；访客无法借查询参数绕过分享配置 |
| 兼容性 | 魔方 JSON 导入/导出与原生项目 JSON 往返测试通过 |
| 回归测试 | `npm test` 全部通过，新增 D1 Repository 集成测试 |
| 并发控制 | 同时更新同一简历不会静默覆盖 |
| 可恢复性 | 可在预发布环境从备份完整恢复并重复验证 |

特别覆盖：空库、超大 JSON、中文/emoji、损坏 JSON、同名不同 ID、已撤销分享、已过期分享、旧密码哈希、孤儿分享、分页超过 1000 条、重复导入、部分导入失败、删除后重新创建同 ID。

## 8. 回滚与数据安全

- **切换前**：直接恢复旧 Worker + KV，D1 导入可丢弃重做。
- **切换后且尚未发生新写入**：可回滚到旧 Worker + KV。
- **切换后已经产生 D1 新写入**：**禁止直接回滚**，否则会丢失新增简历、分享撤销等关键变更。须先停写，导出 D1 新增/变更记录，回放到 KV 并验证（或修复 D1 后继续使用）。
- 备份需要加密和访问限制；迁移日志不得记录简历正文、明文密码、Token 完整值或敏感个人信息。
- 迁移期间保留原 KV，完成稳定观察和恢复演练后再决定归档/清理。

## 9. 为未来功能预留的设计（本阶段不建空表）

建议在后续阶段按需引入：

- `profiles`：个人主体；`profile_items`：经历、项目、技能等可复用事实，支持来源、可见性与核验状态。
- `resume_versions`：不可变快照；`resume_item_refs`：引用个人事实的来源关系。
- `share_access_events`：访问审计；`share_limits`：限制与计数（必须使用原子更新）。
- `agent_credentials` / `agent_scopes` / `agent_audit_logs`：Agent 凭据、最小权限、审计。
- `assets`：R2 文件引用、归属、访问级别、校验和。

原则：**Profile 是事实源，Resume 是选材和表达，Resume Version 是发布快照，Share 是访问授权。** 不将魔方 JSON 作为内部主模型；Adapter 保持独立。

## 10. 代码改动范围建议

**新增**：`migrations/0001_initial.sql`、`src/repositories/d1/resumes.js`、`src/repositories/d1/shares.js`、`scripts/export-kv.*`、`scripts/import-d1.*`、`scripts/verify-migration.*`、D1 集成测试。

**修改**：`wrangler.toml`（增加 D1 绑定）、`src/worker.js`（Repository 依赖注入）、相关 Service 构造和文档。

**尽量不动**：`src/renderer/*`、`src/adapters/*`、`src/schema/presentation.js`、`public/*`。只有测试证明现有格式存在兼容问题时才调整。

## 11. 推荐开发任务顺序

1. **P0**：冻结现有 API 行为与测试样例；备份及校验工具。
2. **P0**：D1 schema 与 Repository 实现；D1 集成测试。
3. **P0**：一次性 KV→D1 导入、异常报告和数据一致性校验。
4. **P0**：预发布演练、维护窗口切换、回滚演练。
5. **P1**：生产观察、性能基准、备份恢复文档。
6. **后续阶段**：个人资料库与版本模型；Agent API/MCP；PDF/HTML 导出；增强分享管理。

## 12. 关键决策与建议

- **数据库**：D1 为权威存储，KV 不再作为核心业务真相。
- **迁移模式**：短暂只读切换优先于长期双写。
- **数据模型**：先以 JSON 列保存 Canonical，后续再拆个人资料实体；避免一次迁移同时重写业务语义。
- **分享**：保持 Token 和旧规则不变；暂不强加外键，保留悬空分享语义。
- **版本**：先预留 `revision`，后续再引入不可变 `resume_versions`。
- **安全**：分享权限实时查 D1；API/Agent 认证另行设计；对现有内存限流进行后续专项修复。

**完成标准**：业务功能不变、数据无损、可回滚、D1 成为唯一核心写入源；为下一阶段开发提供稳定存储边界。
