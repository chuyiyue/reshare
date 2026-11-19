import { emptyCanonical, sanitizeCanonical } from "../schema/resume.js";
import { normalizePresentation } from "../schema/presentation.js";
import { adminSummary, asDoc, resumeSummary } from "./resume-doc.js";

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
        const parsed = JSON.parse(raw);
        const doc = asDoc(id, parsed);
        if (parsed.status === "archived" || parsed.status === "active") doc.status = parsed.status;
        return doc;
      } catch {
        return null;
      }
    },
    async save(id, { resume, presentation, createdAt, status }) {
      const now = Date.now();
      let keep = status;
      let prevUpdated = 0;
      const raw = await kv.get("resume:" + id);
      if (raw) {
        try {
          const prev = JSON.parse(raw);
          prevUpdated = Number(prev.updatedAt) || 0;
          if (keep !== "active" && keep !== "archived" && (prev.status === "archived" || prev.status === "active")) {
            keep = prev.status;
          }
        } catch { /* replace the unreadable document */ }
      }
      const doc = {
        id,
        schemaVersion: 1,
        createdAt: createdAt || now,
        updatedAt: now > prevUpdated ? now : prevUpdated + 1,
        resume: sanitizeCanonical(resume || emptyCanonical()),
        presentation: normalizePresentation(presentation),
      };
      if (keep === "active" || keep === "archived") doc.status = keep;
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
    async adminList({ status = "active" } = {}) {
      const ids = await listIds();
      const docs = (await Promise.all(ids.map((id) => this.get(id)))).filter(Boolean);
      docs.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0) || String(a.id).localeCompare(String(b.id)));
      return docs.filter((doc) => {
        const current = doc.status || "active";
        if (status === "all") return true;
        return current === status;
      }).map(adminSummary);
    },
    async setStatus(id, status) {
      const raw = await kv.get("resume:" + id);
      if (!raw) return null;
      let parsed;
      try { parsed = JSON.parse(raw); } catch { return null; }
      parsed.status = status;
      const now = Date.now();
      parsed.updatedAt = now > Number(parsed.updatedAt || 0) ? now : Number(parsed.updatedAt) + 1;
      await kv.put("resume:" + id, JSON.stringify(parsed));
      return this.get(id);
    },
  };
}
