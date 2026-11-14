/**
 * SUCCESS ACADEMY — Teacher Exams & Marks Entry Controller
 */

import { requireAuth } from "../services/auth-service.js";
import { renderSidebar } from "../components/sidebar.js";
import { toast } from "../components/toast.js";
import { setButtonLoading } from "../utils/ui-helpers.js";
import { listStudents } from "../services/student-service.js";
import {
  listExams,
  createExam,
  getExamMarksForExam,
  bulkSaveExamMarks,
  finalizeExamMarks,
  generateStudentExamMarkWhatsAppUrl,
  generateClassExamSummaryWhatsAppUrl
} from "../services/exam-service.js";
import { createTimetableEntry } from "../services/timetable-service.js";
import { getISTTodayIso } from "../utils/date-time.js";
import { calculateGrade, renderGradeBadge } from "../services/grading-service.js";

let currentTeacher = null;
let allExams = [];
let selectedExam = null;
let currentStudents = [];
let marksData = {}; // { [studentId]: { id, marksObtained, isAbsent, remarks } }
let studentSearchQuery = "";

// DOM References
const branchMetaLabel = document.getElementById("branch-meta-label");
const selectExam = document.getElementById("select-exam");
const selectSubject = document.getElementById("select-subject");
const examMaxMarksDisplay = document.getElementById("exam-max-marks-display");
const examPassMarksDisplay = document.getElementById("exam-pass-marks-display");
const loadExamStudentsBtn = document.getElementById("load-exam-students-btn");
const studentsCountBadge = document.getElementById("students-count-badge");
const examStatusBadge = document.getElementById("exam-status-badge");
const examLockedNotice = document.getElementById("exam-locked-notice");
const examStudentSearchInput = document.getElementById("exam-student-search-input");
const examMarksTableBody = document.getElementById("exam-marks-table-body");
const saveDraftMarksBtn = document.getElementById("save-draft-marks-btn");
const finalizeMarksBtn = document.getElementById("finalize-marks-btn");
const shareClassExamSummaryBtn = document.getElementById("share-class-exam-summary-btn");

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

    renderSidebar("teacher", "exams", {
      name: teacher.name || "Faculty",
      sub: subLabel
    });

    if (branchMetaLabel) {
      branchMetaLabel.textContent = teacherBranch === "ALL"
        ? "All Campuses · Enter, evaluate & finalize examination marks"
        : `${teacherBranch} Campus · Enter, evaluate & finalize examination marks`;
    }

    await loadExamsList();
  } catch (err) {
    console.error("Teacher Exams Init Error:", err);
    toast.error("Failed to load exams portal.");
  } finally {
    const loader = document.getElementById("page-loader");
    if (loader) loader.classList.add("done");
  }
})();

function wireEvents() {
  if (selectExam) {
    selectExam.addEventListener("change", handleExamSelectChange);
  }
  if (loadExamStudentsBtn) {
    loadExamStudentsBtn.addEventListener("click", loadStudentsAndMarks);
  }
  if (examStudentSearchInput) {
    examStudentSearchInput.addEventListener("input", (e) => {
      studentSearchQuery = e.target.value.trim().toLowerCase();
      renderTable();
    });
  }
  if (saveDraftMarksBtn) {
    saveDraftMarksBtn.addEventListener("click", () => handleSaveMarks(false));
  }
  if (finalizeMarksBtn) {
    finalizeMarksBtn.addEventListener("click", () => handleSaveMarks(true));
  }
  if (shareClassExamSummaryBtn) {
    shareClassExamSummaryBtn.addEventListener("click", handleShareClassExamSummary);
  }

  // Create Exam Modal
  const createExamModal = document.getElementById("create-exam-modal");
  document.getElementById("open-create-exam-btn")?.addEventListener("click", () => {
    const today = getISTTodayIso();
    const dateInput = document.getElementById("new-exam-date");
    if (dateInput) {
      dateInput.value = today;
      dateInput.min = today;
    }
    const branchInput = document.getElementById("new-exam-branch");
    if (branchInput && currentTeacher?.branch && currentTeacher.branch !== "ALL") {
      branchInput.value = currentTeacher.branch;
    }
    const subjectInput = document.getElementById("new-exam-subject");
    if (subjectInput && Array.isArray(currentTeacher?.subjects) && currentTeacher.subjects.length > 0) {
      subjectInput.value = currentTeacher.subjects[0];
    }
    createExamModal?.classList.add("active");
  });

  document.getElementById("close-create-exam-modal-btn")?.addEventListener("click", () => {
    createExamModal?.classList.remove("active");
  });
  document.getElementById("cancel-create-exam-btn")?.addEventListener("click", () => {
    createExamModal?.classList.remove("active");
  });
  createExamModal?.addEventListener("click", (e) => {
    if (e.target === createExamModal) createExamModal.classList.remove("active");
  });

  document.getElementById("create-exam-form")?.addEventListener("submit", handleCreateExam);
}

