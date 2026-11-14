/**
 * SUCCESS ACADEMY — Teacher Attendance Controller
 */

import { requireAuth } from "../services/auth-service.js";
import { renderSidebar } from "../components/sidebar.js";
import { toast } from "../components/toast.js";
import { setButtonLoading } from "../utils/ui-helpers.js";
import { listStudents } from "../services/student-service.js";
import {
  createAttendanceSession,
  markAttendance,
  listAttendanceSessions,
  calcAttendancePercentage
} from "../services/attendance-service.js";
import { getISTTodayIso, formatLogDate, getAcademicYear } from "../utils/date-time.js";

let currentTeacher = null;
let currentStudents = [];
let attendanceMap = {}; // { [studentId]: 'present' | 'absent' | 'late' }
let searchQuery = "";

// DOM References
const branchMetaLabel = document.getElementById("branch-meta-label");
const attBranchSelect = document.getElementById("att-branch-select");
const attClassSelect = document.getElementById("att-class-select");
const attSubjectInput = document.getElementById("att-subject-input");
const attSubjectsDatalist = document.getElementById("att-subjects-datalist");
const attDateInput = document.getElementById("att-date-input");
const attStartTime = document.getElementById("att-start-time");
const attEndTime = document.getElementById("att-end-time");
const loadRosterBtn = document.getElementById("load-roster-btn");

const markAllPresentBtn = document.getElementById("mark-all-present-btn");
const markAllAbsentBtn = document.getElementById("mark-all-absent-btn");
const rosterSearchInput = document.getElementById("roster-search-input");
const rosterCountBadge = document.getElementById("roster-count-badge");
const countPresent = document.getElementById("count-present");
const countAbsent = document.getElementById("count-absent");
const countLate = document.getElementById("count-late");
const liveAttendanceRate = document.getElementById("live-attendance-rate");
const rosterTableBody = document.getElementById("roster-table-body");

const saveAttendanceBtn = document.getElementById("save-attendance-btn");
const shareAbsenteesBtn = document.getElementById("share-absentees-btn");
const recentSessionsBody = document.getElementById("recent-sessions-body");
const recentSessionsCount = document.getElementById("recent-sessions-count");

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

  wireEvents();

  try {
    const teacher = await requireAuth("teacher", "teacher-login.html");
    currentTeacher = teacher;

    const teacherBranch = teacher.branch || "ALL";
    const subLabel = teacherBranch === "ALL" ? "All-Campus Faculty" : `${teacherBranch} Campus Faculty`;

    renderSidebar("teacher", "attendance", {
      name: teacher.name || "Faculty",
      sub: subLabel
    });

    if (branchMetaLabel) {
      branchMetaLabel.textContent = teacherBranch === "ALL"
        ? "All Campuses · Take student attendance & notify absentees"
        : `${teacherBranch} Campus · Take student attendance & notify absentees`;
    }

    // Configure initial branch dropdown
    if (attBranchSelect) {
      if (teacher.branch && teacher.branch !== "ALL") {
        attBranchSelect.value = teacher.branch;
      } else {
        attBranchSelect.value = "MAN";
      }
    }

    // Configure teacher subjects in datalist if present
    if (Array.isArray(teacher.subjects) && teacher.subjects.length > 0 && attSubjectsDatalist) {
      attSubjectsDatalist.innerHTML = teacher.subjects
        .map((s) => `<option value="${escapeHtml(s)}"></option>`)
        .join("");
      if (!attSubjectInput.value && teacher.subjects[0]) {
        attSubjectInput.value = teacher.subjects[0];
      }
    }

    if (attDateInput) attDateInput.value = getISTTodayIso();
    if (attStartTime) attStartTime.value = "09:00";
    if (attEndTime) attEndTime.value = "10:30";

    handleUrlQueryParams();
    loadRecentSessions();
  } catch (err) {
    console.error("Teacher Attendance Init Error:", err);
    toast.error("Failed to load attendance portal.");
  } finally {
    const loader = document.getElementById("page-loader");
    if (loader) loader.classList.add("done");
  }
})();

