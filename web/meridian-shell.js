import { icon } from "./meridian-icons.js";
import { intakeReference } from "./meridian-home-controls.js";
import { roleGuide } from "./review-content.js";
import { beginSkeleton } from "./skeleton.js";
import { commandSkeleton } from "./portal-skeleton.js";

const groups = [
  ["biz", "业务", "业务侧", ["FB"]],
  ["design", "设计", "设计侧", ["DM", "DS"]],
  ["rd", "产研测", "产研测", ["RM", "RD", "QA"]],
  ["mgmt", "管理", "管理侧", ["PM", "PJ"]],
];
const navIcons = {
  home: "LayoutDashboard",
  agenda: "CalendarClock",
  "notifications-preview": "Bell",
  workbench: "LayoutDashboard",
  intake: "CirclePlus",
  stories: "GitPullRequestDraft",
  schedule: "CalendarClock",
  "release-risks": "ShieldAlert",
  "review-board": "SquareCheckBig",
};

export const notificationAdminSections = Object.freeze(
  [
    ["notify-overview", "运行概览", "LayoutDashboard"],
    ["notify-people", "人员与授权", "Users"],
    ["notify-scopes", "管理范围", "GitBranch"],
    ["notify-policy", "通知策略", "Clock"],
    ["notify-bugs", "BUG 反馈", "ShieldAlert"],
    ["notify-records", "通知记录", "SquareCheckBig"],
  ].map(([id, label, icon]) => Object.freeze({ id, label, icon })),
);

export function managementSectionsFor(identity) {
  if (identity?.notificationAdmin === true) return notificationAdminSections;
  return identity?.peopleAdmin === true
    ? notificationAdminSections.filter(({ id }) => id === "notify-people")
    : [];
}

// 路由保留原职责与产品边界。这里只合并可见菜单，具体操作继续使用完整授权。
export function workGroup(route) {
  const view = route.view ?? route.id;
  if (view === "schedule" || view === "agenda") return "schedule";
  if (view === "workbench" || view === "release-risks")
    return route.roleId === "FB" ? "feedback" : "team";
  return view;
}

export function dailyNavigation(routes) {
  const labels = {
    home: "今日工作",
    stories: "需求协作",
    schedule: "日程排期",
    team: "团队进展",
    feedback: "我的反馈",
  };
  return Object.entries(labels).flatMap(([group, label]) => {
    const entries = routes.filter(
      (route) => route.enabled && workGroup(route) === group,
    );
    // 与“团队进展”的首个页签一致，兼任产品管理时先打开设计交接。
    const match =
      (group === "team"
        ? entries.find(
            ({ roleId, view, id }) =>
              (view ?? id) === "workbench" && ["DS", "DM"].includes(roleId),
          )
        : undefined) ?? entries[0];
    return match ? [{ ...match, group, label }] : [];
  });
}

export function notificationNavigation(identity) {
  const entries = [];
  if (identity?.notificationPreview === true)
    entries.push({
      id: "notifications-preview",
      label: "我的企微提醒",
      icon: "Bell",
    });
  if (identity?.notificationAdmin === true)
    entries.push({ id: "notify-policy", label: "通知管理", icon: "Settings" });
  else if (identity?.peopleAdmin === true)
    entries.push({ id: "notify-people", label: "人员与授权", icon: "Users" });
  return entries;
}

function el(tag, cls, text) {
  const element = document.createElement(tag);
  if (cls) element.className = cls;
  if (text != null) element.textContent = text;
  return element;
}
function btn(cls, label, click) {
  const b = el("button", cls, label);
  b.type = "button";
  b.addEventListener("click", click);
  return b;
}
function getPreference(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function setPreference(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* Storage may be disabled in private browsing. */
  }
}

