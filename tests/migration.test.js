import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { d1ResumeRepository } from "../src/repositories/d1/resumes.js";
import { d1ShareRepository } from "../src/repositories/d1/shares.js";
import { verifyPassword } from "../src/share/security.js";
import { openTestD1FromFile } from "./helpers/d1-shim.js";
import { sha256Hex } from "../scripts/lib/migration-common.mjs";
import { cloudflareKvSource, exportKv, recordsFromFileText } from "../scripts/export-kv.mjs";
import { planImport, stateFromD1 } from "../scripts/import-d1.mjs";
import { compareBackupToD1, loadD1FromSql } from "../scripts/verify-migration.mjs";

const schemaPath = fileURLToPath(new URL("../migrations/0001_initial.sql", import.meta.url));
const schemaSql = await readFile(schemaPath, "utf8");
const TOKEN = "deadbeefdeadbeefdeadbeefdeadbeef";
const ORPHAN_TOKEN = "cafebabecafebabecafebabecafebabe";
const BODY = "SUPER_SECRET_RESUME_BODY";

function record(key, value) {
  const raw = JSON.stringify(value);
  return { key, raw, sha256: sha256Hex(raw) };
}

async function legacyHash(password) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(password));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function backupFixture(hash, blob) {
  const resume = record("resume:cn-1", {
    id: "cn-1",
    schemaVersion: 1,
    createdAt: 1710000000000,
    updatedAt: 1710000001000,
    resume: {
      basics: { name: "O'Brien; DROP TABLE resumes;-- 张三😀" },
      extras: { mofang: { keep: "魔方" }, blob, body: BODY },
    },
    presentation: { theme: "ink", layout: "sidebar", orientation: "landscape" },
    editorNote: "doc-field",
  });
  const share = record("share:" + TOKEN, {
    token: TOKEN,
    resumeId: "cn-1",
    passwordHash: hash,
    expiresAt: 1710000002000,
    revoked: false,
    presentation: { theme: "inherit", layout: "inherit", orientation: "inherit", layoutVariant: "inherit" },
    label: "分享 '引号'",
    createdAt: 1710000000500,
    theme: "night",
    customNote: "额外",
  });
  const orphan = record("share:" + ORPHAN_TOKEN, {
    token: ORPHAN_TOKEN,
    resumeId: "gone",
    passwordHash: null,
    expiresAt: 1,
    revoked: true,
    label: "孤儿",
    createdAt: 1710000000600,
  });
  const records = [
    resume,
    share,
    orphan,
    record("resume:index", { ids: ["cn-1"] }),
    record("share:index", { tokens: [TOKEN] }),
    { key: "resume:bad", raw: "{", sha256: sha256Hex("{") },
    record("resume:other", { id: "not-other", createdAt: 1, resume: { basics: { name: "x" } } }),
    record("share:abc", { token: "zzz", resumeId: "cn-1", createdAt: 1 }),
  ];
  return { records, resume, share, orphan };
}

test("export pages through every resume and share key", async () => {
  const values = {
    "resume:b": "{\"id\":\"b\"}",
    "resume:a": "{\"id\":\"a\"}",
    "share:tok": "{\"token\":\"tok\"}",
  };
  const pages = {
    "resume:": [
      { keys: [{ name: "resume:b" }], cursor: "c1", list_complete: false },
      { keys: [{ name: "resume:a" }], cursor: null, list_complete: true },
    ],
    "share:": [
      { keys: [{ name: "share:tok" }], cursor: null, list_complete: true },
    ],
  };
  const seen = { "resume:": 0, "share:": 0 };
  const logs = [];
  const exported = await exportKv({
    log: (line) => logs.push(line),
    async listPage(prefix, cursor) {
      const batch = pages[prefix][seen[prefix]++];
      if (seen[prefix] === 1) assert.equal(cursor, null);
      if (prefix === "resume:" && seen[prefix] === 2) assert.equal(cursor, "c1");
      return batch;
    },
    async getValue(key) { return values[key]; },
  });
  assert.deepEqual(exported.records.map((row) => row.key), ["resume:b", "resume:a", "share:tok"]);
  assert.equal(exported.records[0].sha256, sha256Hex(values["resume:b"]));
  assert.equal(logs.join("\n").includes("{\"id\":\"b\"}"), false);
  await assert.rejects(exportKv({
    async listPage() { return { keys: [{ name: "resume:a" }], cursor: null, list_complete: false }; },
    async getValue() { return "{}"; },
  }));
});

