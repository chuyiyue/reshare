/** Columns that map to shares.* . Anything else is preserved in legacy_json. */
export const SHARE_COLUMN_KEYS = [
  "token",
  "resumeId",
  "passwordHash",
  "expiresAt",
  "revoked",
  "presentation",
  "label",
  "createdAt",
  "updatedAt",
];

const SHARE_COLUMNS = new Set(SHARE_COLUMN_KEYS);

export function ensureSharePresentation(share) {
  if (!share.presentation) {
    share.presentation = {
      layout: "inherit",
      theme: share.theme || "inherit",
      orientation: "inherit",
      layoutVariant: "inherit",
    };
  }
  return share;
}

function finiteOrNull(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Split a share object into table columns plus unknown fields.
 * `token` is the storage key. Presentation is stored whole, not normalized.
 */
export function splitShareFields(token, share) {
  const src = share && typeof share === "object" ? share : {};
  const legacy = {};
  for (const [key, value] of Object.entries(src)) {
    if (!SHARE_COLUMNS.has(key)) legacy[key] = value;
  }
  let presentation = src.presentation;
  if (!presentation || typeof presentation !== "object" || Array.isArray(presentation)) {
    presentation = {
      layout: "inherit",
      theme: src.theme || "inherit",
      orientation: "inherit",
      layoutVariant: "inherit",
    };
  }
  const createdAt = finiteOrNull(src.createdAt);
  return {
    token,
    resumeId: src.resumeId == null ? "" : String(src.resumeId),
    passwordHash: src.passwordHash == null || src.passwordHash === "" ? null : String(src.passwordHash),
    expiresAt: finiteOrNull(src.expiresAt),
    revoked: src.revoked ? 1 : 0,
    presentation,
    label: src.label == null ? "" : String(src.label),
    createdAt: createdAt == null ? Date.now() : createdAt,
    updatedAt: src.updatedAt == null || src.updatedAt === "" ? null : finiteOrNull(src.updatedAt),
    legacy: Object.keys(legacy).length ? legacy : null,
  };
}

function parseJsonColumn(value) {
  if (value == null) return null;
  if (typeof value === "object") return value;
  return JSON.parse(value);
}

/** Row from shares → the object KV get() would have returned, plus restored legacy fields. */
export function shareFromRow(row) {
  if (!row) return null;
  const legacyValue = parseJsonColumn(row.legacy_json);
  const legacy = legacyValue && typeof legacyValue === "object" && !Array.isArray(legacyValue) ? legacyValue : {};
  const presentation = parseJsonColumn(row.presentation_json);
  const share = { ...legacy };
  share.token = row.token;
  share.resumeId = row.resume_id;
  share.passwordHash = row.password_hash ?? null;
  share.expiresAt = row.expires_at ?? null;
  share.revoked = !!row.revoked;
  share.label = row.label ?? "";
  share.createdAt = row.created_at;
  if (row.updated_at != null) share.updatedAt = row.updated_at;
  else delete share.updatedAt;
  if (!presentation || typeof presentation !== "object" || Array.isArray(presentation)) {
    delete share.presentation;
    ensureSharePresentation(share);
  } else {
    share.presentation = presentation;
  }
  return share;
}
