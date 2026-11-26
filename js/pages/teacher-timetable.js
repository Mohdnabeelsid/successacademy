/**
 * SUCCESS ACADEMY — Teacher Timetable Schedule Controller
 * Features:
 * - Today's timetable view by default to enter class diary
 * - Seamless class diary modal with pre-fetched data from admin's timetable entry
 * - Inline session attendance modal showing strictly the roster of that session
 * - Instant WhatsApp absentee announcement generation without redirection
 */

import { requireAuth } from "../services/auth-service.js";
import { renderSidebar } from "../components/sidebar.js";
import { toast } from "../components/toast.js";
import { getTeacherSchedule, createClassLog } from "../services/teacher-service.js";
import { listStudents, normalizeClass } from "../services/student-service.js";
import {
  createAttendanceSession,
  markAttendance,
  listAttendanceSessions,
  getSessionAttendance,
  generateSessionAbsenteesWhatsAppMessage,
  ATTENDANCE_STATUS
} from "../services/attendance-service.js";
import { getISTTodayIso, formatLogDate } from "../utils/date-time.js";
import { setButtonLoading } from "../utils/ui-helpers.js";

let currentTeacher = null;
let allEntries = [];
let selectedDay = "TODAY";

// State for active session operations
let activeDiaryEntry = null;
let activeAttendanceEntry = null;
let activeAttendanceSession = null;
let activeSessionStudents = [];
let activeRosterState = {}; // studentId -> 'Present' | 'Absent' | 'Late'

// DOM References
const dayTabsBar = document.getElementById("day-tabs-bar");
const timetableListContainer = document.getElementById("timetable-list-container");
const printTimetableBtn = document.getElementById("print-timetable-btn");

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

    renderSidebar("teacher", "timetable", {
      name: teacher.name || "Faculty",
      sub: `Faculty • ${teacher.branch || "ALL"}`
    });

    const metaLabel = document.getElementById("branch-meta-label");
    if (metaLabel) {
      metaLabel.textContent = `Today: ${formatLogDate(getISTTodayIso())} • ${teacher.branch || "ALL"} Branch`;
    }

    await loadSchedule();
  } catch (err) {
    console.error("Teacher Timetable Init Error:", err);
    toast.error("Failed to load schedule.");
  } finally {
    const loader = document.getElementById("page-loader");
    if (loader) loader.classList.add("done");
  }
})();

function wireEvents() {
  if (dayTabsBar) {
    dayTabsBar.querySelectorAll(".day-tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        dayTabsBar.querySelectorAll(".day-tab-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        selectedDay = btn.dataset.day || "TODAY";
        renderEntries();
      });
    });
  }

  if (printTimetableBtn) {
    printTimetableBtn.addEventListener("click", () => window.print());
  }

  // Delegate actions from timetable list container
  timetableListContainer?.addEventListener("click", (e) => {
    const diaryBtn = e.target.closest(".open-diary-btn");
    if (diaryBtn) {
      const id = diaryBtn.getAttribute("data-id");
      const entry = allEntries.find((item) => String(item.id) === String(id));
      if (entry) openRecordDiaryModal(entry);
      return;
    }

    const attBtn = e.target.closest(".open-attendance-btn");
    if (attBtn) {
      const id = attBtn.getAttribute("data-id");
      const entry = allEntries.find((item) => String(item.id) === String(id));
      if (entry) openSessionAttendanceModal(entry);
      return;
    }
  });

  // Wire Diary Modal events
  const diaryModal = document.getElementById("record-diary-modal");
  document.getElementById("close-diary-modal-btn")?.addEventListener("click", () => diaryModal?.classList.remove("active"));
  document.getElementById("cancel-diary-btn")?.addEventListener("click", () => diaryModal?.classList.remove("active"));
  diaryModal?.addEventListener("click", (e) => {
    if (e.target === diaryModal) diaryModal.classList.remove("active");
  });
  document.getElementById("record-diary-form")?.addEventListener("submit", handleSaveDiary);

  // Wire Attendance Modal events
  const attModal = document.getElementById("session-attendance-modal");
  document.getElementById("close-att-modal-btn")?.addEventListener("click", () => attModal?.classList.remove("active"));
  document.getElementById("cancel-att-btn")?.addEventListener("click", () => attModal?.classList.remove("active"));
  attModal?.addEventListener("click", (e) => {
    if (e.target === attModal) attModal.classList.remove("active");
  });

  document.getElementById("att-mark-all-present-btn")?.addEventListener("click", () => {
    activeSessionStudents.forEach((s) => {
      activeRosterState[s.id] = ATTENDANCE_STATUS.PRESENT;
    });
    renderAttendanceRoster();
  });

  document.getElementById("att-share-absentees-btn")?.addEventListener("click", handleShareAbsenteesWhatsApp);
  document.getElementById("save-att-btn")?.addEventListener("click", handleSaveAttendance);
}