test("Cloudflare KV client paginates without putting credentials in errors", async () => {
  const token = "super-secret-token";
  let resumePages = 0;
  const fetchImpl = async (url, init) => {
    assert.equal(init.headers.Authorization, "Bearer " + token);
    const parsed = new URL(url);
    if (parsed.pathname.endsWith("/keys")) {
      const prefix = parsed.searchParams.get("prefix");
      assert.equal(parsed.searchParams.get("limit"), "1000");
      if (prefix === "resume:") {
        resumePages += 1;
        if (resumePages === 1) {
          assert.equal(parsed.searchParams.get("cursor"), null);
          return { ok: true, status: 200, json: async () => ({ success: true, result: [{ name: "resume:a" }], result_info: { cursor: "next" } }) };
        }
        assert.equal(parsed.searchParams.get("cursor"), "next");
        return { ok: true, status: 200, json: async () => ({ success: true, result: [{ name: "resume:b" }], result_info: {} }) };
      }
      return { ok: true, status: 200, json: async () => ({ success: true, result: [{ name: "share:tok" }], result_info: {} }) };
    }
    const key = decodeURIComponent(parsed.pathname.split("/values/")[1]);
    return { ok: true, status: 200, text: async () => key };
  };
  const source = cloudflareKvSource({ token, accountId: "acc", namespaceId: "ns", fetchImpl });
  const exported = await exportKv({ listPage: source.listPage, getValue: source.getValue });
  assert.deepEqual(exported.records.map((row) => row.key), ["resume:a", "resume:b", "share:tok"]);
  const denied = cloudflareKvSource({
    token,
    accountId: "acc",
    namespaceId: "ns",
    fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({ success: false }) }),
  });
  await assert.rejects(denied.listPage("resume:", null), (error) => {
    assert.equal(error.message.includes(token), false);
    assert.match(error.message, /HTTP 403/);
    return true;
  });
  assert.throws(() => cloudflareKvSource({ token: "", accountId: "", namespaceId: "" }), /CLOUDFLARE_API_TOKEN/);
});

