# Reshare 部署引导（onw 线上环境）

本文件记录现行线上环境 **onw** 的全部部署参数，供后续部署、KV→D1 迁移切换和回滚时照着执行。参数核实时间：2026-11-20（经 Cloudflare API 与 wrangler 只读核查）。

> 密码类 secret 只记名字，值永远不写进本文件、不进 git、不进日志。

## 1. 环境参数

| 项 | 值 |
|---|---|
| Cloudflare 账户名 | OnSaas |
| account_id | `22788d96116325ff531105e98c23bc95` |
| workers.dev 子域 | `onw` |
| Worker 名 | `reshare` |
| 线上地址 | https://reshare.onw.workers.dev |
| workers_dev | `true`（已启用，预览已开） |
| 入口 | `src/worker.js` |
| compatibility_date | `2025-09-01` |
| 最近一次部署 | 2026-11-20（管理后台 P0 上线），版本 `afb16de3-660d-4bc1-aa47-833d04ffc937`，代码 main `cab0181` |

wrangler 登录身份：hwsg 上的 freyue@outlook.com OAuth 会话。该机器有多个账户，非交互执行必须先指定账户，否则报错：

```bash
export CLOUDFLARE_ACCOUNT_ID=22788d96116325ff531105e98c23bc95
```

## 2. 静态资源（Assets）

| 项 | 值 |
|---|---|
| directory | `public` |
| binding | `ASSETS` |
| run_worker_first | `true` |
| html_handling | `none` |
| not_found_handling | `none` |

## 3. KV（已退为只读备份，2026-11-20 切换后不再写入）

| 项 | 值 |
|---|---|
| binding | `RESUME_KV` |
| namespace id | `904d3d264aa948f4ab88d61c60905e60` |
| 数据盘点（2026-11-20） | 共 13 个 key：2 份简历（`resume:cb66a0b2-d0a7-4f3d-9a4e-e9227cd227a1`、`resume:resume-fdf3c34e`）＋ `resume:index`；9 条分享 ＋ `share:index` |

注意：`wrangler kv key list` 对这个命名空间会假报空数组，盘点/校验一律以 Cloudflare API 的 keys 端点为准，不要信 CLI 的空结果。

## 4. D1（现行权威存储，2026-11-20 已切换）

| 项 | 值 |
|---|---|
| binding | `DB` |
| database_name | `reshare`（2026-11-20 已建） |
| database_id | `f1cd77ac-690a-40fd-b047-ebf39274ff6f`（已回填 wrangler.toml，分支提交 3896177） |
| migrations 目录 | `migrations/`（0001、0002 均已远程执行，schema_migrations 至 v2） |

切换已于 2026-11-20 完成：预发布 reshare-staging 冒烟与生产逐路径字节级一致后删除；生产部署后 6 条路径（/、/login、/api/resumes 未登录 401、过期分享 403、悬空分享 403、坏 token 404）与切换前基线全部 MATCH；Worker 绑定已实查含 DB（D1）与 RESUME_KV（保留只读备份）及两个 secret。备份在 hwsg /root/reshare-backup-20261120/（含最终导出与切换前后 parity 记录）。回滚纪律见第 7 节：D1 已有新写入后禁止直接回滚 KV 版。

## 5. Secrets（只记名字）

```bash
npx wrangler secret put ADMIN_PASSWORD    # 唯一管理员密码
npx wrangler secret put SESSION_SECRET    # 管理员 Cookie 签名
```

可选环境变量：`SESSION_TTL_SEC`（管理员会话秒数，默认 7 天）。

## 6. 部署步骤

```bash
npm test                                   # 63 条基线 + 新增测试，必须全过
export CLOUDFLARE_ACCOUNT_ID=22788d96116325ff531105e98c23bc95
npx wrangler deploy
```

部署后冒烟：

- `GET /` 返回私有占位页，不展示任何简历
- `GET /login` 可达；管理员登录后 `/admin` 正常
- 抽一条现有分享走 `/s/<token>`，密码/过期/撤销状态与部署前一致
- 分享链接域名跟请求 origin 走，不要硬编码 workers.dev 地址；改 Worker 名会换地址、旧链接不自动搬家

## 7. 回滚

- D1 切换前：直接部署回旧版本 Worker，数据仍在 KV，无损。
- D1 切换后且 D1 已有新写入：**禁止直接回滚**到 KV 版 Worker（会丢新写入与撤销记录）；先停写，把 D1 变更回放 KV 并校验，或修复 D1 后继续用 D1。
