# REPORT-P0 · 管理后台

分支 `feat/admin-panel-p0`，基线 `c7589f4`。未部署，未对线上 D1 执行 `0002`。

## 做了什么

- `migrations/0002_profiles.sql`：`profiles`、`profile_entries`（`deleted_at` 软删除）、`resume_entry_links`（`mode = snapshot`，无外键），以及 `resumes.status`（`active` / `archived`，默认 `active`）。`schema_migrations` 记版本 2。现有列语义未改。
- 资料 API：`GET/PUT /api/profile`，`GET/POST /api/profile/entries`，`GET/PUT/DELETE /api/profile/entries/:id`。没有 D1 时返回 `501 PROFILE_REQUIRES_D1`。表还没建时返回 `501 SCHEMA_OUTDATED`。没有 KV 资料存储。
- 简历：`POST /api/resumes/:id/duplicate`（新 id、`active`、不复制分享），`PATCH` 改 `status` / 名称，列表默认只回 `active`，`?status=archived|all` 可查。`list()` 的旧摘要形状不变，后台列表走 `adminList`。
- `PUT /api/resumes/:id`：带了 `revision`（D1）或 `updatedAt`（KV）且与现值不符时返回 `409 RESUME_CONFLICT` 且不写入。不带这两个字段时仍是后写覆盖。
- `POST /api/resumes/from-profile` 按条目组装 canonical 并写链接。编辑器另有 `POST /api/resumes/:id/apply-entries`，把选中条目追加到当前内容，避免覆盖未保存的本地修改。
- 后台壳五个入口：我的简历、个人资料、分享管理、AI 与 API、系统设置。`/admin` 与登录成功都到 `/admin/resumes`。`/admin/e/:id` 与 `/admin/preview/:id` 仍可用。公开 `/s/:token` 的行为与渲染未改，归档简历的旧分享仍然能打开。
- 编辑器三栏：模块表单、同源预览、样式 / 模板 / 页面。顶栏有返回、名称、保存状态、撤销重做、预览、导出。没有发布按钮。自动保存约 1 秒，带版本号；409 后停止自动保存，保留本地修改。
- 分享按 `revoked` 与 `expiresAt` 计算有效 / 已过期 / 已撤销。创建、改密码、改到期、撤销走现有分享 API。
- 系统设置读取 `/api/meta` 与 `/api/system/status`。外观和默认布局存在浏览器本地，新建时套用。退出登录走现有 `/logout`。

## 偏差

- 资料条目的删除是软删除（`deleted_at`）。列表和读取都跳过已删行，再删一次返回 404。简历本身的 DELETE 仍是硬删除，并有确认框。归档是简历的回收站。
- 行距和页边距不在 Presentation 里。`themeOverrides` 只有 `accentColor`、`fontSize`、`radius`、`fontFamily`、`primaryColor`；方向只有竖版 / 横版；纸张只有 A4。样式面板写明了这两项不能单独保存，没有做假控件。
- 条目顺序用上移 / 下移，没有拖拽。标准模块在纸上的顺序由布局决定，不能做渲染器会忽略的跨模块排序。自定义栏目可以上下移动。
- 隐藏模块会把内容放进 `resume.extras.admin.hidden` 并清空可见数组。技能、语言、证书、奖项、著作、教育、简介在空数组时会从纸上消失。经历和项目即使为空也会画「这一版还没写经历 / 项目」。联系方式为空时仍画「未放联系方式」。这是现有渲染器的行为，本批没有改它。
- 预览缩放只改 iframe 宽度（适应、75%、100%）。渲染器自己把纸宽封在竖版 820px、横版 1100px，所以 100% 不能再放大。点击预览按现有 `h2` 文案和页眉定位左侧模块，没有给公开 HTML 加 `data-section`。
- `featureFlags.autosaveEnabled` 仍是 `false`，旧元数据契约不变。新编辑器不读这个开关，固定自动保存。
- 简历筛选是使用中 / 已归档 / 全部。没有草稿 / 已发布，那是 P1 的版本状态。
- AI 与 API 只有说明和 P2 预告，没有密钥列表、创建按钮或连接测试。设置页写明密码是 Cloudflare 的 `ADMIN_PASSWORD`，没有改密码表单，也没有整库备份按钮。
- 个人资料条目的「复制」是再 POST 一条副本，没有单独的复制路由。

## 测试

`npm test`：**85/85 通过**（基线 77，新增 `tests/admin-p0.test.js` 8 条）。覆盖 0002 在 `node:sqlite` 垫片上执行、资料 CRUD 与软删除、简历复制、归档、D1 `revision` 409、KV `updatedAt` 409、无 D1 时资料 501、from-profile 快照与语言过滤、公开分享在归档后仍返回简历 HTML。

浏览器：本机 Chromium 连到仅内存的 Worker + D1 垫片（`127.0.0.1`，不是生产）。走完登录落到我的简历、空白创建、自动保存、刷新保留、预览与点击定位、409 后载入服务器版本、归档筛选、资料保存与从资料创建、快照不跟随后续资料修改、分享创建 / 公开页 / 撤销筛选、设置深色模式与系统信息、窄屏编辑 / 预览 / 样式切换、侧栏在 1280 以下收到 64px、旧 `/admin/e/:id` 仍能打开。截图留在当次检查的临时目录，没有放进仓库。

## 页面

- `/admin/resumes` 列表与网格
- `/admin/resumes/:id` 编辑器
- `/admin/profile` 基本信息与各类条目
- `/admin/shares` 分享表
- `/admin/integrations` 说明
- `/admin/settings` 账户、外观、备份说明、系统信息
- 仍保留 `/admin/e/:id`、`/admin/preview/:id`、`/s/:token`

## 下一批 P1

- 先备份再在远程 D1 执行 `0002`。本批只提交了迁移文件。
- 草稿 / 发布快照与版本历史。发布之后，编辑进新草稿，不直接改已发布快照。届时简历状态才能出现草稿 / 已发布。
- HTML 导出与 PDF 导出，并和预览对内容。
- 分享固定版本或跟随最新已发布版本、访问记录与次数限制。
- 若要真正藏起经历 / 项目 / 联系的空占位，需要改渲染器；那会碰到公开页输出，应单独做。
- 行距、页边距要进样式面板，先扩展 Presentation 再加控件。