async function handleCreateExam(e) {
  e.preventDefault();
  const saveBtn = document.getElementById("save-create-exam-btn");
  setButtonLoading(saveBtn, true, "Creating…");

  try {
    const title = document.getElementById("new-exam-title").value.trim();
    const cls = document.getElementById("new-exam-class").value;
    const branch = document.getElementById("new-exam-branch").value;
    const subject = document.getElementById("new-exam-subject").value.trim();
    const examDate = document.getElementById("new-exam-date").value;
    const startTime = document.getElementById("new-exam-start-time").value;
    const durationMinutes = Number(document.getElementById("new-exam-duration").value) || 60;
    const maxMarks = Number(document.getElementById("new-exam-max-marks").value) || 50;
    const passMarks = Number(document.getElementById("new-exam-pass-marks").value) || 18;
    const instructions = document.getElementById("new-exam-instructions").value.trim();

    if (!title || !cls || !subject || !examDate || !startTime) {
      toast.error("Please fill in all required fields.");
      setButtonLoading(saveBtn, false, "Create Examination");
      return;
    }

    const newExam = await createExam({
      title,
      class: cls,
      branch,
      subject,
      examDate,
      startTime,
      durationMinutes,
      maxMarks,
      passingMarks: passMarks,
      instructions,
      status: "scheduled",
      isPublished: true,
      createdBy: currentTeacher?.id || null
    });

    // Also register on timetable so it displays to students, teachers, and admins
    try {
      await createTimetableEntry({
        branch,
        class: cls,
        date: examDate,
        startTime,
        sessionType: "Exam",
        subject,
        title,
        description: instructions,
        teacherId: currentTeacher?.id || null,
        teacherName: currentTeacher?.name || "",
        createdBy: currentTeacher?.id || null
      });
    } catch (_ttErr) {
      console.warn("Could not auto-add timetable entry for exam:", _ttErr);
    }

    toast.success("Examination created and scheduled successfully!");
    document.getElementById("create-exam-modal")?.classList.remove("active");

    await loadExamsList(newExam?.id);
  } catch (err) {
    console.error("Create Exam Error:", err);
    toast.error(err.message || "Failed to create examination.");
  } finally {
    setButtonLoading(saveBtn, false, "Create Examination");
  }
}

async function loadExamsList(selectedExamId = null) {
  try {
    const exams = await listExams();
    const teacherBranch = currentTeacher?.branch;
    const teacherClasses = Array.isArray(currentTeacher?.classes) ? currentTeacher.classes : [];

    allExams = (exams || []).filter((e) => {
      // 1. Branch filter
      if (teacherBranch && teacherBranch !== "ALL" && e.branch && e.branch !== "ALL" && e.branch !== teacherBranch) {
        return false;
      }
      // 2. Class filter (if teacher has explicit class assignments)
      if (teacherClasses.length > 0 && e.class) {
        const normExamCls = String(e.class).replace(/^Class\s*/i, "").trim().toLowerCase();
        const hasClass = teacherClasses.some((tc) => String(tc).replace(/^Class\s*/i, "").trim().toLowerCase() === normExamCls);
        if (!hasClass) return false;
      }
      return true;
    });

    if (selectExam) {
      if (allExams.length === 0) {
        selectExam.innerHTML = '<option value="">No examinations found for your classes</option>';
      } else {
        selectExam.innerHTML = '<option value="">Choose an exam...</option>' +
          allExams.map((e) => {
            const statusLabel = e.status === "completed" ? " [Finalized]" : "";
            const isSel = selectedExamId && e.id === selectedExamId ? "selected" : "";
            return `<option value="${e.id}" ${isSel}>Class ${escapeHtml(e.class)} — ${escapeHtml(e.title || e.name || "Exam")} (${escapeHtml(e.subject)})${statusLabel}</option>`;
          }).join("");
      }

      if (selectedExamId) {
        selectExam.value = selectedExamId;
        handleExamSelectChange();
      }
    }
  } catch (err) {
    console.error("Load Exams Error:", err);
    toast.error("Could not fetch exams list.");
  }
}

