# Reshare KV→D1 Phase 1 · 第一批（代码批，不上线）

仓库：/data/workspace/reshare-d1，分支 feat/kv-to-d1-phase1（已建好，基于 main 12b0b46）。
方案全文：docs/kv-to-d1-migration-plan.md（已放入仓库，本批随代码一起提交）。

## 已核实的基线（不用重新论证）
- `npm test` 基线 63 条全过，完工后必须仍全过 + 新增测试全过。
- 现行 Repository：src/repositories/resumes.js（get/save/remove/list，kv.list 分页 prefix resume:、跳过 resume:index，get 走 asDoc→sanitizeCanonical/normalizePresentation，损坏 JSON 返回 null）；src/repositories/shares.js（get/save/list/publicShare，无 remove；DELETE /api/shares/:token 是 service 层 revoke 软撤销，不是删除）。
- Service 构造：resumeService(kv)/shareService(kv) 内部各自构造 KV Repository；现有测试以 fake KV 调用这两个函数，**签名必须向后兼容**。
- 分享对象现行字段：token/resumeId/presentation/passwordHash/expiresAt/createdAt/revoked/label（+旧记录可能有 theme 等未知字段）；创建时**没有 updatedAt**。简历 doc：id/schemaVersion/createdAt/updatedAt/resume/presentation。
- 密码哈希：PBKDF2 + 旧 SHA-256 兼容在 src/share/security.js，迁移层不碰、不重新哈希。

## 本批范围（方案 §11 的 P0 第 1–3 项的代码部分）
1. `migrations/0001_initial.sql`：按方案 §4 建 resumes/shares/schema_migrations/migration_imports 四表与索引。shares.resume_id **不加外键**（保留悬空分享语义）；时间全 INTEGER 毫秒；JSON 列带 json_valid CHECK。
2. `src/repositories/d1/resumes.js` + `src/repositories/d1/shares.js`：与 KV 版**同接口同行为**（含 list 排序与摘要字段、publicShare 输出形状、resumeMissing 逻辑、presentation 缺省 inherit 补齐、损坏/缺失行为）。差异点：
   - resumes.save 写 revision（新行 1、更新 +1，原子递增），doc 返回值带 revision；本批不改 Service API、不强制乐观锁校验（409 留后续），但 SQL 层递增必须做对。
   - shares.save 把标准列之外的未知字段存 legacy_json；get 时合并还原，未知字段不丢。presentation_json 存完整 presentation 对象。
   - resumes resume_json 存 sanitizeCanonical 后的 resume、presentation_json 存 normalizePresentation 后对象；get 复用现有 asDoc 等价逻辑（可从 KV 版导出复用，不要复制粘贴两份实现，能抽共享就抽）。
3. 依赖注入：worker.js 改为 env.DB 存在时用 D1 Repository、否则 KV（**构造期二选一，不是逐请求双读**）。实现方式自选（如 service 增加可选 repo 参数），但 resumeService(kv)/shareService(kv) 旧调用必须照常工作。
4. 迁移工具（scripts/，纯 Node、零新增依赖）：
   - `scripts/export-kv.mjs`：从 KV REST API 或 wrangler 输出文件读入都可设计，但必须分页枚举 resume:/share: 全部 key，输出 JSONL/JSON 备份 + 每 key SHA-256 清单；凭据只从环境变量读，禁止写进代码/日志；日志不打印简历正文、完整 token、密码哈希。
   - `scripts/import-d1.mjs`：输入备份文件，生成可审计的导入结果：逐条校验 JSON/必需字段/id-token 一致性，异常进异常清单不静默丢弃；用 migration_imports 的 source_key+source_sha256 做幂等（重复导入跳过已导入且哈希相同者，哈希不同报冲突不覆盖）；悬空分享原样导入并在报告中标记；保留原 createdAt/updatedAt/expiresAt/revoked/passwordHash/presentation/extras。实际写 D1 走 wrangler d1 execute --file 生成的 SQL 或 D1 API 二选一，脚本本身先实现「备份→SQL 文件+报告」的离线可测部分，线上执行留人工步。
   - `scripts/verify-migration.mjs`：对比备份与导出的 D1 数据（可先支持备份 vs SQL/JSON 导出文件），输出总数/逐条哈希一致性报告。
5. 测试：新增 D1 Repository 集成测试。测试垫片用 Node 内置 node:sqlite（本机 v22.23 已验证可用）实现 D1 风格 prepare/bind/run/all/first/batch 接口，真正执行 migrations/0001_initial.sql。覆盖方案 §7 特别项中与 Repository/导入相关的：空库、中文/emoji、超大 JSON、已撤销/已过期分享、旧哈希原样保留、孤儿分享、重复导入幂等、删除后同 ID 重建。原 63 条测试不许改行为。
6. wrangler.toml：加 [[d1_databases]] 绑定 DB，database_id 先占位 "REPLACE_AFTER_D1_CREATE"，RESUME_KV 保留不动；**不要真的创建 D1、不要 wrangler deploy、不要碰任何线上资源**。
7. docs 更新：README 的数据存储一节补一句 D1 迁移进行中并链接方案文档即可，不要大改。

## 红线
- 不部署、不建线上 D1/KV、不改线上任何东西；不提交备份数据/真实简历/token。
- 不动 renderer/adapters/schema/presentation/public 的行为；发现兼容问题先在提交信息里说明，不要顺手改。
- 零新增 npm 依赖。
- 完工必须：npm test 全过、git commit（信息中文、说明做了什么）、**git push origin feat/kv-to-d1-phase1**（引擎分支必须推远端，参考仓库推送方式如直推失败用 gh）。
- 最后在仓库根写 REPORT.md：做了什么、测试结果数字、与方案的偏差及理由、下一批（预发布演练/建 D1/切换）还差什么。