function handleUrlQueryParams() {
  const params = new URLSearchParams(window.location.search);
  const cls = params.get("class");
  const sub = params.get("subject");
  const branch = params.get("branch");

  if (branch && attBranchSelect) attBranchSelect.value = branch;
  if (cls && attClassSelect) attClassSelect.value = cls;
  if (sub && attSubjectInput) attSubjectInput.value = sub;

  if (cls) {
    loadClassRoster();
  }
}

function wireEvents() {
  if (loadRosterBtn) loadRosterBtn.addEventListener("click", loadClassRoster);
  if (attClassSelect) attClassSelect.addEventListener("change", loadClassRoster);
  if (attBranchSelect) attBranchSelect.addEventListener("change", () => {
    loadClassRoster();
    loadRecentSessions();
  });

  if (rosterSearchInput) {
    rosterSearchInput.addEventListener("input", (e) => {
      searchQuery = e.target.value.trim().toLowerCase();
      renderRoster();
    });
  }

  if (markAllPresentBtn) {
    markAllPresentBtn.addEventListener("click", () => {
      const visible = getFilteredStudents();
      visible.forEach((s) => {
        attendanceMap[s.id] = "present";
      });
      renderRoster();
      updateSummary();
    });
  }

  if (markAllAbsentBtn) {
    markAllAbsentBtn.addEventListener("click", () => {
      const visible = getFilteredStudents();
      visible.forEach((s) => {
        attendanceMap[s.id] = "absent";
      });
      renderRoster();
      updateSummary();
    });
  }

  if (saveAttendanceBtn) saveAttendanceBtn.addEventListener("click", handleSaveAttendance);
  if (shareAbsenteesBtn) shareAbsenteesBtn.addEventListener("click", handleShareAbsenteesWhatsApp);
}

function getFilteredStudents() {
  if (!searchQuery) return currentStudents;
  return currentStudents.filter((s) => {
    const name = (s.name || "").toLowerCase();
    const adm = (s.admissionNumber || "").toLowerCase();
    const phone = (s.phone || "").toLowerCase();
    return name.includes(searchQuery) || adm.includes(searchQuery) || phone.includes(searchQuery);
  });
}

async function loadClassRoster() {
  const cls = attClassSelect?.value;
  if (!cls) return;

  const branch = attBranchSelect?.value || (currentTeacher?.branch === "ALL" ? "MAN" : currentTeacher?.branch) || "MAN";

  setButtonLoading(loadRosterBtn, true, "Loading...");

  try {
    const students = await listStudents({
      class: cls,
      branch
    });

    currentStudents = (students || []).filter((s) => !s.loginDisabled);

    // Initialize attendance map: default to present for newly loaded students
    attendanceMap = {};
    currentStudents.forEach((s) => {
      attendanceMap[s.id] = "present";
    });

    renderRoster();
    updateSummary();
  } catch (err) {
    console.error("Load Roster Error:", err);
    toast.error("Failed to load student roster.");
  } finally {
    setButtonLoading(loadRosterBtn, false);
  }
}

function updateSummary() {
  const total = currentStudents.length;
  let p = 0;
  let a = 0;
  let l = 0;

  currentStudents.forEach((s) => {
    const status = attendanceMap[s.id] || "present";
    if (status === "present") p++;
    else if (status === "absent") a++;
    else if (status === "late") l++;
  });

  if (rosterCountBadge) rosterCountBadge.textContent = `${total} Student${total !== 1 ? 's' : ''}`;
  if (countPresent) countPresent.textContent = p;
  if (countAbsent) countAbsent.textContent = a;
  if (countLate) countLate.textContent = l;

  const rate = calcAttendancePercentage(p, l, total);
  if (liveAttendanceRate) {
    liveAttendanceRate.textContent = `${rate}% Present`;
  }
}

