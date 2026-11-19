import { emptyCanonical, sanitizeCanonical } from "../schema/resume.js";
import { normalizePresentation } from "../schema/presentation.js";
import { asDoc, resumeSummary } from "./resume-doc.js";

export { asDoc, resumeSummary };

export function resumeRepository(kv) {
  async function listIds() {
    const ids = [];
    let cursor;
    do {
      const page = await kv.list({ prefix: "resume:", limit: 1000, cursor });
      for (const k of page.keys) {
        if (k.name === "resume:index") continue;
        ids.push(k.name.slice("resume:".length));
      }
      cursor = page.list_complete ? null : page.cursor;
    } while (cursor);
    return ids;
  }

  return {
    async get(id) {
      const raw = await kv.get("resume:" + id);
      if (!raw) return null;
      try {
        return asDoc(id, JSON.parse(raw));
      } catch {
        return null;
      }
    },
    async save(id, { resume, presentation, createdAt }) {
      const now = Date.now();
      const doc = {
        id,
        schemaVersion: 1,
        createdAt: createdAt || now,
        updatedAt: now,
        resume: sanitizeCanonical(resume || emptyCanonical()),
        presentation: normalizePresentation(presentation),
      };
      await kv.put("resume:" + id, JSON.stringify(doc));
      return doc;
    },
    async remove(id) {
      await kv.delete("resume:" + id);
    },
    async list() {
      const ids = await listIds();
      const docs = await Promise.all(ids.map((id) => this.get(id)));
      return docs.filter(Boolean).map(resumeSummary);
    },
  };
}
