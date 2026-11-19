import { emptyCanonical, sanitizeCanonical } from "../../schema/resume.js";
import { normalizePresentation } from "../../schema/presentation.js";
import { asDoc, resumeSummary } from "../resume-doc.js";

const UPSERT = `
INSERT INTO resumes (id, schema_version, resume_json, presentation_json, created_at, updated_at, revision)
VALUES (?, ?, ?, ?, ?, ?, 1)
ON CONFLICT(id) DO UPDATE SET
  schema_version = excluded.schema_version,
  resume_json = excluded.resume_json,
  presentation_json = excluded.presentation_json,
  created_at = excluded.created_at,
  updated_at = excluded.updated_at,
  revision = resumes.revision + 1
RETURNING revision
`;

function parseJson(value) {
  if (typeof value === "object" && value != null) return value;
  return JSON.parse(value);
}

export function d1ResumeRepository(db) {
  return {
    async get(id) {
      const row = await db.prepare(
        "SELECT id, schema_version, resume_json, presentation_json, created_at, updated_at, revision FROM resumes WHERE id = ?"
      ).bind(id).first();
      if (!row) return null;
      try {
        const doc = asDoc(row.id, {
          id: row.id,
          schemaVersion: row.schema_version,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
          resume: parseJson(row.resume_json),
          presentation: parseJson(row.presentation_json),
        });
        doc.revision = row.revision;
        return doc;
      } catch {
        return null;
      }
    },
    async save(id, { resume, presentation, createdAt } = {}) {
      const now = Date.now();
      const doc = {
        id,
        schemaVersion: 1,
        createdAt: createdAt || now,
        updatedAt: now,
        resume: sanitizeCanonical(resume || emptyCanonical()),
        presentation: normalizePresentation(presentation),
      };
      const row = await db.prepare(UPSERT).bind(
        id,
        doc.schemaVersion,
        JSON.stringify(doc.resume),
        JSON.stringify(doc.presentation),
        doc.createdAt,
        doc.updatedAt,
      ).first();
      return { ...doc, revision: row.revision };
    },
    async remove(id) {
      await db.prepare("DELETE FROM resumes WHERE id = ?").bind(id).run();
    },
    async list() {
      // KV lists keys in lexicographic order. id ASC matches resume:{id}.
      const res = await db.prepare("SELECT id FROM resumes ORDER BY id ASC").all();
      const docs = await Promise.all((res.results || []).map((row) => this.get(row.id)));
      return docs.filter(Boolean).map(resumeSummary);
    },
  };
}
