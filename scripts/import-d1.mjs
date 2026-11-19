#!/usr/bin/env node
/**
 * Turn a KV backup into an auditable D1 import.
 *
 * Offline step: backup JSON/JSONL → SQL file + report.
 * Apply migrations/0001_initial.sql yourself, then:
 *   npx wrangler d1 execute reshare --remote --file import.sql
 * This script does not talk to Cloudflare.
 *
 * Idempotency is source_key + source_sha256 in migration_imports.
 * Same hash is skipped. A different hash is a conflict and does not overwrite.
 * Reports list every anomaly. They contain source keys, never resume bodies or password hashes.
 *
 *   node scripts/import-d1.mjs --backup backup.jsonl --sql import.sql --report report.json [--state state.json] [--now ms]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { SHARE_COLUMN_KEYS, ensureSharePresentation } from "../src/repositories/share-record.js";
import { parseArgs, readBackupFile, sha256Hex, sqlEq, sqlLiteral } from "./lib/migration-common.mjs";

const DOC_FIELDS = new Set(["id", "schemaVersion", "createdAt", "updatedAt", "resume", "presentation"]);
const PRESENTATION_HINTS = ["layout", "layoutVariant", "theme", "themeOverrides", "orientation"];

function anomaly(key, code, sha256 = null) {
  return { key, code, sha256 };
}

function presentationFromDoc(parsed) {
  if (parsed.presentation && typeof parsed.presentation === "object" && !Array.isArray(parsed.presentation)) {
    return { presentation: parsed.presentation, folded: [] };
  }
  const presentation = {};
  const folded = [];
  for (const key of PRESENTATION_HINTS) {
    if (parsed[key] != null) {
      presentation[key] = parsed[key];
      folded.push(key);
    }
  }
  return { presentation, folded };
}

function parseResume(record, sha256) {
  let parsed;
  try {
    parsed = JSON.parse(record.raw);
  } catch {
    return anomaly(record.key, "INVALID_JSON", sha256);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return anomaly(record.key, "INVALID_JSON", sha256);
  }
  const keyId = record.key.slice("resume:".length);
  if (!parsed.id || typeof parsed.id !== "string") return anomaly(record.key, "MISSING_ID", sha256);
  if (parsed.id !== keyId) return anomaly(record.key, "ID_MISMATCH", sha256);
  if (!parsed.resume || typeof parsed.resume !== "object" || Array.isArray(parsed.resume)) {
    return anomaly(record.key, "MISSING_RESUME", sha256);
  }
  if (!Number.isFinite(Number(parsed.createdAt))) return anomaly(record.key, "MISSING_CREATED_AT", sha256);
  if (parsed.updatedAt != null && !Number.isFinite(Number(parsed.updatedAt))) {
    return anomaly(record.key, "BAD_UPDATED_AT", sha256);
  }
  const warnings = [];
  const createdAt = Number(parsed.createdAt);
  let updatedAt = createdAt;
  if (parsed.updatedAt == null) warnings.push({ code: "MISSING_UPDATED_AT" });
  else updatedAt = Number(parsed.updatedAt);
  const { presentation, folded } = presentationFromDoc(parsed);
  if (folded.length) warnings.push({ code: "FOLDED_DOC_PRESENTATION", fields: folded });
  else if (!parsed.presentation) warnings.push({ code: "MISSING_PRESENTATION" });
  const unknown = Object.keys(parsed).filter((key) => {
    if (DOC_FIELDS.has(key)) return false;
    if (!parsed.presentation && PRESENTATION_HINTS.includes(key)) return false;
    return true;
  });
  if (unknown.length) warnings.push({ code: "UNKNOWN_DOC_FIELDS", fields: unknown });
  const schemaVersion = Number.isFinite(Number(parsed.schemaVersion)) ? Math.trunc(Number(parsed.schemaVersion)) : 1;
  return {
    kind: "resume",
    key: record.key,
    sha256,
    id: parsed.id,
    schemaVersion,
    resume: parsed.resume,
    presentation,
    createdAt,
    updatedAt,
    warnings,
  };
}

function parseShare(record, sha256) {
  let parsed;
  try {
    parsed = JSON.parse(record.raw);
  } catch {
    return anomaly(record.key, "INVALID_JSON", sha256);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return anomaly(record.key, "INVALID_JSON", sha256);
  }
  const keyToken = record.key.slice("share:".length);
  if (!parsed.token || typeof parsed.token !== "string") return anomaly(record.key, "MISSING_TOKEN", sha256);
  if (parsed.token !== keyToken) return anomaly(record.key, "TOKEN_MISMATCH", sha256);
  if (!parsed.resumeId || typeof parsed.resumeId !== "string") return anomaly(record.key, "MISSING_RESUME_ID", sha256);
  if (!Number.isFinite(Number(parsed.createdAt))) return anomaly(record.key, "MISSING_CREATED_AT", sha256);
  if (parsed.expiresAt != null && parsed.expiresAt !== "" && !Number.isFinite(Number(parsed.expiresAt))) {
    return anomaly(record.key, "BAD_EXPIRES_AT", sha256);
  }
  if (parsed.updatedAt != null && parsed.updatedAt !== "" && !Number.isFinite(Number(parsed.updatedAt))) {
    return anomaly(record.key, "BAD_UPDATED_AT", sha256);
  }
  if (parsed.passwordHash != null && parsed.passwordHash !== "" && typeof parsed.passwordHash !== "string") {
    return anomaly(record.key, "BAD_PASSWORD_HASH", sha256);
  }
  if (parsed.presentation != null && (typeof parsed.presentation !== "object" || Array.isArray(parsed.presentation))) {
    return anomaly(record.key, "BAD_PRESENTATION", sha256);
  }
  const warnings = [];
  const draft = { ...parsed };
  if (!draft.presentation) {
    warnings.push({ code: "MISSING_PRESENTATION" });
    ensureSharePresentation(draft);
  }
  const legacy = {};
  const standard = new Set(SHARE_COLUMN_KEYS);
  for (const [key, value] of Object.entries(parsed)) {
    if (!standard.has(key)) legacy[key] = value;
  }
  return {
    kind: "share",
    key: record.key,
    sha256,
    token: parsed.token,
    resumeId: parsed.resumeId,
    passwordHash: parsed.passwordHash == null || parsed.passwordHash === "" ? null : parsed.passwordHash,
    expiresAt: parsed.expiresAt == null || parsed.expiresAt === "" ? null : Number(parsed.expiresAt),
    revoked: parsed.revoked ? 1 : 0,
    presentation: draft.presentation,
    label: parsed.label == null ? "" : String(parsed.label),
    createdAt: Number(parsed.createdAt),
    updatedAt: parsed.updatedAt == null || parsed.updatedAt === "" ? null : Number(parsed.updatedAt),
    legacy: Object.keys(legacy).length ? legacy : null,
    warnings,
  };
}

export function parseBackupRecords(records) {
  const anomalies = [];
  const resumes = [];
  const shareDrafts = [];
  for (const record of records || []) {
    const key = record?.key || "";
    if (!key) {
      anomalies.push(anomaly("", "MISSING_KEY"));
      continue;
    }
    if (key === "resume:index" || key === "share:index") {
      const sha256 = record.raw == null ? null : sha256Hex(String(record.raw));
      anomalies.push(anomaly(key, "INDEX_KEY", sha256));
      continue;
    }
    if (record.raw == null) {
      anomalies.push(anomaly(key, "MISSING_VALUE"));
      continue;
    }
    const raw = String(record.raw);
    const sha256 = sha256Hex(raw);
    if (record.sha256 && record.sha256 !== sha256) {
      anomalies.push(anomaly(key, "SHA256_MISMATCH", sha256));
      continue;
    }
    const normalized = { key, raw, sha256: record.sha256 || null };
    if (key.startsWith("resume:")) {
      const parsed = parseResume(normalized, sha256);
      if (parsed.code) anomalies.push(parsed);
      else resumes.push(parsed);
    } else if (key.startsWith("share:")) {
      const parsed = parseShare(normalized, sha256);
      if (parsed.code) anomalies.push(parsed);
      else shareDrafts.push(parsed);
    } else {
      anomalies.push(anomaly(key, "UNEXPECTED_PREFIX", sha256));
    }
  }
  const ids = new Set(resumes.map((row) => row.id));
  const shares = shareDrafts.map((row) => {
    const orphan = !ids.has(row.resumeId);
    const warnings = orphan ? [...row.warnings, { code: "ORPHAN_SHARE" }] : row.warnings;
    return { ...row, orphan, warnings };
  });
  return { resumes, shares, anomalies };
}

function decide(key, sha256, targetExists, imports) {
  const previous = imports[key];
  if (typeof previous === "string" && previous === sha256) return { status: "skipped" };
  if (typeof previous === "string" && previous !== sha256) return { status: "conflict", code: "HASH_CONFLICT" };
  if (targetExists) return { status: "conflict", code: "TARGET_EXISTS" };
  return { status: "imported" };
}

function resumeSql(row, now) {
  const resumeJson = JSON.stringify(row.resume);
  const presentationJson = JSON.stringify(row.presentation);
  const insert = `INSERT INTO resumes (id, schema_version, resume_json, presentation_json, created_at, updated_at, revision)
SELECT ${sqlLiteral(row.id)}, ${sqlLiteral(row.schemaVersion)}, ${sqlLiteral(resumeJson)}, ${sqlLiteral(presentationJson)}, ${sqlLiteral(row.createdAt)}, ${sqlLiteral(row.updatedAt)}, 1
WHERE NOT EXISTS (SELECT 1 FROM resumes WHERE id = ${sqlLiteral(row.id)})
  AND NOT EXISTS (SELECT 1 FROM migration_imports WHERE source_key = ${sqlLiteral(row.key)});`;
  const audit = `INSERT INTO migration_imports (source_key, source_sha256, imported_at, result)
SELECT ${sqlLiteral(row.key)}, ${sqlLiteral(row.sha256)}, ${sqlLiteral(now)}, 'imported'
WHERE NOT EXISTS (SELECT 1 FROM migration_imports WHERE source_key = ${sqlLiteral(row.key)})
  AND EXISTS (
    SELECT 1 FROM resumes WHERE ${[
      sqlEq("id", row.id),
      sqlEq("schema_version", row.schemaVersion),
      sqlEq("resume_json", resumeJson),
      sqlEq("presentation_json", presentationJson),
      sqlEq("created_at", row.createdAt),
      sqlEq("updated_at", row.updatedAt),
      "revision = 1",
    ].join(" AND ")}
  );`;
  return [insert, audit];
}

function shareSql(row, now) {
  const presentationJson = JSON.stringify(row.presentation);
  const legacyJson = row.legacy ? JSON.stringify(row.legacy) : null;
  const insert = `INSERT INTO shares (token, resume_id, password_hash, expires_at, revoked, presentation_json, label, created_at, updated_at, legacy_json)
SELECT ${sqlLiteral(row.token)}, ${sqlLiteral(row.resumeId)}, ${sqlLiteral(row.passwordHash)}, ${sqlLiteral(row.expiresAt)}, ${sqlLiteral(row.revoked)}, ${sqlLiteral(presentationJson)}, ${sqlLiteral(row.label)}, ${sqlLiteral(row.createdAt)}, ${sqlLiteral(row.updatedAt)}, ${sqlLiteral(legacyJson)}
WHERE NOT EXISTS (SELECT 1 FROM shares WHERE token = ${sqlLiteral(row.token)})
  AND NOT EXISTS (SELECT 1 FROM migration_imports WHERE source_key = ${sqlLiteral(row.key)});`;
  const audit = `INSERT INTO migration_imports (source_key, source_sha256, imported_at, result)
SELECT ${sqlLiteral(row.key)}, ${sqlLiteral(row.sha256)}, ${sqlLiteral(now)}, 'imported'
WHERE NOT EXISTS (SELECT 1 FROM migration_imports WHERE source_key = ${sqlLiteral(row.key)})
  AND EXISTS (
    SELECT 1 FROM shares WHERE ${[
      sqlEq("token", row.token),
      sqlEq("resume_id", row.resumeId),
      sqlEq("password_hash", row.passwordHash),
      sqlEq("expires_at", row.expiresAt),
      sqlEq("revoked", row.revoked),
      sqlEq("presentation_json", presentationJson),
      sqlEq("label", row.label),
      sqlEq("created_at", row.createdAt),
      sqlEq("updated_at", row.updatedAt),
      sqlEq("legacy_json", legacyJson),
    ].join(" AND ")}
  );`;
  return [insert, audit];
}

function item(row, decision) {
  return {
    key: row.key,
    sha256: row.sha256,
    status: decision.status,
    code: decision.code || null,
    orphan: !!row.orphan,
    warnings: row.warnings || [],
  };
}

export function planImport(records, options = {}) {
  const now = options.now ?? Date.now();
  const state = options.state || {};
  const imports = state.imports || {};
  const resumeIds = new Set(state.resumeIds || []);
  const shareTokens = new Set(state.shareTokens || []);
  const parsed = parseBackupRecords(records);
  const items = parsed.anomalies.map((row) => ({
    key: row.key,
    sha256: row.sha256,
    status: "anomaly",
    code: row.code,
    orphan: false,
    warnings: [],
  }));
  const statements = [];
  for (const row of parsed.resumes) {
    const decision = decide(row.key, row.sha256, resumeIds.has(row.id), imports);
    items.push(item(row, decision));
    if (decision.status === "imported") statements.push(...resumeSql(row, now));
  }
  for (const row of parsed.shares) {
    const decision = decide(row.key, row.sha256, shareTokens.has(row.token), imports);
    items.push(item(row, decision));
    if (decision.status === "imported") statements.push(...shareSql(row, now));
  }
  const count = (status) => items.filter((row) => row.status === status).length;
  const report = {
    generatedAt: now,
    ok: items.every((row) => row.status === "imported" || row.status === "skipped"),
    counts: {
      imported: count("imported"),
      skipped: count("skipped"),
      conflict: count("conflict"),
      anomaly: count("anomaly"),
      orphan: items.filter((row) => row.orphan).length,
    },
    items,
  };
  const sql = [
    "-- reshare-d1-import",
    "-- apply migrations/0001_initial.sql first",
    "-- each statement is idempotent; no explicit transaction (D1 may already be inside one)",
    ...statements,
    "",
  ].join("\n");
  return { sql, report };
}

export function stateFromD1(d1) {
  const imports = {};
  for (const row of d1.migration_imports || []) imports[row.source_key] = row.source_sha256;
  return {
    imports,
    resumeIds: (d1.resumes || []).map((row) => row.id),
    shareTokens: (d1.shares || []).map((row) => row.token),
  };
}

function usage() {
  return "usage: node scripts/import-d1.mjs --backup backup.jsonl --sql import.sql --report report.json [--state state.json] [--now ms]";
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.backup || !args.sql || !args.report) {
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  const records = readBackupFile(args.backup);
  const state = args.state ? JSON.parse(readFileSync(args.state, "utf8")) : {};
  const now = args.now != null ? Number(args.now) : Date.now();
  const { sql, report } = planImport(records, { state, now });
  writeFileSync(args.sql, sql);
  writeFileSync(args.report, JSON.stringify(report, null, 2) + "\n");
  console.log(
    "import imported=" + report.counts.imported +
    " skipped=" + report.counts.skipped +
    " conflict=" + report.counts.conflict +
    " anomaly=" + report.counts.anomaly +
    " orphan=" + report.counts.orphan
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(error?.message || "import failed");
    process.exitCode = 1;
  }
}
