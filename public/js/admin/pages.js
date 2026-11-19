import { api } from "./net.js";
import { el } from "./dom.js";
import { LAYOUTS, THEMES, applyAdminTheme, loadPrefs, savePrefs } from "./prefs.js";

const SCOPES = ["profile:read", "resume:read", "resume:draft:write", "resume:export", "share:manage"];

export function renderIntegrations(root) {
  let tab = "keys";
  const tabs = el("div", { class: "tabs page-tabs", role: "tablist" });
  const body = el("div", { class: "sheet prose" });
  root.replaceChildren(
    el("header", { class: "page-head" }, [
      el("div", {}, [
        el("h1", { text: "AI 与 API" }),
        el("p", { class: "muted", text: "这一版只有说明。密钥、MCP 和调用日志在 P2，这里不提供创建或测试按钮。" }),
      ]),
    ]),
    tabs,
    body,
  );

  const pages = {
    keys: [
      el("h2", { text: "API Key" }),
      el("p", { text: "还没有密钥存储。创建、列表、撤销都会在 P2 接上，创建时只展示一次完整密钥，库里只留哈希。" }),
      el("p", { text: "计划中的权限范围：" }),
      el("ul", {}, SCOPES.map((scope) => el("li", { text: scope }))),
      el("p", { class: "muted", text: "默认只读。发布、外部分享和敏感导出需要之后的人工确认，这一版没有这些动作。" }),
    ],
    mcp: [
      el("h2", { text: "MCP 接入" }),
      el("p", { text: "MCP 工具还没有接入。服务端地址、认证方式和工具列表会和只读工具一起在 P2 出现。" }),
      el("p", { class: "muted", text: "这里不放连接测试。没有可用的端点，测试按钮会是假的。" }),
    ],
    logs: [
      el("h2", { text: "调用日志" }),
      el("p", { text: "没有审计日志接口，所以不展示空表。" }),
      el("p", { class: "muted", text: "以后的日志只记时间、凭据名称、操作、目标和结果，不记明文密钥，也不记完整简历正文。" }),
    ],
  };

  function paint() {
    tabs.replaceChildren();
    for (const [id, label] of [["keys", "API Key"], ["mcp", "MCP 接入"], ["logs", "调用日志"]]) {
      const btn = el("button", { type: "button", class: "tab" + (tab === id ? " on" : ""), text: label, role: "tab" });
      btn.addEventListener("click", () => { tab = id; paint(); });
      tabs.append(btn);
    }
    body.replaceChildren(...pages[tab]);
  }
  paint();
}

