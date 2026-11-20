import { emptyCanonical, sanitizeCanonical } from "../schema/resume.js";

/** One language per row. Aliases are accepted at the API edge and stored as these. */
export const ENTRY_TYPES = ["work", "project", "education", "skill", "certificate", "language", "other"];

const TYPE_ALIAS = {
  work: "work",
  experience: "work",
  project: "project",
  projects: "project",
  education: "education",
  skill: "skill",
  skills: "skill",
  certificate: "certificate",
  certification: "certificate",
  certifications: "certificate",
  language: "language",
  languages: "language",
  other: "other",
  custom: "other",
};

export function normalizeEntryType(type) {
  const key = String(type || "").trim().toLowerCase();
  return TYPE_ALIAS[key] || "";
}

function clip(value, n = 500) {
  return String(value ?? "").slice(0, n);
}

function pointsOf(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 30).map((item) => clip(item, 500)).filter(Boolean);
}

export function emptyProfileData() {
  return {
    name: "",
    nameEn: "",
    headline: "",
    summary: "",
    avatar: "",
    email: "",
    phone: "",
    location: "",
    birthDate: "",
    employmentStatus: "",
    links: [],
  };
}

export function sanitizeProfileData(raw) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const links = Array.isArray(src.links) ? src.links : [];
  return {
    name: clip(src.name, 80),
    nameEn: clip(src.nameEn, 80),
    headline: clip(src.headline, 200),
    summary: clip(src.summary, 2000),
    avatar: clip(src.avatar, 2000),
    email: clip(src.email, 200),
    phone: clip(src.phone, 80),
    location: clip(src.location, 120),
    birthDate: clip(src.birthDate, 40),
    employmentStatus: clip(src.employmentStatus, 80),
    links: links.slice(0, 40).map((link) => ({
      label: clip(link?.label, 80),
      href: clip(link?.href, 500),
    })),
  };
}

export function sanitizeEntryContent(type, raw) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  if (type === "work") {
    return {
      org: clip(src.org, 200),
      role: clip(src.role, 200),
      time: clip(src.time, 80),
      location: clip(src.location, 120),
      points: pointsOf(src.points),
    };
  }
  if (type === "project") {
    const stack = Array.isArray(src.stack)
      ? src.stack.slice(0, 20).map((item) => clip(item, 80)).filter(Boolean)
      : clip(src.stack, 300);
    return {
      name: clip(src.name, 200),
      role: clip(src.role, 200),
      time: clip(src.time, 80),
      url: clip(src.url, 500),
      stack,
      points: pointsOf(src.points),
    };
  }
  if (type === "education") {
    return {
      school: clip(src.school, 200),
      major: clip(src.major, 200),
      degree: clip(src.degree, 80),
      time: clip(src.time, 80),
      points: pointsOf(src.points),
    };
  }
  if (type === "skill") {
    return {
      name: clip(src.name, 200),
      category: clip(src.category, 80),
      level: clip(src.level, 80),
    };
  }
  if (type === "certificate") {
    return {
      name: clip(src.name, 200),
      issuer: clip(src.issuer, 200),
      time: clip(src.time, 80),
    };
  }
  if (type === "language") {
    return { name: clip(src.name, 80), level: clip(src.level, 80) };
  }
  return {
    title: clip(src.title, 80),
    text: clip(src.text || src.body, 2000),
  };
}

export function entryTitle(type, content, explicit) {
  const given = clip(explicit, 200);
  if (given) return given;
  if (type === "work") return content.role || content.org || "工作经历";
  if (type === "project") return content.name || "项目";
  if (type === "education") return content.school || "教育";
  if (type === "skill") return content.name || "技能";
  if (type === "certificate") return content.name || "证书";
  if (type === "language") return content.name || "语言";
  return content.title || "其他";
}

function joinBits(parts) {
  return parts.map((part) => String(part || "").trim()).filter(Boolean).join(" · ");
}

function pushEntry(resume, entry) {
  const content = entry.content || {};
  if (entry.type === "work") {
    resume.experience.push({
      org: content.org || "",
      role: content.role || "",
      time: joinBits([content.time, content.location]),
      points: content.points || [],
    });
    return;
  }
  if (entry.type === "project") {
    const points = [...(content.points || [])];
    const stack = Array.isArray(content.stack) ? content.stack.join("、") : content.stack;
    if (stack) points.push("技术栈：" + stack);
    resume.projects.push({
      name: content.name || entry.title || "",
      role: content.role || "",
      time: content.time || "",
      url: content.url || "",
      points,
    });
    return;
  }
  if (entry.type === "education") {
    resume.education.push({
      school: content.school || "",
      major: content.major || "",
      degree: content.degree || "",
      time: content.time || "",
      points: content.points || [],
    });
    return;
  }
  if (entry.type === "skill") {
    const label = joinBits([content.category, content.name || entry.title, content.level]);
    if (label) resume.skills.push(label);
    return;
  }
  if (entry.type === "certificate") {
    const label = joinBits([content.name || entry.title, content.issuer, content.time]);
    if (label) resume.certifications.push(label);
    return;
  }
  if (entry.type === "language") {
    const label = joinBits([content.name || entry.title, content.level]);
    if (label) resume.languages.push(label);
    return;
  }
  const title = entry.title || content.title || "其他";
  let section = resume.customSections.find((item) => item.title === title);
  if (!section) {
    section = { id: clip(entry.id, 64), title: clip(title, 80), items: [] };
    resume.customSections.push(section);
  }
  section.items.push({
    org: "",
    role: content.title || title,
    time: "",
    points: content.text ? [content.text] : [],
  });
}

function matchesLang(entry, lang) {
  if (!lang) return true;
  return !entry.lang || entry.lang === lang;
}

/**
 * Copy profile basics and the given entries into a new canonical resume.
 * Later edits to the profile do not flow back: callers persist this object as-is.
 * `lang` drops entries that declare a different language; blank lang still matches.
 */
export function assembleCanonical(profileData, entries, opts = {}) {
  const data = sanitizeProfileData(profileData);
  const resume = emptyCanonical();
  resume.basics = {
    ...resume.basics,
    name: data.name,
    nameEn: data.nameEn,
    headline: opts.headline ? clip(opts.headline, 200) : data.headline,
    summary: data.summary,
    avatar: data.avatar,
    email: data.email,
    phone: data.phone,
    location: data.location,
    birthDate: data.birthDate,
    employmentStatus: data.employmentStatus,
  };
  resume.links = data.links.map((link) => ({ ...link }));
  const used = [];
  for (const entry of entries || []) {
    if (!matchesLang(entry, opts.lang ? String(opts.lang) : "")) continue;
    pushEntry(resume, entry);
    used.push(entry);
  }
  return { resume: sanitizeCanonical(resume), used };
}

/** Append snapshot copies onto an existing canonical resume. */
export function appendEntries(resume, entries, opts = {}) {
  const next = sanitizeCanonical(JSON.parse(JSON.stringify(resume || emptyCanonical())));
  const used = [];
  for (const entry of entries || []) {
    if (!matchesLang(entry, opts.lang ? String(opts.lang) : "")) continue;
    pushEntry(next, entry);
    used.push(entry);
  }
  return { resume: sanitizeCanonical(next), used };
}
