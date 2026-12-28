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
