import {
  ENTRY_TYPES,
  emptyProfileData,
  entryTitle,
  normalizeEntryType,
  sanitizeEntryContent,
  sanitizeProfileData,
} from "../../domain/profile.js";

export const PROFILE_ID = "admin";

function parseJson(value, fallback) {
  if (value == null || value === "") return fallback;
  if (typeof value === "object") return value;
  return JSON.parse(value);
}

function tagsOf(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 20).map((tag) => String(tag ?? "").slice(0, 40)).filter(Boolean);
}

function entryFromRow(row) {
  const type = normalizeEntryType(row.type) || row.type;
  const content = sanitizeEntryContent(type, parseJson(row.content_json, {}));
  return {
    id: row.id,
    type,
    title: row.title || "",
    content,
    lang: row.lang || "",
    tags: parseJson(row.tags_json, []),
    sort: row.sort,
    agentReadable: row.agent_readable === 1 || row.agent_readable === true,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function schemaError(error) {
  if (/no such table/i.test(error?.message || "")) {
    const err = new Error("个人资料需要先执行迁移 0002");
    err.code = "SCHEMA_OUTDATED";
    return err;
  }
  return null;
}

export function d1ProfileRepository(db) {
  async function read(sql, params, mode) {
    try {
      const stmt = db.prepare(sql).bind(...params);
      if (mode === "all") return await stmt.all();
      if (mode === "run") return await stmt.run();
      return await stmt.first();
    } catch (error) {
      const wrapped = schemaError(error);
      if (wrapped) throw wrapped;
      throw error;
    }
  }

  return {
    async getProfile() {
      const row = await read(
        "SELECT id, data_json, created_at, updated_at FROM profiles WHERE id = ?",
        [PROFILE_ID],
        "first",
      );
      if (!row) {
        return { id: PROFILE_ID, data: emptyProfileData(), createdAt: null, updatedAt: null };
      }
      return {
        id: row.id,
        data: sanitizeProfileData(parseJson(row.data_json, {})),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    },
    async saveProfile(data) {
      const now = Date.now();
      const clean = sanitizeProfileData(data);
      const existing = await read("SELECT created_at FROM profiles WHERE id = ?", [PROFILE_ID], "first");
      const createdAt = existing?.created_at || now;
      await read(
        `INSERT INTO profiles (id, data_json, created_at, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at`,
        [PROFILE_ID, JSON.stringify(clean), createdAt, now],
        "run",
      );
      return { id: PROFILE_ID, data: clean, createdAt, updatedAt: now };
    },
    async listEntries({ type } = {}) {
      const normalized = type ? normalizeEntryType(type) : "";
      const res = normalized
        ? await read(
          `SELECT id, type, title, content_json, lang, tags_json, sort, agent_readable, created_at, updated_at
           FROM profile_entries WHERE deleted_at IS NULL AND type = ? ORDER BY sort ASC, created_at ASC`,
          [normalized],
          "all",
        )
        : await read(
          `SELECT id, type, title, content_json, lang, tags_json, sort, agent_readable, created_at, updated_at
           FROM profile_entries WHERE deleted_at IS NULL ORDER BY sort ASC, created_at ASC`,
          [],
          "all",
        );
      return (res.results || []).map(entryFromRow);
    },
    async getEntry(id) {
      const row = await read(
        `SELECT id, type, title, content_json, lang, tags_json, sort, agent_readable, created_at, updated_at
         FROM profile_entries WHERE id = ? AND deleted_at IS NULL`,
        [id],
        "first",
      );
      return row ? entryFromRow(row) : null;
    },
    async createEntry(input) {
      const type = normalizeEntryType(input?.type);
      if (!ENTRY_TYPES.includes(type)) {
        const err = new Error("条目类型无效");
        err.code = "PROFILE_INVALID";
        throw err;
      }
      const now = Date.now();
      const content = sanitizeEntryContent(type, input.content);
      const id = input.id || crypto.randomUUID();
      const max = await read(
        "SELECT COALESCE(MAX(sort), 0) AS m FROM profile_entries WHERE deleted_at IS NULL",
        [],
        "first",
      );
      const sort = Number.isFinite(Number(input.sort)) ? Number(input.sort) : Number(max?.m || 0) + 1;
      const title = entryTitle(type, content, input.title);
      const lang = String(input.lang || "").slice(0, 16);
      const tags = tagsOf(input.tags);
      const agent = input.agentReadable ? 1 : 0;
      await read(
        `INSERT INTO profile_entries
          (id, type, title, content_json, lang, tags_json, sort, agent_readable, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, type, title, JSON.stringify(content), lang, JSON.stringify(tags), sort, agent, now, now],
        "run",
      );
      return this.getEntry(id);
    },
    async updateEntry(id, input) {
      const prev = await this.getEntry(id);
      if (!prev) return null;
      const type = input.type != null ? normalizeEntryType(input.type) : prev.type;
      if (!ENTRY_TYPES.includes(type)) {
        const err = new Error("条目类型无效");
        err.code = "PROFILE_INVALID";
        throw err;
      }
      const content = input.content != null ? sanitizeEntryContent(type, input.content) : sanitizeEntryContent(type, prev.content);
      const now = Date.now();
      const title = input.title != null ? entryTitle(type, content, input.title) : entryTitle(type, content, prev.title);
      const lang = input.lang != null ? String(input.lang).slice(0, 16) : prev.lang;
      const tags = input.tags != null ? tagsOf(input.tags) : prev.tags;
      const sort = input.sort != null && Number.isFinite(Number(input.sort)) ? Number(input.sort) : prev.sort;
      const agent = input.agentReadable != null ? (input.agentReadable ? 1 : 0) : (prev.agentReadable ? 1 : 0);
      await read(
        `UPDATE profile_entries
         SET type = ?, title = ?, content_json = ?, lang = ?, tags_json = ?, sort = ?, agent_readable = ?, updated_at = ?
         WHERE id = ? AND deleted_at IS NULL`,
        [type, title, JSON.stringify(content), lang, JSON.stringify(tags), sort, agent, now, id],
        "run",
      );
      return this.getEntry(id);
    },
    async deleteEntry(id) {
      const now = Date.now();
      const res = await read(
        "UPDATE profile_entries SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
        [now, now, id],
        "run",
      );
      return res.meta?.changes > 0;
    },
    async replaceLinks(resumeId, links) {
      const statements = [
        db.prepare("DELETE FROM resume_entry_links WHERE resume_id = ?").bind(resumeId),
        ...links.map((link) => db.prepare(
          "INSERT INTO resume_entry_links (resume_id, entry_id, mode, sort) VALUES (?, ?, 'snapshot', ?)",
        ).bind(resumeId, link.entryId, link.sort || 0)),
      ];
      try {
        await db.batch(statements);
      } catch (error) {
        const wrapped = schemaError(error);
        if (wrapped) throw wrapped;
        throw error;
      }
    },
    async addLinks(resumeId, links) {
      if (!links.length) return this.listLinks(resumeId);
      const existing = await this.listLinks(resumeId);
      const seen = new Set(existing.map((link) => link.entryId));
      const merged = existing.map((link) => ({ entryId: link.entryId, sort: link.sort }));
      let sort = existing.reduce((max, link) => Math.max(max, link.sort), -1);
      for (const link of links) {
        if (seen.has(link.entryId)) continue;
        sort += 1;
        seen.add(link.entryId);
        merged.push({ entryId: link.entryId, sort: link.sort ?? sort });
      }
      await this.replaceLinks(resumeId, merged);
      return this.listLinks(resumeId);
    },
    async listLinks(resumeId) {
      const res = await read(
        "SELECT resume_id, entry_id, mode, sort FROM resume_entry_links WHERE resume_id = ? ORDER BY sort ASC, entry_id ASC",
        [resumeId],
        "all",
      );
      return (res.results || []).map((row) => ({
        resumeId: row.resume_id,
        entryId: row.entry_id,
        mode: row.mode,
        sort: row.sort,
      }));
    },
  };
}