test("import is idempotent, keeps orphans and legacy hashes, and verify matches", async () => {
  const hash = await legacyHash("oldpw");
  const blob = "大".repeat(100000);
  const { records } = backupFixture(hash, blob);
  const planned = planImport(records, { now: 42 });
  assert.equal(planned.report.counts.imported, 3);
  assert.ok(planned.report.counts.anomaly >= 4);
  assert.equal(planned.report.counts.orphan, 1);
  assert.equal(planned.report.ok, false);
  const codes = planned.report.items.filter((row) => row.status === "anomaly").map((row) => row.code);
  assert.ok(codes.includes("INDEX_KEY"));
  assert.ok(codes.includes("INVALID_JSON"));
  assert.ok(codes.includes("ID_MISMATCH"));
  assert.ok(codes.includes("TOKEN_MISMATCH"));
  assert.equal(planned.sql.includes("INSERT OR REPLACE"), false);
  assert.equal(JSON.stringify(planned.report).includes(BODY), false);
  assert.equal(JSON.stringify(planned.report).includes(hash), false);

  const loaded = loadD1FromSql({ schemaSql, importSql: planned.sql });
  assert.equal(loaded.resumes.length, 1);
  assert.equal(loaded.shares.length, 2);
  assert.equal(loaded.migration_imports.length, 3);
  loadD1FromSql({ schemaSql, importSql: planned.sql + "\n" + planned.sql });
  const appliedTwice = loadD1FromSql({ schemaSql, importSql: planned.sql + "\n" + planned.sql });
  assert.equal(appliedTwice.resumes.length, 1);
  assert.equal(appliedTwice.shares.length, 2);
  assert.equal(appliedTwice.migration_imports.length, 3);

  const { d1 } = openTestD1FromFile(schemaPath);
  d1.exec(planned.sql);
  const resumes = d1ResumeRepository(d1);
  const shares = d1ShareRepository(d1);
  const doc = await resumes.get("cn-1");
  assert.equal(doc.resume.basics.name, "O'Brien; DROP TABLE resumes;-- 张三😀");
  assert.equal(doc.resume.extras.mofang.keep, "魔方");
  assert.equal(doc.resume.extras.blob, blob);
  assert.equal(doc.resume.extras.body, BODY);
  assert.equal(doc.presentation.theme, "ink");
  assert.equal(doc.presentation.layout, "sidebar");
  assert.equal(doc.createdAt, 1710000000000);
  assert.equal(doc.updatedAt, 1710000001000);
  assert.equal(doc.revision, 1);
  const share = await shares.get(TOKEN);
  assert.equal(share.passwordHash, hash);
  assert.equal(await verifyPassword("oldpw", share.passwordHash), true);
  assert.equal(share.expiresAt, 1710000002000);
  assert.equal(share.revoked, false);
  assert.equal(share.theme, "night");
  assert.equal(share.customNote, "额外");
  assert.equal(share.label, "分享 '引号'");
  assert.equal(share.presentation.theme, "inherit");
  assert.equal(share.updatedAt, undefined);
  const orphan = await shares.get(ORPHAN_TOKEN);
  assert.equal(orphan.revoked, true);
  assert.equal(orphan.expiresAt, 1);
  assert.equal(orphan.resumeId, "gone");
  const listed = await shares.list(["cn-1"]);
  assert.equal(listed.find((row) => row.token === ORPHAN_TOKEN).resumeMissing, true);
  assert.equal(listed.find((row) => row.token === TOKEN).resumeMissing, false);

  const report = compareBackupToD1(records, loaded);
  assert.equal(report.consistent, true);
  assert.equal(report.resumes.matched, 1);
  assert.equal(report.shares.matched, 2);
  assert.equal(report.shares.orphans, 1);
  assert.equal(report.hashes.matched, 3);
  assert.equal(report.anomalies.length >= 4, true);
  assert.equal(JSON.stringify(report).includes(BODY), false);
  assert.equal(JSON.stringify(report).includes(hash), false);

  const state = stateFromD1(loaded);
  const again = planImport(records, { state, now: 43 });
  assert.equal(again.report.counts.imported, 0);
  assert.equal(again.report.counts.skipped, 3);
  assert.equal(again.report.counts.conflict, 0);
  assert.equal(again.sql.includes("INSERT INTO"), false);

  const changed = records.map((row) => {
    if (row.key !== "resume:cn-1") return row;
    const value = JSON.parse(row.raw);
    value.resume.basics.name = "NEW_NAME_SENTINEL";
    const raw = JSON.stringify(value);
    return { key: row.key, raw, sha256: sha256Hex(raw) };
  });
  const conflict = planImport(changed, { state, now: 44 });
  const resumeItem = conflict.report.items.find((row) => row.key === "resume:cn-1");
  assert.equal(resumeItem.status, "conflict");
  assert.equal(resumeItem.code, "HASH_CONFLICT");
  assert.equal(conflict.sql.includes("NEW_NAME_SENTINEL"), false);
  assert.equal(conflict.sql.includes("INSERT INTO"), false);
  assert.equal((await resumes.get("cn-1")).resume.basics.name.includes("O'Brien"), true);

  const exists = planImport(records, { state: { imports: {}, resumeIds: ["cn-1"], shareTokens: [] }, now: 45 });
  assert.equal(exists.report.items.find((row) => row.key === "resume:cn-1").code, "TARGET_EXISTS");
  assert.equal(exists.sql.includes("O'Brien"), false);

  const tampered = structuredClone(loaded);
  tampered.resumes[0].resume_json = tampered.resumes[0].resume_json.replace("魔方", "改过");
  const bad = compareBackupToD1(records, tampered);
  assert.equal(bad.consistent, false);
  assert.ok(bad.resumes.mismatched[0].fields.includes("resume"));
  assert.equal(JSON.stringify(bad).includes(hash), false);
});

