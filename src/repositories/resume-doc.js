import { ingest } from "../adapters/index.js";
import { emptyCanonical, sanitizeCanonical } from "../schema/resume.js";
import { normalizePresentation } from "../schema/presentation.js";

/** Stored resume JSON → the document shape both KV and D1 repositories return. */
export function asDoc(id, parsed) {
  if (parsed && parsed.resume && parsed.resume.basics) {
    return {
      id,
      schemaVersion: parsed.schemaVersion || 1,
      createdAt: parsed.createdAt,
      updatedAt: parsed.updatedAt,
      resume: sanitizeCanonical(parsed.resume),
      presentation: normalizePresentation(parsed.presentation || parsed),
    };
  }
  const got = ingest(parsed);
  const presentation = normalizePresentation({
    theme: parsed?.theme,
    layout: parsed?.layout,
    layoutVariant: parsed?.layoutVariant,
    themeOverrides: parsed?.themeOverrides,
    ...(parsed?.presentation || {}),
  });
  return {
    id,
    schemaVersion: 1,
    createdAt: parsed?.createdAt,
    updatedAt: parsed?.updatedAt,
    resume: got.ok ? got.resume : emptyCanonical(),
    presentation,
  };
}

export function resumeSummary(doc) {
  return {
    id: doc.id,
    name: doc.resume.basics.name,
    variant: doc.resume.basics.headline,
    theme: doc.presentation.theme,
    layout: doc.presentation.layout,
  };
}
