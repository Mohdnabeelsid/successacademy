/**
 * SUCCESS ACADEMY — Teacher Class Diary & Teaching Logs Controller
 */

import { requireAuth } from "../services/auth-service.js";
import { renderSidebar } from "../components/sidebar.js";
import { toast } from "../components/toast.js";
import { showConfirmModal } from "../components/confirm-modal.js";
import { setButtonLoading } from "../utils/ui-helpers.js";
import {
  listClassLogs,
  createClassLog,
  updateClassLog,
  deleteClassLog,
  calculateDurationMinutes,
  formatDurationDisplay,
  exportClassLogsToCSV
} from "../services/teacher-service.js";
import { downloadCSV } from "../services/report-service.js";
import { formatLogDate, getISTTodayIso } from "../utils/date-time.js";

let currentTeacher = null;
let allLogs = [];

// DOM References
const statTotalDiaryLogs = document.getElementById("stat-total-diary-logs");
const statTotalHours = document.getElementById("stat-total-hours");
const statClassesCount = document.getElementById("stat-classes-count");
const statSubjectsCount = document.getElementById("stat-subjects-count");

const logSearchInput = document.getElementById("log-search-input");
const logClassFilter = document.getElementById("log-class-filter");
const logSubjectFilter = document.getElementById("log-subject-filter");
const refreshLogsBtn = document.getElementById("refresh-logs-btn");
const exportDiaryCsvBtn = document.getElementById("export-diary-csv-btn");
const openRecordLogBtn = document.getElementById("open-record-log-btn");
const diaryTableBody = document.getElementById("diary-table-body");

// Modal References
const logModal = document.getElementById("log-modal");
const logModalTitle = document.getElementById("log-modal-title");
const logForm = document.getElementById("log-form");
const modalLogId = document.getElementById("modal-log-id");
const modalLogDate = document.getElementById("modal-log-date");
const modalLogClass = document.getElementById("modal-log-class");
const modalLogSubject = document.getElementById("modal-log-subject");
const modalLogBranch = document.getElementById("modal-log-branch");
const modalLogStartTime = document.getElementById("modal-log-start-time");
const modalLogEndTime = document.getElementById("modal-log-end-time");
const calculatedDurationBadge = document.getElementById("calculated-duration-badge");
const modalLogTopic = document.getElementById("modal-log-topic");
const modalLogNotes = document.getElementById("modal-log-notes");
const closeLogModalBtn = document.getElementById("close-log-modal-btn");
const cancelLogBtn = document.getElementById("cancel-log-btn");
const saveLogBtn = document.getElementById("save-log-btn");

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

    renderSidebar("teacher", "diary", {
      name: teacher.name || "Faculty",
      sub: `Faculty • ${teacher.branch || "ALL"}`
    });

    populateTeacherSubjectSuggestions(teacher);
    await refreshData();
    handleUrlQueryParams();
  } catch (err) {
    console.error("Teacher Diary Init Error:", err);
    toast.error("Failed to load class diary.");
  } finally {
    const loader = document.getElementById("page-loader");
    if (loader) loader.classList.add("done");
  }
})();

function populateTeacherSubjectSuggestions(teacher) {
  if (!logSubjectFilter) return;
  const subjects = Array.isArray(teacher.subjects) ? teacher.subjects : [];
  subjects.forEach((s) => {
    const opt = document.createElement("option");
    opt.value = s;
    opt.textContent = s;
    logSubjectFilter.appendChild(opt);
  });
}

function handleUrlQueryParams() {
  const urlParams = new URLSearchParams(window.location.search);
  const cls = urlParams.get("class");
  const sub = urlParams.get("subject");
  const st = urlParams.get("startTime");
  const et = urlParams.get("endTime");

  if (cls || sub || st) {
    openLogModal({
      class: cls || "",
      subject: sub || "",
      startTime: st || "",
      endTime: et || "",
      date: getISTTodayIso(),
      branch: currentTeacher?.branch || "MAN"
    });
  }
}

function wireEvents() {
  if (refreshLogsBtn) refreshLogsBtn.addEventListener("click", () => refreshData());
  if (logSearchInput) logSearchInput.addEventListener("input", renderTable);
  if (logClassFilter) logClassFilter.addEventListener("change", renderTable);
  if (logSubjectFilter) logSubjectFilter.addEventListener("change", renderTable);
  if (exportDiaryCsvBtn) exportDiaryCsvBtn.addEventListener("click", handleExportCSV);

  if (openRecordLogBtn) {
    openRecordLogBtn.addEventListener("click", () => openLogModal());
  }

  if (closeLogModalBtn) closeLogModalBtn.addEventListener("click", closeLogModal);
  if (cancelLogBtn) cancelLogBtn.addEventListener("click", closeLogModal);
  if (logModal) {
    logModal.addEventListener("click", (e) => {
      if (e.target === logModal) closeLogModal();
    });
  }

  if (modalLogStartTime && modalLogEndTime) {
    modalLogStartTime.addEventListener("input", updateCalculatedDuration);
    modalLogEndTime.addEventListener("input", updateCalculatedDuration);
  }

  if (logForm) logForm.addEventListener("submit", handleSaveLog);

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeLogModal();
  });
}

