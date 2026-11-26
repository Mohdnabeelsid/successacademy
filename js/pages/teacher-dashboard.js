/**
 * SUCCESS ACADEMY — Teacher Portal Dashboard Controller
 */

import { requireAuth } from "../services/auth-service.js";
import { renderSidebar } from "../components/sidebar.js";
import { toast } from "../components/toast.js";
import { getTeacherDashboardMetrics, formatDurationDisplay } from "../services/teacher-service.js";
import { formatLogDate, getISTTodayIso } from "../utils/date-time.js";

let currentTeacher = null;

// DOM Elements
const heroTeacherName = document.getElementById("hero-teacher-name");
const heroTeacherBadges = document.getElementById("hero-teacher-badges");
const heroTeacherBranch = document.getElementById("hero-teacher-branch");
const heroTodayDate = document.getElementById("hero-today-date");

const statTodayClasses = document.getElementById("stat-today-classes");
const statMonthClasses = document.getElementById("stat-month-classes");
const statMonthHours = document.getElementById("stat-month-hours");
const statTotalLogs = document.getElementById("stat-total-logs");

const todayScheduleList = document.getElementById("today-schedule-list");
const recentLogsList = document.getElementById("recent-logs-list");

function escapeHtml(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

(async function init() {
  setTimeout(() => {
    const loader = document.getElementById("page-loader");
    if (loader && !loader.classList.contains("done")) loader.classList.add("done");
  }, 2000);

  try {
    const teacher = await requireAuth("teacher", "teacher-login.html");
    currentTeacher = teacher;

    renderSidebar("teacher", "dashboard", {
      name: teacher.name || "Faculty",
      sub: `Faculty • ${teacher.branch || "ALL"}`
    });

    renderHeroProfile(teacher);
    await loadDashboardData(teacher);
  } catch (err) {
    console.error("Teacher Dashboard Init Error:", err);
    toast.error("Failed to load teacher dashboard.");
  } finally {
    const loader = document.getElementById("page-loader");
    if (loader) loader.classList.add("done");
  }
})();

function renderHeroProfile(teacher) {
  if (heroTeacherName) heroTeacherName.textContent = teacher.name || "Faculty Member";
  if (heroTeacherBranch) heroTeacherBranch.textContent = `Branch: ${teacher.branch || "ALL"}`;

  if (heroTodayDate) {
    const today = new Date();
    heroTodayDate.textContent = today.toLocaleDateString("en-IN", {
      timeZone: "Asia/Kolkata",
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric"
    });
  }

  if (heroTeacherBadges) {
    const badges = [`<span class="tag-pill">Branch: ${escapeHtml(teacher.branch || "ALL")}</span>`];

    const subjects = Array.isArray(teacher.subjects) ? teacher.subjects : [];
    subjects.forEach((sub) => {
      badges.push(`<span class="tag-pill" style="background:rgba(15,161,93,0.25); border-color:rgba(15,161,93,0.5);">${escapeHtml(sub)}</span>`);
    });

    const classes = Array.isArray(teacher.classes) ? teacher.classes : [];
    classes.forEach((cls) => {
      badges.push(`<span class="tag-pill" style="background:rgba(46,76,140,0.25); border-color:rgba(46,76,140,0.5);">Class ${escapeHtml(cls)}</span>`);
    });

    heroTeacherBadges.innerHTML = badges.join("");
  }
}

async function loadDashboardData(teacher) {
  try {
    const metrics = await getTeacherDashboardMetrics(teacher.id, teacher.name, teacher.branch);

    if (statTodayClasses) statTodayClasses.textContent = metrics.todayClassesCount;
    if (statMonthClasses) statMonthClasses.textContent = metrics.monthClassesCount;
    if (statMonthHours) statMonthHours.textContent = metrics.monthHoursTaught;
    if (statTotalLogs) statTotalLogs.textContent = metrics.totalLogsCount;

    renderTodaySchedule(metrics.todaySchedule || []);
    renderRecentLogs(metrics.recentLogs || []);
  } catch (err) {
    console.error("Load Dashboard Data Error:", err);
    toast.error("Could not fetch metrics.");
  }
}

function renderTodaySchedule(schedule) {
  if (!todayScheduleList) return;

  if (schedule.length === 0) {
    todayScheduleList.innerHTML = `
      <div style="text-align:center; padding:32px 16px; color:var(--c-text-muted);">
        <div style="margin-bottom:8px; color:var(--c-primary);"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg></div>
        <div style="font-weight:700; font-size:13px; color:var(--c-text);">No classes scheduled for today!</div>
        <div style="font-size:11px; margin-top:4px;">Check your weekly schedule in <a href="teacher-timetable.html" style="color:var(--c-primary); font-weight:700;">My Timetable</a>.</div>
      </div>
    `;
    return;
  }

  todayScheduleList.innerHTML = schedule.map((item) => {
    const timeDisplay = item.endTime ? `${item.startTime} – ${item.endTime}` : item.startTime;
    return `
      <div style="display:flex; justify-content:space-between; align-items:center; padding:10px 12px; border-bottom:1px solid var(--c-border); flex-wrap:wrap; gap:8px;">
        <div>
          <div style="display:flex; align-items:center; gap:6px;">
            <span style="font-weight:700; font-size:13px; color:var(--c-text);">${escapeHtml(item.subject || "Session")}</span>
            <span class="badge" style="background:var(--surface-2); font-size:11px;">Class ${escapeHtml(item.class)}</span>
            <span class="badge" style="background:#EEF2FA; color:#2E4C8C; font-size:10px;">${escapeHtml(item.branch || "MAN")}</span>
          </div>
          <div style="font-size:11px; color:var(--c-text-muted); margin-top:2px; display:flex; align-items:center; gap:4px;">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
            ${escapeHtml(timeDisplay)} ${item.location ? `• ${escapeHtml(item.location)}` : ""}
          </div>
        </div>
        <div style="display:flex; gap:6px;">
          <a href="teacher-diary.html?class=${encodeURIComponent(item.class)}&subject=${encodeURIComponent(item.subject || "")}&startTime=${encodeURIComponent(item.startTime || "")}&endTime=${encodeURIComponent(item.endTime || "")}" class="btn btn-ghost btn-xs" title="Record Class Diary">
            + Record Diary
          </a>
          <a href="teacher-attendance.html?class=${encodeURIComponent(item.class)}&subject=${encodeURIComponent(item.subject || "")}" class="btn btn-primary btn-xs" style="background:#0FA15D; border-color:#0FA15D;" title="Take Attendance">
            Attendance
          </a>
        </div>
      </div>
    `;
  }).join("");
}

function renderRecentLogs(logs) {
  if (!recentLogsList) return;

  if (logs.length === 0) {
    recentLogsList.innerHTML = `
      <div style="text-align:center; padding:32px 16px; color:var(--c-text-muted);">
        <div style="margin-bottom:8px; color:var(--c-primary);"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg></div>
        <div style="font-weight:700; font-size:13px; color:var(--c-text);">No teaching diary logs recorded yet.</div>
        <div style="font-size:11px; margin-top:4px;">Log chapters and topics covered in <a href="teacher-diary.html" style="color:var(--c-primary); font-weight:700;">Class Diary</a>.</div>
      </div>
    `;
    return;
  }

  recentLogsList.innerHTML = logs.map((log) => {
    const duration = formatDurationDisplay(log.durationMinutes);
    return `
      <div style="display:flex; justify-content:space-between; align-items:flex-start; padding:10px 12px; border-bottom:1px solid var(--c-border); gap:8px;">
        <div style="flex:1;">
          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
            <span style="font-weight:700; font-size:13px; color:var(--c-text);">${escapeHtml(log.subject)}</span>
            <span class="badge" style="background:var(--surface-2); font-size:11px;">Class ${escapeHtml(log.class)}</span>
            <span class="duration-pill">${duration}</span>
          </div>
          <div style="font-size:12px; color:var(--c-text); margin-top:3px; font-weight:500;">
            ${escapeHtml(log.topic || "Regular curriculum session")}
          </div>
          <div style="font-size:11px; color:var(--c-text-muted); margin-top:2px;">
            ${formatLogDate(log.date)} • ${escapeHtml(log.startTime || "")} ${log.endTime ? `– ${escapeHtml(log.endTime)}` : ""}
          </div>
        </div>
      </div>
    `;
  }).join("");
}