function renderRoster() {
  if (!rosterTableBody) return;

  const visibleStudents = getFilteredStudents();

  if (currentStudents.length === 0) {
    rosterTableBody.innerHTML = `
      <tr>
        <td colspan="5" style="text-align:center; padding:32px; color:var(--c-text-muted);">
          No active students found in Class ${escapeHtml(attClassSelect?.value || "")} (${escapeHtml(attBranchSelect?.value || "MAN")}).
        </td>
      </tr>
    `;
    return;
  }

  if (visibleStudents.length === 0) {
    rosterTableBody.innerHTML = `
      <tr>
        <td colspan="5" style="text-align:center; padding:24px; color:var(--c-text-muted);">
          No students match search filter "<strong>${escapeHtml(searchQuery)}</strong>".
        </td>
      </tr>
    `;
    return;
  }

  rosterTableBody.innerHTML = visibleStudents.map((s, idx) => {
    const currentStatus = attendanceMap[s.id] || "present";

    return `
      <tr data-student-id="${s.id}">
        <td>${idx + 1}</td>
        <td>
          <div style="font-weight:700; color:var(--c-text); font-size:13px;">${escapeHtml(s.name)}</div>
          <div style="font-size:11px; color:var(--c-text-muted);">${escapeHtml(s.parentName ? 'Parent: ' + s.parentName : '')}</div>
        </td>
        <td>
          <span style="font-family:monospace; font-weight:700; font-size:12px;">${escapeHtml(s.admissionNumber)}</span>
        </td>
        <td>
          <span style="font-size:12px; color:var(--c-text-muted);">${escapeHtml(s.phone || '—')}</span>
        </td>
        <td style="text-align:right;">
          <div class="status-btn-group">
            <button type="button" class="status-btn ${currentStatus === 'present' ? 'active-present' : ''}" data-id="${s.id}" data-status="present">
              Present
            </button>
            <button type="button" class="status-btn ${currentStatus === 'late' ? 'active-late' : ''}" data-id="${s.id}" data-status="late">
              Late
            </button>
            <button type="button" class="status-btn ${currentStatus === 'absent' ? 'active-absent' : ''}" data-id="${s.id}" data-status="absent">
              Absent
            </button>
          </div>
        </td>
      </tr>
    `;
  }).join("");

  rosterTableBody.querySelectorAll(".status-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.id;
      const status = btn.dataset.status;
      attendanceMap[id] = status;

      const parent = btn.closest(".status-btn-group");
      parent.querySelectorAll(".status-btn").forEach((b) => {
        b.className = "status-btn";
      });
      btn.classList.add(`active-${status}`);

      updateSummary();
    });
  });
}

async function handleSaveAttendance() {
  const cls = attClassSelect?.value;
  const branch = attBranchSelect?.value || (currentTeacher?.branch === "ALL" ? "MAN" : currentTeacher?.branch) || "MAN";
  const subject = attSubjectInput?.value?.trim();
  const date = attDateInput?.value;
  const startTime = attStartTime?.value;
  const endTime = attEndTime?.value;

  if (!cls) return toast.error("Please select a class.");
  if (!subject) return toast.error("Please enter a subject.");
  if (!date) return toast.error("Please select a date.");
  if (currentStudents.length === 0) return toast.error("No students loaded in roster.");

  setButtonLoading(saveAttendanceBtn, true, "Saving Attendance...");

  try {
    const sessionPayload = {
      class: cls,
      branch,
      date,
      startTime: startTime || "09:00",
      endTime: endTime || "10:30",
      title: `Class ${cls} — ${subject}`,
      academicYear: getAcademicYear(date),
      createdBy: currentTeacher?.uid || null
    };

    const sessionResult = await createAttendanceSession(sessionPayload);
    const sessionId = typeof sessionResult === "object" && sessionResult?.id ? sessionResult.id : sessionResult;

    if (!sessionId) {
      throw new Error("Failed to create attendance session.");
    }

    // Build records list for canonical markAttendance
    const records = currentStudents.map((s) => ({
      studentId: s.id,
      status: attendanceMap[s.id] || "present"
    }));

    await markAttendance(sessionId, records, currentTeacher?.name || "Faculty");
    toast.success(`Attendance session saved for Class ${cls} (${subject})!`);

    await loadRecentSessions();
  } catch (err) {
    console.error("Save Attendance Error:", err);
    toast.error(err.message || "Failed to save attendance.");
  } finally {
    setButtonLoading(saveAttendanceBtn, false);
  }
}

