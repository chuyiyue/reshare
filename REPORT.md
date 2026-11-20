# KV → D1 Phase 1 报告

代码批，未上线。没有创建 D1，没有 `wrangler deploy`，没有读写线上 KV。

## 做了什么

- `migrations/0001_initial.sql`：`resumes`、`shares`、`schema_migrations`、`migration_imports` 四表和方案里的三个索引。时间是整数毫秒。JSON 列带 `json_valid`。`shares.resume_id` 没有外键。
- `src/repositories/d1/resumes.js`、`src/repositories/d1/shares.js`：与 KV Repository 相同的 `get/save/list/remove`（分享没有 `remove`）。简历 `save` 用一条 `INSERT … ON CONFLICT` 把 `revision` 从 1 递增。分享标准列以外的字段进 `legacy_json`，`get` 再合并回来。`presentation` 原样保存，`inherit` 不会被归一成 classic/paper。
- 简历文档的解析抽到 `src/repositories/resume-doc.js` 的 `asDoc`，KV 和 D1 共用。分享的公开形状和缺省 `inherit` 仍是 `src/repositories/shares.js` 里的那一份。
- `resumeService(kv)` / `shareService(kv)` 不变。第二个参数 `{ db }` 时只用 D1。`src/worker.js` 在 `env.DB` 存在时传入 D1，否则仍把 `RESUME_KV` 交给原来的服务。一次构造只选一个仓库，不双读。
- `scripts/export-kv.mjs`：按 cursor 把 `resume:` / `share:` 全部翻完，写出 JSONL 备份和每 key 的 SHA-256 清单。凭据只读 `CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`、`RESUME_KV_NAMESPACE_ID`（及同义的 `CF_*` / `KV_NAMESPACE_ID`）。也接受 wrangler/JSON/JSONL 文件。标准输出不打正文、完整 token、密码哈希。
- `scripts/import-d1.mjs`：备份 → SQL + 报告。坏 JSON、id/token 不一致、索引 key 进异常清单，不静默丢掉。`migration_imports.source_key + source_sha256` 相同则跳过，不同则冲突且不覆盖。悬空分享照常导入并在报告里标 `ORPHAN_SHARE`。线上执行留给 `wrangler d1 execute --file`。
- `scripts/verify-migration.mjs`：备份对生成的 SQL（在临时 sqlite 里套上 schema）或对 D1 JSON 导出，输出总数和逐条哈希是否一致。
- `wrangler.toml` 增加 `[[d1_databases]]`，binding `DB`，`database_id` 为 `REPLACE_AFTER_D1_CREATE`。`RESUME_KV` 未改。
- README 数据存储一节加了一句，链到 `docs/kv-to-d1-migration-plan.md`。方案文档随本批提交。

测试垫片在 `tests/helpers/d1-shim.js`，用 Node 内置 `node:sqlite` 实现 `prepare/bind/run/all/first/batch`，并执行真实的 `migrations/0001_initial.sql`。没有新的 npm 依赖。

## 测试结果

`npm test`（`node --test tests/*.test.js`）：**77 通过，0 失败**。

基线 63 条仍全部通过。新增 14 条：

- 10 条 D1 / schema / 依赖注入（空库、中文和 emoji、约 10 万字 JSON、`extras.mofang`、revision 并发递增、删除后同 ID 重建、损坏 JSON、已撤销和已过期分享、旧 SHA-256 与 PBKDF2 原样保留、孤儿分享、`legacy_json`、batch 回滚）。
- 4 条迁移脚本（分页导出、凭据不进错误信息、重复导入跳过、哈希冲突不覆盖、悬空分享、校验报告、CLI 标准输出不泄露正文 / token / 密码哈希）。

## 与方案的偏差

- `schema_migrations` 只建表，不插入 version 1。方案第 4 节的 SQL 没有这条 INSERT，本批照抄，避免和方案文本分叉。应用迁移时还需要补记版本。
- 生成的导入 SQL 没有 `BEGIN/COMMIT`。每条 `INSERT … SELECT … WHERE NOT EXISTS` 自己幂等，重复执行不会覆盖。D1 的 `wrangler d1 execute --file` 往往已经在事务里，再写 `BEGIN` 会失败。
- 简历表没有 `legacy_json`。文档顶层的未知字段不会写入列，报告里用 `UNKNOWN_DOC_FIELDS` 列出字段名。若没有 `presentation` 对象，顶层的 `theme` / `layout` 等会折进 `presentation_json`（`FOLDED_DOC_PRESENTATION`），这样和 KV `asDoc` 在缺 presentation 时读顶层主题的行为一致。
- 导入写入原始 `resume` / `presentation` JSON，不调用 `sanitizeCanonical`。业务 `save` 和 `get` 仍走 `asDoc`，读出来时超长字符串会按现有规则截断，列里的原文还在。这是方案第 4 节「迁移留原文、正常写入仍 sanitize」的分工。
- `list` 按 `id` / `token` 升序，对齐 KV 的字典序列举，没有改成 `updated_at DESC`。`updated_at` / `created_at` 索引仍按方案创建。
- `wrangler.toml` 多写了 `database_name = "reshare"` 和 `migrations_dir = "migrations"`。Wrangler 绑定需要名字；占位 id 还不能建库。
- D1 的 `get`/`save` 返回值带 `revision`。KV 路径不带。Service 没有做乐观锁，冲突 409 留到后面。
- 分享 `revoked` 在列里是 0/1，`get` 还原成布尔，和现在 KV JSON 里的 `true`/`false` 一致。
- 审计报告文件含 source key，否则异常行无法指认。报告和标准输出都不含简历正文、密码哈希。标准输出里的 key 会打码。这些文件不能提交。
- 选择仓库发生在每次 `fetch` 构造服务时，不是进程启动时只构造一次。Cloudflare 的 `env` 按请求传入。构造时二选一，请求处理过程中不读另一个存储。
- 分享对象缺少 `createdAt` 时，D1 `save` 用 `Date.now()` 满足 `NOT NULL`。现有 `shareService.create` 总会写入 `createdAt`。
- `docs/architecture.md` 仍写着刻意未做 D1。本批按要求只改了 README 的数据存储一节。
- 工作区里未跟踪的 `docs/deployment.md`、`BRIEF.md`、`grok-run.log` 没有提交。部署笔记里有线上简历 key，不属于这次代码批。

## 下一批还差什么

方案第 11 节 P0 的第 4 项还没做：预发布演练、维护窗口、切换和回滚演练。

1. 创建预发布 D1 和生产 D1，把 `REPLACE_AFTER_D1_CREATE` 换成真实 `database_id`，并给 `schema_migrations` 记上 version 1。
2. 在预发布用 `export-kv.mjs --api` 做全量分页备份（脚本没有对线上 KV 跑过），核对总数后再 `import-d1.mjs`，人工执行 `wrangler d1 execute --file`，然后 `verify-migration.mjs`。
3. 短只读窗口里做最终增量导入和哈希核对，部署这份 Worker，冒烟 `/api/resumes`、`/api/shares`、`/s/:token`。切换前不要双写。
4. 演练回滚：切换后如果还没有新的 D1 写入，可以回到只读 KV 的旧 Worker；已经有新写入就不能直接回滚。
5. Service 层的 revision 乐观锁和 409 还没接。Renderer、adapter、presentation、公开页本批没有改。
