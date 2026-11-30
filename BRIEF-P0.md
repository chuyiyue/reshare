# Reshare 管理后台 P0 · 开发简报（待 Roye 点头后派 Grok@loop2）

依据：docs 方案《Reshare 管理员操作面板完整设计方案 v1.0》（2026-11-20，Roye 提供）P0 章节。
基线：main c7589f4（KV→D1 Phase 1 已合并、生产已切换 D1），npm test 77/77。
分支：feat/admin-panel-p0（从 main 开）。

## 已核实的前提（不用再论证）
- 生产 D1 已是权威源（Worker 绑定 DB 实查过），KV 只读备份；回滚路径在 docs/deployment.md。
- 现行后台是原生 JS：public/admin.html+js/admin.js（列表/分享）、edit.html+js/edit.js（表单编辑）、css/admin.css；路由 /admin、/admin/e/:id、/admin/preview/:id 由 worker.js 直出 asset；/api/meta 给布局/主题/画布元数据。
- 现有 API：/api/resumes CRUD、/api/shares、/api/import、/api/preview、导出 mofang/project。D1 resumes 表有 revision 列（Repository 已递增，Service 未做冲突校验）。
- 单管理员 Cookie 会话不变；不引入 users 表（设计图里的 users 是示意，以方案 MD 为准：单管理员）。

## 本批范围（方案 P0）
### 后端
1. migrations/0002_profiles.sql（增量，不动现有表结构语义）：
   - profiles(id TEXT PK, data_json, created_at, updated_at) — 单管理员一行，data 存基础资料 canonical 片段。
   - profile_entries(id TEXT PK, type, title, content_json, lang, tags_json, sort, agent_readable INTEGER 默认 0, created_at, updated_at)。
   - resume_entry_links(resume_id, entry_id, mode snapshot, sort, PK(resume_id, entry_id))。
   - ALTER resumes ADD status TEXT NOT NULL DEFAULT 'active'（active/archived）；schema_migrations 记 v2。
2. API（全部走现有 requireAdmin）：
   - GET/PUT /api/profile；GET/POST /api/profile/entries；GET/PUT/DELETE /api/profile/entries/:id（DELETE 软删或直删二选一，报告里说明）。
   - POST /api/resumes/:id/duplicate：复制内容+presentation，新 id，不复制分享，status=active。
   - 归档：PATCH /api/resumes/:id {status} 或专用 /archive、/restore；list 默认只回 active，?status=archived/all 可查。
   - 保存冲突：PUT /api/resumes/:id 接受可选 revision（D1）/updatedAt（KV 路径）；带了且与现值不符 → 409 RESUME_CONFLICT，不带保持旧行为（兼容现有测试与调用）。
   - POST /api/resumes/from-profile：{entryIds, lang?, headline?} → 按条目组装 canonical（快照语义）建简历并写 links。
3. D1/KV 双路径：新实体只要求 D1 实现（生产已在 D1）；KV 路径下 profile API 返回 501 PROFILE_REQUIRES_D1 并在报告说明，不要为 KV 再写一套。

### 前端（public/，保持原生 JS、无框架、无构建）
4. 后台壳：左侧导航 224px（可折叠 64px）五入口：我的简历 /admin/resumes、个人资料 /admin/profile、分享管理 /admin/shares、AI 与 API /admin/integrations、系统设置 /admin/settings。worker.js 对 /admin/<section> 统一回 admin.html（需登录），前端按路径渲染对应视图；/admin 重定向 /admin/resumes；旧 /admin/e/:id、/admin/preview/:id 保持可用。
5. 我的简历：搜索、状态筛选（全部/草稿状态以现有数据为准，不造假状态）、列表/网格切换；每项名称/用途/布局/更新时间 + ··· 菜单（预览/复制/重命名/导出/分享/归档/删除到回收站语义=归档，删除沿用现有 DELETE 并二次确认）；新建四入口（从资料创建/空白/复制/导入 JSON 走现有 /api/import 预览确认流）。
6. 编辑器（核心）：三栏 — 左内容区（模块列表，点开原位编辑字段；模块可加/隐藏/排序，排序用拖拽或上下按钮均可，报告说明；经历类条目可增删改排序）、中预览（iframe 用 /api/preview 或 /admin/preview 同源渲染，缩放/适应宽度）、右样式面板（页内标签 样式/模板/页面：布局四选、主题四选+主题色、字体/字号/行距（Presentation 已有字段范围内的）、A4 横竖/页边距若 Presentation 支持）。顶栏：返回、名称可编辑、保存状态（编辑中/保存中/已保存/失败可重试）、撤销重做（沿用现有 edit.js 的 Undo 若可复用）、预览、导出、发布按钮 P0 先不出现（版本是 P1，不许假按钮）。
   - 自动保存：防抖 ~1s PUT，带 revision；409 时停自动保存并明确提示冲突，不覆盖。
7. 个人资料：顶部标签（基本信息/工作经历/项目经历/教育经历/技能与证书/其他），条目紧凑列表 + 原位展开编辑，走新 API；基本信息对应 profiles.data。
8. 分享管理：表格（名称/关联简历/状态由 revoked+expiresAt 计算/到期/创建时间），筛选 全部/有效/已过期/已撤销；创建走现有 POST /api/shares（抽屉或弹窗），成功显示完整链接+复制；撤销/改密码/改到期走现有 PATCH/DELETE。固定版本/访问次数是 P1，本批不出现。
9. AI 与 API：只放真实说明与 P2 预告（无假按钮、无假 Key 列表）。
10. 系统设置：真实内容 — 系统信息（/api/meta + 版本）、绑定状态（显示 DB/KV 已配置，来自 meta 或新增 /api/system/status 只回布尔）、外观（后台深/浅色切换，即时生效、本地保存）、会话（退出登录）、默认布局/主题偏好（本地保存并在新建时套用）。改管理员密码本批不做（密码是 Worker secret，页面明示去 Cloudflare 改，不许假表单）。
11. 视觉按方案 §3：克制工具风、细线分隔、卡片只用于简历缩略项；不套娃、不侧栏套侧栏；菜单项无边框（危险项只红字）；深色模式简历纸张保持真实主题色。

## 红线
- 不部署、不动线上 D1 数据（0002 只写文件，远程执行等下一批指令）；不改公开页 /s/:token 行为与渲染输出；不动 adapters/renderer 语义（预览定位 stretch：能做就做、做不了报告说明，不许为它改公开渲染结构）。
- 旧 77 条测试全过 + 新增测试（profile CRUD、duplicate、archive、409、from-profile 组装、0002 在 node:sqlite 垫片执行）。
- 零新增依赖、无构建步骤（保持原生静态资源）。
- 完工：npm test 全绿、commit（中文）、push origin feat/admin-panel-p0、REPORT-P0.md（做了什么/偏差/测试数字/截图或页面清单/下一批 P1 衔接点）。
