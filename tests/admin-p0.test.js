import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import worker from "../src/worker.js";
import { resumeService } from "../src/services/resume.js";
import { profileService } from "../src/services/profile.js";
import { shareService } from "../src/services/share.js";
import { AppError } from "../src/domain/errors.js";
import { assembleCanonical } from "../src/domain/profile.js";
import { ADMIN_COOKIE, adminToken } from "../src/services/auth.js";
import { openTestD1, openTestD1FromFile } from "./helpers/d1-shim.js";

const v1 = fileURLToPath(new URL("../migrations/0001_initial.sql", import.meta.url));
const v2 = fileURLToPath(new URL("../migrations/0002_profiles.sql", import.meta.url));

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

function openV2() {
  const sql = readFileSync(v1, "utf8") + "\n" + readFileSync(v2, "utf8");
  return openTestD1(sql);
}

test("0002 migration runs on the sqlite shim and marks schema v2", () => {
  const { sqlite } = openTestD1FromFile(v1);
  sqlite.prepare(
    "INSERT INTO resumes (id, schema_version, resume_json, presentation_json, created_at, updated_at, revision) VALUES ('keep', 1, '{\"basics\":{}}', '{}', 5, 6, 1)"
  ).run();
  sqlite.exec(readFileSync(v2, "utf8"));

  const tables = sqlite.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  ).all().map((row) => row.name);
  for (const name of ["profiles", "profile_entries", "resume_entry_links", "resumes", "schema_migrations"]) {
    assert.ok(tables.includes(name), name);
  }
  assert.equal(sqlite.prepare("SELECT status FROM resumes WHERE id = 'keep'").get().status, "active");
  assert.equal(sqlite.prepare("SELECT version FROM schema_migrations WHERE version = 2").get().version, 2);
  assert.ok(sqlite.prepare("SELECT applied_at FROM schema_migrations WHERE version = 2").get().applied_at > 0);
  assert.equal(sqlite.prepare("PRAGMA foreign_key_list(resume_entry_links)").all().length, 0);
  assert.throws(() => sqlite.prepare(
    "INSERT INTO resumes (id, schema_version, resume_json, presentation_json, created_at, updated_at, status) VALUES ('bad', 1, '{}', '{}', 1, 1, 'draft')"
  ).run());
  const cols = sqlite.prepare("PRAGMA table_info(profile_entries)").all().map((row) => row.name);
  for (const name of ["type", "title", "content_json", "lang", "tags_json", "sort", "agent_readable", "deleted_at", "created_at", "updated_at"]) {
    assert.ok(cols.includes(name), name);
  }
  assert.equal(sqlite.prepare("SELECT dflt_value FROM pragma_table_info('profile_entries') WHERE name = 'agent_readable'").get().dflt_value, "0");
});

test("profile CRUD soft-deletes entries and keeps one admin row", async () => {
  const { d1 } = openV2();
  const profiles = profileService(d1);
  const empty = await profiles.get();
  assert.equal(empty.id, "admin");
  assert.equal(empty.data.name, "");
  const saved = await profiles.put({
    data: { name: "张三", headline: "工程师", email: "a@b.c", links: [{ label: "站点", href: "https://example.com" }] },
  });
  assert.equal(saved.data.name, "张三");
  assert.equal((await profiles.get()).data.links[0].href, "https://example.com");

  const work = await profiles.createEntry({
    type: "experience",
    content: { org: "甲公司", role: "后端", time: "2020-2024", location: "上海", points: ["做了 A"] },
    lang: "zh",
    tags: ["后端"],
    agentReadable: true,
  });
  assert.equal(work.type, "work");
  assert.equal(work.content.location, "上海");
  assert.equal(work.agentReadable, true);
  assert.equal(work.lang, "zh");
  const renamed = await profiles.updateEntry(work.id, { title: "甲公司后端", content: { ...work.content, role: "架构" } });
  assert.equal(renamed.content.role, "架构");
  assert.equal(renamed.title, "甲公司后端");
  const listed = await profiles.listEntries({ type: "work" });
  assert.equal(listed.length, 1);

  assert.equal(await profiles.deleteEntry(work.id), true);
  assert.equal((await profiles.listEntries()).length, 0);
  assert.equal(await profiles.getEntry(work.id), null);
  assert.equal(await profiles.deleteEntry(work.id), false);
});