function handleExamSelectChange() {
  const id = selectExam?.value;
  selectedExam = allExams.find((e) => e.id === id) || null;

  if (selectedExam) {
    if (selectSubject) selectSubject.value = selectedExam.subject || "";
    if (examMaxMarksDisplay) examMaxMarksDisplay.value = `${selectedExam.maxMarks || 100} Marks`;
    if (examPassMarksDisplay) examPassMarksDisplay.value = `${selectedExam.passMarks || 35} Marks`;
    updateExamStatusUI();
    loadStudentsAndMarks();
  } else {
    if (selectSubject) selectSubject.value = "";
    if (examMaxMarksDisplay) examMaxMarksDisplay.value = "";
    if (examPassMarksDisplay) examPassMarksDisplay.value = "";
    if (examStatusBadge) examStatusBadge.style.display = "none";
    if (examLockedNotice) examLockedNotice.style.display = "none";
    currentStudents = [];
    renderTable();
  }
}

function updateExamStatusUI() {
  if (!selectedExam) return;

  const isCompleted = selectedExam.status === "completed";

  if (examStatusBadge) {
    examStatusBadge.style.display = "inline-block";
    if (isCompleted) {
      examStatusBadge.textContent = "✓ Finalized & Locked";
      examStatusBadge.className = "badge badge-success";
    } else {
      examStatusBadge.textContent = "Draft / In Progress";
      examStatusBadge.className = "badge badge-warning";
    }
  }

  if (examLockedNotice) {
    examLockedNotice.style.display = isCompleted ? "block" : "none";
  }

  if (finalizeMarksBtn) {
    if (isCompleted) {
      finalizeMarksBtn.textContent = "✓ Finalized";
      finalizeMarksBtn.disabled = true;
    } else {
      finalizeMarksBtn.textContent = "Finalize & Submit";
      finalizeMarksBtn.disabled = false;
    }
  }
}

async function loadStudentsAndMarks() {
  if (!selectedExam) return;

  setButtonLoading(loadExamStudentsBtn, true, "Loading...");

  try {
    const targetBranch = (selectedExam.branch && selectedExam.branch !== "ALL")
      ? selectedExam.branch
      : (currentTeacher?.branch || "ALL");

    const [students, existingMarks] = await Promise.all([
      listStudents({
        class: selectedExam.class,
        branch: targetBranch
      }),
      getExamMarksForExam(selectedExam.id)
    ]);

    currentStudents = (students || []).filter((s) => !s.loginDisabled);

    // Build marks mapping
    const existingMap = {};
    (existingMarks || []).forEach((m) => {
      existingMap[m.studentId] = m;
    });

    marksData = {};
    currentStudents.forEach((s) => {
      const existing = existingMap[s.id];
      marksData[s.id] = {
        id: existing?.id || null,
        marksObtained: existing?.marksObtained ?? (existing?.score ?? null),
        isAbsent: existing?.isAbsent ?? false,
        remarks: existing?.remarks || ""
      };
    });

    if (studentsCountBadge) {
      studentsCountBadge.textContent = `${currentStudents.length} Students`;
    }

    renderTable();
  } catch (err) {
    console.error("Load Students & Marks Error:", err);
    toast.error("Could not load student roster.");
  } finally {
    setButtonLoading(loadExamStudentsBtn, false);
  }
}

function getGradeBadgeHtml(score, maxMarks, isAbsent = false) {
  if (isAbsent) {
    return `<span class="badge" style="background:#FEE2E2; color:#B91C1C; font-weight:700;">ABSENT</span>`;
  }
  if (score === null || score === undefined || score === "" || isNaN(score)) {
    return `<span class="badge badge-ghost" style="color:var(--c-text-muted);">—</span>`;
  }
  const result = calculateGrade(Number(score), Number(maxMarks) || 100);
  return renderGradeBadge(result);
}

