// Reshare API handlers (single admin, D1 resumes, share tokens).
// Logic ported from legacy Reshare services (branch legacy/reshare-v1):
// login throttle, share expiry/password/revoke semantics, cookie names.
import {
  ADMIN_COOKIE, clientIp, cookieClear, cookieSet, loginBlocked,
  makeAdminCookie, noteLoginFailure, noteLoginSuccess, readAdmin,
  shareCookieName, shareUnlocked, shareUnlockValue,
} from "./auth";
import { getEnv, publicShare, resumeRepo, shareRepo } from "./db";
import { hashPassword, newShareToken, verifyPassword } from "./security";

function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  });
}
async function bodyJson(req: Request): Promise<Record<string, unknown>> {
  try { return (await req.json()) as Record<string, unknown>; } catch { return {}; }
}
export function parseExpiry(body: Record<string, unknown>, now = Date.now()): number | null | undefined {
  if (body.expiresAt === null || body.expiresAt === "never" || body.ttl === "never") return null;
  if (body.expiresAt != null && body.expiresAt !== "") {
    const v = Number(body.expiresAt);
    if (!Number.isFinite(v)) throw new Error("expiresAt 无效");
    return v;
  }
  if (body.ttlSec != null && body.ttlSec !== "") {
    const sec = Number(body.ttlSec);
    if (!Number.isFinite(sec) || sec <= 0) throw new Error("ttl 无效");
    return now + sec * 1000;
  }
  return undefined;
}
export type ShareState = "ok" | "not_found" | "revoked" | "expired" | "password";
export function shareState(
  share: { revoked: number; expires_at: number | null; password_hash: string | null } | null,
  unlocked: boolean, now = Date.now()
): ShareState {
  if (!share) return "not_found";
  if (share.revoked) return "revoked"; // revoke wins over expiry (legacy rule)
  if (share.expires_at != null && now > share.expires_at) return "expired";
  if (share.password_hash && !unlocked) return "password";
  return "ok";
}

