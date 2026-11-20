import { api } from "./net.js";
import { dialog, el, field, formatTime, menu, toast } from "./dom.js";

const FILTERS = [
  ["all", "全部"],
  ["active", "有效"],
  ["expired", "已过期"],
  ["revoked", "已撤销"],
];

function shareState(share, now = Date.now()) {
  if (share.revoked) return "revoked";
  if (share.expiresAt != null && share.expiresAt !== "" && Number(share.expiresAt) < now) return "expired";
  return "active";
}

const STATE_LABEL = { active: "有效", expired: "已过期", revoked: "已撤销" };

function hrefOf(share) {
  if (share.href) return share.href;
  return location.origin + (share.url || "/s/" + share.token);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const input = document.createElement("textarea");
    input.value = text;
    document.body.append(input);
    input.select();
    document.execCommand("copy");
    input.remove();
  }
  toast("已复制链接");
}

export async function renderShares(root, { navigate }) {
  let shares = [];
  let resumes = [];
  let filter = "all";
  const preset = new URLSearchParams(location.search).get("resume") || "";

  const err = el("p", { class: "err" });
  const filters = el("div", { class: "seg", role: "tablist" });
  const table = el("div", { class: "table-wrap" });
  const createBtn = el("button", { type: "button", class: "btn", text: "创建分享" });

  root.replaceChildren(
    el("header", { class: "page-head" }, [
      el("div", {}, [
        el("h1", { text: "分享管理" }),
        el("p", { class: "muted", text: "状态由撤销标记和到期时间计算。固定版本和访问次数不在这一版。" }),
      ]),
      createBtn,
    ]),
    el("div", { class: "filters" }, [filters]),
    err,
    table,
  );

  function paintFilters() {
    filters.replaceChildren();
    for (const [id, label] of FILTERS) {
      const btn = el("button", { type: "button", class: "btn ghost" + (filter === id ? " on" : ""), text: label });
      btn.addEventListener("click", () => {
        filter = id;
        paintFilters();
        paint();
      });
      filters.append(btn);
    }
  }

  async function load() {
    err.textContent = "";
    const [shareData, resumeData] = await Promise.all([
      api("/api/shares"),
      api("/api/resumes?status=all"),
    ]);
    shares = shareData.shares || [];
    resumes = resumeData.resumes || [];
    paintFilters();
    paint();
  }

  function resumeName(id, missing) {
    if (missing) return "关联简历缺失";
    const row = resumes.find((item) => item.id === id);
    if (!row) return id || "—";
    return (row.name || "未命名") + (row.status === "archived" ? "（已归档）" : "");
  }

  function paint() {
    const now = Date.now();
    const rows = shares.filter((share) => filter === "all" || shareState(share, now) === filter);
    if (!rows.length) {
      table.replaceChildren(el("p", { class: "muted pad", text: shares.length ? "这个筛选下没有分享。" : "还没有分享。" }));
      return;
    }
    const grid = el("table", { class: "data" });
    grid.append(el("thead", {}, [
      el("tr", {}, ["名称", "关联简历", "状态", "到期", "创建时间", ""].map((text) => el("th", { text }))),
    ]));
    const body = el("tbody");
    for (const share of rows) {
      const state = shareState(share, now);
      const more = el("button", { type: "button", class: "more", text: "···", "aria-label": "分享操作" });
      more.addEventListener("click", (event) => {
        event.stopPropagation();
        openMenu(more, share, state);
      });
      const resumeCell = share.resumeMissing
        ? el("td", { class: "danger", text: "关联简历缺失" })
        : el("td", {}, [
          el("button", {
            type: "button",
            class: "text-btn",
            text: resumeName(share.resumeId, false),
            onclick: () => navigate("/admin/resumes/" + encodeURIComponent(share.resumeId)),
          }),
        ]);
      body.append(el("tr", {}, [
        el("td", { text: share.label || "未命名分享" }),
        resumeCell,
        el("td", { text: STATE_LABEL[state] }),
        el("td", { text: share.expiresAt ? formatTime(share.expiresAt) : "永不过期" }),
        el("td", { text: formatTime(share.createdAt) }),
        el("td", { class: "tight" }, [more]),
      ]));
    }
    grid.append(body);
    table.replaceChildren(grid);
  }

  function showLink(share) {
    const href = hrefOf(share);
    const input = el("input", { value: href, readonly: true });
    dialog({
      title: "分享链接",
      okText: "复制",
      cancelText: "关闭",
      body: el("div", {}, [
        el("p", { class: "muted", text: "这是完整链接。密码不会回显。" }),
        input,
        el("p", {}, [el("a", { href, target: "_blank", rel: "noreferrer", text: "打开链接" })]),
      ]),
      onOk: async () => { await copyText(href); },
    });
    input.addEventListener("focus", () => input.select());
  }

  function expiryControl(includeKeep) {
    const select = el("select", { "aria-label": "到期" });
    const options = [];
    if (includeKeep) options.push(["keep", "保持不变"]);
    options.push(["604800", "7 天"], ["2592000", "30 天"], ["7776000", "90 天"], ["never", "永不过期"], ["custom", "自定义天数"]);
    for (const [value, label] of options) select.append(el("option", { value, text: label }));
    const days = field("天数", "14", () => {}, { type: "number" });
    days.wrap.hidden = true;
    select.addEventListener("change", () => { days.wrap.hidden = select.value !== "custom"; });
    return { select, days };
  }

  function expiryBody(select, days) {
    if (select.value === "keep") return null;
    if (select.value === "never") return { expiresAt: null };
    if (select.value === "custom") {
      const n = Number(days.input.value);
      if (!Number.isFinite(n) || n <= 0) throw new Error("天数要大于 0");
      return { ttlSec: Math.round(n * 86400) };
    }
    return { ttlSec: Number(select.value) };
  }

  function createShare() {
    if (!resumes.length) {
      err.textContent = "还没有简历，先在「我的简历」里创建一份。";
      return;
    }
    const resumeSel = el("select", { "aria-label": "简历" });
    for (const row of resumes) {
      resumeSel.append(el("option", {
        value: row.id,
        text: (row.name || "未命名") + (row.status === "archived" ? "（已归档）" : ""),
      }));
    }
    if (preset && resumes.some((row) => row.id === preset)) resumeSel.value = preset;
    const label = field("名称", "", () => {}, { placeholder: "例如：投递用" });
    const password = field("密码", "", () => {}, { type: "password", placeholder: "留空则不设密码" });
    const expiry = expiryControl(false);
    dialog({
      title: "创建分享",
      okText: "生成链接",
      body: el("div", {}, [
        el("label", { class: "field" }, [el("span", { text: "简历" }), resumeSel]),
        label.wrap,
        password.wrap,
        el("label", { class: "field" }, [el("span", { text: "到期" }), expiry.select]),
        expiry.days.wrap,
        el("p", { class: "muted", text: "不选择版本，链接读取简历当前内容。访问次数和 PDF 开关不在这一版。" }),
      ]),
      onOk: async () => {
        const body = {
          resumeId: resumeSel.value,
          label: label.input.value.trim(),
          password: password.input.value,
          ...expiryBody(expiry.select, expiry.days),
        };
        const share = await api("/api/shares", { method: "POST", body: JSON.stringify(body) });
        await load();
        setTimeout(() => showLink(share), 0);
      },
    });
  }

  function editPassword(share) {
    const password = field("新密码", "", () => {}, { type: "password", placeholder: "不会显示当前密码" });
    const clear = el("input", { type: "checkbox" });
    dialog({
      title: "修改密码",
      okText: "保存",
      body: el("div", {}, [
        password.wrap,
        el("label", { class: "check" }, [clear, el("span", { text: "清除密码" })]),
        el("p", { class: "muted", text: share.hasPassword ? "当前已设密码。留空并勾选清除才会去掉。" : "当前没有密码。" }),
      ]),
      onOk: async () => {
        const body = {};
        if (clear.checked) body.clearPassword = true;
        else if (password.input.value) body.password = password.input.value;
        else throw new Error("填写新密码，或勾选清除密码");
        await api("/api/shares/" + encodeURIComponent(share.token), { method: "PATCH", body: JSON.stringify(body) });
        toast("密码已更新");
        await load();
      },
    });
  }

  function editExpiry(share) {
    const expiry = expiryControl(true);
    dialog({
      title: "修改到期",
      okText: "保存",
      body: el("div", {}, [
        el("p", { class: "muted", text: share.expiresAt ? "当前到期 " + formatTime(share.expiresAt) : "当前永不过期" }),
        el("label", { class: "field" }, [el("span", { text: "到期" }), expiry.select]),
        expiry.days.wrap,
      ]),
      onOk: async () => {
        const patch = expiryBody(expiry.select, expiry.days);
        if (!patch) return;
        await api("/api/shares/" + encodeURIComponent(share.token), { method: "PATCH", body: JSON.stringify(patch) });
        toast("到期已更新");
        await load();
      },
    });
  }

  function editLabel(share) {
    const label = field("名称", share.label || "", () => {});
    dialog({
      title: "修改名称",
      okText: "保存",
      body: label.wrap,
      onOk: async () => {
        await api("/api/shares/" + encodeURIComponent(share.token), {
          method: "PATCH",
          body: JSON.stringify({ label: label.input.value.trim() }),
        });
        await load();
      },
    });
  }

  function revoke(share) {
    dialog({
      title: "撤销分享",
      danger: true,
      okText: "撤销",
      body: el("p", { text: "撤销后公开链接立即失效。记录会留在「已撤销」里，不能再改密码或到期。" }),
      onOk: async () => {
        await api("/api/shares/" + encodeURIComponent(share.token), { method: "DELETE" });
        toast("已撤销");
        await load();
      },
    });
  }

  function openMenu(anchor, share, state) {
    const items = [
      { label: "复制链接", onClick: () => copyText(hrefOf(share)) },
      { label: "打开", onClick: () => window.open(hrefOf(share), "_blank", "noreferrer") },
    ];
    if (state !== "revoked") {
      items.push(
        { label: "改名称", onClick: () => editLabel(share) },
        { label: "改密码", onClick: () => editPassword(share) },
        { label: "改到期", onClick: () => editExpiry(share) },
        "-",
        { label: "撤销", danger: true, onClick: () => revoke(share) },
      );
    }
    menu(anchor, items);
  }

  createBtn.addEventListener("click", () => createShare());
  await load();
  if (preset) createShare();
}