function getFilteredStudents() {
  if (!studentSearchQuery) return currentStudents;
  return currentStudents.filter((s) => {
    const name = (s.name || "").toLowerCase();
    const adm = (s.admissionNumber || "").toLowerCase();
    const phone = (s.phone || "").toLowerCase();
    return name.includes(studentSearchQuery) || adm.includes(studentSearchQuery) || phone.includes(studentSearchQuery);
  });
}

function renderTable() {
  if (!examMarksTableBody) return;

  if (!selectedExam) {
    examMarksTableBody.innerHTML = `
      <tr>
        <td colspan="7" style="text-align:center; padding:36px; color:var(--c-text-muted);">
          Select an examination above and click <strong>Load Students</strong> to enter marks.
        </td>
      </tr>
    `;
    return;
  }

  const visibleStudents = getFilteredStudents();

  if (currentStudents.length === 0) {
    examMarksTableBody.innerHTML = `
      <tr>
        <td colspan="7" style="text-align:center; padding:36px; color:var(--c-text-muted);">
          No enrolled students found for Class ${escapeHtml(selectedExam.class)}.
        </td>
      </tr>
    `;
    return;
  }

  if (visibleStudents.length === 0) {
    examMarksTableBody.innerHTML = `
      <tr>
        <td colspan="7" style="text-align:center; padding:24px; color:var(--c-text-muted);">
          No students match search filter "<strong>${escapeHtml(studentSearchQuery)}</strong>".
        </td>
      </tr>
    `;
    return;
  }

  const isLocked = selectedExam.status === "completed";
  const maxMarks = Number(selectedExam.maxMarks) || 100;

  examMarksTableBody.innerHTML = visibleStudents.map((s, idx) => {
    const data = marksData[s.id] || { marksObtained: null, isAbsent: false };
    const val = data.marksObtained !== null && data.marksObtained !== undefined ? data.marksObtained : "";
    const isAbsentChecked = data.isAbsent ? "checked" : "";
    const gradeHtml = getGradeBadgeHtml(val, maxMarks, data.isAbsent);

    return `
      <tr data-student-id="${s.id}">
        <td>${idx + 1}</td>
        <td>
          <div style="font-weight:700; color:var(--c-text); font-size:13px;">${escapeHtml(s.name)}</div>
          <div style="font-size:11px; color:var(--c-text-muted);">${escapeHtml(s.phone || 'No phone')}</div>
        </td>
        <td>
          <span style="font-family:monospace; font-weight:700; font-size:12px;">${escapeHtml(s.admissionNumber)}</span>
        </td>
        <td style="text-align:center;">
          <input type="number" step="0.5" min="0" max="${maxMarks}" class="mark-input" data-id="${s.id}" value="${val}" ${data.isAbsent || isLocked ? 'disabled' : ''} placeholder="0–${maxMarks}">
        </td>
        <td style="text-align:center;">
          <input type="checkbox" class="absent-check" data-id="${s.id}" ${isAbsentChecked} ${isLocked ? 'disabled' : ''} title="Mark as Absent">
        </td>
        <td style="text-align:center;" id="grade-cell-${s.id}">
          ${gradeHtml}
        </td>
        <td style="text-align:right;">
          <button type="button" class="btn btn-ghost btn-xs send-wa-btn" data-id="${s.id}" title="Share Result on WhatsApp" style="color:#0FA15D;">
            📲 Share
          </button>
        </td>
      </tr>
    `;
  }).join("");

  // Attach mark input events
  examMarksTableBody.querySelectorAll(".mark-input").forEach((inp) => {
    inp.addEventListener("input", (e) => {
      const id = e.target.dataset.id;
      const rawVal = e.target.value.trim();
      const numVal = rawVal === "" ? null : parseFloat(rawVal);

      if (numVal !== null && numVal > maxMarks) {
        toast.error(`Marks cannot exceed ${maxMarks}!`);
        e.target.value = maxMarks;
        marksData[id].marksObtained = maxMarks;
      } else if (numVal !== null && numVal < 0) {
        toast.error("Marks cannot be negative.");
        e.target.value = 0;
        marksData[id].marksObtained = 0;
      } else {
        marksData[id].marksObtained = numVal;
      }

      const gradeCell = document.getElementById(`grade-cell-${id}`);
      if (gradeCell) {
        gradeCell.innerHTML = getGradeBadgeHtml(marksData[id].marksObtained, maxMarks, marksData[id].isAbsent);
      }
    });
  });

  // Attach absent checkbox events
  examMarksTableBody.querySelectorAll(".absent-check").forEach((chk) => {
    chk.addEventListener("change", (e) => {
      const id = e.target.dataset.id;
      const isAbsent = e.target.checked;
      marksData[id].isAbsent = isAbsent;

      const markInp = examMarksTableBody.querySelector(`.mark-input[data-id="${id}"]`);
      const gradeCell = document.getElementById(`grade-cell-${id}`);

      if (markInp) {
        markInp.disabled = isAbsent || isLocked;
        if (isAbsent) markInp.value = "";
      }

      if (gradeCell) {
        gradeCell.innerHTML = getGradeBadgeHtml(marksData[id].marksObtained, maxMarks, isAbsent);
      }
    });
  });

  // Attach individual WhatsApp share button events
  examMarksTableBody.querySelectorAll(".send-wa-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.id;
      const student = currentStudents.find((s) => s.id === id);
      const markEntry = marksData[id] || {};
      if (!student || !selectedExam) return;

      const url = generateStudentExamMarkWhatsAppUrl(student, selectedExam, {
        score: markEntry.marksObtained,
        marksObtained: markEntry.marksObtained,
        isAbsent: markEntry.isAbsent
      });

      if (url) {
        window.open(url, "_blank");
      } else {
        toast.error("Could not generate WhatsApp link. Ensure student phone number is valid.");
      }
    });
  });
}

