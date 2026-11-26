// ==========================================================================
// SIDEBAR — Role-aware institutional grouped navigation (Design System V3.0)
// SUCCESS ACADEMY — "From Classrooms to Careers."
// ==========================================================================

import { logout } from "../services/auth-service.js";
import { toast } from "./toast.js";
import { getTheme, toggleTheme } from "../utils/theme.js";
import { ICONS } from "./icons.js";

const ADMIN_GROUPS = [
  {
    heading: "OVERVIEW",
    links: [
      { href: "admin-dashboard.html", label: "Dashboard", icon: "grid", key: "dashboard" }
    ]
  },
  {
    heading: "ACADEMY MANAGEMENT",
    links: [
      { href: "student-management.html", label: "Students", icon: "users", key: "students" },
      { href: "teacher-management.html", label: "Teachers", icon: "book-open", key: "teachers" },
      { href: "attendance-management.html", label: "Attendance", icon: "calendar-check", key: "attendance" },
      { href: "timetable-management.html", label: "Timetable", icon: "clock", key: "timetable" }
    ]
  },
  {
    heading: "LEARNING & DEVELOPMENT",
    links: [
      { href: "admin-exams.html", label: "Exams & Marks", icon: "award", key: "exams" },
      { href: "study-log-management.html", label: "Study Logs", icon: "check-square", key: "logs" },
      { href: "nextgen-management.html", label: "NEXTGEN Sessions", icon: "video", key: "nextgen" }
    ]
  },
  {
    heading: "FINANCE & REPORTS",
    links: [
      { href: "fee-management.html", label: "Fees", icon: "credit-card", key: "fees" },
      { href: "reports.html", label: "Reports", icon: "bar-chart", key: "reports" }
    ]
  },
  {
    heading: "SYSTEM",
    links: [
      { href: "settings.html", label: "Settings", icon: "settings", key: "settings" }
    ]
  }
];

const STUDENT_GROUPS = [
  {
    heading: "OVERVIEW",
    links: [
      { href: "student-dashboard.html", label: "Dashboard", icon: "grid", key: "dashboard" }
    ]
  },
  {
    heading: "MY ACADEMICS",
    links: [
      { href: "student-attendance.html", label: "Attendance", icon: "calendar-check", key: "attendance" },
      { href: "student-timetable.html", label: "My Timetable", icon: "clock", key: "timetable" },
      { href: "student-exams.html", label: "My Exams", icon: "award", key: "exams" }
    ]
  },
  {
    heading: "LEARNING LOG",
    links: [
      { href: "student-study-logs.html", label: "Study Logs", icon: "check-square", key: "logs" }
    ]
  },
  {
    heading: "ACCOUNT & PROFILE",
    links: [
      { href: "student-fees.html", label: "My Fees", icon: "credit-card", key: "fees" },
      { href: "student-profile.html", label: "My Profile", icon: "user", key: "profile" },
      { href: "settings.html", label: "Settings", icon: "settings", key: "settings" }
    ]
  }
];

const TEACHER_GROUPS = [
  {
    heading: "OVERVIEW",
    links: [
      { href: "teacher-dashboard.html", label: "Dashboard", icon: "grid", key: "dashboard" }
    ]
  },
  {
    heading: "CLASSROOM & ACADEMICS",
    links: [
      { href: "teacher-diary.html", label: "Class Diary", icon: "book-open", key: "diary" },
      { href: "teacher-timetable.html", label: "My Timetable", icon: "clock", key: "timetable" },
      { href: "teacher-attendance.html", label: "Attendance", icon: "calendar-check", key: "attendance" },
      { href: "teacher-exams.html", label: "Exams & Marks", icon: "award", key: "exams" }
    ]
  },
  {
    heading: "ACCOUNT",
    links: [
      { href: "teacher-profile.html", label: "My Profile", icon: "user", key: "profile" },
      { href: "settings.html", label: "Settings", icon: "settings", key: "settings" }
    ]
  }
];

/**
 * Renders the sidebar into #sidebar-root.
 * @param {'admin'|'student'|'teacher'} role
 * @param {string} activeKey - matches a link's `key`
 * @param {{name:string, sub:string}} user
 */
