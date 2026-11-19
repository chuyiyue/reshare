const KEY = "reshare.admin.prefs";

export function loadPrefs() {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function savePrefs(patch) {
  const next = { ...loadPrefs(), ...patch };
  localStorage.setItem(KEY, JSON.stringify(next));
  applyAdminTheme(next.adminTheme);
  return next;
}

export function applyAdminTheme(theme) {
  if (theme === "dark") document.documentElement.dataset.adminTheme = "dark";
  else delete document.documentElement.dataset.adminTheme;
}

export function defaultPresentation(prefs = loadPrefs()) {
  return {
    layout: prefs.layout || "classic",
    theme: prefs.resumeTheme || "paper",
    orientation: prefs.orientation || "portrait",
    layoutVariant: prefs.layout === "sidebar" ? (prefs.layoutVariant || "left") : "",
  };
}

export const LAYOUTS = [
  { id: "classic", name: "Classic" },
  { id: "sidebar", name: "Sidebar" },
  { id: "two-column", name: "Two Column" },
  { id: "compact", name: "Compact" },
];

export const THEMES = [
  { id: "paper", name: "米纸" },
  { id: "ink", name: "印刷" },
  { id: "night", name: "深色" },
  { id: "plain", name: "近白" },
];

export const FONTS = [
  { id: "", name: "跟随主题" },
  { id: '"PingFang SC","Noto Sans SC",sans-serif', name: "无衬线" },
  { id: '"Songti SC","Noto Serif SC",serif', name: "衬线" },
  { id: "Georgia,serif", name: "Georgia" },
  { id: "system-ui,sans-serif", name: "系统默认" },
];
