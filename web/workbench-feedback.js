const tags = new Set(
  "html body main article header footer nav aside section div p span strong b small em i ul ol li a button label input select option textarea fieldset legend form table thead tbody tfoot tr th td h1 h2 h3 h4 h5 h6 dialog details summary dl dt dd time output progress code pre img blockquote hr kbd mark figure figcaption abbr u s sup sub br address hgroup menu meter bdi cite q".split(
    " ",
  ),
);

export function feedbackEnabled(identity) {
  return Boolean(
    identity?.serverMode === true &&
    identity.workbenchFeedback === true &&
    identity.account &&
    identity.csrfToken,
  );
}

export function feedbackSubmitKey(event) {
  return Boolean(
    event.key === "Enter" &&
    (event.ctrlKey || event.metaKey) &&
    !event.isComposing &&
    !event.repeat,
  );
}

// 仅在标注框内确认所选元素，绝不写进 feedbackTarget 或提交正文。
export function feedbackSelectionLabel(node) {
  const tag = node?.localName;
  if (["input", "textarea", "select"].includes(tag)) return "表单控件";
  if (
    ![
      "button",
      "a",
      "span",
      "strong",
      "b",
      "label",
      "p",
      "h1",
      "h2",
      "h3",
      "h4",
      "th",
      "td",
    ].includes(tag) ||
    node.isContentEditable
  )
    return "页面区域";
  const text = node.innerText?.trim().replace(/\s+/gu, " ") ?? "";
  const chars = Array.from(text);
  return text
    ? chars.slice(0, 32).join("") + (chars.length > 32 ? "…" : "")
    : "页面元素";
}

// 上传的位置不读取文本、表单值或属性。过长时保留从目标向上连续、完整的结构片段。
export function feedbackTarget(element, width, height) {
  while (element && !tags.has(element.localName))
    element = element.parentElement;
  if (!element || ["html", "body"].includes(element.localName)) return;
  let selector = "";
  for (
    let node = element;
    node && tags.has(node.localName);
    node = node.parentElement
  ) {
    let segment = node.localName;
    if (segment !== "html" && segment !== "body") {
      let index = 1;
      for (
        let prev = node.previousElementSibling;
        prev;
        prev = prev.previousElementSibling
      ) {
        if (prev.localName === node.localName) index++;
      }
      if (index > 99999) return;
      segment += ":nth-of-type(" + index + ")";
    }
    const next = selector ? segment + ">" + selector : segment;
    if (next.length > 500) break;
    selector = next;
  }
  const rect = element.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  return {
    tag: element.localName,
    selector,
    viewport: [width, height],
    rect: [
      Math.round(rect.x),
      Math.round(rect.y),
      Math.ceil(rect.width),
      Math.ceil(rect.height),
    ],
  };
}

export function createFeedbackDraft() {
  let previous;
  let id;
  return (page, value, target) => {
    const message = value.trim();
    if (!message || message.length > 1000) return;
    const body = {
      kind: target ? "element" : "page",
      page,
      message,
      ...(target && { target }),
    };
    const serialized = JSON.stringify(body);
    if (serialized !== previous) {
      id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) =>
        v.toString(16).padStart(2, "0"),
      ).join("");
      previous = serialized;
    }
    return { id, ...body };
  };
}

function make(tag, name, text) {
  const element = document.createElement(tag);
  element.className = "wb-feedback-" + name;
  if (text) element.textContent = text;
  return element;
}

function button(text, click, name = "button") {
  const node = make("button", name, text);
  node.type = "button";
  node.addEventListener("click", click);
  return node;
}

