import { shareRepository } from "../repositories/shares.js";
import { d1ShareRepository } from "../repositories/d1/shares.js";
import { resolvePresentation } from "../schema/presentation.js";
import { hashPassword, verifyPassword } from "../share/security.js";
import { ShareError } from "../domain/errors.js";
import { shareHref } from "../share/urls.js";

function inheritToken(v) {
  return v === null || v === undefined || v === "" || v === "inherit";
}

export function presentationOverrideFromBody(body) {
  const raw = body?.presentation ? { ...body, ...body.presentation } : body || {};
  const out = {};
  for (const k of ["layout", "layoutVariant", "theme", "orientation"]) {
    out[k] = inheritToken(raw[k]) ? "inherit" : raw[k];
  }
  if (raw.themeOverrides && typeof raw.themeOverrides === "object") out.themeOverrides = raw.themeOverrides;
  return out;
}

export function parseExpiry(body, now = Date.now()) {
  if (body.expiresAt === null || body.expiresAt === "never" || body.ttl === "never") return { expiresAt: null };
  if (body.expiresAt != null && body.expiresAt !== "") {
    const expiresAt = Number(body.expiresAt);
    if (!Number.isFinite(expiresAt)) throw new ShareError("SHARE_INVALID_EXPIRY", "expiresAt 无效", 400);
    return { expiresAt };
  }
  if (body.ttlSec != null && body.ttlSec !== "") {
    const sec = Number(body.ttlSec);
    if (!Number.isFinite(sec) || sec <= 0) throw new ShareError("SHARE_INVALID_EXPIRY", "ttl 无效", 400);
    return { expiresAt: now + sec * 1000 };
  }
  return undefined;
}

export function shareService(kv, opts) {
  const repo = opts?.repo || (opts?.db ? d1ShareRepository(opts.db) : shareRepository(kv));
  return {
    get: (token) => repo.get(token),
    list: (ids, origin) => repo.list(ids, origin),
    publicShare: (s, origin) => repo.publicShare(s, origin),
    href: (token, origin) => shareHref(origin, token),
    resolvePresentation,
    presentationOverrideFromBody,
    async create(body, exists) {
      if (!exists) throw new ShareError("RESUME_NOT_FOUND", "简历不存在", 400);
      const token = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
      const passwordHash = body.password ? await hashPassword(body.password) : null;
      const exp = parseExpiry(body);
      const share = {
        token,
        resumeId: exists.id,
        presentation: presentationOverrideFromBody(body),
        passwordHash,
        expiresAt: exp ? exp.expiresAt : (body.expiresAt ?? null),
        createdAt: Date.now(),
        revoked: false,
        label: body.label || "",
      };
      await repo.save(token, share);
      return share;
    },
    async patch(token, body) {
      const s = await repo.get(token);
      if (!s) throw new ShareError("SHARE_NOT_FOUND", "不存在", 404);
      if (s.revoked) throw new ShareError("SHARE_REVOKED", "已撤销，不能改", 400);
      if (body.resumeId) s.resumeId = body.resumeId;
      if (body.label != null) s.label = body.label;
      if (body.presentation || body.theme != null || body.layout != null || body.orientation != null) {
        s.presentation = presentationOverrideFromBody(body);
      }
      if (body.clearPassword) s.passwordHash = null;
      else if (body.password) s.passwordHash = await hashPassword(body.password);
      const exp = parseExpiry(body);
      if (exp) s.expiresAt = exp.expiresAt;
      await repo.save(token, s);
      return s;
    },
    async revoke(token) {
      const s = await repo.get(token);
      if (!s) throw new ShareError("SHARE_NOT_FOUND", "不存在", 404);
      s.revoked = true;
      await repo.save(token, s);
      return s;
    },
    async verifyUnlock(share, password) {
      if (!share.passwordHash) return true;
      return verifyPassword(password || "", share.passwordHash);
    },
  };
}