export async function renderSettings(root) {
  let tab = "account";
  const tabs = el("div", { class: "tabs page-tabs", role: "tablist" });
  const body = el("div", { class: "sheet" });
  const err = el("p", { class: "err" });
  root.replaceChildren(
    el("header", { class: "page-head" }, [
      el("div", {}, [el("h1", { text: "系统设置" })]),
    ]),
    tabs,
    err,
    body,
  );

  let meta = null;
  let status = null;
  try {
    [meta, status] = await Promise.all([api("/api/meta"), api("/api/system/status")]);
  } catch (error) {
    err.textContent = error.message || "系统信息加载失败";
  }

  function paint() {
    tabs.replaceChildren();
    for (const [id, label] of [["account", "账户与安全"], ["look", "外观偏好"], ["data", "数据与备份"], ["info", "系统信息"]]) {
      const btn = el("button", { type: "button", class: "tab" + (tab === id ? " on" : ""), text: label, role: "tab" });
      btn.addEventListener("click", () => { tab = id; paint(); });
      tabs.append(btn);
    }
    body.replaceChildren(tab === "account" ? account() : tab === "look" ? look() : tab === "data" ? data() : info());
  }

  function account() {
    return el("div", { class: "prose" }, [
      el("h2", { text: "账户与安全" }),
      el("p", { text: "当前是单管理员 Cookie 会话。退出后需要重新输入密码。" }),
      el("form", { method: "post", action: "/logout" }, [
        el("button", { type: "submit", class: "btn", text: "退出登录" }),
      ]),
      el("h2", { text: "管理员密码" }),
      el("p", { text: "密码是 Worker 的密钥 ADMIN_PASSWORD，不在数据库里。要修改请到 Cloudflare 的 Worker Secrets 更换，然后重新部署。这一页没有改密码表单。" }),
    ]);
  }

  function look() {
    const prefs = loadPrefs();
    const theme = prefs.adminTheme === "dark" ? "dark" : "light";
    const themeSel = el("select", { "aria-label": "后台外观" });
    themeSel.append(el("option", { value: "light", text: "浅色" }), el("option", { value: "dark", text: "深色" }));
    themeSel.value = theme;
    themeSel.addEventListener("change", () => {
      const next = themeSel.value === "dark" ? "dark" : "light";
      savePrefs({ adminTheme: next === "dark" ? "dark" : "" });
      applyAdminTheme(next === "dark" ? "dark" : "");
    });

    const layout = el("select", { "aria-label": "默认布局" });
    for (const item of LAYOUTS) layout.append(el("option", { value: item.id, text: item.name }));
    layout.value = prefs.layout || "classic";
    layout.addEventListener("change", () => savePrefs({ layout: layout.value }));

    const resumeTheme = el("select", { "aria-label": "默认主题" });
    for (const item of THEMES) resumeTheme.append(el("option", { value: item.id, text: item.name }));
    resumeTheme.value = prefs.resumeTheme || "paper";
    resumeTheme.addEventListener("change", () => savePrefs({ resumeTheme: resumeTheme.value }));

    const orientation = el("select", { "aria-label": "默认方向" });
    orientation.append(el("option", { value: "portrait", text: "A4 竖版" }), el("option", { value: "landscape", text: "A4 横版" }));
    orientation.value = prefs.orientation === "landscape" ? "landscape" : "portrait";
    orientation.addEventListener("change", () => savePrefs({ orientation: orientation.value }));

    return el("div", {}, [
      el("h2", { text: "外观偏好" }),
      el("label", { class: "field" }, [el("span", { text: "后台外观" }), themeSel]),
      el("label", { class: "field" }, [el("span", { text: "新建简历的默认布局" }), layout]),
      el("label", { class: "field" }, [el("span", { text: "新建简历的默认主题" }), resumeTheme]),
      el("label", { class: "field" }, [el("span", { text: "新建简历的默认方向" }), orientation]),
      el("p", { class: "muted", text: "这些值只存在这台浏览器。空白创建和从资料创建时套用。深色模式不改变简历纸张，预览仍按简历自己的主题渲染。" }),
    ]);
  }

  function data() {
    const db = status ? (status.db ? "已绑定 D1。" : "未绑定 D1，简历和分享走 KV。") : "绑定状态暂时读不到。";
    return el("div", { class: "prose" }, [
      el("h2", { text: "数据与备份" }),
      el("p", { text: db + " 单份简历可以在「我的简历」的菜单里导出项目 JSON，或在编辑器里导出当前内容。" }),
      el("p", { text: "这一版没有整库导出、恢复预检查或附件备份按钮。远程执行迁移 0002 也不在本批。" }),
      el("p", { class: "muted", text: status && !status.db ? "个人资料需要 D1。当前环境打开「个人资料」会看到 501，而不是一份空的假资料。" : "个人资料在执行迁移 0002 之后可用。迁移文件已在仓库里，线上库要等单独的指令。" }),
    ]);
  }

  function info() {
    const product = meta?.product || status?.product || {};
    const flagText = meta?.flags
      ? Object.entries(meta.flags).map(([key, value]) => key + "：" + (value ? "开" : "关")).join("，")
      : "—";
    return el("div", { class: "prose" }, [
      el("h2", { text: "系统信息" }),
      el("dl", { class: "facts" }, [
        el("dt", { text: "产品" }),
        el("dd", { text: product.name || "Reshare" }),
        el("dt", { text: "说明" }),
        el("dd", { text: product.tagline || product.description || "—" }),
        el("dt", { text: "部署版本" }),
        el("dd", { text: "接口没有返回部署版本号。" }),
        el("dt", { text: "D1" }),
        el("dd", { text: status ? (status.db ? "已配置" : "未配置") : "—" }),
        el("dt", { text: "KV" }),
        el("dd", { text: status ? (status.kv ? "已配置" : "未配置") : "—" }),
        el("dt", { text: "布局" }),
        el("dd", { text: (meta?.layouts || []).map((item) => item.name || item.id).join("、") || "—" }),
        el("dt", { text: "主题" }),
        el("dd", { text: (meta?.themes || []).map((item) => item.name || item.id).join("、") || "—" }),
        el("dt", { text: "功能开关" }),
        el("dd", { text: flagText }),
      ]),
      el("p", { class: "muted", text: "autosaveEnabled 仍是关闭，那是旧编辑页的开关。新编辑器按约 1 秒自动保存，不读这个开关。" }),
    ]);
  }

  paint();
}
