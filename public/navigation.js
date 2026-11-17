(() => {
  const sidebar = document.querySelector("#sidebar");
  const menuButton = document.querySelector("#menu-toggle");
  let backdrop;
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

  const accountButton = document.querySelector("#account-link");
  if (!accountButton) return;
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
