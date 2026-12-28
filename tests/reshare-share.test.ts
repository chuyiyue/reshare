import { test } from "node:test";
import assert from "node:assert/strict";
import { hashPassword, verifyPassword, newShareToken } from "../src/lib/server/reshare/security";
import { makeAdminCookie, readAdmin, shareUnlocked, shareUnlockValue, shareCookieName } from "../src/lib/server/reshare/auth";
import { parseExpiry, shareState } from "../src/lib/server/reshare/api";

const env = { ADMIN_PASSWORD: "pw", SESSION_SECRET: "test-secret", SESSION_TTL_SEC: "3600" };

test("share password hash round-trip keeps legacy format", async () => {
  const stored = await hashPassword("open-sesame");
  assert.match(stored, /^pbkdf2\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
  assert.equal(await verifyPassword("open-sesame", stored), true);
  assert.equal(await verifyPassword("wrong", stored), false);
  assert.equal(await verifyPassword("x", null), false);
});

test("admin cookie verifies and rejects tampering", async () => {
  const setCookie = await makeAdminCookie(env);
  const value = setCookie.split(";")[0].split("=").slice(1).join("=");
  const req = new Request("https://example.com/", { headers: { Cookie: `yr_admin=${value}` } });
  assert.ok(await readAdmin(req, env));
  const bad = new Request("https://example.com/", { headers: { Cookie: `yr_admin=${value}x` } });
  assert.equal(await readAdmin(bad, env), null);
});

test("share unlock cookie is token-bound", async () => {
  const token = newShareToken();
  assert.match(token, /^[0-9a-f]{32}$/);
  const value = await shareUnlockValue(env, token);
  const req = new Request("https://example.com/", {
    headers: { Cookie: `${shareCookieName(token)}=${value}` },
  });
  assert.equal(await shareUnlocked(req, env, token), true);
  assert.equal(await shareUnlocked(req, env, newShareToken()), false);
});

test("share state: revoke wins over expiry, password gate last", () => {
  const now = 1_000_000;
  assert.equal(shareState(null, false, now), "not_found");
  assert.equal(shareState({ revoked: 1, expires_at: now - 1, password_hash: "x" }, false, now), "revoked");
  assert.equal(shareState({ revoked: 0, expires_at: now - 1, password_hash: null }, false, now), "expired");
  assert.equal(shareState({ revoked: 0, expires_at: null, password_hash: "x" }, false, now), "password");
  assert.equal(shareState({ revoked: 0, expires_at: null, password_hash: "x" }, true, now), "ok");
  assert.equal(shareState({ revoked: 0, expires_at: now + 1000, password_hash: null }, false, now), "ok");
});

test("parseExpiry legacy semantics", () => {
  assert.equal(parseExpiry({ expiresAt: null }), null);
  assert.equal(parseExpiry({ ttl: "never" }), null);
  assert.equal(parseExpiry({ ttlSec: 60 }, 1000), 61000);
  assert.equal(parseExpiry({ expiresAt: 12345 }), 12345);
  assert.equal(parseExpiry({}), undefined);
  assert.throws(() => parseExpiry({ expiresAt: "abc" }));
});
