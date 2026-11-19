import { emptyCanonical, sanitizeCanonical } from "../../schema/resume.js";
import { normalizePresentation } from "../../schema/presentation.js";
import { adminSummary, asDoc, resumeSummary } from "../resume-doc.js";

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

const SELECT_PLAIN = "SELECT id, schema_version, resume_json, presentation_json, created_at, updated_at, revision FROM resumes WHERE id = ?";
const SELECT_STATUS = "SELECT id, schema_version, resume_json, presentation_json, created_at, updated_at, revision, status FROM resumes WHERE id = ?";

function missingColumn(error) {
  return /no such column/i.test(error?.message || "");
}

export function d1ResumeRepository(db) {
  let statusColumn = null;

  async function selectRow(id) {
    if (statusColumn !== false) {
      try {
        const row = await db.prepare(SELECT_STATUS).bind(id).first();
        statusColumn = true;
        return row;
      } catch (error) {
        if (!missingColumn(error)) throw error;
        statusColumn = false;
      }
    }
    return db.prepare(SELECT_PLAIN).bind(id).first();
  }

  function toDoc(row) {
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
      if (row.status === "archived" || row.status === "active") doc.status = row.status;
      return doc;
    } catch {
      return null;
    }
  }

  return {
    async get(id) {
      return toDoc(await selectRow(id));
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
    async adminList({ status = "active" } = {}) {
      const res = await db.prepare("SELECT id FROM resumes ORDER BY updated_at DESC, id ASC").all();
      const docs = (await Promise.all((res.results || []).map((row) => this.get(row.id)))).filter(Boolean);
      return docs.filter((doc) => {
        const current = doc.status || "active";
        if (status === "all") return true;
        return current === status;
      }).map(adminSummary);
    },
    async setStatus(id, status) {
      const now = Date.now();
      try {
        const res = await db.prepare("UPDATE resumes SET status = ?, updated_at = ? WHERE id = ?").bind(status, now, id).run();
        if (!res.meta?.changes) return null;
      } catch (error) {
        if (missingColumn(error)) {
          const err = new Error("归档需要先执行迁移 0002");
          err.code = "SCHEMA_OUTDATED";
          throw err;
        }
        throw error;
      }
      statusColumn = true;
      return this.get(id);
    },
  };
}
