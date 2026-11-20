export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key === "value") node.value = value;
    else if (key === "checked") node.checked = !!value;
    else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2).toLowerCase(), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child == null || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function clear(node) {
  node.replaceChildren();
  return node;
}

export function toast(message) {
  const box = document.getElementById("toast");
  if (!box) return;
  box.textContent = message;
  box.classList.add("on");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => box.classList.remove("on"), 1800);
}

export function field(label, value, onInput, opts = {}) {
  const input = el(opts.rows ? "textarea" : "input");
  input.value = value ?? "";
  if (opts.type) input.type = opts.type;
  if (opts.placeholder) input.placeholder = opts.placeholder;
  if (opts.rows) input.rows = opts.rows;
  input.addEventListener("input", () => onInput(input.value));
  const wrap = el("label", { class: "field" + (opts.span ? " span2" : "") }, [el("span", { text: label }), input]);
  return { wrap, input };
}

export function closeMenus() {
  document.querySelectorAll(".menu, .drawer-back").forEach((node) => node.remove());
}

export function menu(anchor, items) {
  closeMenus();
  const box = el("div", { class: "menu", role: "menu" });
  for (const item of items) {
    if (item === "-") {
      box.append(el("div", { class: "menu-gap" }));
      continue;
    }
    const btn = el("button", {
      type: "button",
      class: "menu-item" + (item.danger ? " danger" : ""),
      text: item.label,
      role: "menuitem",
    });
    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      box.remove();
      item.onClick();
    });
    box.append(btn);
  }
  document.body.append(box);
  const rect = anchor.getBoundingClientRect();
  const width = 168;
  box.style.top = Math.min(window.innerHeight - 8, rect.bottom + 4) + "px";
  box.style.left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width)) + "px";
  setTimeout(() => {
    const onDoc = (event) => {
      if (!box.contains(event.target)) box.remove();
    };
    document.addEventListener("click", onDoc, { once: true });
  }, 0);
  return box;
}

export function dialog({ title, body, okText = "确定", cancelText = "取消", danger = false, onOk }) {
  const root = el("dialog", { class: "modal" });
  const ok = el("button", { type: "button", class: danger ? "btn danger" : "btn", text: okText });
  const cancel = el("button", { type: "button", class: "btn ghost", text: cancelText });
  const err = el("p", { class: "err" });
  const close = () => root.close();
  cancel.addEventListener("click", close);
  ok.addEventListener("click", async () => {
    err.textContent = "";
    ok.disabled = true;
    try {
      const result = await onOk();
      if (result !== false) close();
    } catch (error) {
      err.textContent = error.message || "失败";
    } finally {
      ok.disabled = false;
    }
  });
  root.addEventListener("close", () => root.remove());
  root.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  const form = el("form", {}, [
    el("h2", { text: title }),
    body,
    err,
    el("div", { class: "row end" }, [cancel, ok]),
  ]);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    ok.click();
  });
  root.append(form);
  document.body.append(root);
  root.showModal();
  const first = root.querySelector("input, textarea, select");
  if (first) first.focus();
  return root;
}

export function formatTime(ms) {
  if (ms == null || ms === "") return "—";
  const date = new Date(Number(ms));
  if (Number.isNaN(date.getTime())) return "—";
  const p = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}`;
}