test("duplicate copies content and presentation, not shares, and stays active", async () => {
  const { d1, sqlite } = openV2();
  const resumes = resumeService(null, { db: d1 });
  const shares = shareService(null, { db: d1 });
  const doc = await resumes.create({
    resume: { basics: { name: "原稿", headline: "后端" }, experience: [{ org: "甲", role: "工程师", time: "2020", points: ["一"] }] },
    presentation: { theme: "night", layout: "sidebar", layoutVariant: "left" },
  });
  await resumes.setStatus(doc.id, "archived");
  const share = await shares.create({ label: "仅原稿" }, doc);
  const copy = await resumes.duplicate(doc.id);
  assert.notEqual(copy.id, doc.id);
  assert.equal(copy.resume.basics.name, "原稿");
  assert.equal(copy.resume.experience[0].org, "甲");
  assert.equal(copy.presentation.theme, "night");
  assert.equal(copy.presentation.layout, "sidebar");
  assert.equal(copy.status, "active");
  assert.equal(sqlite.prepare("SELECT status FROM resumes WHERE id = ?").get(copy.id).status, "active");
  const still = await shares.list([doc.id, copy.id]);
  assert.equal(still.length, 1);
  assert.equal(still[0].token, share.token);
  assert.equal(still[0].resumeId, doc.id);
  assert.equal(still[0].resumeMissing, false);
});

test("archive hides from the default list and content saves keep the status", async () => {
  const { d1 } = openV2();
  const resumes = resumeService(null, { db: d1 });
  const doc = await resumes.create({ resume: { basics: { name: "在用" } } });
  const revision = doc.revision;
  const archived = await resumes.setStatus(doc.id, "archived");
  assert.equal(archived.status, "archived");
  assert.equal(archived.revision, revision);
  assert.deepEqual((await resumes.adminList()).map((row) => row.id), []);
  assert.deepEqual((await resumes.adminList({ status: "archived" })).map((row) => row.name), ["在用"]);
  assert.equal((await resumes.adminList({ status: "all" })).length, 1);
  const edited = await resumes.update(doc.id, { resume: { basics: { name: "改过" } } });
  assert.equal(edited.resume.basics.name, "改过");
  assert.equal(edited.status, "archived");
  assert.equal((await resumes.get(doc.id)).status, "archived");
  assert.equal((await resumes.get(doc.id)).revision, revision + 1);
  const restored = await resumes.setStatus(doc.id, "active");
  assert.equal(restored.status, "active");
  assert.equal((await resumes.adminList()).length, 1);
  await assert.rejects(resumes.setStatus(doc.id, "draft"), (error) => error instanceof AppError && error.status === 400);
});

test("PUT with a stale revision returns 409 and does not write", async () => {
  const { d1, sqlite } = openV2();
  const resumes = resumeService(null, { db: d1 });
  const doc = await resumes.create({ resume: { basics: { name: "第一版" } } });
  const next = await resumes.update(doc.id, { resume: { basics: { name: "第二版" } }, revision: doc.revision });
  assert.equal(next.revision, doc.revision + 1);
  await assert.rejects(
    resumes.update(doc.id, { resume: { basics: { name: "过期" } }, revision: doc.revision }),
    (error) => error instanceof AppError && error.code === "RESUME_CONFLICT" && error.status === 409,
  );
  const kept = await resumes.get(doc.id);
  assert.equal(kept.resume.basics.name, "第二版");
  assert.equal(kept.revision, next.revision);
  assert.equal(sqlite.prepare("SELECT revision FROM resumes WHERE id = ?").get(doc.id).revision, next.revision);
  const forced = await resumes.update(doc.id, { resume: { basics: { name: "不带版本" } } });
  assert.equal(forced.resume.basics.name, "不带版本");
  assert.equal(forced.revision, next.revision + 1);
});