async function loadSchedule() {
  try {
    const entries = await getTeacherSchedule({
      teacherId: currentTeacher.id,
      teacherName: currentTeacher.name,
      branch: currentTeacher.branch || "ALL",
      subjects: currentTeacher.subjects || []
    });

    allEntries = entries || [];
    renderEntries();
  } catch (err) {
    console.error("Load Schedule Error:", err);
    toast.error("Could not fetch timetable entries.");
  }
}

function getDayOfWeekShort(dateStr) {
  if (!dateStr) return "";
  try {
    const d = new Date(dateStr);
    return d.toLocaleDateString("en-US", { weekday: "short" }); // "Mon", "Tue", etc.
  } catch (_e) {
    return "";
  }
}

function renderEntries() {
  if (!timetableListContainer) return;

  const todayIso = getISTTodayIso();
  let filtered = allEntries;

  if (selectedDay === "TODAY") {
    filtered = allEntries.filter((e) => e.date === todayIso);
  } else if (selectedDay !== "ALL") {
    filtered = allEntries.filter((e) => getDayOfWeekShort(e.date) === selectedDay);
  }

  if (filtered.length === 0) {
    const msg = selectedDay === "TODAY"
      ? "No classes scheduled for today."
      : "No classes scheduled for this period.";
    const sub = selectedDay === "TODAY"
      ? "Check the Full Week tab to see upcoming sessions, or classes will appear once scheduled by administration."
      : "Classes scheduled by administration will automatically appear in your timetable.";

    timetableListContainer.innerHTML = `
      <div class="card" style="text-align:center; padding:48px 16px; color:var(--c-text-muted);">
        <div style="margin-bottom:8px; color:var(--c-primary);"><svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg></div>
        <div style="font-weight:700; font-size:14px; color:var(--c-text);">${escapeHtml(msg)}</div>
        <div style="font-size:11px; margin-top:4px;">${escapeHtml(sub)}</div>
      </div>
    `;
    return;
  }

  // Sort by date, then start_time
  const sorted = [...filtered].sort((a, b) => {
    const dComp = (a.date || "").localeCompare(b.date || "");
    if (dComp !== 0) return dComp;
    return (a.startTime || "").localeCompare(b.startTime || "");
  });

  timetableListContainer.innerHTML = sorted.map((entry) => {
    const dayName = getDayOfWeekShort(entry.date);
    const timeDisplay = entry.endTime ? `${entry.startTime} – ${entry.endTime}` : (entry.startTime || "Time TBA");
    const isToday = entry.date === todayIso;

    return `
      <div class="timetable-card-item">
        <div style="display:flex; align-items:center; gap:16px;">
          <div style="width:72px; text-align:center; padding:8px; background:var(--surface-2); border-radius:var(--r-sm);">
            <div style="font-size:11px; font-weight:800; color:var(--c-primary); text-transform:uppercase;">${escapeHtml(dayName)}</div>
            <div style="font-size:11px; color:var(--c-text-muted); margin-top:2px;">${formatLogDate(entry.date).slice(0, 6)}</div>
            ${isToday ? `<span style="display:inline-block; margin-top:3px; background:var(--c-primary); color:#fff; font-size:8px; font-weight:800; padding:1px 4px; border-radius:3px;">TODAY</span>` : ""}
          </div>
          <div>
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
              <span style="font-weight:700; font-size:14px; color:var(--c-text);">${escapeHtml(entry.subject || entry.title || "Teaching Session")}</span>
              <span class="badge" style="background:#EEF2FA; color:#2E4C8C; font-weight:700;">Class ${escapeHtml(entry.class)}</span>
              <span class="badge" style="background:var(--surface-2); font-size:10px;">${escapeHtml(entry.branch || "MAN")}</span>
              ${entry.sessionType ? `<span class="badge" style="font-size:10px;">${escapeHtml(entry.sessionType)}</span>` : ""}
            </div>
            <div style="font-size:11px; color:var(--c-text-muted); margin-top:3px; display:flex; align-items:center; gap:6px;">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
              <span><strong>${escapeHtml(timeDisplay)}</strong></span>
              ${entry.title ? `<span>• Topic: <em>${escapeHtml(entry.title)}</em></span>` : ""}
            </div>
            ${entry.description ? `<div style="font-size:11px; color:var(--c-text); margin-top:4px;">${escapeHtml(entry.description)}</div>` : ""}
          </div>
        </div>

        <div style="display:flex; gap:8px; align-items:center;">
          <button type="button" class="btn btn-ghost btn-xs open-diary-btn" data-id="${entry.id}">
            + Enter Diary
          </button>
          <button type="button" class="btn btn-primary btn-xs open-attendance-btn" data-id="${entry.id}" style="background:#0FA15D; border-color:#0FA15D;">
            Attendance
          </button>
        </div>
      </div>
    `;
  }).join("");
}

