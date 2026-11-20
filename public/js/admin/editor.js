import { ApiError, api } from "./net.js";
import { dialog, el, field, toast } from "./dom.js";
import { FONTS, LAYOUTS, THEMES } from "./prefs.js";

const MODULES = [
  { id: "basics", title: "基本信息" },
  { id: "summary", title: "个人简介" },
  { id: "links", title: "链接", key: "links" },
  { id: "experience", title: "工作经历", key: "experience", entryType: "work" },
  { id: "projects", title: "项目经历", key: "projects", entryType: "project" },
  { id: "education", title: "教育经历", key: "education", entryType: "education" },
  { id: "skills", title: "技能", key: "skills", lines: true },
  { id: "languages", title: "语言", key: "languages", lines: true },
  { id: "certifications", title: "证书", key: "certifications", lines: true },
  { id: "awards", title: "奖项", key: "awards", lines: true },
  { id: "publications", title: "著作", key: "publications", lines: true },
  { id: "custom", title: "自定义模块", key: "customSections" },
];

const HEADINGS = {
  联系: "links",
  技能: "skills",
  语言: "languages",
  证书: "certifications",
  奖项: "awards",
  著作: "publications",
  经历: "experience",
  项目: "projects",
  教育: "education",
};

let leave = null;

export function disposeEditor() {
  leave?.abort();
  leave = null;
}

function hiddenBag(resume) {
  if (!resume.extras || typeof resume.extras !== "object") resume.extras = {};
  if (!resume.extras.admin || typeof resume.extras.admin !== "object") resume.extras.admin = {};
  if (!resume.extras.admin.hidden || typeof resume.extras.admin.hidden !== "object") resume.extras.admin.hidden = {};
  return resume.extras.admin.hidden;
}

function isHidden(resume, id) {
  const bag = resume.extras?.admin?.hidden;
  return !!(bag && Object.prototype.hasOwnProperty.call(bag, id));
}