test("KV conflict uses updatedAt and profile APIs refuse without D1", async () => {
  const resumes = resumeService(memKv());
  const doc = await resumes.create({ resume: { basics: { name: "K1" } } });
  assert.equal(doc.revision, undefined);
  const moved = await resumes.update(doc.id, { resume: { basics: { name: "K2" } }, updatedAt: doc.updatedAt });
  assert.notEqual(moved.updatedAt, doc.updatedAt);
  await assert.rejects(
    resumes.update(doc.id, { resume: { basics: { name: "旧" } }, updatedAt: doc.updatedAt }),
    (error) => error.code === "RESUME_CONFLICT",
  );
  assert.equal((await resumes.get(doc.id)).resume.basics.name, "K2");
  const again = await resumes.update(doc.id, { resume: { basics: { name: "K3" } } });
  assert.equal(again.resume.basics.name, "K3");
  await resumes.setStatus(doc.id, "archived");
  assert.deepEqual(await resumes.adminList(), []);
  assert.equal((await resumes.adminList({ status: "archived" }))[0].id, doc.id);

  await assert.rejects(profileService(null).get(), (error) => error.code === "PROFILE_REQUIRES_D1" && error.status === 501);
  await assert.rejects(resumes.createFromProfile({ entryIds: [] }, profileService(null)), (error) => error.code === "PROFILE_REQUIRES_D1");
  assert.equal(moved.resume.basics.name, "K2");
});

test("from-profile snapshots entries, filters language, and ignores later profile edits", async () => {
  const { d1 } = openV2();
  const resumes = resumeService(null, { db: d1 });
  const profiles = profileService(d1);
  await profiles.put({ data: { name: "李四", headline: "原标题", email: "li@example.com", summary: "简介" } });
  const zh = await profiles.createEntry({
    type: "work",
    lang: "zh",
    content: { org: "乙", role: "开发", time: "2019", location: "杭州", points: ["上线"] },
  });
  const en = await profiles.createEntry({
    type: "work",
    lang: "en",
    content: { org: "Yi", role: "Dev", time: "2019", points: ["shipped"] },
  });
  const project = await profiles.createEntry({
    type: "project",
    content: { name: "Reshare", role: "作者", url: "https://example.com", stack: ["Workers"], points: ["面板"] },
  });
  const skill = await profiles.createEntry({
    type: "skill",
    content: { category: "语言", name: "Go", level: "熟练" },
  });
  const before = (await resumes.adminList({ status: "all" })).length;
  await assert.rejects(
    resumes.createFromProfile({ entryIds: ["missing-entry"] }, profiles),
    (error) => error.code === "ENTRY_NOT_FOUND",
  );
  assert.equal((await resumes.adminList({ status: "all" })).length, before);

  const doc = await resumes.createFromProfile({
    entryIds: [en.id, zh.id, project.id, skill.id],
    lang: "zh",
    headline: "目标岗位",
    presentation: { layout: "compact", theme: "ink" },
  }, profiles);
  assert.equal(doc.resume.basics.name, "李四");
  assert.equal(doc.resume.basics.headline, "目标岗位");
  assert.equal(doc.resume.basics.email, "li@example.com");
  assert.equal(doc.resume.experience.length, 1);
  assert.equal(doc.resume.experience[0].org, "乙");
  assert.equal(doc.resume.experience[0].time, "2019 · 杭州");
  assert.equal(doc.resume.projects[0].name, "Reshare");
  assert.ok(doc.resume.projects[0].points.some((point) => point.includes("Workers")));
  assert.deepEqual(doc.resume.skills, ["语言 · Go · 熟练"]);
  assert.equal(doc.presentation.layout, "compact");
  const links = await profiles.listLinks(doc.id);
  assert.deepEqual(links.map((link) => link.entryId), [zh.id, project.id, skill.id]);
  assert.deepEqual(links.map((link) => link.mode), ["snapshot", "snapshot", "snapshot"]);

  await profiles.updateEntry(zh.id, { content: { org: "丙", role: "开发", time: "2019", points: ["改了"] } });
  const reread = await resumes.get(doc.id);
  assert.equal(reread.resume.experience[0].org, "乙");

  const appended = await resumes.applyEntries(doc.id, {
    entryIds: [en.id],
    resume: reread.resume,
    revision: reread.revision,
  }, profiles);
  assert.equal(appended.resume.experience.length, 2);
  assert.equal(appended.resume.experience[1].org, "Yi");
  assert.equal((await profiles.listLinks(doc.id)).some((link) => link.entryId === en.id), true);

  const pure = assembleCanonical(
    { name: "纯函数" },
    [{ id: "e1", type: "certificate", title: "证", lang: "", content: { name: "PMP", issuer: "PMI", time: "2021" } }],
  );
  assert.equal(pure.resume.basics.name, "纯函数");
  assert.deepEqual(pure.resume.certifications, ["PMP · PMI · 2021"]);
});

