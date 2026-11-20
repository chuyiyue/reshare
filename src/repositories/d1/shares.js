import { publicShare } from "../shares.js";
import { shareFromRow, splitShareFields } from "../share-record.js";

const UPSERT = `
INSERT INTO shares (
  token, resume_id, password_hash, expires_at, revoked,
  presentation_json, label, created_at, updated_at, legacy_json
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(token) DO UPDATE SET
  resume_id = excluded.resume_id,
  password_hash = excluded.password_hash,
  expires_at = excluded.expires_at,
  revoked = excluded.revoked,
  presentation_json = excluded.presentation_json,
  label = excluded.label,
  created_at = excluded.created_at,
  updated_at = excluded.updated_at,
  legacy_json = excluded.legacy_json
`;

export function d1ShareRepository(db) {
  return {
    async get(token) {
      const row = await db.prepare(
        `SELECT token, resume_id, password_hash, expires_at, revoked,
                presentation_json, label, created_at, updated_at, legacy_json
         FROM shares WHERE token = ?`
      ).bind(token).first();
      if (!row) return null;
      return shareFromRow(row);
    },
    async save(token, share) {
      const fields = splitShareFields(token, share);
      await db.prepare(UPSERT).bind(
        fields.token,
        fields.resumeId,
        fields.passwordHash,
        fields.expiresAt,
        fields.revoked,
        JSON.stringify(fields.presentation),
        fields.label,
        fields.createdAt,
        fields.updatedAt,
        fields.legacy ? JSON.stringify(fields.legacy) : null,
      ).run();
      return share;
    },
    async list(resumeIds, origin) {
      // KV lists keys in lexicographic order. token ASC matches share:{token}.
      const res = await db.prepare("SELECT token FROM shares ORDER BY token ASC").all();
      const rows = await Promise.all((res.results || []).map((row) => this.get(row.token)));
      const set = resumeIds ? new Set(resumeIds) : null;
      return rows.filter(Boolean).map((s) => publicShare({ ...s, resumeMissing: set ? !set.has(s.resumeId) : false }, origin));
    },
    publicShare,
  };
}
