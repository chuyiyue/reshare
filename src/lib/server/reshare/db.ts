// D1 repositories for the Reshare layer. Schema is the legacy Reshare
// schema (migrations/0001_initial.sql, 0002_profiles.sql) so the existing
// production database stays compatible at cutover. resume_json now holds
// Magic Resume ResumeData JSON; presentation_json holds { templateId }.
import type { ReshareEnv } from "./auth";

export interface D1Like {
  prepare(sql: string): {
    bind(...args: unknown[]): {
      run(): Promise<unknown>;
      first<T = Record<string, unknown>>(): Promise<T | null>;
      all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
    };
  };
}

export async function getEnv(): Promise<ReshareEnv & { DB?: D1Like }> {
  let cfEnv: Record<string, unknown> = {};
  try {
    // Available in workerd; absent in plain Node dev/test.
    const mod = await import(/* @vite-ignore */ "cloudflare:workers" as string);
    cfEnv = (mod as { env: Record<string, unknown> }).env || {};
  } catch { /* Node fallback below */ }
  return {
    ADMIN_PASSWORD: (cfEnv.ADMIN_PASSWORD as string) || process.env.ADMIN_PASSWORD,
    SESSION_SECRET: (cfEnv.SESSION_SECRET as string) || process.env.SESSION_SECRET,
    SESSION_TTL_SEC: (cfEnv.SESSION_TTL_SEC as string) || process.env.SESSION_TTL_SEC,
    APP_VERSION: (cfEnv.APP_VERSION as string) || process.env.APP_VERSION,
    APP_COMMIT: (cfEnv.APP_COMMIT as string) || process.env.APP_COMMIT,
    APP_DEPLOYED_AT: (cfEnv.APP_DEPLOYED_AT as string) || process.env.APP_DEPLOYED_AT,
    DB: cfEnv.DB as D1Like | undefined,
  };
}

export interface ResumeRow {
  id: string; resume_json: string; presentation_json: string;
  created_at: number; updated_at: number; revision: number; status?: string;
}
export interface ShareRow {
  token: string; resume_id: string; password_hash: string | null;
  expires_at: number | null; revoked: number; presentation_json: string;
  label: string; created_at: number; updated_at: number | null;
}

export function resumeRepo(db: D1Like) {
  return {
    async list(): Promise<ResumeRow[]> {
      const { results } = await db.prepare(
        "SELECT id, resume_json, presentation_json, created_at, updated_at, revision, status FROM resumes ORDER BY updated_at DESC"
      ).bind().all<ResumeRow>();
      return results;
    },
    async get(id: string): Promise<ResumeRow | null> {
      return db.prepare(
        "SELECT id, resume_json, presentation_json, created_at, updated_at, revision, status FROM resumes WHERE id = ?"
      ).bind(id).first<ResumeRow>();
    },
    async upsert(id: string, resumeJson: string, presentationJson: string): Promise<void> {
      const now = Date.now();
      await db.prepare(
        `INSERT INTO resumes (id, schema_version, resume_json, presentation_json, created_at, updated_at, revision, status)
         VALUES (?, 1, ?, ?, ?, ?, 1, 'active')
         ON CONFLICT(id) DO UPDATE SET resume_json = excluded.resume_json,
           presentation_json = excluded.presentation_json, updated_at = excluded.updated_at,
           revision = resumes.revision + 1`
      ).bind(id, resumeJson, presentationJson, now, now).run();
    },
    async remove(id: string): Promise<void> {
      // Legacy rule: deleting a resume does not cascade-delete shares.
      await db.prepare("DELETE FROM resumes WHERE id = ?").bind(id).run();
    },
  };
}

export function shareRepo(db: D1Like) {
  return {
    async list(): Promise<ShareRow[]> {
      const { results } = await db.prepare(
        "SELECT token, resume_id, password_hash, expires_at, revoked, presentation_json, label, created_at, updated_at FROM shares ORDER BY created_at DESC"
      ).bind().all<ShareRow>();
      return results;
    },
    async get(token: string): Promise<ShareRow | null> {
      return db.prepare(
        "SELECT token, resume_id, password_hash, expires_at, revoked, presentation_json, label, created_at, updated_at FROM shares WHERE token = ?"
      ).bind(token).first<ShareRow>();
    },
    async create(row: ShareRow): Promise<void> {
      await db.prepare(
        `INSERT INTO shares (token, resume_id, password_hash, expires_at, revoked, presentation_json, label, created_at, updated_at)
         VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)`
      ).bind(row.token, row.resume_id, row.password_hash, row.expires_at, row.presentation_json, row.label, row.created_at, row.updated_at).run();
    },
    async revoke(token: string): Promise<void> {
      await db.prepare("UPDATE shares SET revoked = 1, updated_at = ? WHERE token = ?").bind(Date.now(), token).run();
    },
  };
}

export function publicShare(row: ShareRow, origin: string) {
  return {
    token: row.token, resumeId: row.resume_id, label: row.label,
    hasPassword: !!row.password_hash, expiresAt: row.expires_at,
    revoked: !!row.revoked, createdAt: row.created_at,
    url: `${origin}/s/${row.token}`,
  };
}