// ==========================================================================
// 1. RECORD CLASS DIARY FROM TIMETABLE ENTRY (REQ 8)
// ==========================================================================
function openRecordDiaryModal(entry) {
  activeDiaryEntry = entry;
  const modal = document.getElementById("record-diary-modal");
  if (!modal) return;

  const dateVal = entry.date || getISTTodayIso();
  const subVal = entry.subject || (entry.subjects && entry.subjects.join(", ")) || "General";

  document.getElementById("diary-date").value = dateVal;
  document.getElementById("diary-class-branch").value = `Class ${entry.class} • ${entry.branch || "MAN"}`;
  document.getElementById("diary-class").value = entry.class;
  document.getElementById("diary-branch").value = entry.branch || "MAN";
  document.getElementById("diary-subject").value = subVal;
  document.getElementById("diary-teacher-name").value = currentTeacher?.name || entry.teacherName || "Faculty";
  document.getElementById("diary-start-time").value = entry.startTime || "";

  // Faculty fills end time, topic and notes
  document.getElementById("diary-end-time").value = entry.endTime || "";
  document.getElementById("diary-topic").value = entry.title || "";
  document.getElementById("diary-notes").value = "";

  modal.classList.add("active");
  document.getElementById("diary-topic").focus();
}

async function handleSaveDiary(e) {
  e.preventDefault();
  if (!activeDiaryEntry) return;

  const saveBtn = document.getElementById("save-diary-btn");
  setButtonLoading(saveBtn, true, "Saving…");

  try {
    const endTime = document.getElementById("diary-end-time").value.trim();
    const topic = document.getElementById("diary-topic").value.trim();
    const notes = document.getElementById("diary-notes").value.trim();

    if (!topic) {
      toast.error("Please enter the chapter / topic covered.");
      setButtonLoading(saveBtn, false, "Save Class Diary");
      return;
    }

    const payload = {
      teacherId: currentTeacher?.id || null,
      teacherName: currentTeacher?.name || "Faculty",
      date: activeDiaryEntry.date || getISTTodayIso(),
      startTime: activeDiaryEntry.startTime || "",
      endTime: endTime || "",
      class: activeDiaryEntry.class,
      branch: activeDiaryEntry.branch || "MAN",
      subject: activeDiaryEntry.subject || (activeDiaryEntry.subjects && activeDiaryEntry.subjects[0]) || "General",
      topic: topic,
      notes: notes,
      createdBy: currentTeacher?.id || null
    };

    await createClassLog(payload);
    toast.success("Class diary entry recorded successfully!");

    document.getElementById("record-diary-modal")?.classList.remove("active");
  } catch (err) {
    console.error("Save Diary Error:", err);
    toast.error(err.message || "Failed to record diary entry.");
  } finally {
    setButtonLoading(saveBtn, false, "Save Class Diary");
  }
}

