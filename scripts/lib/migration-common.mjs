import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export function sha256Hex(text) {
  return createHash("sha256").update(String(text), "utf8").digest("hex");
}

/** Logs may name a key, but never the full share token. */
export function redactKey(key) {
  const text = String(key || "");
  const index = text.indexOf(":");
  if (index < 0) return "key";
  const prefix = text.slice(0, index + 1);
  const rest = text.slice(index + 1);
  const keep = prefix === "share:" ? 4 : 8;
  if (rest.length <= keep) return prefix + "…";
  return prefix + rest.slice(0, keep) + "…";
}

export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next == null || next.startsWith("--")) out[key] = true;
    else {
      out[key] = next;
      i++;
    }
  }
  return out;
}

export function sameJson(a, b) {
  return JSON.stringify(canonicalize(a)) === JSON.stringify(canonicalize(b));
}

export function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = canonicalize(value[key]);
    return out;
  }
  return value;
}

function normalizeRecord(item) {
  if (!item || typeof item !== "object") return { key: "", raw: null, sha256: null };
  const key = item.key || item.name || "";
  let raw = item.raw;
  if (raw == null && item.value != null) {
    raw = typeof item.value === "string" ? item.value : JSON.stringify(item.value);
  }
  if (raw != null) raw = String(raw);
  return { key, raw: raw ?? null, sha256: item.sha256 || null };
}

function parseBackupDocument(data) {
  if (Array.isArray(data)) return data.map(normalizeRecord);
  if (Array.isArray(data.records)) return data.records.map(normalizeRecord);
  if (Array.isArray(data.keys)) return data.keys.map(normalizeRecord);
  if (data.key || data.name) return [normalizeRecord(data)];
  return Object.entries(data)
    .filter(([key]) => key.startsWith("resume:") || key.startsWith("share:"))
    .map(([key, value]) => normalizeRecord({ key, value }));
}

export function parseBackupText(text) {
  const source = String(text || "").replace(/^\uFEFF/, "");
  const trimmed = source.trim();
  if (!trimmed) return [];
  const lines = source.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  // JSONL backups start with "{" on every line. A pretty-printed document does not.
  if (lines.length > 1 && lines.every((line) => line.startsWith("{"))) {
    return lines.map((line) => normalizeRecord(JSON.parse(line)));
  }
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return parseBackupDocument(JSON.parse(trimmed));
  return lines.map((line) => normalizeRecord(JSON.parse(line)));
}

export function readBackupFile(path) {
  return parseBackupText(readFileSync(path, "utf8"));
}

export function sqlLiteral(value) {
  if (value == null) return "NULL";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("SQL 拒绝非有限数字");
    return String(value);
  }
  if (typeof value === "bigint") return value.toString();
  return "'" + String(value).replaceAll("'", "''") + "'";
}

export function sqlEq(column, value) {
  if (value == null) return column + " IS NULL";
  return column + " = " + sqlLiteral(value);
}
