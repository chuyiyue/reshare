import { api } from "./net.js";
import { dialog, el, field, formatTime, menu, toast } from "./dom.js";
import { defaultPresentation, LAYOUTS, loadPrefs, savePrefs, THEMES } from "./prefs.js";

const LAYOUT_NAME = Object.fromEntries(LAYOUTS.map((item) => [item.id, item.name]));

function download(filename, data) {
  const a = el("a", { href: URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" })), download: filename });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export async function renderResumes(root, { navigate }) {
  const prefs = loadPrefs();
  let status = prefs.resumeStatus || "active";
  let view = prefs.view === "grid" ? "grid" : "list";
  let query = "";
  let rows = [];
  let error = "";

  const search = el("input", { type: "search", placeholder: "搜索名称、用途或 ID", "aria-label": "搜索简历" });
  const statusSel = el("select", { "aria-label": "状态" });
  for (const [id, label] of [["active", "使用中"], ["archived", "已归档"], ["all", "全部"]]) {
    statusSel.append(el("option", { value: id, text: label }));
  }
  statusSel.value = status;
  const listBtn = el("button", { type: "button", class: "btn ghost", text: "列表" });
  const gridBtn = el("button", { type: "button", class: "btn ghost", text: "网格" });
  const createBtn = el("button", { type: "button", class: "btn", text: "新建简历" });
  const err = el("p", { class: "err" });
  const box = el("div", { class: "resume-box" });

  search.addEventListener("input", () => {
    query = search.value.trim().toLowerCase();
    paint();
  });
  statusSel.addEventListener("change", async () => {
    status = statusSel.value;
    savePrefs({ resumeStatus: status });
    await load();
  });
  listBtn.addEventListener("click", () => {
    view = "list";
    savePrefs({ view });
    paint();
  });
  gridBtn.addEventListener("click", () => {
    view = "grid";
    savePrefs({ view });
    paint();
  });
  createBtn.addEventListener("click", (event) => openCreate(event.currentTarget));

  root.replaceChildren(
    el("header", { class: "page-head" }, [
      el("div", {}, [el("h1", { text: "我的简历" }), el("p", { class: "muted", text: "创建、编辑、复制和归档。发布版本在下一阶段。" })]),
      createBtn,
    ]),
    el("div", { class: "filters" }, [
      search,
      statusSel,
      el("div", { class: "seg" }, [listBtn, gridBtn]),
    ]),
    err,
    box,
  );

  async function load() {
    err.textContent = "";
    const data = await api("/api/resumes?status=" + encodeURIComponent(status));
    rows = data.resumes || [];
    paint();
  }

  function filtered() {
    if (!query) return rows;
    return rows.filter((row) => [row.name, row.variant, row.id, row.layout].join(" ").toLowerCase().includes(query));
  }

  function paint() {
    listBtn.classList.toggle("on", view === "list");
    gridBtn.classList.toggle("on", view === "grid");
    const items = filtered();
    box.className = view === "grid" ? "resume-grid" : "resume-list";
    box.replaceChildren();
    if (!rows.length) {
      box.append(el("div", { class: "empty" }, [
        el("p", { text: status === "archived" ? "回收站是空的。" : "还没有简历。" }),
        el("div", { class: "row" }, [
          el("button", { type: "button", class: "btn", text: "新建简历", onclick: (event) => openCreate(event.currentTarget) }),
          el("button", { type: "button", class: "btn ghost", text: "导入 JSON", onclick: () => pickImport() }),
        ]),
      ]));
      return;
    }
    if (!items.length) {
      box.append(el("p", { class: "muted pad", text: "没有匹配的简历。" }));
      return;
    }
    for (const row of items) {
      box.append(view === "grid" ? gridCard(row) : listRow(row));
    }
  }

  function openRow(row) {
    navigate("/admin/resumes/" + encodeURIComponent(row.id));
  }

  function listRow(row) {
    const main = el("button", { type: "button", class: "resume-main" }, [
      el("strong", { text: row.name || "未命名" }),
      el("span", { text: row.variant || "未写用途" }),
      el("span", { text: LAYOUT_NAME[row.layout] || row.layout || "Classic" }),
      el("span", { text: formatTime(row.updatedAt) }),
      el("span", { class: "status-text", text: row.status === "archived" ? "已归档" : "使用中" }),
    ]);
    main.addEventListener("click", () => openRow(row));
    const more = el("button", { type: "button", class: "more", text: "···", "aria-label": "更多操作" });
    more.addEventListener("click", (event) => {
      event.stopPropagation();
      openItemMenu(more, row);
    });
    return el("div", { class: "resume-row" }, [main, more]);
  }

  function gridCard(row) {
    const card = el("article", { class: "resume-card" });
    const thumb = el("button", { type: "button", class: "thumb", "aria-label": "编辑 " + (row.name || row.id) });
    const frame = el("iframe", { title: row.name || row.id, tabindex: "-1", src: "/admin/preview/" + encodeURIComponent(row.id) });
    thumb.append(frame);
    thumb.addEventListener("click", () => openRow(row));
    const more = el("button", { type: "button", class: "more", text: "···", "aria-label": "更多操作" });
    more.addEventListener("click", (event) => {
      event.stopPropagation();
      openItemMenu(more, row);
    });
    card.append(
      thumb,
      el("div", { class: "card-meta" }, [
        el("div", {}, [
          el("strong", { text: row.name || "未命名" }),
          el("p", { class: "muted", text: [row.variant || "未写用途", LAYOUT_NAME[row.layout] || row.layout, formatTime(row.updatedAt), row.status === "archived" ? "已归档" : "使用中"].join(" · ") }),
        ]),
        more,
      ]),
    );
    return card;
  }

  function openItemMenu(anchor, row) {
    const archived = row.status === "archived";
    menu(anchor, [
      { label: "预览", onClick: () => window.open("/admin/preview/" + encodeURIComponent(row.id), "_blank") },
      { label: "复制", onClick: () => duplicate(row) },
      { label: "重命名", onClick: () => rename(row) },
      { label: "导出", onClick: () => exportProject(row) },
      { label: "分享", onClick: () => navigate("/admin/shares?resume=" + encodeURIComponent(row.id)) },
      archived
        ? { label: "恢复", onClick: () => setStatus(row, "active") }
        : { label: "归档", onClick: () => setStatus(row, "archived") },
      "-",
      { label: "删除", danger: true, onClick: () => remove(row) },
    ]);
  }

  function openCreate(anchor) {
    menu(anchor, [
      { label: "从资料创建", onClick: () => createFromProfile() },
      { label: "空白简历", onClick: () => createBlank() },
      { label: "复制已有", onClick: () => createCopy() },
      { label: "导入 JSON", onClick: () => pickImport() },
    ]);
  }

  async function createBlank() {
    const doc = await api("/api/resumes", {
      method: "POST",
      body: JSON.stringify({ resume: { basics: { name: "未命名简历" } }, presentation: defaultPresentation() }),
    });
    toast("已新建");
    navigate("/admin/resumes/" + encodeURIComponent(doc.id));
  }

  async function duplicate(row) {
    const doc = await api("/api/resumes/" + encodeURIComponent(row.id) + "/duplicate", { method: "POST", body: "{}" });
    toast("已复制");
    navigate("/admin/resumes/" + encodeURIComponent(doc.id));
  }

  function createCopy() {
    if (!rows.length) {
      toast("还没有可以复制的简历");
      return;
    }
    const select = el("select");
    for (const row of rows) select.append(el("option", { value: row.id, text: (row.name || "未命名") + " · " + row.id }));
    dialog({
      title: "复制已有简历",
      body: el("label", { class: "field" }, [el("span", { text: "来源" }), select]),
      okText: "复制",
      onOk: async () => {
        await duplicate({ id: select.value });
      },
    });
  }

  function rename(row) {
    const input = el("input", { value: row.name || "" });
    dialog({
      title: "重命名",
      body: el("label", { class: "field" }, [el("span", { text: "名称" }), input]),
      okText: "保存",
      onOk: async () => {
        await api("/api/resumes/" + encodeURIComponent(row.id), {
          method: "PATCH",
          body: JSON.stringify({ name: input.value }),
        });
        toast("已重命名");
        await load();
      },
    });
  }

  async function setStatus(row, next) {
    await api("/api/resumes/" + encodeURIComponent(row.id), {
      method: "PATCH",
      body: JSON.stringify({ status: next }),
    });
    toast(next === "archived" ? "已归档" : "已恢复");
    await load();
  }

  function remove(row) {
    const note = el("p", { text: "这会永久删除「" + (row.name || row.id) + "」。分享链接不会一起删除，之后会显示关联简历缺失。" });
    dialog({
      title: "删除简历",
      body: note,
      okText: "确认删除",
      danger: true,
      onOk: async () => {
        await api("/api/resumes/" + encodeURIComponent(row.id), { method: "DELETE" });
        toast("已删除");
        await load();
      },
    });
  }

  async function exportProject(row) {
    const doc = await api("/api/resumes/" + encodeURIComponent(row.id) + "/project");
    download((row.name || row.id) + "-project.json", doc);
    toast("已导出项目 JSON");
  }

  function pickImport() {
    const input = el("input", { type: "file", accept: "application/json" });
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const raw = JSON.parse(await file.text());
        const preview = await api("/api/import", { method: "POST", body: JSON.stringify({ payload: raw }) });
        const warnings = (preview.warnings || []).map((item) => item.field || item.reason || "").filter(Boolean);
        dialog({
          title: "确认导入",
          body: el("div", {}, [
            el("p", { text: "识别为 " + (preview.format || "未知") + "，姓名「" + (preview.resume?.basics?.name || "未命名") + "」。确认后才会写入。" }),
            warnings.length ? el("p", { class: "muted", text: "提示：" + warnings.join("、") }) : null,
          ]),
          okText: "写入简历",
          onOk: async () => {
            const doc = await api("/api/resumes", {
              method: "POST",
              body: JSON.stringify({
                resume: preview.resume,
                presentation: raw.presentation || defaultPresentation(),
              }),
            });
            toast("已导入");
            navigate("/admin/resumes/" + encodeURIComponent(doc.id));
          },
        });
      } catch (error) {
        err.textContent = error.message;
      }
    });
    input.click();
  }

  async function createFromProfile() {
    let entries = [];
    try {
      const data = await api("/api/profile/entries");
      entries = data.entries || [];
    } catch (error) {
      err.textContent = error.message;
      return;
    }
    const langField = field("语言", "", () => {}, { placeholder: "留空表示不按语言过滤" });
    const headlineField = field("目标岗位", "", () => {}, { placeholder: "留空则用资料里的头衔" });
    const checks = entries.map((entry) => {
      const box = el("input", { type: "checkbox", value: entry.id });
      box.checked = true;
      return { entry, box };
    });
    const list = el("div", { class: "check-list" }, checks.length
      ? checks.map(({ entry, box }) => el("label", { class: "check" }, [
        box,
        el("span", { text: (entry.title || entry.type) + (entry.lang ? " · " + entry.lang : "") }),
      ]))
      : [el("p", { class: "muted", text: "资料库还没有经历条目，将只用基本信息创建。" })]);
    dialog({
      title: "从个人资料创建",
      body: el("div", {}, [
        el("p", { class: "muted", text: "写入简历的是当前内容的快照。之后改资料不会改这份简历。" }),
        langField.wrap,
        headlineField.wrap,
        list,
      ]),
      okText: "创建",
      onOk: async () => {
        const doc = await api("/api/resumes/from-profile", {
          method: "POST",
          body: JSON.stringify({
            entryIds: checks.filter((item) => item.box.checked).map((item) => item.entry.id),
            lang: langField.input.value.trim(),
            headline: headlineField.input.value.trim(),
            presentation: defaultPresentation(),
          }),
        });
        toast("已从资料创建");
        navigate("/admin/resumes/" + encodeURIComponent(doc.id));
      },
    });
  }

  await load();
}