export function createMeridianShell({
  byId,
  session,
  sectionsFor,
  openSection,
  openStory,
  openTool,
  getCurrent,
  showAccount,
  toolsFor,
  allToolsFor,
  openRoleTool,
  contextFor,
}) {
  const sidebar = byId("sidebar"),
    nav = byId("role-nav");
  let homeMenu;
  const notifySection = byId("notify-nav-section"),
    notifyNav = byId("notify-nav");
  const isNotificationAdmin = () =>
    session.identity?.notificationAdmin === true;
  let notifyBadges = {};
  let notifyAccount;
  let activePopup,
    collapsed = false;
  let toastTimer, toastStack;
  function clearToast() {
    clearTimeout(toastTimer);
    toastStack?.replaceChildren();
  }
  function toast(message, tone = "info") {
    const host = byId("portal-shell");
    if (!host || !message || !session.identity) return;
    if (!toastStack) {
      toastStack = el("div", "toast-stack");
      toastStack.setAttribute("role", "status");
      toastStack.setAttribute("aria-live", "polite");
      host.append(toastStack);
    }
    clearToast();
    const item = el(
      "div",
      "toast-item" + (tone !== "info" ? " tone-" + tone : ""),
    );
    const sym = el("span", "toast-icon");
    sym.append(
      icon(
        tone === "success"
          ? "CircleCheck"
          : tone === "warning"
            ? "TriangleAlert"
            : "Info",
        15,
      ),
    );
    const dismiss = btn("toast-close-btn", "×", clearToast);
    dismiss.setAttribute("aria-label", "关闭提示");
    item.append(sym, el("span", "toast-message", message), dismiss);
    toastStack.append(item);
    toastTimer = setTimeout(clearToast, message.length > 24 ? 8000 : 3200);
  }
  let baseBrandSub = "禅道协作工作台";
  function drawAccount(identity, role) {
    const name = identity?.displayName || identity?.account || "";
    const avatar = byId("account-avatar");
    if (avatar)
      avatar.textContent = name ? name.trim().slice(0, 1).toUpperCase() : "?";
    const label = byId("account-label");
    if (label) label.textContent = name;
    const roleTag = byId("account-role-tag");
    if (roleTag) {
      roleTag.hidden = true;
      roleTag.textContent = "";
      roleTag.className = "role-chip";
    }
    const match = role ? groups.find((g) => g[3].includes(role.id)) : undefined;
    const chip = byId("role-group");
    const multiRole = (identity?.roles?.length ?? 0) > 1;
    if (chip) {
      chip.hidden = !role || multiRole;
      chip.className = match ? "role-chip grp-" + match[0] : "role-chip";
      chip.textContent = role?.label ?? "";
    }
    const focusEl = byId("role-focus");
    const focusText = role && !multiRole ? roleGuide[role.id]?.focus || "" : "";
    if (focusEl) {
      focusEl.textContent = focusText;
      focusEl.hidden = !focusText;
    }
    const popHead = byId("account-popover")?.querySelector(".account-pop-head");
    if (popHead) {
      let summary = popHead.querySelector(".account-pop-roles");
      const rolesList = identity?.roles ?? [];
      if (rolesList.length > 1) {
        if (!summary) {
          summary = el("p", "account-pop-roles");
          popHead.append(summary);
        }
        summary.textContent =
          "已授权 " +
          rolesList.length +
          " 项职责：" +
          rolesList.map(({ label: rLabel }) => rLabel).join("、");
      } else {
        summary?.remove();
      }
    }
    baseBrandSub = identity?.readOnly
      ? "禅道协作工作台 · 只读视图"
      : "禅道协作工作台";
    const brandSub = byId("brand-sub");
    if (brandSub) brandSub.textContent = baseBrandSub;
  }
  function navigateSection(id) {
    if (
      notificationAdminSections.some((section) => section.id === id) &&
      !managementSectionsFor(session.identity).some(
        (section) => section.id === id,
      )
    )
      return;
    openSection(id);
    setActiveSection(getCurrent());
  }
  function roleSections(role) {
    return sectionsFor(role).filter(
      (section) =>
        !notificationAdminSections.some((admin) => admin.id === section.id),
    );
  }
  function bindHomeSections(entries, signal) {
    if (!homeMenu || !entries.length) return;
    const menu = homeMenu;
    const area = byId("work-area");
    const controls = new Map();
    let selected;
    function select(id) {
      if (selected === id) return;
      selected = id;
      for (const [key, control] of controls) {
        control.classList.toggle("is-active", key === id);
        if (key === id) control.setAttribute("aria-current", "location");
        else control.removeAttribute("aria-current");
      }
    }
    function follow() {
      if (signal.aborted || !area.isConnected) return;
      const bounds = area.getBoundingClientRect();
      const top = Math.max(0, bounds.top);
      const bottom = Math.min(window.innerHeight, bounds.bottom);
      const last = entries[entries.length - 1];
      const current = entries.find((entry) => entry.id === selected);
      // 最后一块可能不够高，滚到底也无法与内容区上沿对齐。
      if (
        last.target.getBoundingClientRect().bottom <= bottom + 1 &&
        area.scrollTop > 0
      ) {
        if (!current || current.target.getBoundingClientRect().top < top - 2)
          select(last.id);
        return;
      }
      const line = top + Math.min(110, (bottom - top) / 4);
      // 双栏中提醒与待办可处于同一高度，按实际纵向位置跟随，保留用户点选的并排区块。
      let match = entries[0],
        nearest = -Infinity;
      for (const entry of entries) {
        const y = entry.target.getBoundingClientRect().top;
        if (
          y <= line &&
          (y > nearest + 1 ||
            (Math.abs(nearest - y) <= 1 && entry.id === selected))
        ) {
          match = entry;
          nearest = y;
        }
      }
      select(match.id);
    }
    function jump(entry) {
      if (entry.target.tagName === "DETAILS") entry.target.open = true;
      entry.target.focus({ preventScroll: true });
      entry.target.scrollIntoView({ block: "start", behavior: "instant" });
      select(entry.id);
    }
    menu.replaceChildren();
    for (const entry of entries) {
      const control = btn("home-nav-link", entry.label, () => jump(entry));
      control.setAttribute("aria-controls", entry.id);
      menu.append(control);
      controls.set(entry.id, control);
    }
    menu.hidden = false;
    select(entries[0].id);
    area.addEventListener("scroll", follow, { passive: true, signal });
    window.addEventListener("resize", follow, { passive: true, signal });
    signal.addEventListener(
      "abort",
      () => {
        menu.hidden = true;
        menu.replaceChildren();
      },
      { once: true },
    );
    return jump;
  }
  function setActiveSection(id) {
    if (homeMenu) homeMenu.hidden = id !== "home";
    const routes = session.role ? roleSections(session.role) : [];
    const activeRoute = routes.find((item) => item.id === id);
    const group = activeRoute ? workGroup(activeRoute) : undefined;
    for (const item of nav.querySelectorAll("[data-view]")) {
      const active = Boolean(group && item.dataset.group === group);
      item.classList.toggle("is-active", active);
      if (active) item.setAttribute("aria-current", "page");
      else item.removeAttribute("aria-current");
    }
    for (const item of notifyNav?.querySelectorAll("[data-view]") ?? []) {
      const active =
        item.dataset.view === id ||
        (item.dataset.view === "notify-policy" &&
          isNotificationAdmin() &&
          notificationAdminSections.some((route) => route.id === id));
      item.classList.toggle("is-active", active);
      if (active) item.setAttribute("aria-current", "page");
      else item.removeAttribute("aria-current");
    }
  }
  function updateNotifyBadges(badges = {}) {
    if (!isNotificationAdmin()) {
      notifyBadges = {};
      return;
    }
    notifyBadges = { ...badges };
    const counts = {
      "notify-people": badges.missingPeople,
      "notify-policy": badges.conflicts,
      "notify-records":
        badges["notify-records"] ??
        (badges.pendingRemediation ?? 0) + (badges.unknown ?? 0),
    };
    for (const item of notifyNav?.querySelectorAll("[data-view]") ?? []) {
      if (item.dataset.view !== "notify-policy") continue;
      const tag = item.querySelector(".nav-badge");
      const count = Object.values(counts).reduce(
        (sum, n) => sum + (Number.isSafeInteger(n) && n > 0 ? n : 0),
        0,
      );
      const visible = Number.isSafeInteger(count) && count > 0;
      tag.hidden = !visible;
      tag.textContent = visible ? (count > 99 ? "99+" : String(count)) : "";
      item.setAttribute(
        "aria-label",
        visible ? item.title + " · 待处理 " + count : item.title,
      );
    }
  }
  function drawNotifySidebar(identity = session.identity) {
    if (!notifySection || !notifyNav) return;
    const sections = notificationNavigation(identity);
    notifySection.hidden = sections.length === 0;
    notifyNav.replaceChildren();
    if (notifySection.hidden) {
      notifyBadges = {};
      return;
    }
    const account = JSON.stringify([identity.instanceId, identity.account]);
    if (account !== notifyAccount) {
      notifyAccount = account;
      notifyBadges = {};
    }
    for (const section of sections) {
      const control = btn("bzt-nav-item", null, () =>
        navigateSection(section.id),
      );
      control.dataset.view = section.id;
      control.title = section.label;
      const ico = el("span", "nav-item-icon");
      ico.append(icon(section.icon, 18));
      control.append(
        ico,
        el("span", "nav-item-label truncate", section.label),
        el("span", "nav-badge tone-danger"),
      );
      control.setAttribute("aria-label", section.label);
      control.querySelector(".nav-badge").hidden = true;
      notifyNav.append(control);
    }
    updateNotifyBadges(notifyBadges);
    setActiveSection(getCurrent());
  }
  function drawSidebar(identity, role) {
    drawNotifySidebar(identity);
    nav.replaceChildren();
    drawAccount(identity, role);
    byId("nav-heading").hidden = !role;
    const intake = byId("quick-intake");
    if (intake) {
      const route =
        role && roleSections(role).find((s) => s.id === "intake" && s.enabled);
      intake.hidden = !route || (!identity.readOnly && route.readOnly);
      if (!intake.hidden) {
        const label = identity.readOnly
          ? "起草需求"
          : (route.roleId ?? role.id) === "FB"
            ? "提诉求"
            : "提需求";
        intake.title = label;
        intake.setAttribute("aria-label", label);
        intake.replaceChildren(icon("Plus", 17), el("span", "", label));
      }
      intake.onclick = intake.hidden ? null : () => navigateSection("intake");
    }
    byId("command-button").hidden = !role;
    if (!role) return;
    homeMenu = undefined;
    byId("nav-heading").textContent = "日常工作";
    byId("fb-perm-note").hidden = role.id !== "FB" || identity.roles.length > 1;
    const asOf = byId("as-of");
    if (asOf) asOf.textContent = "未读取";
    const sections = dailyNavigation(roleSections(role));
    for (const [i, section] of sections.entries()) {
      const control = btn("bzt-nav-item", null, () =>
        navigateSection(section.id),
      );
      control.dataset.view = section.id;
      control.dataset.group = section.group;
      control.title =
        section.label +
        " · 快捷键 " +
        (i + 1) +
        (section.readOnly ? " · 只读查看" : "");
      control.setAttribute("aria-label", section.label);
      const ico = el("span", "nav-item-icon");
      ico.append(
        icon(
          section.group === "team"
            ? "Users"
            : navIcons[section.view ?? section.id],
          18,
        ),
      );
      control.append(ico, el("span", "nav-item-label truncate", section.label));
      nav.append(control);
      if (section.id === "home") {
        homeMenu = el("div", "home-nav-links");
        homeMenu.setAttribute("role", "group");
        homeMenu.setAttribute("aria-label", "首页分区");
        homeMenu.hidden = true;
        nav.append(homeMenu);
      }
    }
  }
  function date(asOf) {
    if (/^\d{4}-\d\d-\d\d/.test(asOf ?? "")) {
      const asOfNode = byId("as-of");
      if (asOfNode) asOfNode.textContent = asOf.slice(0, 10);
      const brandSub = byId("brand-sub");
      if (brandSub)
        brandSub.textContent =
          baseBrandSub + " · " + asOf.slice(0, 7) + " 数据";
    }
  }
  function setTheme(theme) {
    document.documentElement.dataset.theme = theme;
    byId("theme-button").replaceChildren(
      icon(theme === "dark" ? "Sun" : "Moon", 15),
    );
  }
  function toggleTheme() {
    const t =
      document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    setTheme(t);
    setPreference("bzt.portal.theme", t);
    toast(t === "dark" ? "已切换为深色主题" : "已切换为浅色主题");
  }
  function collapse(value) {
    collapsed = value;
    sidebar.classList.toggle("is-collapsed", collapsed);
    const b = byId("collapse-button");
    b.replaceChildren(icon(collapsed ? "PanelLeftOpen" : "PanelLeftClose", 15));
    b.setAttribute("aria-label", collapsed ? "展开导航栏" : "收起导航栏");
    b.title = b.getAttribute("aria-label");
    b.setAttribute("aria-expanded", String(!collapsed));
  }
  function popup(cls, label) {
    activePopup?.close();
    const dialog = el("dialog", cls + " portal-popup");
    dialog.setAttribute("aria-label", label);
    byId("portal-shell").append(dialog);
    activePopup = dialog;
    dialog.addEventListener("close", () => {
      dialog.remove();
      if (activePopup === dialog) activePopup = undefined;
    });
    dialog.addEventListener("click", (e) => {
      if (e.target !== dialog) return;
      const r = dialog.getBoundingClientRect();
      if (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      )
        dialog.close();
    });
    return dialog;
  }
  function commands() {
    if (!session.role) return;
    const dialog = popup("cmd-palette", "快速检索 / 命令"),
      bar = el("div", "cmd-search-bar"),
      input = el("input", "cmd-input");
    input.placeholder = "搜索页面、操作或需求…";
    input.setAttribute("aria-label", "搜索命令或需求");
    bar.append(icon("Search", 18), input, el("kbd", null, "Esc"));
    const list = el("div", "cmd-list");
    dialog.append(bar, list);
    const controller = new AbortController(),
      ctx = contextFor(controller.signal);
    let timer,
      searchController,
      finishSearch,
      revision = 0,
      focus = 0;
    dialog.addEventListener(
      "close",
      () => {
        clearTimeout(timer);
        searchController?.abort();
        controller.abort();
      },
      { once: true },
    );
    const routes = roleSections(session.role);
    const menu = dailyNavigation(routes);
    const collected = [
      ...menu.map((s) => ({
        name: s.label,
        group: "页面",
        sym: navIcons[s.view ?? s.id],
        run: () => navigateSection(s.id),
      })),
      ...routes
        .filter(
          (s) =>
            s.enabled &&
            !menu.some((item) => item.id === s.id && item.label === s.label) &&
            !(s.id === "intake" && s.readOnly),
        )
        .map((s) => ({
          name: s.label,
          group: "页面",
          sym: navIcons[s.view ?? s.id],
          run: () => navigateSection(s.id),
        })),
      ...notificationNavigation(session.identity)
        .filter((s) => s.id !== "notify-people")
        .map((s) => ({
          name: s.label,
          group: "企微通知",
          sym: s.icon,
          run: () => navigateSection(s.id),
        })),
      ...managementSectionsFor(session.identity).map((section) => ({
        name: section.label,
        group: "管理配置",
        sym: section.icon,
        run: () => navigateSection(section.id),
      })),
      ...(typeof allToolsFor === "function" &&
      typeof openRoleTool === "function"
        ? allToolsFor(session.identity)
            .filter((t) => t.tool !== "create_story" || t.shared)
            .map((t) => ({
              name:
                t.tool === "create_story" && t.scopeLabel
                  ? t.scopeLabel
                  : t.label,
              roleLabel:
                t.shared && t.tool !== "create_story"
                  ? (t.scopeLabel ?? t.roleLabel)
                  : undefined,
              group: "操作",
              sym: "ArrowRight",
              run: () => openRoleTool(t.roleId, t.tool),
            }))
        : toolsFor(session.role, Boolean(session.identity?.readOnly))
            .filter((t) => t.tool !== "create_story")
            .map((t) => ({
              name: t.label,
              group: "操作",
              sym: "ArrowRight",
              run: () => openTool(t.tool),
            }))),
      {
        name: "切换深浅主题",
        group: "视角与偏好",
        sym: "Sun",
        run: toggleTheme,
      },
      { name: "账号与职责", group: "账号", sym: "Users", run: showAccount },
      { name: "关于工作台", group: "账号", sym: "Info", run: showAbout },
    ];
    function paint(target, rows, { showEmpty, notice, offset = 0 } = {}) {
      target.replaceChildren();
      let lastGroup;
      for (const [i, item] of rows.entries()) {
        if (lastGroup !== item.group) {
          target.append(el("div", "cmd-group-label", item.group));
          lastGroup = item.group;
        }
        const b = btn(
          "cmd-item" + (i + offset === focus ? " is-active" : ""),
          null,
          (e) => {
            e?.stopPropagation?.();
            dialog.close();
            item.run();
          },
        );
        const left = el("span", "cmd-item-left"),
          sym = el("span", "cmd-item-icon");
        sym.append(icon(item.sym, 15));
        left.append(sym, el("span", "cmd-item-label", item.name));
        b.append(left);
        if (item.roleLabel)
          b.append(el("span", "cmd-item-role", item.roleLabel));
        target.append(b);
      }
      if (notice || (!rows.length && showEmpty))
        target.append(el("div", "cmd-empty", notice || "没有匹配结果"));
    }
    function update() {
      clearTimeout(timer);
      finishSearch?.();
      searchController?.abort();
      const request = ++revision;
      focus = 0;
      const q = input.value.trim(),
        rows = collected.filter((i) => i.name.includes(q));
      const intakeId = intakeReference(q);
      if (intakeId && ctx?.role?.actions.includes("get_story_progress")) {
        rows.push({
          name: "查看受理进度",
          group: "我的反馈",
          sym: "Layers",
          run: () =>
            ctx.openTool("get_story_progress", { intakeId, format: "card" }),
        });
        paint(list, rows);
        return;
      }
      if (
        !q ||
        !ctx?.role?.actions.includes("query_stories") ||
        /^INT-[a-f0-9-]*$/iu.test(q)
      ) {
        paint(list, rows, { showEmpty: Boolean(q) });
        return;
      }
      const id = /^#?(\d+)$/.exec(q);
      if (id && Number.isSafeInteger(Number(id[1])) && Number(id[1]) > 0) {
        const number = Number(id[1]);
        // 受理单与研发需求的查询契约不同。先在反馈者自己的可见列表中定位。
        const feedback = menu.find((entry) => entry.group === "feedback");
        const findFeedback = {
          name: "在我的反馈中查找 #" + number,
          group: "我的反馈",
          sym: "Layers",
          run: () => openSection(feedback.id, { feedbackId: number }),
        };
        if (feedback && ctx.role.id === "FB") rows.push(findFeedback);
        if (ctx.role.actions.includes("get_story_progress"))
          rows.push({
            name: (feedback ? "打开设计或研发需求 #" : "按编号查找 #") + number,
            group: "需求",
            sym: "Layers",
            run: () => openStory(number, undefined, ctx.role),
          });
        if (feedback && ctx.role.id !== "FB") rows.push(findFeedback);
        paint(list, rows);
        return;
      }
      paint(list, rows);
      const remote = el("div");
      list.append(remote);
      const finish = beginSkeleton(remote, commandSkeleton, {
        signal: controller.signal,
      });
      finishSearch = finish;
      timer = setTimeout(async () => {
        try {
          searchController = new AbortController();
          const search = contextFor(searchController.signal);
          const report = await search.call("query_stories", {
            keyword: q,
            limit: 8,
          });
          if (request !== revision || controller.signal.aborted) return;
          const hits = (report.data?.items ?? []).map((story) => ({
            name: "#" + story.id + " " + story.title,
            group: "需求",
            sym: "Layers",
            run: () => openStory(story.id, undefined, ctx.role),
          }));
          paint(remote, hits, {
            offset: rows.length,
            showEmpty: rows.length === 0,
            notice:
              report.completeness === "partial"
                ? "部分需求未能读取"
                : report.truncated
                  ? "仅显示前 8 条匹配"
                  : "",
          });
        } catch (error) {
          if (request === revision && !controller.signal.aborted)
            paint(remote, [], {
              notice: ["NOT_FOUND", "PERMISSION_DENIED"].includes(error.code)
                ? "没有匹配结果"
                : "需求检索暂不可用",
            });
        } finally {
          finish();
        }
      }, 260);
    }
    input.addEventListener("input", update);
    input.addEventListener("keydown", (e) => {
      const buttons = [...list.querySelectorAll("button")];
      if (!buttons.length) return;
      if (e.key === "Enter") {
        e.preventDefault();
        buttons[focus]?.click();
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        focus =
          (focus + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) %
          buttons.length;
        buttons.forEach((b, i) => b.classList.toggle("is-active", i === focus));
        buttons[focus].scrollIntoView({ block: "nearest" });
      }
    });
    update();
    dialog.showModal();
    input.focus();
  }
  function keys() {
    const dialog = popup("shortcuts-modal", "键盘快捷键"),
      head = el("div", "modal-head"),
      close = btn("icon-btn-subtle", null, () => dialog.close());
    close.append(icon("X", 16));
    close.setAttribute("aria-label", "关闭");
    head.append(el("strong", null, "键盘快捷键"), close);
    const body = el("div", "shortcuts-body");
    for (const [key, title] of [
      ["⌘ / Ctrl + K", "快速检索 / 命令"],
      ["1 – 9", "进入侧栏对应页面"],
      ["T", "切换深浅主题"],
      ["?", "打开快捷键指南"],
      ["Esc", "关闭弹窗"],
    ]) {
      const row = el("div", "shortcut-row");
      row.append(el("span", null, title), el("kbd", null, key));
      body.append(row);
    }
    dialog.append(head, body);
    dialog.showModal();
  }
  for (const [id, symbol, size] of [
    ["command-button", "Search", 16],
    ["notification-preview-button", "Bell", 18],
    ["key-guide", "Keyboard", 15],
    ["about-close", "X", 16],
    ["role-settings-button", "Users", 14],
    ["about-button", "Info", 14],
    ["reset-view", "RotateCcw", 14],
  ])
    byId(id)?.prepend(icon(symbol, size));
  const accountBtn = byId("account-menu");
  const accountWrap = byId("account-menu-wrap");
  const accountPopover = byId("account-popover");
  const aboutDialog = byId("about-dialog");
  accountBtn?.append(icon("ChevronDown", 13));
  function setPopover(open) {
    if (!accountPopover || !accountBtn) return;
    accountPopover.hidden = !open;
    accountBtn.setAttribute("aria-expanded", String(open));
  }
  function showAbout() {
    setPopover(false);
    aboutDialog?.showModal();
  }
  if (accountBtn) {
    accountBtn.onclick = (e) => {
      e?.stopPropagation?.();
      setPopover(Boolean(accountPopover?.hidden));
    };
  }
  const aboutBtn = byId("about-button");
  if (aboutBtn) aboutBtn.onclick = showAbout;
  const aboutClose = byId("about-close");
  if (aboutClose) aboutClose.onclick = () => aboutDialog?.close();
  aboutDialog?.addEventListener("click", (e) => {
    if (e.target !== aboutDialog) return;
    const r = aboutDialog.getBoundingClientRect();
    if (
      e.clientX < r.left ||
      e.clientX > r.right ||
      e.clientY < r.top ||
      e.clientY > r.bottom
    )
      aboutDialog.close();
  });
  document.addEventListener("click", (e) => {
    if (
      accountPopover &&
      !accountPopover.hidden &&
      !accountWrap?.contains(e.target)
    )
      setPopover(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && accountPopover && !accountPopover.hidden) {
      setPopover(false);
      accountBtn?.focus();
    }
  });
  byId("key-guide").onclick = keys;
  byId("command-button").onclick = commands;
  byId("theme-button").onclick = toggleTheme;
  byId("collapse-button").onclick = () => {
    collapse(!collapsed);
    setPreference("bzt.portal.collapsed", collapsed ? "yes" : "no");
  };
  byId("reset-view").onclick = () => {
    setPopover(false);
    collapse(false);
    setPreference("bzt.portal.collapsed", "no");
    setTheme("light");
    setPreference("bzt.portal.theme", "light");
    if (session.role) {
      const first = roleSections(session.role)[0];
      if (first) navigateSection(first.id);
    }
    toast("已恢复默认界面偏好", "success");
  };
  collapse(getPreference("bzt.portal.collapsed") === "yes");
  setTheme(getPreference("bzt.portal.theme") === "dark" ? "dark" : "light");
  window.addEventListener("keydown", (e) => {
    if (
      !session.role ||
      sidebar.hidden ||
      document.querySelector("dialog[open]") ||
      e.isComposing
    )
      return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      commands();
      return;
    }
    if (
      e.target?.closest?.("input,textarea,select,[contenteditable=true]") ||
      e.ctrlKey ||
      e.metaKey
    )
      return;
    const digit = Number(e.key);
    if (!e.altKey && digit >= 1 && digit <= 9) {
      const target = nav.querySelectorAll("[data-view]")[digit - 1];
      if (target && !target.disabled) {
        e.preventDefault();
        target.click();
      }
    } else if (!e.altKey && e.key.toLowerCase() === "t") {
      e.preventDefault();
      toggleTheme();
    } else if (e.key === "?") {
      e.preventDefault();
      keys();
    }
  });
  return {
    bindHomeSections,
    drawAccount,
    drawSidebar,
    drawNotifySidebar,
    setActiveSection,
    updateNotifyBadges,
    date,
    toast,
    clear: () => {
      clearToast();
      if (!notificationNavigation(session.identity).length) {
        notifyAccount = undefined;
        notifyBadges = {};
        if (notifySection) notifySection.hidden = true;
        notifyNav?.replaceChildren();
      }
      setPopover(false);
      aboutDialog?.close();
      activePopup?.close();
    },
  };
}