export function mountFeedback({ toolbar, getPage, submit, expired }) {
  const events = new AbortController();
  const layer = make("div", "layer");
  layer.popover = "manual";
  const launcher = button("标注反馈", start, "launch");
  const topbar = toolbar.closest(".bzt-topbar");
  topbar.classList.add("wb-feedback-enabled");
  const frame = make("div", "frame");
  const guide = make("div", "guide");
  const move = button("移到上方", () => {
    move.textContent = guide.classList.toggle("above")
      ? "移到下方"
      : "移到上方";
  });
  guide.append(
    make("strong", "tip", "点击要标注的元素"),
    button("整页反馈", () => compose()),
    move,
    button("取消 Esc", reset),
  );
  const panel = make("section", "panel");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "标注反馈");
  const heading = make("strong", "title");
  const message = make("textarea", "message");
  message.setAttribute("aria-label", "反馈意见");
  message.placeholder = "请描述遇到的问题或建议（最多 1000 字）";
  message.maxLength = 1000;
  message.autocomplete = "off";
  message.spellcheck = false;
  const status = make("div", "status");
  status.setAttribute("role", "status");
  const reselect = button("重选", pick);
  const cancel = button("取消", reset);
  const send = button("提交反馈", save, "send");
  send.title = "提交反馈（Ctrl + Enter）";
  message.addEventListener("keydown", (event) => {
    if (!feedbackSubmitKey(event)) return;
    event.preventDefault();
    void save();
  });
  const actions = make("div", "actions");
  let receipt;
  const copy = button("复制反馈编号", async () => {
    const ref = receipt;
    if (!ref) return;
    try {
      await navigator.clipboard.writeText(ref);
      if (receipt === ref) copy.textContent = "已复制编号";
    } catch {
      if (receipt === ref)
        status.textContent = "无法自动复制，请选中编号手动复制 " + ref;
    }
  });
  copy.hidden = true;
  actions.append(reselect, copy, cancel, send);
  const note = make(
    "p",
    "note",
    "反馈记在本人账号下，仅用于改进工作台。发送页面名、标注位置和意见，不传截图。请勿填写敏感信息。",
  );
  const selected = make("p", "note");
  panel.append(heading, selected, note, message, status, actions);
  layer.append(frame, guide, panel);
  let draft, target, page, pending;
  let active = false;

  function reset() {
    const restoreFocus = active;
    active = false;
    draft = target = page = receipt = undefined;
    selected.textContent = "";
    copy.hidden = true;
    copy.textContent = "复制反馈编号";
    pending?.abort();
    pending = undefined;
    layer.classList.remove("active");
    frame.hidden = guide.hidden = panel.hidden = true;
    launcher.style.visibility = "";
    message.value = status.textContent = "";
    if (restoreFocus) launcher.focus({ preventScroll: true });
  }

  // 原生模态框外的元素不可交互，手动 popover 在当前弹窗内进入顶层，避免受滚动、裁切影响。
  function place() {
    const dialogs = document.querySelectorAll("dialog:modal");
    const host =
      document.activeElement?.closest("dialog:modal") ??
      dialogs[dialogs.length - 1] ??
      document.body;
    if (host === layer.parentElement && layer.isConnected) return;
    reset();
    host.append(layer);
    if (host === document.body) toolbar.before(launcher);
    else layer.append(launcher);
    layer.showPopover?.();
  }
  const observer = new window.MutationObserver((changes) => {
    if (
      !layer.isConnected ||
      changes.some(
        (change) =>
          change.target.localName === "dialog" && change.type === "attributes",
      )
    )
      place();
  });
  observer.observe(document.body, {
    childList: true,
    attributes: true,
    attributeFilter: ["open"],
    subtree: true,
  });
  document.addEventListener("close", place, {
    capture: true,
    signal: events.signal,
  });
  place();

  function start() {
    page = getPage();
    draft = createFeedbackDraft();
    message.hidden = note.hidden = reselect.hidden = send.hidden = false;
    cancel.textContent = "取消";
    active = true;
    pick();
  }
  function pick() {
    layer.classList.add("active");
    // 保留工具栏占位，避免选取时页面重排。
    launcher.style.visibility = "hidden";
    panel.hidden = frame.hidden = true;
    guide.hidden = false;
    guide.querySelector("button").focus();
  }
  function mark(selection) {
    frame.hidden = !selection;
    if (!selection) return;
    const [x, y, w, h] = selection.rect;
    Object.assign(frame.style, {
      left: x + "px",
      top: y + "px",
      width: w + "px",
      height: h + "px",
    });
  }
  function compose(selection, localLabel) {
    selected.hidden = !localLabel;
    selected.textContent = localLabel
      ? "已选中「" + localLabel + "」 · 仅本人可见"
      : "";
    target = selection;
    mark(target);
    panel.classList.toggle(
      "left",
      Boolean(
        target && target.rect[0] + target.rect[2] / 2 > window.innerWidth / 2,
      ),
    );
    heading.textContent = (target ? "标注反馈" : "整页反馈") + " · " + page;
    status.textContent = "";
    guide.hidden = true;
    panel.hidden = false;
    busy(false);
    message.focus();
  }
  function busy(value) {
    message.disabled =
      send.disabled =
      cancel.disabled =
      reselect.disabled =
        value;
    send.textContent = value ? "提交中…" : "提交反馈";
  }
  async function save() {
    if (pending || send.hidden) return;
    const body = draft(page, message.value, target);
    if (!body) {
      status.textContent = "请填写 1 至 1000 字的反馈意见。";
      message.focus();
      return;
    }
    busy(true);
    status.textContent = "";
    const request = new AbortController();
    pending = request;
    const { signal } = request;
    const timeout = setTimeout(() => request.abort(), 20000);
    const current = () => pending?.signal === signal;
    try {
      const result = await submit(body, signal);
      if (!current()) return;
      if (result?.ok !== true || !/^[A-F0-9]{10}$/.test(result.ref))
        throw new Error();
      heading.textContent = "反馈已提交";
      selected.textContent = "";
      selected.hidden = true;
      receipt = result.ref;
      copy.hidden = false;
      status.textContent = "反馈编号 " + result.ref + "。关闭前可复制留存。";
      message.value = "";
      draft = undefined;
      message.hidden = note.hidden = reselect.hidden = send.hidden = true;
      cancel.textContent = "完成";
    } catch (error) {
      if (!current()) return;
      if ([401, 403].includes(error.status) || error.code === "AUTH_FAILED") {
        expired();
        return;
      }
      status.textContent =
        error.code === "RULE_VIOLATION"
          ? "提交较频繁，请保留原意见，稍后再试。"
          : "未确认提交结果。保留原意见重试会使用同一编号。";
    } finally {
      clearTimeout(timeout);
      if (current()) {
        pending = undefined;
        busy(false);
        (send.hidden ? cancel : message).focus();
      }
    }
  }

  function hit(event, select = false) {
    // 透明层截获真实点击（包括禁用按钮），仅在命中测试时让鼠标穿透。
    layer.classList.add("testing");
    const node = document.elementFromPoint(event.clientX, event.clientY);
    layer.classList.remove("testing");
    const selection = feedbackTarget(
      node,
      window.innerWidth,
      window.innerHeight,
    );
    if (select && selection) compose(selection, feedbackSelectionLabel(node));
    return selection;
  }
  layer.addEventListener("pointermove", (event) => {
    if (!guide.hidden) mark(event.target === layer ? hit(event) : undefined);
  });
  layer.addEventListener("click", (event) => {
    event.stopPropagation();
    if (guide.hidden || event.target !== layer) return;
    hit(event, true);
  });
  for (const type of [
    "pointerdown",
    "mousedown",
    "pointerup",
    "mouseup",
    "input",
    "change",
    "dblclick",
    "keyup",
  ]) {
    layer.addEventListener(type, (event) => event.stopPropagation());
  }
  window.addEventListener(
    "keydown",
    (event) => {
      if (!active) return;
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!pending) reset();
      } else if (event.key === "Tab" || !layer.contains(event.target)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        const items = [...layer.querySelectorAll("button, textarea")].filter(
          (item) => !item.disabled && item.getClientRects().length,
        );
        const index = items.indexOf(document.activeElement);
        items[
          (index + (event.shiftKey ? -1 : 1) + items.length) % items.length
        ]?.focus();
      }
    },
    { capture: true, signal: events.signal },
  );
  layer.addEventListener("keydown", (event) => event.stopPropagation());
  return () => {
    observer.disconnect();
    events.abort();
    reset();
    launcher.remove();
    layer.remove();
    topbar.classList.remove("wb-feedback-enabled");
  };
}
