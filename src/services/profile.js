import { d1ProfileRepository } from "../repositories/d1/profiles.js";
import { AppError } from "../domain/errors.js";

function asAppError(error) {
  if (error instanceof AppError) return error;
  if (error?.code === "SCHEMA_OUTDATED") return new AppError("SCHEMA_OUTDATED", error.message, 501);
  if (error?.code === "PROFILE_INVALID") return new AppError("PROFILE_INVALID", error.message, 400);
  return error;
}

function unavailable() {
  const fail = async () => {
    throw new AppError("PROFILE_REQUIRES_D1", "个人资料需要 D1", 501);
  };
  return {
    enabled: false,
    get: fail,
    put: fail,
    listEntries: fail,
    createEntry: fail,
    getEntry: fail,
    updateEntry: fail,
    deleteEntry: fail,
    replaceLinks: fail,
    addLinks: fail,
    listLinks: fail,
  };
}

export function profileService(db) {
  if (!db) return unavailable();
  const repo = d1ProfileRepository(db);
  return {
    enabled: true,
    async get() {
      try { return await repo.getProfile(); } catch (error) { throw asAppError(error); }
    },
    async put(body) {
      try {
        const data = body?.data && typeof body.data === "object" ? body.data : body;
        return await repo.saveProfile(data);
      } catch (error) { throw asAppError(error); }
    },
    async listEntries(query) {
      try { return await repo.listEntries(query); } catch (error) { throw asAppError(error); }
    },
    async createEntry(body) {
      try { return await repo.createEntry(body || {}); } catch (error) { throw asAppError(error); }
    },
    async getEntry(id) {
      try { return await repo.getEntry(id); } catch (error) { throw asAppError(error); }
    },
    async updateEntry(id, body) {
      try { return await repo.updateEntry(id, body || {}); } catch (error) { throw asAppError(error); }
    },
    async deleteEntry(id) {
      try { return await repo.deleteEntry(id); } catch (error) { throw asAppError(error); }
    },
    async replaceLinks(resumeId, links) {
      try { return await repo.replaceLinks(resumeId, links); } catch (error) { throw asAppError(error); }
    },
    async addLinks(resumeId, links) {
      try { return await repo.addLinks(resumeId, links); } catch (error) { throw asAppError(error); }
    },
    async listLinks(resumeId) {
      try { return await repo.listLinks(resumeId); } catch (error) { throw asAppError(error); }
    },
  };
}
