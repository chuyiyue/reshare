import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { d1ResumeRepository } from "../src/repositories/d1/resumes.js";
import { d1ShareRepository } from "../src/repositories/d1/shares.js";
import { resumeService } from "../src/services/resume.js";
import { shareService } from "../src/services/share.js";
import { hashPassword, verifyPassword } from "../src/share/security.js";
import { openTestD1FromFile } from "./helpers/d1-shim.js";

const schemaPath = fileURLToPath(new URL("../migrations/0001_initial.sql", import.meta.url));

function openDb() {
  return openTestD1FromFile(schemaPath);
}

function memKv() {
  const m = new Map();
  return {
    async get(k) { return m.has(k) ? m.get(k) : null; },
    async put(k, v) { m.set(k, v); },
    async delete(k) { m.delete(k); },
    async list({ prefix } = {}) {
      const keys = [...m.keys()].filter((k) => !prefix || k.startsWith(prefix)).map((name) => ({ name }));
      return { keys, list_complete: true };
    },
  };
}

test("schema creates four tables, json checks, and no share foreign key", () => {
  const sql = readFileSync(schemaPath, "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS resumes/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS shares/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS schema_migrations/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS migration_imports/);
  assert.match(sql, /json_valid\(resume_json\)/);
  assert.match(sql, /json_valid\(presentation_json\)/);
  assert.match(sql, /json_valid\(legacy_json\)/);
  assert.match(sql, /idx_resumes_updated_at/);
  assert.match(sql, /idx_shares_resume_id/);
  assert.match(sql, /idx_shares_created_at/);
  assert.equal(sql.includes("REFERENCES"), false);

  const { sqlite } = openDb();
  const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((row) => row.name);
  assert.deepEqual(tables, ["migration_imports", "resumes", "schema_migrations", "shares"]);
  const indexes = sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((row) => row.name);
  assert.deepEqual(indexes, ["idx_resumes_updated_at", "idx_shares_created_at", "idx_shares_resume_id"]);
  assert.equal(sqlite.prepare("PRAGMA foreign_key_list(shares)").all().length, 0);
  assert.throws(() => sqlite.prepare("INSERT INTO resumes (id, resume_json, presentation_json, created_at, updated_at) VALUES ('x', 'nope', '{}', 1, 1)").run());
  assert.throws(() => sqlite.prepare("INSERT INTO shares (token, resume_id, presentation_json, created_at, revoked) VALUES ('t', 'r', '{}', 1, 2)").run());
  sqlite.prepare("INSERT INTO shares (token, resume_id, presentation_json, created_at) VALUES ('orphan', 'missing-resume', '{}', 1)").run();
  assert.equal(sqlite.prepare("SELECT resume_id FROM shares WHERE token = 'orphan'").get().resume_id, "missing-resume");
});

test("empty D1 resume and share repositories", async () => {
  const { d1 } = openDb();
  const resumes = d1ResumeRepository(d1);
  const shares = d1ShareRepository(d1);
  assert.equal(await resumes.get("missing"), null);
  assert.deepEqual(await resumes.list(), []);
  assert.equal(await shares.get("missing"), null);
  assert.deepEqual(await shares.list([]), []);
  await resumes.remove("missing");
});

test("D1 resume keeps Chinese, emoji, extras, and list summary order", async () => {
  const { d1, sqlite } = openDb();
  const resumes = d1ResumeRepository(d1);
  const second = await resumes.save("b", {
    resume: { basics: { name: "乙", headline: "后" }, extras: { mofang: { keep: "原字段" } } },
    presentation: { theme: "night", layout: "sidebar" },
    createdAt: 1700000000000,
  });
  const blob = "超大".repeat(50000) + "😀";
  const first = await resumes.save("a", {
    resume: { basics: { name: "张三😀", headline: "工程师" }, extras: { blob } },
    presentation: { theme: "nope", layout: "classic" },
    createdAt: 1700000001000,
  });
  assert.equal(second.revision, 1);
  assert.equal(first.revision, 1);
  assert.equal(first.resume.basics.name, "张三😀");
  assert.equal(first.presentation.theme, "paper");
  const got = await resumes.get("a");
  assert.equal(got.resume.basics.name, "张三😀");
  assert.equal(got.resume.extras.blob, blob);
  assert.equal(got.presentation.layout, "classic");
  assert.equal(got.createdAt, 1700000001000);
  assert.equal(got.revision, 1);
  const mofang = await resumes.get("b");
  assert.equal(mofang.resume.extras.mofang.keep, "原字段");
  assert.deepEqual(await resumes.list(), [
    { id: "a", name: "张三😀", variant: "工程师", theme: "paper", layout: "classic" },
    { id: "b", name: "乙", variant: "后", theme: "night", layout: "sidebar" },
  ]);
  const types = sqlite.prepare("SELECT typeof(created_at) AS created_at, typeof(updated_at) AS updated_at, typeof(revision) AS revision FROM resumes WHERE id = 'a'").get();
  assert.equal(types.created_at, "integer");
  assert.equal(types.updated_at, "integer");
  assert.equal(types.revision, "integer");
});

test("resume revision increments atomically and restarts after delete", async () => {
  const { d1 } = openDb();
  const repo = d1ResumeRepository(d1);
  const [first, second] = await Promise.all([
    repo.save("same", { resume: { basics: { name: "A" } }, presentation: { theme: "paper" }, createdAt: 10 }),
    repo.save("same", { resume: { basics: { name: "B" } }, presentation: { theme: "ink" }, createdAt: 10 }),
  ]);
  assert.deepEqual([first.revision, second.revision].sort(), [1, 2]);
  const got = await repo.get("same");
  assert.equal(got.revision, 2);
  assert.equal(got.createdAt, 10);
  const winner = first.revision > second.revision ? first : second;
  assert.equal(got.resume.basics.name, winner.resume.basics.name);
  await repo.remove("same");
  assert.equal(await repo.get("same"), null);
  const rebuilt = await repo.save("same", { resume: { basics: { name: "丙" } }, presentation: { theme: "paper" }, createdAt: 11 });
  assert.equal(rebuilt.revision, 1);
  assert.equal(rebuilt.resume.basics.name, "丙");
  assert.equal((await repo.get("same")).revision, 1);
});

test("corrupt resume JSON reads as null and KV service stays revision-free", async () => {
  const db = {
    prepare() {
      return {
        bind() { return this; },
        async first() {
          return {
            id: "bad",
            schema_version: 1,
            resume_json: "{",
            presentation_json: "{}",
            created_at: 1,
            updated_at: 1,
            revision: 4,
          };
        },
      };
    },
  };
  assert.equal(await d1ResumeRepository(db).get("bad"), null);
  const kvDoc = await resumeService(memKv()).create({ resume: { basics: { name: "K" } } });
  assert.equal("revision" in kvDoc, false);
});

test("D1 shares keep legacy fields, old hashes, expiry, revoke, and orphan flag", async () => {
  const { d1, sqlite } = openDb();
  const resumes = d1ResumeRepository(d1);
  const shares = d1ShareRepository(d1);
  const doc = await resumes.save("resume-1", {
    resume: { basics: { name: "主" } },
    presentation: { theme: "paper" },
    createdAt: 20,
  });
  const enc = new TextEncoder();
  const digest = await crypto.subtle.digest("SHA-256", enc.encode("oldpw"));
  const legacyHash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const pbkdf2 = await hashPassword("newpw");
  await shares.save("m-token", {
    token: "m-token",
    resumeId: doc.id,
    presentation: { theme: "inherit", layout: "sidebar", orientation: "inherit", layoutVariant: "inherit", themeOverrides: { accentColor: "#123456" } },
    passwordHash: legacyHash,
    expiresAt: 1,
    createdAt: 100,
    revoked: false,
    label: "已过期",
    theme: "ink",
    customNote: "保留字段",
  });
  await shares.save("a-token", {
    token: "a-token",
    resumeId: "deleted-resume",
    passwordHash: pbkdf2,
    expiresAt: null,
    createdAt: 90,
    revoked: true,
    label: "已撤销",
  });
  const expired = await shares.get("m-token");
  assert.equal(expired.passwordHash, legacyHash);
  assert.equal(await verifyPassword("oldpw", expired.passwordHash), true);
  assert.equal(expired.expiresAt, 1);
  assert.equal(expired.revoked, false);
  assert.equal(expired.theme, "ink");
  assert.equal(expired.customNote, "保留字段");
  assert.equal(expired.updatedAt, undefined);
  assert.equal(expired.presentation.theme, "inherit");
  assert.equal(expired.presentation.layout, "sidebar");
  assert.equal(expired.presentation.themeOverrides.accentColor, "#123456");
  const revoked = await shares.get("a-token");
  assert.equal(revoked.revoked, true);
  assert.equal(revoked.expiresAt, null);
  assert.equal(revoked.passwordHash, pbkdf2);
  assert.equal(await verifyPassword("newpw", revoked.passwordHash), true);
  assert.deepEqual(revoked.presentation, {
    layout: "inherit",
    theme: "inherit",
    orientation: "inherit",
    layoutVariant: "inherit",
  });
  const listed = await shares.list([doc.id], "https://resume.example.com");
  assert.deepEqual(listed.map((row) => row.token), ["a-token", "m-token"]);
  assert.equal(listed[0].resumeMissing, true);
  assert.equal(listed[0].revoked, true);
  assert.equal(listed[0].hasPassword, true);
  assert.equal(listed[1].resumeMissing, false);
  assert.equal(listed[1].expiresAt, 1);
  assert.equal(listed[1].theme, "inherit");
  assert.equal(listed[1].layout, "sidebar");
  assert.equal(listed[1].url, "/s/m-token");
  assert.equal(listed[1].href, "https://resume.example.com/s/m-token");
  const noOrigin = await shares.list(undefined);
  assert.equal(noOrigin[0].resumeMissing, false);
  assert.equal("href" in noOrigin[0], false);
  await resumes.remove(doc.id);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM shares").get().n, 2);
  assert.equal((await shares.list([], "https://resume.example.com"))[1].resumeMissing, true);
});

test("share patch keeps unknown fields and revoke does not delete the row", async () => {
  const { d1, sqlite } = openDb();
  const resumes = resumeService(null, { db: d1 });
  const shares = shareService(null, { db: d1 });
  const doc = await resumes.create({ resume: { basics: { name: "甲" } } });
  assert.equal(doc.revision, 1);
  const createdAt = doc.createdAt;
  const updated = await resumes.update(doc.id, { resume: { basics: { name: "乙" } } });
  assert.equal(updated.revision, 2);
  assert.equal(updated.createdAt, createdAt);
  assert.equal(updated.resume.basics.name, "乙");
  const repo = d1ShareRepository(d1);
  await repo.save("tok", {
    token: "tok",
    resumeId: doc.id,
    passwordHash: "legacy-hash",
    presentation: { theme: "inherit", layout: "inherit", orientation: "inherit", layoutVariant: "inherit" },
    createdAt: 30,
    revoked: false,
    label: "旧",
    theme: "night",
    note: "keep-me",
  });
  const patched = await shares.patch("tok", { label: "新" });
  assert.equal(patched.token, "tok");
  assert.equal(patched.label, "新");
  assert.equal(patched.theme, "night");
  const stored = await repo.get("tok");
  assert.equal(stored.label, "新");
  assert.equal(stored.theme, "night");
  assert.equal(stored.note, "keep-me");
  assert.equal(stored.passwordHash, "legacy-hash");
  await shares.revoke("tok");
  assert.equal((await repo.get("tok")).revoked, true);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM shares").get().n, 1);
  await resumes.remove(doc.id);
  const again = await resumes.create({ id: doc.id, resume: { basics: { name: "丙" } } });
  assert.equal(again.id, doc.id);
  assert.equal(again.revision, 1);
  assert.equal((await shares.get("tok")).resumeId, doc.id);
});

test("env.DB selects D1 at construction and does not touch KV", async () => {
  const { d1 } = openDb();
  let calls = 0;
  const kv = {
    async get() { calls += 1; return null; },
    async put() { calls += 1; },
    async delete() { calls += 1; },
    async list() { calls += 1; return { keys: [], list_complete: true }; },
  };
  const resumes = resumeService(kv, { db: d1 });
  const shares = shareService(kv, { db: d1 });
  const doc = await resumes.create({ resume: { basics: { name: "只写 D1" } } });
  const share = await shares.create({ label: "d1", theme: "inherit" }, doc);
  assert.equal(calls, 0);
  assert.equal((await resumes.list())[0].name, "只写 D1");
  const pub = shares.publicShare(await shares.get(share.token), "https://ex.test");
  assert.equal(pub.theme, "inherit");
  assert.equal(pub.url, "/s/" + share.token);
  assert.equal(pub.href, "https://ex.test/s/" + share.token);
});

test("worker keeps the KV binding and chooses D1 without importing repositories", () => {
  const worker = readFileSync(new URL("../src/worker.js", import.meta.url), "utf8");
  const wrangler = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  assert.match(worker, /env\.DB/);
  assert.match(worker, /RESUME_KV/);
  assert.doesNotMatch(worker, /from "\.\/repositories\//);
  assert.match(wrangler, /binding = "RESUME_KV"/);
  assert.match(wrangler, /binding = "DB"/);
  assert.match(wrangler, /database_name = "reshare"/);
  assert.match(wrangler, /database_id = "f1cd77ac-690a-40fd-b047-ebf39274ff6f"/);
  assert.match(readme, /docs\/kv-to-d1-migration-plan\.md/);
});

test("D1 batch commits and rolls back", async () => {
  const { d1, sqlite } = openDb();
  await d1.prepare(
    "INSERT INTO resumes (id, schema_version, resume_json, presentation_json, created_at, updated_at, revision) VALUES (?, 1, '{}', '{}', 1, 1, 1)"
  ).bind("a").run();
  const inserted = await d1.batch([
    d1.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").bind(1, 10),
    d1.prepare("SELECT version FROM schema_migrations WHERE version = ?").bind(1),
  ]);
  assert.equal(inserted[0].meta.changes, 1);
  assert.equal(inserted[1].results[0].version, 1);
  await assert.rejects(d1.batch([
    d1.prepare("INSERT INTO resumes (id, schema_version, resume_json, presentation_json, created_at, updated_at, revision) VALUES (?, 1, '{}', '{}', 1, 1, 1)").bind("b"),
    d1.prepare("INSERT INTO resumes (id, schema_version, resume_json, presentation_json, created_at, updated_at, revision) VALUES (?, 1, 'NO', '{}', 1, 1, 1)").bind("c"),
  ]));
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM resumes").get().n, 1);
  assert.equal(sqlite.prepare("SELECT id FROM resumes").get().id, "a");
});
