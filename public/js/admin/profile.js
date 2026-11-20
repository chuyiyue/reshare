import { api } from "./net.js";
import { dialog, el, field, formatTime, toast } from "./dom.js";

const TABS = [
  { id: "basics", label: "基本信息" },
  { id: "work", label: "工作经历", types: ["work"] },
  { id: "project", label: "项目经历", types: ["project"] },
  { id: "education", label: "教育经历", types: ["education"] },
  { id: "certs", label: "技能与证书", types: ["skill", "certificate"] },
  { id: "other", label: "其他", types: ["language", "other"] },
];

const TYPE_LABEL = {
  work: "工作",
  project: "项目",
  education: "教育",
  skill: "技能",
  certificate: "证书",
  language: "语言",
  other: "其他",
};

function lines(value) {
  return String(value || "").split(/\n/).map((line) => line.trim()).filter(Boolean);
}

function tagsOf(value) {
  return String(value || "").split(/[,，]/).map((tag) => tag.trim()).filter(Boolean);
}

function stackOf(value) {
  return String(value || "").split(/[,，、]/).map((item) => item.trim()).filter(Boolean);
}

export async function renderProfile(root) {
  let profile;
  let entries = [];
  try {
    profile = await api("/api/profile");
    const listed = await api("/api/profile/entries");
    entries = listed.entries || [];
  } catch (error) {
    const migration = error.code === "SCHEMA_OUTDATED";
    root.replaceChildren(
      el("header", { class: "page-head" }, [
        el("div", {}, [el("h1", { text: "个人资料" })]),
      ]),
      el("div", { class: "notice" }, [
        el("p", { text: migration
          ? "个人资料表还没有建好。需要先执行迁移 0002。本批只提交迁移文件，不会对线上数据库执行。"
          : "当前环境没有绑定 D1。个人资料只存在 D1，KV 模式不保存资料库。" }),
        el("p", { class: "muted", text: error.message || "" }),
      ]),
    );
    return;
  }

  let tab = "basics";
  let openId = "";
  let saveTimer = 0;
  const status = el("span", { class: "muted", text: profile.updatedAt ? "已保存" : "还没有保存过" });

  const tabs = el("div", { class: "tabs page-tabs", role: "tablist" });
  const body = el("div", { class: "profile-body" });
  root.replaceChildren(
    el("header", { class: "page-head" }, [
      el("div", {}, [
        el("h1", { text: "个人资料" }),
        el("p", { class: "muted", text: "资料是来源。创建或添加到简历时复制成快照，之后改这里不会改已有简历。" }),
      ]),
      status,
    ]),
    tabs,
    body,
  );

  function setStatus(text) {
    status.textContent = text;
  }

  function paintTabs() {
    tabs.replaceChildren();
    for (const item of TABS) {
      const btn = el("button", {
        type: "button",
        class: "tab" + (tab === item.id ? " on" : ""),
        text: item.label,
        role: "tab",
      });
      btn.addEventListener("click", () => {
        tab = item.id;
        openId = "";
        paintTabs();
        paint();
      });
      tabs.append(btn);
    }
  }

  function scheduleProfile() {
    setStatus("编辑中");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveProfile().catch((error) => setStatus(error.message || "保存失败")), 1000);
  }

  async function saveProfile() {
    setStatus("保存中");
    const saved = await api("/api/profile", { method: "PUT", body: JSON.stringify({ data: profile.data }) });
    profile.updatedAt = saved.updatedAt;
    profile.createdAt = saved.createdAt;
    setStatus("已保存");
  }

  function basicsForm() {
    const data = profile.data;
    const grid = el("div", { class: "grid" });
    const specs = [
      ["姓名", "name"],
      ["英文名", "nameEn"],
      ["头衔", "headline"],
      ["邮箱", "email", "email"],
      ["电话", "phone"],
      ["所在地", "location"],
      ["出生日期", "birthDate"],
      ["在职状态", "employmentStatus"],
    ];
    for (const [label, key, type] of specs) {
      grid.append(field(label, data[key] || "", (value) => {
        data[key] = value;
        scheduleProfile();
      }, { type: type || "text" }).wrap);
    }
    const summary = field("简介", data.summary || "", (value) => {
      data.summary = value;
      scheduleProfile();
    }, { rows: 5, span: true });
    const avatar = field("头像地址", data.avatar || "", (value) => {
      data.avatar = value;
      scheduleProfile();
    }, { span: true, placeholder: "图片 URL，可留空" });
    const links = el("div", { class: "link-list" });
    function paintLinks() {
      links.replaceChildren();
      data.links = data.links || [];
      data.links.forEach((link, index) => {
        const label = field("链接名称", link.label || "", (value) => { link.label = value; scheduleProfile(); });
        const href = field("链接地址", link.href || "", (value) => { link.href = value; scheduleProfile(); });
        links.append(el("div", { class: "grid" }, [
          label.wrap,
          href.wrap,
          el("button", {
            type: "button",
            class: "text-btn danger",
            text: "删除这条链接",
            onclick: () => { data.links.splice(index, 1); scheduleProfile(); paintLinks(); },
          }),
        ]));
      });
      links.append(el("button", {
        type: "button",
        class: "btn ghost",
        text: "加一条链接",
        onclick: () => { data.links.push({ label: "", href: "" }); paintLinks(); },
      }));
    }
    paintLinks();
    return el("div", { class: "sheet" }, [
      grid,
      summary.wrap,
      avatar.wrap,
      el("h2", { text: "网站与社交" }),
      links,
      el("p", { class: "muted", text: "改动约 1 秒后写入。删除资料条目是软删除，列表里不再出现。" }),
    ]);
  }

  function contentFrom(type, draft) {
    if (type === "work") {
      return { org: draft.org || "", role: draft.role || "", time: draft.time || "", location: draft.location || "", points: lines(draft.points) };
    }
    if (type === "project") {
      return { name: draft.name || "", role: draft.role || "", time: draft.time || "", url: draft.url || "", stack: stackOf(draft.stack), points: lines(draft.points) };
    }
    if (type === "education") {
      return { school: draft.school || "", major: draft.major || "", degree: draft.degree || "", time: draft.time || "", points: lines(draft.points) };
    }
    if (type === "skill") return { name: draft.name || "", category: draft.category || "", level: draft.level || "" };
    if (type === "certificate") return { name: draft.name || "", issuer: draft.issuer || "", time: draft.time || "" };
    if (type === "language") return { name: draft.name || "", level: draft.level || "" };
    return { title: draft.title || "", text: draft.text || "" };
  }

  function blankDraft(type) {
    if (type === "project") return { stack: "", points: "" };
    if (type === "work" || type === "education") return { points: "" };
    return {};
  }

  function draftFrom(entry) {
    const content = entry.content || {};
    const draft = { ...content, lang: entry.lang || "", tags: (entry.tags || []).join("，"), agentReadable: !!entry.agentReadable, title: entry.title || "" };
    if (Array.isArray(content.points)) draft.points = content.points.join("\n");
    if (Array.isArray(content.stack)) draft.stack = content.stack.join("、");
    return draft;
  }

  function fieldsFor(type, draft, onChange) {
    const grid = el("div", { class: "grid" });
    const add = (label, key, opts) => {
      grid.append(field(label, draft[key] ?? "", (value) => { draft[key] = value; onChange(); }, opts).wrap);
    };
    if (type === "work") {
      add("组织", "org");
      add("职位", "role");
      add("时间", "time");
      add("地点", "location");
    } else if (type === "project") {
      add("名称", "name");
      add("角色", "role");
      add("时间", "time");
      add("链接", "url");
      add("技术栈", "stack", { span: true, placeholder: "用顿号或逗号分隔" });
    } else if (type === "education") {
      add("学校", "school");
      add("专业", "major");
      add("学位", "degree");
      add("时间", "time");
    } else if (type === "skill") {
      add("名称", "name");
      add("分类", "category");
      add("级别", "level");
    } else if (type === "certificate") {
      add("名称", "name");
      add("颁发机构", "issuer");
      add("时间", "time");
    } else if (type === "language") {
      add("语言", "name");
      add("水平", "level");
    } else {
      add("标题", "title", { span: true });
      add("正文", "text", { rows: 4, span: true });
    }
    if (type === "work" || type === "project" || type === "education") {
      add("要点", "points", { rows: 4, span: true, placeholder: "一行一条" });
    }
    add("显示标题", "title");
    add("语言", "lang", { placeholder: "如 zh、en，可留空" });
    add("标签", "tags", { placeholder: "用逗号分隔" });
    const box = el("input", { type: "checkbox" });
    box.checked = !!draft.agentReadable;
    box.addEventListener("change", () => { draft.agentReadable = box.checked; onChange(); });
    return el("div", {}, [
      grid,
      el("label", { class: "check" }, [box, el("span", { text: "允许 Agent 读取" })]),
    ]);
  }

  async function persist(entry, draft) {
    const type = entry.type;
    const saved = await api("/api/profile/entries/" + encodeURIComponent(entry.id), {
      method: "PUT",
      body: JSON.stringify({
        type,
        title: draft.title || "",
        lang: draft.lang || "",
        tags: tagsOf(draft.tags),
        agentReadable: !!draft.agentReadable,
        content: contentFrom(type, draft),
      }),
    });
    const index = entries.findIndex((item) => item.id === entry.id);
    if (index >= 0) entries[index] = saved;
    setStatus("已保存");
    const head = body.querySelector('[data-entry="' + entry.id + '"] .entry-sub');
    if (head) head.textContent = metaLine(saved);
    return saved;
  }

  function metaLine(entry) {
    return [TYPE_LABEL[entry.type] || entry.type, entry.lang, formatTime(entry.updatedAt), entry.agentReadable ? "Agent 可读" : ""].filter(Boolean).join(" · ");
  }

  function entryEditor(entry) {
    const draft = draftFrom(entry);
    let timer = 0;
    const onChange = () => {
      setStatus("编辑中");
      clearTimeout(timer);
      timer = setTimeout(() => {
        persist(entry, draft).catch((error) => setStatus(error.message || "保存失败"));
      }, 800);
    };
    const form = fieldsFor(entry.type, draft, onChange);
    const bar = el("div", { class: "row" }, [
      el("button", {
        type: "button",
        class: "btn",
        text: "保存",
        onclick: () => persist(entry, draft).then(() => toast("已保存")).catch((error) => toast(error.message)),
      }),
      el("button", { type: "button", class: "text-btn", text: "上移", onclick: () => move(entry, -1) }),
      el("button", { type: "button", class: "text-btn", text: "下移", onclick: () => move(entry, 1) }),
      el("button", { type: "button", class: "text-btn", text: "复制", onclick: () => duplicate(entry) }),
      el("button", { type: "button", class: "text-btn danger", text: "删除", onclick: () => remove(entry) }),
    ]);
    return el("div", {}, [form, bar]);
  }

  async function move(entry, dir) {
    const list = visible();
    const index = list.findIndex((item) => item.id === entry.id);
    const next = index + dir;
    if (next < 0 || next >= list.length) return;
    const reordered = list.slice();
    const [item] = reordered.splice(index, 1);
    reordered.splice(next, 0, item);
    for (let i = 0; i < reordered.length; i++) {
      const row = entries.find((candidate) => candidate.id === reordered[i].id);
      if (!row || row.sort === i) continue;
      await api("/api/profile/entries/" + encodeURIComponent(row.id), {
        method: "PUT",
        body: JSON.stringify({ sort: i }),
      });
      row.sort = i;
    }
    setStatus("已保存");
    paint();
  }

  async function duplicate(entry) {
    const copy = await api("/api/profile/entries", {
      method: "POST",
      body: JSON.stringify({
        type: entry.type,
        title: (entry.title || TYPE_LABEL[entry.type] || "条目") + " 副本",
        content: entry.content,
        lang: entry.lang,
        tags: entry.tags,
        agentReadable: entry.agentReadable,
      }),
    });
    entries.push(copy);
    openId = copy.id;
    toast("已复制");
    paint();
  }

  function remove(entry) {
    dialog({
      title: "删除资料条目",
      danger: true,
      okText: "删除",
      body: el("p", { text: "从资料库移除「" + (entry.title || "这条") + "」。这是软删除，已经写进简历的快照不受影响。" }),
      onOk: async () => {
        await api("/api/profile/entries/" + encodeURIComponent(entry.id), { method: "DELETE" });
        entries = entries.filter((item) => item.id !== entry.id);
        openId = "";
        toast("已删除");
        paint();
      },
    });
  }

  function addEntry(type) {
    const draft = blankDraft(type);
    dialog({
      title: "新建" + (TYPE_LABEL[type] || "条目"),
      okText: "创建",
      body: fieldsFor(type, draft, () => {}),
      onOk: async () => {
        const created = await api("/api/profile/entries", {
          method: "POST",
          body: JSON.stringify({
            type,
            title: draft.title || "",
            lang: draft.lang || "",
            tags: tagsOf(draft.tags),
            agentReadable: !!draft.agentReadable,
            content: contentFrom(type, draft),
          }),
        });
        entries.push(created);
        openId = created.id;
        toast("已添加");
        paint();
      },
    });
  }

  function visible() {
    const types = TABS.find((item) => item.id === tab)?.types || [];
    return entries
      .filter((entry) => types.includes(entry.type))
      .slice()
      .sort((a, b) => (a.sort - b.sort) || String(a.createdAt).localeCompare(String(b.createdAt)));
  }

  function paint() {
    if (tab === "basics") {
      body.replaceChildren(basicsForm());
      return;
    }
    const types = TABS.find((item) => item.id === tab).types;
    const list = visible();
    const addTypes = types.length > 1 ? types : types;
    const actions = el("div", { class: "row" });
    for (const type of addTypes) {
      actions.append(el("button", {
        type: "button",
        class: types.length === 1 ? "btn" : "btn ghost",
        text: "新建" + TYPE_LABEL[type],
        onclick: () => addEntry(type),
      }));
    }
    const rows = list.length
      ? list.map((entry) => {
        const open = openId === entry.id;
        const head = el("button", { type: "button", class: "entry-head" }, [
          el("strong", { text: entry.title || "未命名" }),
          el("span", { class: "muted entry-sub", text: metaLine(entry) }),
        ]);
        head.addEventListener("click", () => {
          openId = open ? "" : entry.id;
          paint();
        });
        return el("article", { class: "profile-entry" + (open ? " on" : ""), "data-entry": entry.id }, [
          head,
          open ? el("div", { class: "entry-body" }, [entryEditor(entry)]) : null,
        ]);
      })
      : [el("p", { class: "muted", text: "这一栏还没有条目。" })];
    body.replaceChildren(el("div", { class: "sheet" }, [actions, ...rows]));
  }

  paintTabs();
  paint();
}