function handleShareAbsenteesWhatsApp() {
  const cls = attClassSelect?.value;
  const branch = attBranchSelect?.value || "MAN";
  const subject = attSubjectInput?.value?.trim() || "Class Session";
  const date = attDateInput?.value || getISTTodayIso();

  const absentees = currentStudents.filter((s) => attendanceMap[s.id] === "absent");

  if (absentees.length === 0) {
    return toast.info("No absentees! All students are marked present or late.");
  }

  let text = `*SUCCESS ACADEMY (${branch}) — Absentees Notice*\n`;
  text += `━━━━━━━━━━━━━━━━━━━━\n`;
  text += `📅 *Date:* ${formatLogDate(date)}\n`;
  text += `🎓 *Class:* ${cls} | 📖 *Subject:* ${subject}\n`;
  text += `👩‍🏫 *Faculty:* ${currentTeacher?.name || "Teacher"}\n`;
  text += `━━━━━━━━━━━━━━━━━━━━\n`;
  text += `⚠️ *Absent Students (${absentees.length}):*\n`;

  absentees.forEach((s, idx) => {
    text += `${idx + 1}. *${s.name}* (Adm: ${s.admissionNumber})\n`;
  });

  text += `━━━━━━━━━━━━━━━━━━━━\n`;
  text += `Please ensure regularity. For queries, contact SUCCESS ACADEMY office.`;

  const url = `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;
  window.open(url, "_blank");
}

async function loadRecentSessions() {
  if (!recentSessionsBody) return;

  const branch = attBranchSelect?.value || (currentTeacher?.branch === "ALL" ? "MAN" : currentTeacher?.branch) || "MAN";

  try {
    const sessions = await listAttendanceSessions({
      branch,
      limit: 10
    });

    if (recentSessionsCount) {
      recentSessionsCount.textContent = `${sessions.length} session${sessions.length !== 1 ? 's' : ''}`;
    }

    if (!sessions || sessions.length === 0) {
      recentSessionsBody.innerHTML = `
        <tr>
          <td colspan="5" style="text-align:center; padding:18px; color:var(--c-text-muted);">
            No recent attendance sessions found for ${escapeHtml(branch)} branch.
          </td>
        </tr>
      `;
      return;
    }

    recentSessionsBody.innerHTML = sessions.slice(0, 8).map((sess) => {
      const timeStr = sess.startTime ? (sess.endTime ? `${sess.startTime} – ${sess.endTime}` : sess.startTime) : "—";
      const rate = sess.rate !== undefined ? `${sess.rate}%` : "—";

      return `
        <tr>
          <td style="font-weight:600; white-space:nowrap;">${formatLogDate(sess.date)}</td>
          <td>
            <strong>Class ${escapeHtml(sess.class)}</strong>
            <div style="font-size:11px; color:var(--c-text-muted);">${escapeHtml(sess.title || "Class Session")}</div>
          </td>
          <td>${escapeHtml(timeStr)}</td>
          <td><span class="badge">${escapeHtml(sess.branch)}</span></td>
          <td style="text-align:right;">
            <span class="rate-pill" style="font-size:11px;">${rate}</span>
          </td>
        </tr>
      `;
    }).join("");
  } catch (err) {
    console.warn("Could not load recent sessions:", err);
  }
}