async function handleSaveMarks(isFinalize = false) {
  if (!selectedExam) return toast.error("Please select an examination first.");
  if (currentStudents.length === 0) return toast.error("No students to save.");

  const btn = isFinalize ? finalizeMarksBtn : saveDraftMarksBtn;
  setButtonLoading(btn, true, isFinalize ? "Submitting..." : "Saving Draft...");

  try {
    const maxMarks = Number(selectedExam.maxMarks) || 100;

    const records = currentStudents.map((s) => {
      const data = marksData[s.id] || {};
      const score = data.isAbsent ? null : (data.marksObtained !== null && data.marksObtained !== undefined && data.marksObtained !== "" ? Number(data.marksObtained) : null);
      const gradeResult = calculateGrade(score, maxMarks, { isAbsent: Boolean(data.isAbsent) });
      const grade = gradeResult?.grade || "";

      return {
        id: data.id || undefined,
        examId: selectedExam.id,
        studentId: s.id,
        class: selectedExam.class,
        subject: selectedExam.subject,
        marksObtained: score,
        maxMarks,
        grade,
        isAbsent: Boolean(data.isAbsent),
        status: isFinalize ? "finalized" : "draft",
        remarks: isFinalize ? "Finalized by Faculty" : "Draft saved by Faculty"
      };
    });

    await bulkSaveExamMarks(selectedExam.id, records, {
      status: isFinalize ? "finalized" : "draft",
      enteredBy: currentTeacher?.name || "Faculty"
    });

    if (isFinalize) {
      await finalizeExamMarks(selectedExam.id, {
        verifiedBy: currentTeacher?.name || "Faculty"
      });
      selectedExam.status = "completed";
      updateExamStatusUI();
      renderTable();
    }

    toast.success(isFinalize ? "Exam marks finalized and submitted successfully!" : "Draft marks saved successfully.");
  } catch (err) {
    console.error("Save Marks Error:", err);
    toast.error(err.message || "Failed to save marks.");
  } finally {
    setButtonLoading(btn, false);
  }
}

function handleShareClassExamSummary() {
  if (!selectedExam) {
    return toast.error("Please select an examination first.");
  }
  if (currentStudents.length === 0) {
    return toast.error("No student marks available to summarize.");
  }

  const marksList = currentStudents.map((s) => {
    const data = marksData[s.id] || {};
    return {
      studentId: s.id,
      marksObtained: data.marksObtained,
      isAbsent: Boolean(data.isAbsent)
    };
  });

  const url = generateClassExamSummaryWhatsAppUrl(selectedExam, marksList);
  if (url) {
    window.open(url, "_blank");
  } else {
    toast.error("Could not generate class summary WhatsApp URL.");
  }
}