function updateCalculatedDuration() {
  const st = modalLogStartTime?.value || "";
  const et = modalLogEndTime?.value || "";
  const mins = calculateDurationMinutes(st, et);
  if (calculatedDurationBadge) {
    calculatedDurationBadge.textContent = formatDurationDisplay(mins);
  }
}

async function refreshData() {
  try {
    const logs = await listClassLogs({
      teacherId: currentTeacher.id,
      branch: currentTeacher.branch || "ALL"
    });

    allLogs = (logs || []).filter(
      (l) => l.teacherId === currentTeacher.id || (l.teacherName || "").toLowerCase() === (currentTeacher.name || "").toLowerCase()
    );

    updateStats();
    renderTable();
  } catch (err) {
    console.error("Refresh Diary Data Error:", err);
    toast.error("Failed to load logs.");
  }
}

function updateStats() {
  if (statTotalDiaryLogs) statTotalDiaryLogs.textContent = allLogs.length;

  const totalMinutes = allLogs.reduce((sum, l) => sum + (Number(l.durationMinutes) || 0), 0);
  const totalHours = (totalMinutes / 60).toFixed(1);
  if (statTotalHours) statTotalHours.textContent = totalHours;

  const uniqueClasses = new Set(allLogs.map((l) => l.class).filter(Boolean));
  if (statClassesCount) statClassesCount.textContent = uniqueClasses.size;

  const uniqueSubjects = new Set(allLogs.map((l) => l.subject).filter(Boolean));
  if (statSubjectsCount) statSubjectsCount.textContent = uniqueSubjects.size;
}

