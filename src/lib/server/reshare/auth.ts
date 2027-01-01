// Ported from legacy Reshare src/services/auth.js (branch legacy/reshare-v1).
// Cookie names are compatibility — do not rename.
export const ADMIN_COOKIE = "yr_admin";
export function shareCookieName(token: string): string { return "yr_share_" + token; }
const enc = new TextEncoder();
export interface ReshareEnv {
  ADMIN_PASSWORD?: string;
  SESSION_SECRET?: string;
  SESSION_TTL_SEC?: string;
  APP_VERSION?: string;
  APP_COMMIT?: string;
  APP_DEPLOYED_AT?: string;
  DB?: unknown;
}
export function cookieSet(name: string, value: string, maxAge: number): string {
  return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}
export function cookieClear(name: string): string {
  return `${name}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}
export function getCookie(req: Request, name: string): string {
  const raw = req.headers.get("Cookie") || "";
  for (const part of raw.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return rest.join("=");
  }
  return "";
}
export async function hmacHex(secret: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(text));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export function ttlSec(env: ReshareEnv): number {
  const n = Number(env.SESSION_TTL_SEC);
  return Number.isFinite(n) && n > 0 ? n : 7 * 24 * 3600;
}
export async function makeAdminCookie(env: ReshareEnv): Promise<string> {
  const payload = btoa(JSON.stringify({ exp: Date.now() + ttlSec(env) * 1000 }));
  const sig = await hmacHex(env.SESSION_SECRET || "", payload);
  return cookieSet(ADMIN_COOKIE, `${payload}.${sig}`, ttlSec(env));
}
export async function readAdmin(req: Request, env: ReshareEnv): Promise<unknown> {
  const tok = getCookie(req, ADMIN_COOKIE);
  if (!tok || !env.SESSION_SECRET) return null;
  const i = tok.indexOf(".");
  if (i < 0) return null;
  const payload = tok.slice(0, i);
  const sig = tok.slice(i + 1);
  if (sig !== (await hmacHex(env.SESSION_SECRET, payload))) return null;
  try {
    const data = JSON.parse(atob(payload));
    if (!data.exp || Date.now() > data.exp) return null;
    return data;
  } catch { return null; }
}
export async function shareUnlocked(req: Request, env: ReshareEnv, token: string): Promise<boolean> {
  const tok = getCookie(req, shareCookieName(token));
  if (!tok || !env.SESSION_SECRET) return false;
  return tok === (await hmacHex(env.SESSION_SECRET, "share:" + token));
}
export async function shareUnlockValue(env: ReshareEnv, token: string): Promise<string> {
  return hmacHex(env.SESSION_SECRET || "", "share:" + token);
}
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX_FAILS = 8;
const loginFails = new Map<string, number[]>();
export function clientIp(req: Request): string {
  const cf = req.headers.get("CF-Connecting-IP");
  if (cf) return cf.trim();
  const xff = req.headers.get("X-Forwarded-For");
  if (xff) return xff.split(",")[0].trim();
  return "unknown";
}
export function loginBlocked(ip: string, now = Date.now()): boolean {
  const arr = (loginFails.get(ip) || []).filter((t) => now - t < LOGIN_WINDOW_MS);
  loginFails.set(ip, arr);
  return arr.length >= LOGIN_MAX_FAILS;
}
export function noteLoginFailure(ip: string, now = Date.now()): number {
  const arr = (loginFails.get(ip) || []).filter((t) => now - t < LOGIN_WINDOW_MS);
  arr.push(now); loginFails.set(ip, arr); return arr.length;
}
export function noteLoginSuccess(ip: string): void { loginFails.delete(ip); }
