// ==========================================================================
// SIDEBAR — Role-aware institutional grouped navigation (Design System V3.0)
// SUCCESS ACADEMY — "From Classrooms to Careers."
// ==========================================================================

import { logout } from "../services/auth-service.js";
import { toast } from "./toast.js";
import { getTheme, toggleTheme } from "../utils/theme.js";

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

const ICONS = {
  grid: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>',
  clock: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',
  video: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg>',
  "book-open": '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>',
  "calendar-check": '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/><path d="m9 16 2 2 4-4"/></svg>',
  users: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
  "check-square": '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>',
  award: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="7"/><polyline points="8.21 13.89 7 23 12 20 17 23 15.79 13.88"/></svg>',
  "credit-card": '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></svg>',
  "bar-chart": '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="20" x2="12" y2="10"/><line x1="18" y1="20" x2="18" y2="4"/><line x1="6" y1="20" x2="6" y2="16"/></svg>',
  settings: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
  user: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>',
  "log-out": '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>',
  sun: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>',
  moon: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>'
};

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
          <a class="sidebar-link ${l.key === activeKey ? "active" : ""}" href="${l.href}">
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

  // Mobile menu toggle wiring with backdrop click-outside
  const sidebar = document.getElementById("sidebar");
  const backdrop = document.getElementById("sidebar-backdrop");
  const menuToggle = document.getElementById("menu-toggle");

  if (menuToggle) {
    if (!menuToggle.getAttribute("aria-label")) {
      menuToggle.setAttribute("aria-label", "Toggle navigation menu");
    }
    menuToggle.setAttribute("aria-expanded", "false");
  }

  const closeSidebar = () => {
    sidebar?.classList.remove("open");
    backdrop?.classList.remove("active");
    if (menuToggle) menuToggle.setAttribute("aria-expanded", "false");
  };

  const openSidebar = () => {
    sidebar?.classList.add("open");
    backdrop?.classList.add("active");
    if (menuToggle) menuToggle.setAttribute("aria-expanded", "true");
  };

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

  // ESC key to close mobile drawer
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && sidebar?.classList.contains("open")) {
      closeSidebar();
    }
  });
}