test("file backup normalizes wrangler-style JSON and CLI logs stay redacted", async () => {
  const hash = await legacyHash("oldpw");
  const { records } = backupFixture(hash, "blob");
  const dir = await mkdtemp(join(tmpdir(), "reshare-migrate-"));
  try {
    const dump = join(dir, "dump.json");
    const backup = join(dir, "backup.jsonl");
    const manifest = join(dir, "manifest.json");
    const sql = join(dir, "import.sql");
    const importReport = join(dir, "import.json");
    const verifyReport = join(dir, "verify.json");
    const asMap = {};
    for (const row of records) asMap[row.key] = row.raw;
    await writeFile(dump, JSON.stringify(asMap));
    const normalized = recordsFromFileText(JSON.stringify(asMap));
    assert.equal(normalized.records.length, records.length);
    assert.equal(normalized.records[0].sha256, sha256Hex(normalized.records[0].raw));

    const env = { ...process.env };
    for (const key of ["CLOUDFLARE_API_TOKEN", "CF_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "CF_ACCOUNT_ID", "RESUME_KV_NAMESPACE_ID", "KV_NAMESPACE_ID"]) {
      delete env[key];
    }
    const exported = spawnSync(process.execPath, [
      "scripts/export-kv.mjs", "--from-file", dump, "--out", backup, "--manifest", manifest,
    ], { cwd: process.cwd(), env, encoding: "utf8" });
    assert.equal(exported.status, 0, exported.stderr);
    const exportText = exported.stdout + exported.stderr;
    assert.equal(exportText.includes(BODY), false);
    assert.equal(exportText.includes(TOKEN), false);
    assert.equal(exportText.includes(hash), false);
    const manifestJson = JSON.parse(await readFile(manifest, "utf8"));
    assert.equal(JSON.stringify(manifestJson).includes(BODY), false);
    assert.equal(manifestJson.counts.resume >= 1, true);
    assert.equal(manifestJson.keys.some((row) => row.key === "share:" + TOKEN && row.sha256), true);

    const imported = spawnSync(process.execPath, [
      "scripts/import-d1.mjs", "--backup", backup, "--sql", sql, "--report", importReport, "--now", "42",
    ], { cwd: process.cwd(), env, encoding: "utf8" });
    assert.equal(imported.status, 0, imported.stderr);
    const importText = imported.stdout + imported.stderr;
    assert.equal(importText.includes(BODY), false);
    assert.equal(importText.includes(TOKEN), false);
    assert.equal(importText.includes(hash), false);
    assert.match(importText, /imported=3/);

    const verified = spawnSync(process.execPath, [
      "scripts/verify-migration.mjs", "--backup", backup, "--sql", sql, "--report", verifyReport, "--schema", schemaPath,
    ], { cwd: process.cwd(), env, encoding: "utf8" });
    assert.equal(verified.status, 0, verified.stderr);
    const verifyText = verified.stdout + verified.stderr;
    assert.equal(verifyText.includes(BODY), false);
    assert.equal(verifyText.includes(TOKEN), false);
    assert.equal(verifyText.includes(hash), false);
    assert.match(verifyText, /consistent=true/);
    const missing = spawnSync(process.execPath, ["scripts/export-kv.mjs", "--api", "--out", backup, "--manifest", manifest], {
      cwd: process.cwd(),
      env,
      encoding: "utf8",
    });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /CLOUDFLARE_API_TOKEN/);
    assert.equal(missing.stderr.includes("super-secret-token"), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