// ==========================================================================
// 2. INLINE SESSION ATTENDANCE MODAL (REQ 9)
// ==========================================================================
async function openSessionAttendanceModal(entry) {
  activeAttendanceEntry = entry;
  activeAttendanceSession = null;
  activeSessionStudents = [];
  activeRosterState = {};

  const modal = document.getElementById("session-attendance-modal");
  const rosterContainer = document.getElementById("att-roster-container");
  const subTitle = document.getElementById("modal-att-subtitle");
  const title = document.getElementById("modal-att-title");
  if (!modal || !rosterContainer) return;

  if (title) {
    title.textContent = `Session Attendance: Class ${entry.class} • ${entry.subject || "Session"}`;
  }
  if (subTitle) {
    subTitle.textContent = `Date: ${formatLogDate(entry.date)} | Time: ${entry.startTime || "Scheduled"} (${entry.branch || "MAN"} Branch)`;
  }

  rosterContainer.innerHTML = `<div style="text-align:center; padding:32px; color:var(--c-text-muted);">Loading session roster...</div>`;
  modal.classList.add("active");

  try {
    // 1. Fetch students for this specific class and branch
    let students = await listStudents({
      class: entry.class,
      branch: (entry.branch && entry.branch !== "ALL") ? entry.branch : undefined
    });

    // Fallback 1: If no students matched the specific branch filter, fetch across branches
    // so students are never lost due to branch configuration discrepancies
    if ((!students || students.length === 0) && entry.branch && entry.branch !== "ALL") {
      const fallbackStudents = await listStudents({
        class: entry.class
      });
      if (fallbackStudents && fallbackStudents.length > 0) {
        students = fallbackStudents;
      }
    }

    // Fallback 2: If still empty, fetch all available students and filter flexibly by class
    if (!students || students.length === 0) {
      try {
        const allStudentsList = await listStudents({});
        const targetCls = normalizeClass(entry.class);
        const matched = (allStudentsList || []).filter((s) => normalizeClass(s.class) === targetCls);
        if (matched.length > 0) {
          students = matched;
        }
      } catch (_) {}
    }

    activeSessionStudents = students || [];

    // 2. Check if an attendance session already exists for this entry
    const sessionBranch = activeSessionStudents[0]?.branch || entry.branch || "MAN";
    const existingSessions = await listAttendanceSessions({
      date: entry.date,
      class: entry.class,
      branch: sessionBranch
    });

    const matchingSession = (existingSessions || []).find((s) => s.startTime === entry.startTime) || existingSessions?.[0];

    if (matchingSession) {
      activeAttendanceSession = matchingSession;
      try {
        const fullAtt = await getSessionAttendance(matchingSession.id);
        (fullAtt?.students || []).forEach((st) => {
          if (st.status) {
            activeRosterState[st.id] = st.status;
          }
        });
      } catch (_attErr) {
        console.warn("Could not load existing session records:", _attErr);
      }
    }

    // Default any remaining students to Present
    activeSessionStudents.forEach((st) => {
      if (!activeRosterState[st.id]) {
        activeRosterState[st.id] = ATTENDANCE_STATUS.PRESENT;
      }
    });

    renderAttendanceRoster();
  } catch (err) {
    console.error("Error loading session attendance:", err);
    rosterContainer.innerHTML = `<div style="text-align:center; padding:24px; color:var(--c-danger);">Failed to load students for this session.</div>`;
  }
}

