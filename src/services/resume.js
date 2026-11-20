import { resumeRepository } from "../repositories/resumes.js";
import { d1ResumeRepository } from "../repositories/d1/resumes.js";
import { importPayload } from "./import.js";
import { mergeCanonical } from "../domain/patch.js";
import { appendEntries, assembleCanonical } from "../domain/profile.js";
import { emptyCanonical } from "../schema/resume.js";
import { emptyPresentation, normalizePresentation } from "../schema/presentation.js";
import { toMofang } from "../adapters/mofang.js";
import { AppError, ImportError } from "../domain/errors.js";

function presentationFrom(body, fallback) {
  const raw = body?.presentation ? { ...body, ...body.presentation } : body || {};
  return normalizePresentation({ ...emptyPresentation(), ...fallback, ...raw });
}

function withStatus(saved, status) {
  if (saved && saved.status == null && (status === "active" || status === "archived")) saved.status = status;
  return saved;
}

/**
 * Conflict token is optional.
 * D1 clients send `revision`. KV clients send `updatedAt` (those documents have no revision).
 * Omitting both keeps the previous last-write-wins behavior.
 */
function assertConflict(prev, body) {
  if (!prev || !body || typeof body !== "object") return;
  if (body.revision != null && prev.revision != null && Number(body.revision) !== Number(prev.revision)) {
    throw new AppError("RESUME_CONFLICT", "简历已在其他地方保存，本次没有覆盖", 409);
  }
  if (body.updatedAt != null && prev.revision == null && Number(body.updatedAt) !== Number(prev.updatedAt)) {
    throw new AppError("RESUME_CONFLICT", "简历已在其他地方保存，本次没有覆盖", 409);
  }
}

async function loadEntries(profiles, entryIds, lang) {
  if (!profiles?.enabled) throw new AppError("PROFILE_REQUIRES_D1", "个人资料需要 D1", 501);
  const ids = Array.isArray(entryIds) ? entryIds : [];
  const entries = [];
  for (const id of ids) {
    const entry = await profiles.getEntry(id);
    if (!entry) throw new AppError("ENTRY_NOT_FOUND", "资料条目不存在", 404);
    if (lang && entry.lang && entry.lang !== lang) continue;
    entries.push(entry);
  }
  return entries;
}

export function resumeService(kv, opts) {
  const repo = opts?.repo || (opts?.db ? d1ResumeRepository(opts.db) : resumeRepository(kv));
  return {
    list: () => repo.list(),
    adminList: (query) => (repo.adminList ? repo.adminList(query || {}) : repo.list()),
    get: (id) => repo.get(id),
    async create(body) {
      const imported = importPayload(body.resume || body);
      if (!imported.ok) throw new ImportError("IMPORT_INVALID_FORMAT", imported.errors.join("；"), { errors: imported.errors, format: imported.format });
      const id = body.id || crypto.randomUUID();
      const saved = await repo.save(id, {
        resume: imported.canonical,
        presentation: presentationFrom(body, emptyPresentation()),
        status: "active",
      });
      return withStatus(saved, "active");
    },
    async update(id, body) {
      const prev = await repo.get(id);
      assertConflict(prev, body);
      const raw = body.resume || body;
      const imported = importPayload(raw);
      if (!imported.ok) throw new ImportError("IMPORT_INVALID_FORMAT", imported.errors.join("；"), { errors: imported.errors, format: imported.format });
      const merged = mergeCanonical(prev?.resume || emptyCanonical(), imported.canonical, raw);
      const saved = await repo.save(id, {
        resume: merged,
        presentation: presentationFrom(body, prev?.presentation),
        createdAt: prev?.createdAt,
        status: prev?.status,
      });
      return withStatus(saved, prev?.status);
    },
    remove: (id) => repo.remove(id),
    async duplicate(id) {
      const prev = await repo.get(id);
      if (!prev) throw new AppError("RESUME_NOT_FOUND", "不存在", 404);
      const saved = await repo.save(crypto.randomUUID(), {
        resume: prev.resume,
        presentation: prev.presentation,
        status: "active",
      });
      return withStatus(saved, "active");
    },
    async setStatus(id, status) {
      if (status !== "active" && status !== "archived") {
        throw new AppError("VALIDATION_FAILED", "状态只能是 active 或 archived", 400);
      }
      if (typeof repo.setStatus !== "function") {
        throw new AppError("SCHEMA_OUTDATED", "归档需要先执行迁移 0002", 501);
      }
      try {
        const doc = await repo.setStatus(id, status);
        if (!doc) throw new AppError("RESUME_NOT_FOUND", "不存在", 404);
        return doc;
      } catch (error) {
        if (error instanceof AppError) throw error;
        if (error?.code === "SCHEMA_OUTDATED" || /no such column/i.test(error?.message || "")) {
          throw new AppError("SCHEMA_OUTDATED", "归档需要先执行迁移 0002", 501);
        }
        throw error;
      }
    },
    async rename(id, body) {
      const prev = await repo.get(id);
      if (!prev) throw new AppError("RESUME_NOT_FOUND", "不存在", 404);
      const basics = {};
      if (body.name != null) basics.name = String(body.name);
      if (body.headline != null) basics.headline = String(body.headline);
      else if (body.variant != null) basics.headline = String(body.variant);
      return this.update(id, { resume: { basics } });
    },
    async createFromProfile(body, profiles) {
      const entries = await loadEntries(profiles, body?.entryIds, body?.lang);
      const profile = await profiles.get();
      const built = assembleCanonical(profile.data, entries, { headline: body?.headline, lang: body?.lang });
      const id = crypto.randomUUID();
      const saved = await repo.save(id, {
        resume: built.resume,
        presentation: presentationFrom(body, emptyPresentation()),
        status: "active",
      });
      try {
        await profiles.replaceLinks(saved.id, built.used.map((entry, index) => ({
          entryId: entry.id,
          sort: index,
        })));
      } catch (error) {
        await repo.remove(saved.id);
        throw error;
      }
      return withStatus(saved, "active");
    },
    async applyEntries(id, body, profiles) {
      const prev = await repo.get(id);
      if (!prev) throw new AppError("RESUME_NOT_FOUND", "不存在", 404);
      assertConflict(prev, body);
      const entries = await loadEntries(profiles, body?.entryIds, body?.lang);
      let base = prev.resume;
      if (body?.resume) {
        const imported = importPayload(body.resume);
        if (!imported.ok) throw new ImportError("IMPORT_INVALID_FORMAT", imported.errors.join("；"), { errors: imported.errors, format: imported.format });
        base = mergeCanonical(prev.resume, imported.canonical, body.resume);
      }
      const built = appendEntries(base, entries, { lang: body?.lang });
      const saved = await repo.save(id, {
        resume: built.resume,
        presentation: body?.presentation ? presentationFrom(body, prev.presentation) : prev.presentation,
        createdAt: prev.createdAt,
        status: prev.status,
      });
      await profiles.addLinks(saved.id, built.used.map((entry) => ({ entryId: entry.id })));
      return withStatus(saved, prev.status);
    },
    exportMofang(doc) {
      return toMofang(doc.resume);
    },
    exportProject(doc) {
      return {
        format: "yiyue-project",
        version: 1,
        resume: doc.resume,
        presentation: doc.presentation,
      };
    },
  };
}
