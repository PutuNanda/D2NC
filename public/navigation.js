(() => {
  if (window.__d2ncNavigationInitialized) return;
  window.__d2ncNavigationInitialized = true;

  const SIDEBAR_ITEMS = [
    { href: "/", label: "Overview" },
    { href: "/file-manager", label: "File manager" },
    { href: "/chat", label: "Chat" },
    { href: "/global-users", label: "Global Users" },
    { href: "/feedback", label: "User feedback" },
    { href: "/settings", label: "Settings" },
    { href: "/users", label: "Users", id: "users-link", adminOnly: true },
    { href: "/system-monitor", label: "System monitoring", id: "monitor-link", adminOnly: true },
    { href: "/account", label: "Account" },
  ];

  function normalizePath(pathname) {
    if (!pathname || pathname === "/") return "/";
    return pathname.replace(/\/+$/, "");
  }

  function ensureConsistentSidebar(sidebar) {
    if (!sidebar) return;
    const currentPath = normalizePath(window.location.pathname);

    let brand = sidebar.querySelector(".brand");
    if (!brand) {
      brand = document.createElement("div");
      brand.className = "brand";
      const mark = document.createElement("span");
      mark.className = "brand-mark";
      mark.textContent = "D";
      const title = document.createElement("span");
      title.textContent = "D2NC Studios";
      brand.append(mark, title);
      sidebar.prepend(brand);
    }

    let nav = sidebar.querySelector("nav");
    if (!nav) {
      nav = document.createElement("nav");
      brand.after(nav);
    }

    const previousHidden = new Map();
    for (const item of SIDEBAR_ITEMS) {
      if (!item.id) continue;
      const existing = nav.querySelector(`#${item.id}`) || nav.querySelector(`a[href="${item.href}"]`);
      if (existing) {
        previousHidden.set(item.id, existing.classList.contains("hidden"));
      }
    }

    const links = SIDEBAR_ITEMS.map((item) => {
      const link = document.createElement("a");
      link.className = "nav-link";
      link.href = item.href;
      link.textContent = item.label;
      if (item.id) link.id = item.id;

      const isActive = currentPath === item.href || (item.href !== "/" && currentPath.startsWith(`${item.href}/`));
      if (isActive) {
        link.classList.add("active");
        link.setAttribute("aria-current", "page");
      }

      if (item.adminOnly && !isActive) {
        const shouldHide = previousHidden.has(item.id) ? previousHidden.get(item.id) : true;
        if (shouldHide) link.classList.add("hidden");
      }
      return link;
    });
    nav.replaceChildren(...links);

    let bottom = sidebar.querySelector(".sidebar-bottom");
    if (!bottom) {
      bottom = document.createElement("div");
      bottom.className = "sidebar-bottom";
      sidebar.append(bottom);
    }
    let logoutButton = bottom.querySelector("#logout");
    if (!logoutButton) {
      logoutButton = document.createElement("button");
      logoutButton.id = "logout";
      logoutButton.type = "button";
      logoutButton.className = "text-button";
      logoutButton.textContent = "Sign out";
      bottom.replaceChildren(logoutButton);
    } else if (!logoutButton.getAttribute("type")) {
      logoutButton.type = "button";
    }
  }

  const sidebar = document.querySelector("#sidebar");
  const menuButton = document.querySelector("#menu-toggle");
  ensureConsistentSidebar(sidebar);

  let backdrop = null;

  function closeNavigation() {
    sidebar?.classList.remove("open");
    if (sidebar) {
      sidebar.inert = true;
      sidebar.setAttribute("aria-hidden", "true");
    }
    menuButton?.setAttribute("aria-expanded", "false");
    backdrop?.remove();
    backdrop = null;
  }

  function openNavigation() {
    if (!sidebar || sidebar.classList.contains("open")) return;
    sidebar.classList.add("open");
    sidebar.inert = false;
    sidebar.setAttribute("aria-hidden", "false");
    menuButton?.setAttribute("aria-expanded", "true");
    backdrop = document.createElement("button");
    backdrop.type = "button";
    backdrop.className = "nav-backdrop";
    backdrop.setAttribute("aria-label", "Close navigation menu");
    backdrop.addEventListener("click", closeNavigation);
    document.body.append(backdrop);
  }

  if (menuButton) {
    if (!menuButton.getAttribute("type")) menuButton.type = "button";
    menuButton.setAttribute("aria-label", "Toggle navigation");
    menuButton.setAttribute("aria-controls", "sidebar");
    menuButton.setAttribute("aria-expanded", "false");
    menuButton.onclick = () => {
      if (sidebar?.classList.contains("open")) closeNavigation();
      else openNavigation();
      menuButton.setAttribute("aria-expanded", String(Boolean(sidebar?.classList.contains("open"))));
    };
  }

  closeNavigation();
  sidebar?.querySelectorAll(".nav-link").forEach((link) => link.addEventListener("click", closeNavigation));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeNavigation();
  });

  const logoutButton = document.querySelector("#logout");
  if (logoutButton) {
    logoutButton.addEventListener("click", async () => {
      try {
        await fetch("/api/logout", { method: "POST", credentials: "same-origin" });
      } catch { /* redirect to sign-in page regardless */ } finally {
        location.replace("/");
      }
    });
  }

  const accountButton = document.querySelector("#account-link");
  if (!accountButton) return;
  if (!accountButton.getAttribute("type")) accountButton.type = "button";
  accountButton.onclick = null;

  const profileMenu = document.createElement("div");
  profileMenu.className = "profile-menu";
  profileMenu.hidden = true;
  profileMenu.setAttribute("role", "menu");
  const settingsButton = document.createElement("button");
  settingsButton.type = "button";
  settingsButton.textContent = "Profile Settings";
  settingsButton.setAttribute("role", "menuitem");
  const viewButton = document.createElement("button");
  viewButton.type = "button";
  viewButton.textContent = "View Profile Photo";
  viewButton.setAttribute("role", "menuitem");
  profileMenu.append(settingsButton, viewButton);
  document.body.append(profileMenu);

  const preview = document.createElement("dialog");
  preview.className = "profile-preview";
  preview.setAttribute("aria-labelledby", "profile-preview-title");
  const header = document.createElement("div");
  header.className = "profile-preview-header";
  const title = document.createElement("h2");
  title.id = "profile-preview-title";
  title.textContent = "Profile Photo";
  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "button button-subtle";
  closeButton.textContent = "Close";
  const image = document.createElement("img");
  image.className = "profile-preview-image";
  image.alt = "Your profile photo";
  header.append(title, closeButton);
  preview.append(header, image);
  document.body.append(preview);

  accountButton.setAttribute("aria-haspopup", "menu");
  accountButton.setAttribute("aria-expanded", "false");
  accountButton.addEventListener("click", (event) => {
    event.stopPropagation();
    profileMenu.hidden = !profileMenu.hidden;
    accountButton.setAttribute("aria-expanded", String(!profileMenu.hidden));
  });
  settingsButton.addEventListener("click", () => { location.assign("/account"); });
  viewButton.addEventListener("click", () => {
    profileMenu.hidden = true;
    accountButton.setAttribute("aria-expanded", "false");
    image.src = `/api/account/profile?view=${Date.now()}`;
    preview.showModal();
  });
  closeButton.addEventListener("click", () => preview.close());
  preview.addEventListener("click", (event) => {
    if (event.target === preview) preview.close();
  });
  document.addEventListener("click", (event) => {
    if (!profileMenu.hidden && !profileMenu.contains(event.target)) {
      profileMenu.hidden = true;
      accountButton.setAttribute("aria-expanded", "false");
    }
  });
})();
