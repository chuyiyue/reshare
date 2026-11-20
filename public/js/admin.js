import { el } from "./admin/dom.js";
import { applyAdminTheme, loadPrefs, savePrefs } from "./admin/prefs.js";
import { renderResumes } from "./admin/resumes.js";
import { disposeEditor, renderEditor } from "./admin/editor.js";
import { renderProfile } from "./admin/profile.js";
import { renderShares } from "./admin/shares.js";
import { renderIntegrations, renderSettings } from "./admin/pages.js";

const TITLES = {
  resumes: "我的简历",
  profile: "个人资料",
  shares: "分享管理",
  integrations: "AI 与 API",
  settings: "系统设置",
};

function route() {
  const parts = location.pathname.replace(/\/+$/, "").split("/").filter(Boolean);
  return {
    section: parts[1] || "resumes",
    id: parts[2] ? decodeURIComponent(parts[2]) : "",
  };
}

export function go(path) {
  const next = new URL(path, location.origin);
  if (next.pathname === location.pathname && next.search === location.search) {
    draw();
    return;
  }
  history.pushState({}, "", next.pathname + next.search);
  draw();
}

function syncNav(section) {
  const prefs = loadPrefs();
  const shell = document.getElementById("shell");
  const collapsed = !!prefs.navCollapsed;
  shell.classList.toggle("is-collapsed", collapsed);
  const toggle = document.getElementById("navToggle");
  if (toggle) toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
  document.querySelectorAll("[data-nav]").forEach((link) => {
    const on = link.dataset.nav === section;
    link.classList.toggle("on", on);
    if (on) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
}

async function draw() {
  disposeEditor();
  const { section, id } = route();
  const known = Object.prototype.hasOwnProperty.call(TITLES, section);
  const root = document.getElementById("workspace");
  const shell = document.getElementById("shell");
  if (!known) {
    go("/admin/resumes");
    return;
  }
  shell.classList.toggle("is-editor", section === "resumes" && !!id);
  syncNav(section);
  document.title = (id ? "编辑" : TITLES[section]) + " · Reshare";
  root.replaceChildren(el("p", { class: "muted pad", text: "加载中…" }));
  try {
    if (section === "resumes" && id) await renderEditor(root, id, { navigate: go });
    else if (section === "resumes") await renderResumes(root, { navigate: go });
    else if (section === "profile") await renderProfile(root);
    else if (section === "shares") await renderShares(root, { navigate: go });
    else if (section === "integrations") renderIntegrations(root);
    else await renderSettings(root, { navigate: go });
  } catch (error) {
    root.replaceChildren(el("p", { class: "err pad", text: error.message || "加载失败" }));
  }
}

function boot() {
  applyAdminTheme(loadPrefs().adminTheme);
  document.querySelectorAll("[data-nav]").forEach((link) => {
    link.addEventListener("click", (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      go(link.getAttribute("href"));
    });
  });
  document.getElementById("navToggle").addEventListener("click", () => {
    const prefs = loadPrefs();
    savePrefs({ navCollapsed: !prefs.navCollapsed });
    syncNav(route().section);
  });
  window.addEventListener("popstate", draw);
  draw();
}

boot();
