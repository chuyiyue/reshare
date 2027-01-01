# Reshare (Magic Resume base)

This repository's `main` is based on a fork of
[JOYCEQL/magic-resume](https://github.com/JOYCEQL/magic-resume)
(魔方简历), upstream commit eec8f9300aba8425fef94201b2838096438b9bcc
(v2.0.15). A GitHub fork is kept at chuyiyue/magic-resume for upstream
sync; in this repo the upstream is the `upstream` git remote.

The previous Reshare implementation (single-admin resume management and
secure sharing on Cloudflare Workers + D1) is preserved unchanged on
branch `legacy/reshare-v1` (47714a9effeef70fb8920a083a919c8d83fc2ee7).
Its capabilities (single admin, D1 storage, multiple resumes, share
token/password/expiry/revoke, `/s/:token`) will be re-added on top of
this base in small steps, reusing the legacy implementation.

Upstream GitHub Actions workflows were removed in this repo so pushing
`main` never auto-deploys. Production (reshare.onw.workers.dev) still
runs the legacy implementation until an explicit cutover.

License: Apache 2.0 with the upstream additional non-commercial use
restriction (see LICENSE). Personal non-commercial use only; commercial
use, paid/profit-generating services (SaaS/PaaS), enterprise commercial
operations, resale and secondary commercial development are prohibited
without authorization from the upstream author.

## Phase 1 status (2026-12-28)

Re-added on the Magic base, reusing legacy logic and schema:
single-admin login (yr_admin cookie, login throttle), D1 resumes/shares
(legacy migrations, placeholder database_id until cutover), share
token/password/expiry/revoke, public `/s/:token` rendering with the 9
Magic templates, admin page at `/reshare` (save editor resume to D1,
manage shares). PDF export no longer calls api.magicv.art: it posts to
own `/api/reshare/generate-pdf` (501 until an own rendering service is
configured) and falls back to local browser print (text PDF).
Production cut over 2026-12-28 with Roye approval: worker reshare on
OnSaas binds production D1 and the existing ADMIN_PASSWORD/SESSION_SECRET
secrets; existing resume_json rows were converted to Magic ResumeData
with scripts/convert-legacy-resumes.py (idempotent, original canonical
kept under _legacyCanonical; pre-cutover D1 backup on hwsg). Rollback:
legacy/reshare-v1 branch and the previous production deployment.

## Release version (date-based)

Reshare's own release version is date-based: `YY.MM.DD.x` in
Asia/Singapore time, where x is the nth successful production deploy that
day (from 1, no zero padding), derived from git tags `vYY.MM.DD.*`.
`scripts/deploy-release.mjs` injects it as the single source of truth
into the Vite build (`VITE_APP_VERSION`, shown on `/reshare` without the
v prefix) and the Worker vars `APP_VERSION` / `APP_COMMIT` /
`APP_DEPLOYED_AT` (reported by `GET /api/reshare/health` together with
`upstreamVersion`), deploys with the Cloudflare Worker `--tag
vYY.MM.DD.x`, and pushes the git tag only after a successful deploy, so
dev/preview builds (which show `dev`) never claim a number.
`package.json` "version" stays at the upstream Magic Resume baseline
2.0.15 and is never rewritten to a date string; the non-commercial
restriction above is unchanged.