export async function handleReshareApi(request: Request, path: string): Promise<Response> {
  const env = await getEnv();
  const origin = new URL(request.url).origin;
  const method = request.method;

  if (path === "health" && method === "GET") {
    return json({
      status: "ok",
      version: env.APP_VERSION || "dev",
      commit: env.APP_COMMIT || "dev",
      deployedAt: env.APP_DEPLOYED_AT || "dev",
      upstreamVersion: "2.0.15",
    });
  }
  if (path === "login" && method === "POST") {
    const ip = clientIp(request);
    if (loginBlocked(ip)) return json({ error: "尝试过多，请稍后再试" }, 429);
    const body = await bodyJson(request);
    if (!env.ADMIN_PASSWORD || !env.SESSION_SECRET) return json({ error: "服务端未配置 ADMIN_PASSWORD/SESSION_SECRET" }, 503);
    if (body.password !== env.ADMIN_PASSWORD) {
      noteLoginFailure(ip);
      return json({ error: "密码不正确" }, 401);
    }
    noteLoginSuccess(ip);
    return json({ ok: true }, 200, { "Set-Cookie": await makeAdminCookie(env) });
  }
  if (path === "logout" && method === "POST") {
    return json({ ok: true }, 200, { "Set-Cookie": cookieClear(ADMIN_COOKIE) });
  }
  if (path === "session" && method === "GET") {
    return json({ admin: !!(await readAdmin(request, env)) });
  }

  if (path === "generate-pdf" && method === "POST") {
    // No own headless rendering service configured yet. The client falls
    // back to browser print (text PDF, ATS-parseable). Resume HTML must
    // never be sent to the upstream official api.magicv.art service.
    return json({ error: "自有 PDF 渲染服务未配置，已回退浏览器打印" }, 501);
  }

  // Public share read/unlock: /api/reshare/public/<token>
  const pub = path.match(/^public\/([0-9a-f]+)$/);
  if (pub && (method === "GET" || method === "POST")) {
    if (!env.DB) return json({ error: "D1 未绑定" }, 503);
    const token = pub[1];
    const share = await shareRepo(env.DB).get(token);
    if (method === "POST") {
      const body = await bodyJson(request);
      if (!share || share.revoked) return json({ error: "分享不存在或已撤销" }, 404);
      if (!(await verifyPassword(String(body.password || ""), share.password_hash))) {
        return json({ error: "密码不正确" }, 401);
      }
      return json({ ok: true }, 200, {
        "Set-Cookie": cookieSet(shareCookieName(token), await shareUnlockValue(env, token), 12 * 3600),
      });
    }
    const state = shareState(share, await shareUnlocked(request, env, token));
    if (state !== "ok") return json({ state }, state === "password" ? 401 : 404);
    const resume = await resumeRepo(env.DB).get(share!.resume_id);
    if (!resume) return json({ state: "not_found" }, 404);
    return json({
      state, label: share!.label,
      resume: JSON.parse(resume.resume_json),
      presentation: JSON.parse(resume.presentation_json || "{}"),
    });
  }

  // Everything below is admin-only.
  if (!(await readAdmin(request, env))) return json({ error: "未登录" }, 401);
  if (!env.DB) return json({ error: "D1 未绑定" }, 503);
  const resumes = resumeRepo(env.DB);
  const shares = shareRepo(env.DB);

  if (path === "resumes" && method === "GET") {
    const rows = await resumes.list();
    return json({ resumes: rows.map((r) => {
      const data = JSON.parse(r.resume_json);
      return { id: r.id, title: data.title || r.id, templateId: data.templateId || null,
        updatedAt: r.updated_at, revision: r.revision, status: r.status || "active" };
    })});
  }
  if (path === "resumes" && method === "POST") {
    const body = await bodyJson(request);
    const data = body.resume as Record<string, unknown> | undefined;
    if (!data || typeof data.id !== "string" || !data.basic) return json({ error: "简历数据无效" }, 400);
    await resumes.upsert(data.id, JSON.stringify(data),
      JSON.stringify({ templateId: data.templateId || null }));
    return json({ ok: true, id: data.id });
  }
  const resumeMatch = path.match(/^resumes\/(.+)$/);
  if (resumeMatch && method === "GET") {
    const row = await resumes.get(decodeURIComponent(resumeMatch[1]));
    if (!row) return json({ error: "不存在" }, 404);
    return json({ resume: JSON.parse(row.resume_json), revision: row.revision });
  }
  if (resumeMatch && method === "DELETE") {
    await resumes.remove(decodeURIComponent(resumeMatch[1]));
    return json({ ok: true });
  }
  if (path === "shares" && method === "GET") {
    return json({ shares: (await shares.list()).map((s) => publicShare(s, origin)) });
  }
  if (path === "shares" && method === "POST") {
    const body = await bodyJson(request);
    const resumeId = String(body.resumeId || "");
    if (!(await resumes.get(resumeId))) return json({ error: "简历不存在" }, 400);
    let expiresAt: number | null;
    try { expiresAt = parseExpiry(body) ?? null; }
    catch (e) { return json({ error: (e as Error).message }, 400); }
    const token = newShareToken();
    const now = Date.now();
    await shares.create({
      token, resume_id: resumeId,
      password_hash: body.password ? await hashPassword(String(body.password)) : null,
      expires_at: expiresAt, revoked: 0, presentation_json: "{}",
      label: String(body.label || ""), created_at: now, updated_at: now,
    });
    const row = await shares.get(token);
    return json({ share: publicShare(row!, origin) });
  }
  const shareMatch = path.match(/^shares\/([0-9a-f]+)\/revoke$/);
  if (shareMatch && method === "POST") {
    await shares.revoke(shareMatch[1]);
    return json({ ok: true });
  }
  return json({ error: "not found" }, 404);
}