function mockEnv(extra = {}) {
  const assets = [];
  const env = {
    ADMIN_PASSWORD: "pw",
    SESSION_SECRET: "sec",
    RESUME_KV: extra.kv || memKv(),
    ASSETS: {
      async fetch(req) {
        assets.push(new URL(req.url).pathname);
        return new Response("<!DOCTYPE html><title>asset</title>", {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    },
    ...extra.env,
  };
  if (extra.db) env.DB = extra.db;
  return { env, assets };
}

async function authed(env, path, { method = "GET", body } = {}) {
  const token = await adminToken(env, Date.now() + 60_000);
  return new Request("https://resume.example" + path, {
    method,
    headers: {
      cookie: `${ADMIN_COOKIE}=${token}`,
      "content-type": "application/json",
    },
    body: body == null ? undefined : JSON.stringify(body),
  });
}

test("admin routes, 501 without D1, 409 over HTTP, and public share stays stable", async () => {
  const kvOnly = mockEnv();
  const anon = await worker.fetch(new Request("https://resume.example/admin/resumes"), kvOnly.env);
  assert.equal(anon.status, 302);
  assert.equal(new URL(anon.headers.get("location"), "https://resume.example").pathname, "/login");

  const home = await worker.fetch(await authed(kvOnly.env, "/admin"), kvOnly.env);
  assert.equal(home.status, 302);
  assert.equal(new URL(home.headers.get("location")).pathname, "/admin/resumes");

  const page = await worker.fetch(await authed(kvOnly.env, "/admin/profile"), kvOnly.env);
  assert.equal(page.status, 200);
  assert.equal(kvOnly.assets.at(-1), "/admin.html");
  const legacy = await worker.fetch(await authed(kvOnly.env, "/admin/e/abc"), kvOnly.env);
  assert.equal(legacy.status, 200);
  assert.equal(kvOnly.assets.at(-1), "/edit.html");

  const deniedProfile = await worker.fetch(await authed(kvOnly.env, "/api/profile"), kvOnly.env);
  assert.equal(deniedProfile.status, 501);
  const deniedBody = await deniedProfile.json();
  assert.equal(deniedBody.error.code, "PROFILE_REQUIRES_D1");

  const status = await worker.fetch(await authed(kvOnly.env, "/api/system/status"), kvOnly.env);
  const statusBody = await status.json();
  assert.equal(statusBody.db, false);
  assert.equal(statusBody.kv, true);
  assert.equal(typeof statusBody.db, "boolean");

  const { d1 } = openV2();
  const wired = mockEnv({ db: d1, kv: memKv() });
  const created = await worker.fetch(await authed(wired.env, "/api/resumes", {
    method: "POST",
    body: { resume: { basics: { name: "接口" } }, presentation: { theme: "paper" } },
  }), wired.env);
  assert.equal(created.status, 201);
  const doc = await created.json();
  const conflict = await worker.fetch(await authed(wired.env, "/api/resumes/" + doc.id, {
    method: "PUT",
    body: { resume: { basics: { name: "冲突" } }, revision: doc.revision - 1 },
  }), wired.env);
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).error.code, "RESUME_CONFLICT");
  const got = await worker.fetch(await authed(wired.env, "/api/resumes/" + doc.id), wired.env);
  assert.equal((await got.json()).resume.basics.name, "接口");

  const archived = await worker.fetch(await authed(wired.env, "/api/resumes/" + doc.id, {
    method: "PATCH",
    body: { status: "archived" },
  }), wired.env);
  assert.equal(archived.status, 200);
  const listed = await worker.fetch(await authed(wired.env, "/api/resumes"), wired.env);
  assert.deepEqual((await listed.json()).resumes, []);
  const archivedList = await worker.fetch(await authed(wired.env, "/api/resumes?status=archived"), wired.env);
  assert.equal((await archivedList.json()).resumes[0].status, "archived");

  const resumes = resumeService(null, { db: d1 });
  const shares = shareService(null, { db: d1 });
  await resumes.setStatus(doc.id, "active");
  const share = await shares.create({ label: "公开" }, await resumes.get(doc.id));
  await resumes.setStatus(doc.id, "archived");
  const pub = await worker.fetch(new Request("https://resume.example/s/" + share.token), wired.env);
  assert.equal(pub.status, 200);
  const html = await pub.text();
  assert.match(html, /接口/);
  assert.match(html, /\/css\/resume\.css/);

  const preview = await worker.fetch(await authed(wired.env, "/admin/preview/" + doc.id), wired.env);
  assert.equal(preview.status, 200);
  assert.match(await preview.text(), /接口/);
});