function renderAttendanceRoster() {
  const container = document.getElementById("att-roster-container");
  const statsLabel = document.getElementById("att-stats-label");
  if (!container) return;

  if (activeSessionStudents.length === 0) {
    container.innerHTML = `
      <div style="text-align:center; padding:32px; color:var(--c-text-muted);">
        No active students found in Class ${escapeHtml(activeAttendanceEntry?.class)} (${escapeHtml(activeAttendanceEntry?.branch || "MAN")}).
      </div>
    `;
    if (statsLabel) statsLabel.textContent = "0 Students";
    return;
  }

  const presentCount = Object.values(activeRosterState).filter((s) => s === ATTENDANCE_STATUS.PRESENT).length;
  const absentCount = Object.values(activeRosterState).filter((s) => s === ATTENDANCE_STATUS.ABSENT).length;
  const lateCount = Object.values(activeRosterState).filter((s) => s === ATTENDANCE_STATUS.LATE).length;

  if (statsLabel) {
    statsLabel.innerHTML = `
      <span>${activeSessionStudents.length} Students</span> • 
      <span style="color:#0FA15D;">${presentCount} Present</span> • 
      <span style="color:var(--c-danger);">${absentCount} Absent</span> • 
      <span style="color:var(--c-warning);">${lateCount} Late</span>
    `;
  }

  container.innerHTML = `
    <div style="display:flex; flex-direction:column; gap:6px;">
      ${activeSessionStudents.map((st, idx) => {
        const curStatus = activeRosterState[st.id] || ATTENDANCE_STATUS.PRESENT;

        return `
          <div style="display:flex; align-items:center; justify-content:space-between; padding:8px 12px; background:var(--surface-2); border:1px solid var(--c-border); border-radius:var(--r-sm); gap:12px;">
            <div style="display:flex; align-items:center; gap:10px;">
              <span style="font-size:11px; font-weight:700; color:var(--c-text-muted); width:24px;">${idx + 1}.</span>
              <div>
                <div style="font-weight:700; font-size:13px; color:var(--c-text);">${escapeHtml(st.name)}</div>
                <div style="font-size:10px; color:var(--c-text-muted);">Roll: ${escapeHtml(st.rollNumber || st.id.slice(0, 6))} • ${escapeHtml(st.branch || "MAN")}</div>
              </div>
            </div>

            <div style="display:inline-flex; border-radius:var(--r-sm); overflow:hidden; border:1px solid var(--c-border);">
              <button type="button" class="roster-status-btn" data-id="${st.id}" data-status="Present"
                style="padding:5px 12px; font-size:11px; font-weight:700; border:none; cursor:pointer; background:${curStatus === "Present" ? "#0FA15D" : "var(--c-surface)"}; color:${curStatus === "Present" ? "#fff" : "var(--c-text-muted)"};">
                P
              </button>
              <button type="button" class="roster-status-btn" data-id="${st.id}" data-status="Absent"
                style="padding:5px 12px; font-size:11px; font-weight:700; border:none; border-left:1px solid var(--c-border); border-right:1px solid var(--c-border); cursor:pointer; background:${curStatus === "Absent" ? "var(--c-danger)" : "var(--c-surface)"}; color:${curStatus === "Absent" ? "#fff" : "var(--c-text-muted)"};">
                A
              </button>
              <button type="button" class="roster-status-btn" data-id="${st.id}" data-status="Late"
                style="padding:5px 12px; font-size:11px; font-weight:700; border:none; cursor:pointer; background:${curStatus === "Late" ? "var(--c-warning)" : "var(--c-surface)"}; color:${curStatus === "Late" ? "#fff" : "var(--c-text-muted)"};">
                L
              </button>
            </div>
          </div>
        `;
      }).join("")}
    </div>
  `;

  container.querySelectorAll(".roster-status-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const studentId = btn.getAttribute("data-id");
      const status = btn.getAttribute("data-status");
      activeRosterState[studentId] = status;
      renderAttendanceRoster();
    });
  });
}

async function handleSaveAttendance() {
  if (!activeAttendanceEntry || activeSessionStudents.length === 0) return;

  const saveBtn = document.getElementById("save-att-btn");
  setButtonLoading(saveBtn, true, "Saving…");

  try {
    let session = activeAttendanceSession;

    // Create session if it does not already exist
    if (!session) {
      const rosterBranch = activeSessionStudents[0]?.branch || activeAttendanceEntry.branch || "MAN";
      session = await createAttendanceSession({
        branch: rosterBranch,
        class: activeAttendanceEntry.class,
        date: activeAttendanceEntry.date || getISTTodayIso(),
        startTime: activeAttendanceEntry.startTime || "09:00",
        endTime: activeAttendanceEntry.endTime || "",
        title: activeAttendanceEntry.subject || "Class Session",
        createdBy: currentTeacher?.id || null
      });
      activeAttendanceSession = session;
    }

    const records = activeSessionStudents.map((st) => ({
      studentId: st.id,
      status: activeRosterState[st.id] || ATTENDANCE_STATUS.PRESENT,
      remarks: ""
    }));

    await markAttendance(session.id, records, currentTeacher?.id || null);
    toast.success("Attendance successfully recorded!");

    document.getElementById("session-attendance-modal")?.classList.remove("active");
  } catch (err) {
    console.error("Save Attendance Error:", err);
    toast.error(err.message || "Failed to save attendance.");
  } finally {
    setButtonLoading(saveBtn, false, "Save Attendance");
  }
}

function handleShareAbsenteesWhatsApp() {
  if (!activeAttendanceEntry || activeSessionStudents.length === 0) {
    toast.info("No session roster loaded.");
    return;
  }

  const absentees = activeSessionStudents.filter((st) => activeRosterState[st.id] === ATTENDANCE_STATUS.ABSENT);

  const message = generateSessionAbsenteesWhatsAppMessage(
    {
      class: activeAttendanceEntry.class,
      startTime: activeAttendanceEntry.startTime
    },
    absentees.map((s) => s.name)
  );

  const whatsappUrl = `https://wa.me/?text=${encodeURIComponent(message)}`;
  window.open(whatsappUrl, "_blank");
}