function renderTable() {
  if (!diaryTableBody) return;

  const query = (logSearchInput?.value || "").toLowerCase().trim();
  const classFilter = (logClassFilter?.value || "").trim();
  const subjectFilter = (logSubjectFilter?.value || "").toLowerCase().trim();

  const filtered = allLogs.filter((l) => {
    if (classFilter && l.class !== classFilter) return false;
    if (subjectFilter && (l.subject || "").toLowerCase() !== subjectFilter) return false;
    if (query) {
      const matchTopic = (l.topic || "").toLowerCase().includes(query);
      const matchNotes = (l.notes || "").toLowerCase().includes(query);
      const matchSubject = (l.subject || "").toLowerCase().includes(query);
      if (!matchTopic && !matchNotes && !matchSubject) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    diaryTableBody.innerHTML = `
      <tr>
        <td colspan="7" style="text-align:center; padding:36px; color:var(--c-text-muted);">
          No class diary logs found matching the filter. Click <strong>+ Record Class Diary</strong> to add one.
        </td>
      </tr>
    `;
    return;
  }

  diaryTableBody.innerHTML = filtered.map((log) => {
    const duration = formatDurationDisplay(log.durationMinutes);
    const timeDisplay = log.endTime ? `${log.startTime} – ${log.endTime}` : log.startTime;

    return `
      <tr data-log-id="${log.id}">
        <td>
          <div style="font-weight:700; font-size:12px; color:var(--c-text);">${formatLogDate(log.date)}</div>
          <div style="font-size:10px; color:var(--c-text-muted);">${escapeHtml(log.branch || "MAN")}</div>
        </td>
        <td>
          <span class="badge" style="background:var(--surface-2); font-weight:700;">Class ${escapeHtml(log.class)}</span>
        </td>
        <td>
          <div style="font-weight:700; color:var(--c-primary); font-size:13px;">${escapeHtml(log.subject)}</div>
        </td>
        <td>
          <div style="font-size:12px; font-weight:500;">${escapeHtml(timeDisplay)}</div>
          <span class="duration-pill" style="margin-top:2px; display:inline-block;">${duration}</span>
        </td>
        <td>
          <div style="font-size:12px; font-weight:600; color:var(--c-text); line-height:1.4;">${escapeHtml(log.topic)}</div>
        </td>
        <td>
          <div style="font-size:11px; color:var(--c-text-muted); font-style:${log.notes ? 'normal' : 'italic'};">
            ${escapeHtml(log.notes || "—")}
          </div>
        </td>
        <td style="text-align:right;">
          <div style="display:inline-flex; gap:4px; align-items:center;">
            <button type="button" class="btn btn-ghost btn-xs edit-log-btn" data-id="${log.id}" title="Edit Log">
              Edit
            </button>
            <button type="button" class="btn btn-ghost btn-xs text-danger delete-log-btn" data-id="${log.id}" title="Delete Log">
              Delete
            </button>
          </div>
        </td>
      </tr>
    `;
  }).join("");

  diaryTableBody.querySelectorAll(".edit-log-btn").forEach((btn) => {
    btn.addEventListener("click", () => handleEditLog(btn.dataset.id));
  });

  diaryTableBody.querySelectorAll(".delete-log-btn").forEach((btn) => {
    btn.addEventListener("click", () => handleDeleteLog(btn.dataset.id));
  });
}

function openLogModal(log = null) {
  if (!logModal) return;
  logForm.reset();

  if (log && log.id) {
    if (logModalTitle) logModalTitle.textContent = "Edit Class Diary Entry";
    if (modalLogId) modalLogId.value = log.id;
    if (modalLogDate) modalLogDate.value = log.date || getISTTodayIso();
    if (modalLogClass) modalLogClass.value = log.class || "";
    if (modalLogSubject) modalLogSubject.value = log.subject || "";
    if (modalLogBranch) modalLogBranch.value = log.branch || currentTeacher?.branch || "MAN";
    if (modalLogStartTime) modalLogStartTime.value = log.startTime || "09:00";
    if (modalLogEndTime) modalLogEndTime.value = log.endTime || "10:30";
    if (modalLogTopic) modalLogTopic.value = log.topic || "";
    if (modalLogNotes) modalLogNotes.value = log.notes || "";
  } else {
    if (logModalTitle) logModalTitle.textContent = "Record Class Diary Entry";
    if (modalLogId) modalLogId.value = "";
    if (modalLogDate) modalLogDate.value = log?.date || getISTTodayIso();
    if (modalLogClass) modalLogClass.value = log?.class || "";
    if (modalLogSubject) modalLogSubject.value = log?.subject || "";
    if (modalLogBranch) modalLogBranch.value = log?.branch || currentTeacher?.branch || "MAN";
    if (modalLogStartTime) modalLogStartTime.value = log?.startTime || "09:00";
    if (modalLogEndTime) modalLogEndTime.value = log?.endTime || "10:30";
    if (modalLogTopic) modalLogTopic.value = "";
    if (modalLogNotes) modalLogNotes.value = "";
  }

  updateCalculatedDuration();
  logModal.classList.add("active");
  modalLogTopic?.focus();
}

function closeLogModal() {
  if (logModal) logModal.classList.remove("active");
}

async function handleSaveLog(e) {
  e.preventDefault();
  const id = (modalLogId?.value || "").trim();
  const date = modalLogDate?.value || getISTTodayIso();
  const cls = (modalLogClass?.value || "").trim();
  const subject = (modalLogSubject?.value || "").trim();
  const branch = modalLogBranch?.value || currentTeacher?.branch || "MAN";
  const startTime = (modalLogStartTime?.value || "").trim();
  const endTime = (modalLogEndTime?.value || "").trim();
  const topic = (modalLogTopic?.value || "").trim();
  const notes = (modalLogNotes?.value || "").trim();

  if (!cls) return toast.error("Please choose a class.");
  if (!subject) return toast.error("Please enter a subject.");
  if (!topic) return toast.error("Please enter the topic covered.");

  const durationMinutes = calculateDurationMinutes(startTime, endTime);

  const payload = {
    teacherId: currentTeacher.id,
    teacherName: currentTeacher.name,
    date,
    class: cls,
    subject,
    branch,
    startTime,
    endTime,
    durationMinutes,
    topic,
    notes
  };

  setButtonLoading(saveLogBtn, true, "Saving...");

  try {
    if (id) {
      await updateClassLog(id, payload);
      const idx = allLogs.findIndex((l) => l.id === id);
      if (idx !== -1) allLogs[idx] = { ...allLogs[idx], ...payload };
      toast.success("Class diary entry updated.");
    } else {
      const newId = await createClassLog(payload);
      allLogs.unshift({ id: newId, ...payload });
      toast.success("Class diary entry recorded.");
    }

    closeLogModal();
    updateStats();
    renderTable();
  } catch (err) {
    console.error("Save Log Error:", err);
    toast.error(err.message || "Failed to save log entry.");
  } finally {
    setButtonLoading(saveLogBtn, false);
  }
}

function handleEditLog(id) {
  const log = allLogs.find((l) => l.id === id);
  if (!log) return;
  openLogModal(log);
}

async function handleDeleteLog(id) {
  const log = allLogs.find((l) => l.id === id);
  if (!log) return;

  const confirmed = await showConfirmModal({
    title: "Delete Diary Log?",
    message: `Are you sure you want to delete this diary log for Class ${log.class} (${log.subject}) on ${formatLogDate(log.date)}?`,
    confirmText: "Delete",
    confirmVariant: "danger"
  });

  if (!confirmed) return;

  try {
    await deleteClassLog(id);
    allLogs = allLogs.filter((l) => l.id !== id);
    updateStats();
    renderTable();
    toast.success("Log entry deleted.");
  } catch (err) {
    console.error("Delete Log Error:", err);
    toast.error("Failed to delete log.");
  }
}

function handleExportCSV() {
  if (allLogs.length === 0) {
    return toast.info("No class diary logs to export.");
  }
  const csvStr = exportClassLogsToCSV(allLogs);
  const filename = `SUCCESS_Faculty_Diary_${currentTeacher?.name?.replace(/\s+/g, "_")}_${getISTTodayIso()}.csv`;
  downloadCSV(filename, csvStr);
  toast.success("Class diary exported to CSV.");
}

