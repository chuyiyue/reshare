#!/usr/bin/env node
/**
 * Export every resume: and share: key from Cloudflare KV.
 *
 * Credentials come only from the environment:
 *   CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, RESUME_KV_NAMESPACE_ID
 * Stdout never prints resume bodies, full share tokens, password hashes, or credential values.
 *
 *   node scripts/export-kv.mjs --api --out backup.jsonl --manifest manifest.json
 *   node scripts/export-kv.mjs --from-file dump.json --out backup.jsonl --manifest manifest.json
 */
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs, parseBackupText, redactKey, sha256Hex } from "./lib/migration-common.mjs";

const PREFIXES = ["resume:", "share:"];

export function cloudflareKvSource({
  token,
  accountId,
  namespaceId,
  fetchImpl = globalThis.fetch,
  limit = 1000,
} = {}) {
  if (!token || !accountId || !namespaceId) {
    throw new Error("缺少环境变量 CLOUDFLARE_API_TOKEN、CLOUDFLARE_ACCOUNT_ID 或 RESUME_KV_NAMESPACE_ID");
  }
  const base = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/storage/kv/namespaces/${encodeURIComponent(namespaceId)}`;
  const headers = { Authorization: "Bearer " + token };
  return {
    async listPage(prefix, cursor) {
      const url = new URL(base + "/keys");
      url.searchParams.set("prefix", prefix);
      url.searchParams.set("limit", String(limit));
      if (cursor) url.searchParams.set("cursor", cursor);
      const res = await fetchImpl(url, { headers });
      if (!res.ok) throw new Error("KV list failed: HTTP " + res.status);
      const body = await res.json();
      if (!body || body.success !== true) throw new Error("KV list failed");
      const keys = (body.result || []).map((row) => ({ name: row.name }));
      const next = body.result_info?.cursor || "";
      return { keys, cursor: next || null, list_complete: !next };
    },
    async getValue(key) {
      const url = base + "/values/" + encodeURIComponent(key);
      const res = await fetchImpl(url, { headers });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error("KV get failed: HTTP " + res.status);
      return await res.text();
    },
  };
}

export function credentialsFromEnv(env = process.env) {
  return {
    token: env.CLOUDFLARE_API_TOKEN || env.CF_API_TOKEN || "",
    accountId: env.CLOUDFLARE_ACCOUNT_ID || env.CF_ACCOUNT_ID || "",
    namespaceId: env.RESUME_KV_NAMESPACE_ID || env.KV_NAMESPACE_ID || "",
  };
}

/**
 * Page through every prefix until list_complete.
 * `listPage(prefix, cursor)` → { keys: [{name}], cursor, list_complete }.
 */
export async function exportKv({ listPage, getValue, prefixes = PREFIXES, log = () => {} }) {
  const records = [];
  const missing = [];
  for (const prefix of prefixes) {
    let cursor = null;
    let pages = 0;
    do {
      pages += 1;
      if (pages > 100000) throw new Error("KV 分页次数异常");
      const page = await listPage(prefix, cursor);
      for (const key of page.keys || []) {
        const name = key.name;
        let raw;
        try {
          raw = await getValue(name);
        } catch (error) {
          log("get failed key=" + redactKey(name));
          throw error;
        }
        if (raw == null) {
          missing.push({ key: name });
          log("missing key=" + redactKey(name));
          continue;
        }
        const text = String(raw);
        records.push({ key: name, raw: text, sha256: sha256Hex(text) });
      }
      if (!page.list_complete && !page.cursor) throw new Error("KV 分页未完成但没有 cursor");
      if (!page.list_complete && page.cursor === cursor) throw new Error("KV 分页 cursor 没有前进");
      cursor = page.list_complete ? null : page.cursor;
    } while (cursor);
    log("prefix=" + prefix + " pages=" + pages);
  }
  return { records, missing };
}

export function recordsFromFileText(text) {
  const issues = [];
  const records = [];
  for (const record of parseBackupText(text)) {
    if (!record.key || record.raw == null) {
      issues.push({ key: record.key || "", code: "MISSING_VALUE" });
      continue;
    }
    const sha256 = sha256Hex(record.raw);
    if (record.sha256 && record.sha256 !== sha256) {
      issues.push({ key: record.key, code: "SHA256_MISMATCH" });
    }
    records.push({ key: record.key, raw: record.raw, sha256 });
  }
  return { records, issues };
}

export function manifestFor(records, missing, extra = {}) {
  let resumes = 0;
  let shares = 0;
  let other = 0;
  for (const record of records) {
    if (record.key.startsWith("resume:")) resumes += 1;
    else if (record.key.startsWith("share:")) shares += 1;
    else other += 1;
  }
  return {
    exportedAt: extra.exportedAt ?? Date.now(),
    source: extra.source || "kv",
    counts: { resume: resumes, share: shares, other, missing: missing.length },
    keys: [
      ...records.map((record) => ({
        key: record.key,
        sha256: record.sha256,
        bytes: Buffer.byteLength(record.raw, "utf8"),
      })),
      ...missing.map((row) => ({ key: row.key, missing: true })),
    ],
    issues: extra.issues || [],
  };
}

export function backupJsonl(records) {
  return records.map((record) => JSON.stringify({ key: record.key, raw: record.raw, sha256: record.sha256 })).join("\n") + (records.length ? "\n" : "");
}

function usage() {
  return "usage: node scripts/export-kv.mjs (--api | --from-file dump.json) --out backup.jsonl --manifest manifest.json";
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || (!args.api && !args["from-file"])) {
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  if (!args.out || !args.manifest) {
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  const log = (line) => console.log(line);
  let exported;
  let source;
  let issues = [];
  if (args["from-file"]) {
    const { readFileSync } = await import("node:fs");
    const loaded = recordsFromFileText(readFileSync(args["from-file"], "utf8"));
    exported = { records: loaded.records, missing: [] };
    issues = loaded.issues;
    source = "file";
    for (const issue of issues) log("issue code=" + issue.code + " key=" + redactKey(issue.key));
  } else {
    const creds = credentialsFromEnv();
    const api = cloudflareKvSource(creds);
    exported = await exportKv({ listPage: api.listPage, getValue: api.getValue, log });
    source = "kv-rest";
  }
  const manifest = manifestFor(exported.records, exported.missing, { source, issues });
  writeFileSync(args.out, backupJsonl(exported.records));
  writeFileSync(args.manifest, JSON.stringify(manifest, null, 2) + "\n");
  log(
    "exported resumes=" + manifest.counts.resume +
    " shares=" + manifest.counts.share +
    " missing=" + manifest.counts.missing
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error?.message || "export failed");
    process.exitCode = 1;
  });
}
