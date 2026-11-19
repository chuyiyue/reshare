#!/usr/bin/env node
/**
 * Compare a KV backup with exported D1 data.
 *
 *   node scripts/verify-migration.mjs --backup backup.jsonl --sql import.sql --report report.json
 *   node scripts/verify-migration.mjs --backup backup.jsonl --d1-json dump.json --report report.json
 *
 * --sql applies migrations/0001_initial.sql in a temporary sqlite database, then reads the rows.
 * The report lists hashes and field names. It does not include resume bodies or password hashes.
 * Stdout is a one-line summary.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, readBackupFile, sameJson } from "./lib/migration-common.mjs";
import { parseBackupRecords } from "./import-d1.mjs";

const defaultSchema = fileURLToPath(new URL("../migrations/0001_initial.sql", import.meta.url));

function asNumber(value) {
  if (typeof value === "bigint") return Number(value);
  return value;
}

function parseColumn(value) {
  if (value == null) return null;
  if (typeof value === "object") return value;
  return JSON.parse(value);
}

export function loadD1FromSql({ schemaSql, importSql }) {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(schemaSql);
  if (importSql && importSql.trim()) db.exec(importSql);
  return readD1Database(db);
}

function readD1Database(db) {
  return {
    resumes: db.prepare("SELECT * FROM resumes ORDER BY id ASC").all(),
    shares: db.prepare("SELECT * FROM shares ORDER BY token ASC").all(),
    migration_imports: db.prepare("SELECT * FROM migration_imports ORDER BY source_key ASC").all(),
  };
}

export function readD1Json(text) {
  const data = JSON.parse(text);
  return {
    resumes: data.resumes || [],
    shares: data.shares || [],
    migration_imports: data.migration_imports || data.migrationImports || [],
  };
}

function fieldsDiffer(pairs) {
  const fields = [];
  for (const [name, expected, actual] of pairs) {
    const objectLike = (expected && typeof expected === "object") || (actual && typeof actual === "object");
    const same = objectLike ? sameJson(expected, actual) : expected === actual;
    if (!same) fields.push(name);
  }
  return fields;
}

export function compareBackupToD1(records, d1) {
  const parsed = parseBackupRecords(records);
  const resumeRows = new Map((d1.resumes || []).map((row) => [row.id, row]));
  const shareRows = new Map((d1.shares || []).map((row) => [row.token, row]));
  const imports = new Map((d1.migration_imports || []).map((row) => [row.source_key, row]));
  const items = [];
  const hashMismatches = [];
  let hashMatched = 0;
  let resumeMatched = 0;
  let shareMatched = 0;
  const resumeMismatched = [];
  const shareMismatched = [];
  const seenResumeIds = new Set();
  const seenTokens = new Set();
  let orphans = 0;

  function checkHash(key, sha256) {
    const row = imports.get(key);
    if (!row || row.source_sha256 !== sha256) {
      hashMismatches.push({ key });
      return false;
    }
    hashMatched += 1;
    return true;
  }

  for (const expected of parsed.resumes) {
    seenResumeIds.add(expected.id);
    const row = resumeRows.get(expected.id);
    if (!row) {
      resumeMismatched.push({ key: expected.key, fields: ["missing"] });
      items.push({ key: expected.key, sha256: expected.sha256, status: "missing", fields: ["missing"], orphan: false });
      checkHash(expected.key, expected.sha256);
      continue;
    }
    let presentation = null;
    let resume = null;
    const fields = [];
    try {
      resume = parseColumn(row.resume_json);
      presentation = parseColumn(row.presentation_json);
    } catch {
      fields.push("json");
    }
    fields.push(...fieldsDiffer([
      ["schemaVersion", expected.schemaVersion, asNumber(row.schema_version)],
      ["resume", expected.resume, resume],
      ["presentation", expected.presentation, presentation],
      ["createdAt", expected.createdAt, asNumber(row.created_at)],
      ["updatedAt", expected.updatedAt, asNumber(row.updated_at)],
    ]));
    const hashOk = checkHash(expected.key, expected.sha256);
    if (!hashOk) fields.push("sha256");
    const unique = [...new Set(fields)];
    if (unique.length) {
      resumeMismatched.push({ key: expected.key, fields: unique });
      items.push({ key: expected.key, sha256: expected.sha256, status: "mismatch", fields: unique, orphan: false });
    } else {
      resumeMatched += 1;
      items.push({ key: expected.key, sha256: expected.sha256, status: "match", fields: [], orphan: false });
    }
  }

  for (const expected of parsed.shares) {
    seenTokens.add(expected.token);
    if (expected.orphan) orphans += 1;
    const row = shareRows.get(expected.token);
    if (!row) {
      shareMismatched.push({ key: expected.key, fields: ["missing"] });
      items.push({ key: expected.key, sha256: expected.sha256, status: "missing", fields: ["missing"], orphan: expected.orphan });
      checkHash(expected.key, expected.sha256);
      continue;
    }
    let presentation = null;
    let legacy = null;
    const fields = [];
    try {
      presentation = parseColumn(row.presentation_json);
      legacy = row.legacy_json == null ? null : parseColumn(row.legacy_json);
    } catch {
      fields.push("json");
    }
    fields.push(...fieldsDiffer([
      ["resumeId", expected.resumeId, row.resume_id],
      ["passwordHash", expected.passwordHash, row.password_hash ?? null],
      ["expiresAt", expected.expiresAt, row.expires_at == null ? null : asNumber(row.expires_at)],
      ["revoked", expected.revoked, asNumber(row.revoked)],
      ["presentation", expected.presentation, presentation],
      ["label", expected.label, row.label ?? ""],
      ["createdAt", expected.createdAt, asNumber(row.created_at)],
      ["updatedAt", expected.updatedAt, row.updated_at == null ? null : asNumber(row.updated_at)],
      ["legacy", expected.legacy, legacy],
    ]));
    const hashOk = checkHash(expected.key, expected.sha256);
    if (!hashOk) fields.push("sha256");
    const unique = [...new Set(fields)];
    if (unique.length) {
      shareMismatched.push({ key: expected.key, fields: unique });
      items.push({ key: expected.key, sha256: expected.sha256, status: "mismatch", fields: unique, orphan: expected.orphan });
    } else {
      shareMatched += 1;
      items.push({ key: expected.key, sha256: expected.sha256, status: "match", fields: [], orphan: expected.orphan });
    }
  }

  const extraResumes = (d1.resumes || []).map((row) => row.id).filter((id) => !seenResumeIds.has(id));
  const extraShares = (d1.shares || []).map((row) => row.token).filter((token) => !seenTokens.has(token));
  const consistent = resumeMismatched.length === 0
    && shareMismatched.length === 0
    && hashMismatches.length === 0
    && extraResumes.length === 0
    && extraShares.length === 0;
  return {
    ok: consistent && parsed.anomalies.length === 0,
    consistent,
    resumes: {
      backup: parsed.resumes.length + parsed.anomalies.filter((row) => String(row.key).startsWith("resume:")).length,
      importable: parsed.resumes.length,
      d1: (d1.resumes || []).length,
      matched: resumeMatched,
      mismatched: resumeMismatched,
      extra: extraResumes,
    },
    shares: {
      backup: parsed.shares.length + parsed.anomalies.filter((row) => String(row.key).startsWith("share:")).length,
      importable: parsed.shares.length,
      d1: (d1.shares || []).length,
      matched: shareMatched,
      orphans,
      mismatched: shareMismatched,
      extra: extraShares,
    },
    hashes: {
      checked: parsed.resumes.length + parsed.shares.length,
      matched: hashMatched,
      mismatched: hashMismatches,
    },
    anomalies: parsed.anomalies.map((row) => ({ key: row.key, code: row.code, sha256: row.sha256 })),
    items,
  };
}

export function formatSummary(report) {
  return "verify consistent=" + report.consistent +
    " resumes=" + report.resumes.matched + "/" + report.resumes.importable +
    " shares=" + report.shares.matched + "/" + report.shares.importable +
    " hashes=" + report.hashes.matched + "/" + report.hashes.checked +
    " anomalies=" + report.anomalies.length;
}

function usage() {
  return "usage: node scripts/verify-migration.mjs --backup backup.jsonl (--sql import.sql | --d1-json dump.json) --report report.json [--schema migrations/0001_initial.sql]";
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.backup || !args.report || (!args.sql && !args["d1-json"])) {
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  const records = readBackupFile(args.backup);
  const d1 = args["d1-json"]
    ? readD1Json(readFileSync(args["d1-json"], "utf8"))
    : loadD1FromSql({
      schemaSql: readFileSync(args.schema || defaultSchema, "utf8"),
      importSql: readFileSync(args.sql, "utf8"),
    });
  const report = compareBackupToD1(records, d1);
  writeFileSync(args.report, JSON.stringify(report, null, 2) + "\n");
  console.log(formatSummary(report));
  if (!report.consistent) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(error?.message || "verify failed");
    process.exitCode = 1;
  }
}