export async function renderEditor(root, id, { navigate }) {
  disposeEditor();
  leave = new AbortController();
  const signal = leave.signal;
  let doc = await api("/api/resumes/" + encodeURIComponent(id));
  if (!doc.resume) doc.resume = {};
  if (!doc.presentation) doc.presentation = { layout: "classic", theme: "paper", orientation: "portrait" };
  let openId = "basics";
  let customFocus = "";
  let dirty = false;
  let saveState = "saved";
  let autosave = true;
  let saveTimer = 0;
  let previewTimer = 0;
  let zoom = "fit";
  let pane = "edit";
  let hist = [JSON.stringify({ resume: doc.resume, presentation: doc.presentation })];
  let histI = 0;
  let applying = false;
  let epoch = 0;

  const nameInput = el("input", { class: "name-input", "aria-label": "简历名称", value: doc.resume.basics?.name || "" });
  const stateEl = el("span", { class: "save-state", text: "已保存" });
  const retry = el("button", { type: "button", class: "btn ghost", text: "重试", hidden: true });
  const conflict = el("div", { class: "conflict", hidden: true });
  const moduleList = el("div", { class: "module-list" });
  const formPane = el("div", { class: "module-form" });
  const frame = el("iframe", { title: "简历预览" });
  const stage = el("div", { class: "preview-stage", "data-zoom": "fit" });
  stage.append(frame);
  const stylePane = el("aside", { class: "style-col open" });
  const styleToggle = el("button", { type: "button", class: "btn ghost style-toggle", text: "样式" });

  function setState(next, label) {
    saveState = next;
    stateEl.textContent = label;
    stateEl.dataset.state = next;
    retry.hidden = next !== "error";
  }

  function remember() {
    if (applying) return;
    const snap = JSON.stringify({ resume: doc.resume, presentation: doc.presentation });
    if (snap === hist[histI]) return;
    hist = hist.slice(0, histI + 1);
    hist.push(snap);
    if (hist.length > 50) hist.shift();
    histI = hist.length - 1;
  }

  function markDirty() {
    dirty = true;
    epoch += 1;
    if (saveState !== "conflict") setState("editing", "编辑中");
    schedulePreview();
    if (autosave && saveState !== "conflict") scheduleSave();
  }

  function touch() {
    remember();
    markDirty();
    if (document.activeElement !== nameInput) nameInput.value = doc.resume.basics?.name || "";
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveNow().catch(() => {}), 1000);
  }

  function schedulePreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(refreshPreview, 200);
  }

  async function saveNow() {
    if (saveState === "conflict" || !dirty) return;
    clearTimeout(saveTimer);
    const mine = epoch;
    setState("saving", "保存中");
    const body = { resume: doc.resume, presentation: doc.presentation };
    if (doc.revision != null) body.revision = doc.revision;
    else if (doc.updatedAt != null) body.updatedAt = doc.updatedAt;
    try {
      const saved = await api("/api/resumes/" + encodeURIComponent(id), {
        method: "PUT",
        body: JSON.stringify(body),
      });
      if (saved.revision != null) doc.revision = saved.revision;
      if (saved.updatedAt != null) doc.updatedAt = saved.updatedAt;
      if (saved.status) doc.status = saved.status;
      if (mine !== epoch) {
        dirty = true;
        setState("editing", "编辑中");
        if (autosave) scheduleSave();
        return;
      }
      dirty = false;
      setState("saved", "已保存");
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        autosave = false;
        setState("conflict", "保存冲突");
        showConflict();
        return;
      }
      setState("error", "保存失败");
      throw error;
    }
  }

  function showConflict() {
    conflict.hidden = false;
    conflict.replaceChildren(
      el("p", { text: "这份简历在其他地方被保存过。自动保存已停止，本地修改还留在页面上，没有覆盖服务器。" }),
      el("div", { class: "row" }, [
        el("button", { type: "button", class: "btn ghost", text: "导出本地 JSON", onclick: exportLocal }),
        el("button", {
          type: "button",
          class: "btn",
          text: "载入服务器版本",
          onclick: () => {
            dialog({
              title: "载入服务器版本",
              danger: true,
              okText: "替换",
              body: el("p", { text: "用服务器上的版本替换当前页面里的修改？" }),
              onOk: async () => {
                doc = await api("/api/resumes/" + encodeURIComponent(id));
                autosave = true;
                dirty = false;
                conflict.hidden = true;
                hist = [JSON.stringify({ resume: doc.resume, presentation: doc.presentation })];
                histI = 0;
                setState("saved", "已保存");
                nameInput.value = doc.resume.basics?.name || "";
                renderModules();
                renderForm();
                renderStyle();
                refreshPreview();
              },
            });
          },
        }),
      ]),
    );
  }

  function exportLocal() {
    const payload = { format: "yiyue-project", version: 1, resume: doc.resume, presentation: doc.presentation };
    const a = el("a", {
      href: URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" })),
      download: (doc.resume.basics?.name || id) + "-project.json",
    });
    a.click();
  }

  async function refreshPreview() {
    try {
      const out = await api("/api/preview", {
        method: "POST",
        body: JSON.stringify({ resume: doc.resume, presentation: doc.presentation, fragment: true }),
      });
      const zoomWidth = zoom === "100" ? (doc.presentation.orientation === "landscape" ? "1100px" : "820px") : zoom === "75" ? "75%" : "100%";
      frame.style.width = zoomWidth;
      frame.srcdoc = "<!DOCTYPE html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><link rel=\"stylesheet\" href=\"/css/resume.css\"></head><body class=\"page\">" + (out.html || "") + "</body></html>";
    } catch {
      /* keep the last preview */
    }
  }

  frame.addEventListener("load", () => {
    const view = frame.contentDocument;
    if (!view) return;
    const canvas = view.querySelector(".canvas");
    if (canvas) frame.style.height = Math.max(480, canvas.getBoundingClientRect().height + 24) + "px";
    view.addEventListener("click", (event) => {
      const section = event.target.closest?.("section.sec");
      const inHeader = event.target.closest?.(".profile, .identity, .top, .name, .tagline");
      if (inHeader && !section) {
        open("basics");
        return;
      }
      if (!section) return;
      const title = section.querySelector("h2")?.textContent || "";
      view.querySelectorAll("section.sec").forEach((node) => { node.style.outline = ""; });
      section.style.outline = "2px solid #8c2f1b";
      if (HEADINGS[title]) open(HEADINGS[title]);
      else {
        const custom = (doc.resume.customSections || []).find((item) => item.title === title);
        if (custom) open("custom", custom.id);
      }
    });
  });

  function open(moduleId, customId = "") {
    openId = moduleId;
    customFocus = customId;
    if (window.innerWidth < 900) {
      pane = "edit";
      const editorNode = root.querySelector(".editor");
      if (editorNode) {
        editorNode.dataset.pane = "edit";
        editorNode.querySelectorAll(".pane-switch .tab").forEach((node) => node.classList.toggle("on", node.textContent === "编辑"));
      }
    }
    renderModules();
    renderForm();
    const node = moduleList.querySelector('[data-module="' + moduleId + '"]');
    node?.scrollIntoView({ block: "nearest" });
  }

  function hideModule(module) {
    if (module.id === "basics") return;
    const bag = hiddenBag(doc.resume);
    if (module.id === "summary") {
      bag.summary = doc.resume.basics?.summary || "";
      doc.resume.basics.summary = "";
    } else if (module.key) {
      bag[module.id] = doc.resume[module.key];
      doc.resume[module.key] = [];
    }
    touch();
    renderModules();
    renderForm();
  }

  function showModule(module) {
    const bag = hiddenBag(doc.resume);
    if (!Object.prototype.hasOwnProperty.call(bag, module.id)) return;
    if (module.id === "summary") doc.resume.basics.summary = bag.summary || "";
    else doc.resume[module.key] = bag[module.id] || (module.lines || module.key !== "customSections" ? [] : []);
    delete bag[module.id];
    touch();
    open(module.id);
  }

  function moveItem(list, index, dir) {
    const next = index + dir;
    if (!list || next < 0 || next >= list.length) return;
    const [item] = list.splice(index, 1);
    list.splice(next, 0, item);
    touch();
    renderForm();
  }

  function renderModules() {
    moduleList.replaceChildren();
    for (const module of MODULES) {
      const hidden = isHidden(doc.resume, module.id);
      const btn = el("button", {
        type: "button",
        class: "module" + (openId === module.id ? " on" : "") + (hidden ? " is-hidden" : ""),
        "data-module": module.id,
      }, [
        el("span", { text: module.title }),
        el("small", { text: hidden ? "已隐藏" : "" }),
      ]);
      btn.addEventListener("click", () => open(module.id));
      const actions = el("span", { class: "module-actions" });
      if (module.id !== "basics") {
        const toggle = el("button", { type: "button", class: "text-btn", text: hidden ? "显示" : "隐藏" });
        toggle.addEventListener("click", () => {
          if (hidden) showModule(module);
          else hideModule(module);
        });
        actions.append(toggle);
      }
      moduleList.append(el("div", { class: "module-row" }, [btn, actions]));
    }
    const add = el("button", { type: "button", class: "text-btn add-module", text: "添加自定义模块" });
    add.addEventListener("click", () => {
      const item = { id: crypto.randomUUID(), title: "新模块", items: [] };
      if (isHidden(doc.resume, "custom")) showModule(MODULES.find((entry) => entry.id === "custom"));
      doc.resume.customSections = doc.resume.customSections || [];
      doc.resume.customSections.push(item);
      touch();
      open("custom", item.id);
    });
    moduleList.append(add);
  }

  function pointsField(item) {
    return field("要点（一行一条）", (item.points || []).join("\n"), (value) => {
      item.points = value.split("\n").map((line) => line.trim()).filter(Boolean);
      touch();
    }, { rows: 4, span: true });
  }

  function itemBar(list, index) {
    return el("div", { class: "row" }, [
      el("button", { type: "button", class: "text-btn", text: "上移", onclick: () => moveItem(list, index, -1) }),
      el("button", { type: "button", class: "text-btn", text: "下移", onclick: () => moveItem(list, index, 1) }),
      el("button", {
        type: "button",
        class: "text-btn danger",
        text: "删除这条",
        onclick: () => {
          list.splice(index, 1);
          touch();
          renderForm();
        },
      }),
    ]);
  }

  function renderForm() {
    const module = MODULES.find((item) => item.id === openId) || MODULES[0];
    formPane.replaceChildren(el("h2", { text: module.title }));
    if (isHidden(doc.resume, module.id)) {
      formPane.append(el("p", { class: "muted", text: "这个模块已隐藏。显示后会把原来的内容放回去。" }));
      formPane.append(el("button", { type: "button", class: "btn ghost", text: "显示", onclick: () => showModule(module) }));
      return;
    }
    const basics = doc.resume.basics || (doc.resume.basics = {});
    if (module.id === "basics") {
      const grid = el("div", { class: "grid" });
      const spec = [
        ["姓名", "name"],
        ["英文名", "nameEn"],
        ["头衔", "headline"],
        ["邮箱", "email", "email"],
        ["电话", "phone"],
        ["地点", "location"],
        ["生日", "birthDate"],
        ["求职状态", "employmentStatus"],
      ];
      for (const [label, key, type] of spec) {
        grid.append(field(label, basics[key], (value) => {
          basics[key] = value;
          if (key === "name") nameInput.value = value;
          touch();
        }, { type }).wrap);
      }
      grid.append(field("头像 URL", basics.avatar, (value) => {
        basics.avatar = value;
        touch();
      }, { span: true }).wrap);
      formPane.append(grid);
      return;
    }
    if (module.id === "summary") {
      formPane.append(field("简介", basics.summary, (value) => {
        basics.summary = value;
        touch();
      }, { rows: 8, span: true }).wrap);
      return;
    }
    if (module.lines) {
      const list = doc.resume[module.key] || (doc.resume[module.key] = []);
      list.forEach((value, index) => {
        formPane.append(el("div", { class: "entry" }, [
          field(module.title, value, (next) => {
            list[index] = next;
            touch();
          }).wrap,
          itemBar(list, index),
        ]));
      });
      formPane.append(el("button", {
        type: "button",
        class: "btn ghost",
        text: "加一条",
        onclick: () => {
          list.push("");
          touch();
          renderForm();
        },
      }));
      return;
    }
    if (module.id === "links") {
      const list = doc.resume.links || (doc.resume.links = []);
      list.forEach((item, index) => {
        const grid = el("div", { class: "grid" });
        grid.append(field("标签", item.label, (value) => { item.label = value; touch(); }).wrap);
        grid.append(field("链接", item.href, (value) => { item.href = value; touch(); }).wrap);
        formPane.append(el("div", { class: "entry" }, [grid, itemBar(list, index)]));
      });
      formPane.append(el("button", { type: "button", class: "btn ghost", text: "加一条", onclick: () => { list.push({ label: "", href: "" }); touch(); renderForm(); } }));
      return;
    }
    if (module.id === "experience" || module.id === "projects" || module.id === "education") {
      const list = doc.resume[module.key] || (doc.resume[module.key] = []);
      if (module.entryType) {
        formPane.append(el("button", { type: "button", class: "btn ghost", text: "从资料添加（快照）", onclick: () => pickEntries(module) }));
        formPane.append(el("p", { class: "muted", text: "从资料添加会复制当前内容。之后改资料不会改这里。" }));
      }
      list.forEach((item, index) => formPane.append(entryEditor(module.id, list, item, index)));
      formPane.append(el("button", {
        type: "button",
        class: "btn ghost",
        text: "加一条",
        onclick: () => {
          list.push(module.id === "education"
            ? { school: "", major: "", degree: "", time: "", points: [] }
            : module.id === "projects"
              ? { name: "", role: "", time: "", url: "", points: [] }
              : { org: "", role: "", time: "", points: [] });
          touch();
          renderForm();
        },
      }));
      return;
    }
    const sections = doc.resume.customSections || (doc.resume.customSections = []);
    sections.forEach((section, index) => {
      const block = el("div", { class: "entry" + (customFocus === section.id ? " on" : "") });
      block.append(field("栏目标题", section.title, (value) => { section.title = value; touch(); }).wrap);
      (section.items || (section.items = [])).forEach((item, itemIndex) => {
        block.append(entryEditor("experience", section.items, item, itemIndex));
      });
      block.append(el("div", { class: "row" }, [
        el("button", { type: "button", class: "text-btn", text: "上移栏目", onclick: () => moveItem(sections, index, -1) }),
        el("button", { type: "button", class: "text-btn", text: "下移栏目", onclick: () => moveItem(sections, index, 1) }),
        el("button", { type: "button", class: "text-btn", text: "加一条内容", onclick: () => { section.items.push({ org: "", role: "", time: "", points: [] }); touch(); renderForm(); } }),
        el("button", { type: "button", class: "text-btn danger", text: "删除栏目", onclick: () => { sections.splice(index, 1); touch(); renderForm(); } }),
      ]));
      formPane.append(block);
    });
  }

  function entryEditor(kind, list, item, index) {
    const grid = el("div", { class: "grid" });
    if (kind === "education") {
      grid.append(field("学校", item.school, (value) => { item.school = value; touch(); }).wrap);
      grid.append(field("专业", item.major, (value) => { item.major = value; touch(); }).wrap);
      grid.append(field("学位", item.degree, (value) => { item.degree = value; touch(); }).wrap);
      grid.append(field("时间", item.time, (value) => { item.time = value; touch(); }).wrap);
    } else if (kind === "projects") {
      grid.append(field("名称", item.name, (value) => { item.name = value; touch(); }).wrap);
      grid.append(field("角色", item.role, (value) => { item.role = value; touch(); }).wrap);
      grid.append(field("时间", item.time, (value) => { item.time = value; touch(); }).wrap);
      grid.append(field("链接", item.url, (value) => { item.url = value; touch(); }).wrap);
    } else {
      grid.append(field("组织", item.org, (value) => { item.org = value; touch(); }).wrap);
      grid.append(field("职位", item.role, (value) => { item.role = value; touch(); }).wrap);
      grid.append(field("时间", item.time, (value) => { item.time = value; touch(); span: true }).wrap);
    }
    return el("div", { class: "entry" }, [grid, pointsField(item).wrap, itemBar(list, index)]);
  }

  async function pickEntries(module) {
    let entries = [];
    try {
      const data = await api("/api/profile/entries?type=" + encodeURIComponent(module.entryType));
      entries = data.entries || [];
    } catch (error) {
      toast(error.message);
      return;
    }
    if (!entries.length) {
      toast("资料库里还没有这类条目");
      return;
    }
    const checks = entries.map((entry) => {
      const box = el("input", { type: "checkbox" });
      return { entry, box };
    });
    dialog({
      title: "从资料添加",
      body: el("div", {}, [
        el("p", { class: "muted", text: "复制为快照，不跟随资料后续修改。" }),
        el("div", { class: "check-list" }, checks.map(({ entry, box }) => el("label", { class: "check" }, [
          box,
          el("span", { text: entry.title || entry.type }),
        ]))),
      ]),
      okText: "添加",
      onOk: async () => {
        const ids = checks.filter((item) => item.box.checked).map((item) => item.entry.id);
        if (!ids.length) return false;
        clearTimeout(saveTimer);
        const body = { entryIds: ids, resume: doc.resume, presentation: doc.presentation };
        if (doc.revision != null) body.revision = doc.revision;
        else if (doc.updatedAt != null) body.updatedAt = doc.updatedAt;
        try {
          const saved = await api("/api/resumes/" + encodeURIComponent(id) + "/apply-entries", {
            method: "POST",
            body: JSON.stringify(body),
          });
          doc = saved;
          dirty = false;
          hist = [JSON.stringify({ resume: doc.resume, presentation: doc.presentation })];
          histI = 0;
          setState("saved", "已保存");
          renderModules();
          renderForm();
          refreshPreview();
          toast("已添加快照");
        } catch (error) {
          if (error instanceof ApiError && error.status === 409) {
            autosave = false;
            setState("conflict", "保存冲突");
            showConflict();
          }
          throw error;
        }
      },
    });
  }

  function choice(label, current, options, onChange) {
    const select = el("select", { "aria-label": label });
    const optionsWithCurrent = options.some((option) => option.id === current) || current == null || current === ""
      ? options
      : [{ id: current, name: "当前值" }, ...options];
    for (const option of optionsWithCurrent) select.append(el("option", { value: option.id, text: option.name }));
    select.value = optionsWithCurrent.some((option) => option.id === current) ? current : optionsWithCurrent[0].id;
    select.addEventListener("change", () => onChange(select.value));
    return el("label", { class: "field" }, [el("span", { text: label }), select]);
  }

  function renderStyle() {
    const pres = doc.presentation;
    const overrides = pres.themeOverrides || (pres.themeOverrides = {});
    const tabs = el("div", { class: "tabs", role: "tablist" });
    const panel = el("div", { class: "style-panel" });
    const pages = {
      style: el("div", {}, [
        choice("主题", pres.theme || "paper", THEMES, (value) => { pres.theme = value; touch(); renderStyle(); }),
        field("主题色", overrides.accentColor || "", (value) => { overrides.accentColor = value; touch(); }, { placeholder: "默认，例如 #8c2f1b" }).wrap,
        field("文字色", overrides.primaryColor || "", (value) => { overrides.primaryColor = value; touch(); }, { placeholder: "默认" }).wrap,
        choice("字体", overrides.fontFamily || "", FONTS, (value) => { overrides.fontFamily = value; touch(); }),
        field("字号", overrides.fontSize || "", (value) => { overrides.fontSize = value; touch(); }, { type: "number" }).wrap,
        field("圆角", overrides.radius || "", (value) => { overrides.radius = value; touch(); }, { type: "number" }).wrap,
        el("p", { class: "muted", text: "行距跟随主题。Presentation 不单独保存行距。" }),
      ]),
      template: el("div", {}, [
        choice("布局", pres.layout || "classic", LAYOUTS, (value) => {
          pres.layout = value;
          if (value !== "sidebar") pres.layoutVariant = "";
          touch();
          renderStyle();
        }),
        pres.layout === "sidebar"
          ? choice("侧栏", pres.layoutVariant || "left", [
            { id: "left", name: "左侧" },
            { id: "left-wide", name: "左侧宽" },
            { id: "left-narrow", name: "左侧窄" },
            { id: "right", name: "右侧" },
          ], (value) => { pres.layoutVariant = value; touch(); })
          : el("p", { class: "muted", text: "这个布局没有变体。" }),
      ]),
      page: el("div", {}, [
        choice("方向", pres.orientation || "portrait", [
          { id: "portrait", name: "A4 竖版" },
          { id: "landscape", name: "A4 横版" },
        ], (value) => { pres.orientation = value; touch(); renderStyle(); }),
        el("p", { class: "muted", text: "纸张是 A4。页边距由渲染器固定，这一版不能单独保存，所以这里不放页边距控件。" }),
      ]),
    };
    let tab = stylePane.dataset.tab || "style";
    const labels = [["style", "样式"], ["template", "模板"], ["page", "页面"]];
    for (const [id, label] of labels) {
      const btn = el("button", { type: "button", class: "tab" + (tab === id ? " on" : ""), text: label, role: "tab" });
      btn.addEventListener("click", () => {
        stylePane.dataset.tab = id;
        renderStyle();
      });
      tabs.append(btn);
    }
    panel.append(pages[tab] || pages.style);
    stylePane.replaceChildren(
      el("div", { class: "style-head" }, [el("h2", { text: "样式" }), el("button", { type: "button", class: "text-btn style-close", text: "关闭", onclick: () => stylePane.classList.remove("open") })]),
      tabs,
      panel,
    );
  }

  function undo(dir) {
    const next = histI + dir;
    if (next < 0 || next >= hist.length) return;
    histI = next;
    applying = true;
    const snap = JSON.parse(hist[histI]);
    doc.resume = snap.resume;
    doc.presentation = snap.presentation;
    applying = false;
    nameInput.value = doc.resume.basics?.name || "";
    renderModules();
    renderForm();
    renderStyle();
    markDirty();
  }

  nameInput.addEventListener("input", () => {
    doc.resume.basics = doc.resume.basics || {};
    doc.resume.basics.name = nameInput.value;
    touch();
  });
  retry.addEventListener("click", () => saveNow().catch((error) => toast(error.message)));
  styleToggle.addEventListener("click", () => {
    if (window.innerWidth < 900) {
      pane = "style";
      root.querySelector(".editor")?.setAttribute("data-pane", pane);
      return;
    }
    stylePane.classList.toggle("open");
  });

  const editor = el("div", { class: "editor", "data-pane": "edit" });
  const panes = el("div", { class: "pane-switch", role: "tablist" });
  for (const [id, label] of [["edit", "编辑"], ["preview", "预览"], ["style", "样式"]]) {
    const btn = el("button", { type: "button", class: "tab" + (id === "edit" ? " on" : ""), text: label });
    btn.addEventListener("click", () => {
      pane = id;
      editor.dataset.pane = id;
      panes.querySelectorAll(".tab").forEach((node) => node.classList.toggle("on", node.textContent === label));
      if (id === "style") stylePane.classList.add("open");
    });
    panes.append(btn);
  }
  editor.append(
    el("header", { class: "editor-bar" }, [
      el("button", {
        type: "button",
        class: "btn ghost",
        text: "返回",
        onclick: async () => {
          try { if (dirty && autosave) await saveNow(); } catch { /* stay and show the error */ }
          if (saveState === "conflict") {
            dialog({
              title: "还没处理冲突",
              danger: true,
              okText: "返回列表",
              body: el("p", { text: "本地修改不会写入服务器。确定返回列表？" }),
              onOk: () => navigate("/admin/resumes"),
            });
            return;
          }
          navigate("/admin/resumes");
        },
      }),
      nameInput,
      stateEl,
      retry,
      el("span", { class: "spacer" }),
      el("button", { type: "button", class: "btn ghost", text: "撤销", onclick: () => undo(-1) }),
      el("button", { type: "button", class: "btn ghost", text: "重做", onclick: () => undo(1) }),
      el("button", {
        type: "button",
        class: "btn ghost",
        text: "预览",
        onclick: async () => {
          const out = await api("/api/preview", { method: "POST", body: JSON.stringify({ resume: doc.resume, presentation: doc.presentation, fragment: true }) });
          const win = window.open("about:blank", "_blank");
          if (!win) return;
          win.document.open();
          win.document.write("<!DOCTYPE html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><link rel=\"stylesheet\" href=\"/css/resume.css\"></head><body class=\"page\">" + (out.html || "") + "</body></html>");
          win.document.close();
        },
      }),
      el("button", { type: "button", class: "btn ghost", text: "导出", onclick: exportLocal }),
      styleToggle,
    ]),
    conflict,
    panes,
    el("div", { class: "editor-grid" }, [
      el("section", { class: "content-col" }, [moduleList, formPane]),
      el("section", { class: "preview-col" }, [
        el("div", { class: "preview-tools" }, [
          el("button", { type: "button", class: "text-btn", text: "缩小", onclick: () => { zoom = "75"; stage.dataset.zoom = zoom; refreshPreview(); } }),
          el("button", { type: "button", class: "text-btn", text: "适应宽度", onclick: () => { zoom = "fit"; stage.dataset.zoom = zoom; refreshPreview(); } }),
          el("button", { type: "button", class: "text-btn", text: "100%", onclick: () => { zoom = "100"; stage.dataset.zoom = zoom; refreshPreview(); } }),
        ]),
        stage,
      ]),
      stylePane,
    ]),
  );
  root.replaceChildren(editor);
  renderModules();
  renderForm();
  renderStyle();
  refreshPreview();

  window.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      saveNow().catch((error) => toast(error.message));
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
      event.preventDefault();
      undo(event.shiftKey ? 1 : -1);
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "y") {
      event.preventDefault();
      undo(1);
    } else if (event.key === "Escape") {
      stylePane.classList.remove("open");
    }
  }, { signal });
  window.addEventListener("beforeunload", (event) => {
    if (dirty || saveState === "error" || saveState === "conflict") {
      event.preventDefault();
      event.returnValue = "";
    }
  }, { signal });
}