export function renderSidebar(role, activeKey, user) {
  const root = document.getElementById("sidebar-root");
  if (!root) return;

  let groups = ADMIN_GROUPS;
  if (role === "student") groups = STUDENT_GROUPS;
  else if (role === "teacher") groups = TEACHER_GROUPS;

  const initials = (user?.name || "S A")
    .split(" ")
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();

  const subLabel = user?.sub || (role === "admin" ? "Branch Admin" : (role === "teacher" ? "Faculty" : "Student"));
  const isDark = getTheme() === "dark";

  const navHtml = groups
    .map(
      (g) => `
      <div class="nav-group">
        <div class="nav-group-label">${g.heading}</div>
        ${g.links
          .map(
            (l) => `
          <a class="sidebar-link ${l.key === activeKey ? "active" : ""}" href="${l.href}"${l.key === activeKey ? ' aria-current="page"' : ""}>
            ${ICONS[l.icon] || ""}<span>${l.label}</span>
          </a>`
          )
          .join("")}
      </div>`
    )
    .join("");

  root.innerHTML = `
    <aside class="sidebar" id="sidebar" aria-label="Main Navigation">
      <div class="sidebar-brand">
        <img src="../assets/logo.png" alt="SUCCESS ACADEMY Logo" class="sidebar-logo-img" />
        <div>
          <div class="name">SUCCESS ACADEMY</div>
          <div class="tag">From Classrooms to Careers.</div>
        </div>
      </div>
      <nav class="sidebar-nav" aria-label="Portal Navigation">
        ${navHtml}
      </nav>
      <div class="sidebar-footer">
        <div class="sidebar-user">
          <div class="avatar">${initials}</div>
          <div class="who">
            <div class="n">${user?.name || "—"}</div>
            <div class="r">${subLabel}</div>
          </div>
        </div>
        <div class="sidebar-actions" style="display:flex; gap:8px; margin-top:var(--sp-3);">
          <button class="theme-toggle-btn" id="sidebar-theme-toggle" type="button" aria-label="Toggle visual theme" title="Toggle theme" style="flex:1; display:flex; align-items:center; justify-content:center; gap:6px; padding:9px 10px; border-radius:var(--r-sm); background:rgba(255,255,255,0.08); border:1px solid rgba(255,255,255,0.12); color:rgba(255,255,255,0.85); cursor:pointer; font-size:var(--fs-xs); font-weight:600; transition:all var(--dur-fast) ease;">
            <span id="theme-toggle-icon">${isDark ? ICONS.sun : ICONS.moon}</span>
            <span id="theme-toggle-text">${isDark ? "Light" : "Dark"}</span>
          </button>
          <button class="logout-btn" id="logout-btn" type="button" aria-label="Sign out of portal" style="margin-top:0; flex:1; justify-content:center;">${ICONS["log-out"]}<span>Sign out</span></button>
        </div>
      </div>
    </aside>
    <div class="sidebar-backdrop" id="sidebar-backdrop"></div>
  `;

  const themeToggleBtn = document.getElementById("sidebar-theme-toggle");
  if (themeToggleBtn) {
    themeToggleBtn.addEventListener("click", () => {
      const newTheme = toggleTheme();
      const icon = document.getElementById("theme-toggle-icon");
      const text = document.getElementById("theme-toggle-text");
      if (icon) icon.innerHTML = newTheme === "dark" ? ICONS.sun : ICONS.moon;
      if (text) text.textContent = newTheme === "dark" ? "Light" : "Dark";
    });
  }

  document.getElementById("logout-btn")?.addEventListener("click", async () => {
    try {
      await logout();
      const loginPath = role === "admin" ? "admin-login.html" : (role === "teacher" ? "teacher-login.html" : "student-login.html");
      window.location.href = loginPath;
    } catch (e) {
      toast.error("Could not sign out. Try again.");
    }
  });

  // Mobile menu toggle wiring with backdrop click-outside and focus management
  const sidebar = document.getElementById("sidebar");
  const backdrop = document.getElementById("sidebar-backdrop");
  const menuToggle = document.getElementById("menu-toggle");

  if (menuToggle) {
    if (!menuToggle.getAttribute("aria-label")) {
      menuToggle.setAttribute("aria-label", "Toggle navigation menu");
    }
    menuToggle.setAttribute("aria-expanded", "false");
    menuToggle.setAttribute("aria-controls", "sidebar");
  }

  const closeSidebar = () => {
    sidebar?.classList.remove("open");
    sidebar?.setAttribute("aria-hidden", "true");
    backdrop?.classList.remove("active");
    if (menuToggle) {
      menuToggle.setAttribute("aria-expanded", "false");
      if (document.activeElement && sidebar?.contains(document.activeElement)) {
        menuToggle.focus();
      }
    }
  };

  const openSidebar = () => {
    sidebar?.classList.add("open");
    sidebar?.setAttribute("aria-hidden", "false");
    backdrop?.classList.add("active");
    if (menuToggle) menuToggle.setAttribute("aria-expanded", "true");
    // Move focus inside sidebar to first navigable link
    const firstLink = sidebar?.querySelector(".sidebar-link");
    if (firstLink) firstLink.focus();
  };

  // Set initial aria-hidden based on screen width
  if (window.innerWidth <= 860 && sidebar) {
    sidebar.setAttribute("aria-hidden", "true");
  }

  document.addEventListener("click", (e) => {
    if (e.target.closest("#menu-toggle")) {
      if (sidebar?.classList.contains("open")) {
        closeSidebar();
      } else {
        openSidebar();
      }
    } else if (e.target === backdrop || e.target.closest(".sidebar-link")) {
      closeSidebar();
    }
  });

  // Focus trap inside open mobile sidebar
  sidebar?.addEventListener("keydown", (e) => {
    if (e.key === "Tab" && sidebar.classList.contains("open")) {
      const focusables = Array.from(sidebar.querySelectorAll('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'));
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  });

  // ESC key to close mobile drawer and return focus
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && sidebar?.classList.contains("open")) {
      closeSidebar();
    }
  });
}
