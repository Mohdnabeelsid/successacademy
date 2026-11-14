import { requireAuth } from "../services/auth-service.js";
import { renderSidebar } from "../components/sidebar.js";
import { listStudents } from "../services/student-service.js";
import { getStudentLogs } from "../services/studylog-service.js";
import {
  buildLeaderboard,
  toCSV,
  downloadCSV,
  downloadExcel,
  generateWhatsAppAttendanceLink
} from "../services/report-service.js";
import { getAttendanceReport } from "../services/attendance-service.js";
import { getAcademicYearRange, formatLogDate } from "../utils/date-time.js";
import { escapeHtml } from "../utils/exam-ui.js";
import {
  listExams,
  getAllExamMarks,
  getExamCompletionStatus,
  calcGrade
} from "../services/exam-service.js";

let currentLeaderboardRows = [];
let currentAttendanceRows = [];
let currentAttendanceTotalSessions = 0;
let currentExamAuditRows = [];
let currentMarksheetRows = [];
let allExamsData = [];
let allStudentsData = [];
let allMarksData = [];
let currentTab = "leaderboard";
let currentAdmin = null;

(async function init() {
  // Safety timeout to guarantee loader never hangs indefinitely
  setTimeout(() => {
    const loader = document.getElementById("page-loader");
    if (loader && !loader.classList.contains("done")) {
      loader.classList.add("done");
    }
  }, 2000);

  wireEvents();

  try {
    currentAdmin = await requireAuth("admin", "admin-login.html");
    const isAllBranch = !currentAdmin.branch || currentAdmin.branch === "ALL";
    const subTitle = isAllBranch ? "Admin (All Branches)" : `${currentAdmin.branch} Branch Admin`;
    renderSidebar("admin", "reports", { name: currentAdmin.name || currentAdmin.email, sub: subTitle });

    // Lock branch filters if restricted to a specific branch
    if (!isAllBranch) {
      const filterBranch = document.getElementById("filter-branch");
      if (filterBranch) {
        filterBranch.value = currentAdmin.branch;
        filterBranch.disabled = true;
      }
      const attFilterBranch = document.getElementById("att-filter-branch");
      if (attFilterBranch) {
        attFilterBranch.value = currentAdmin.branch;
        attFilterBranch.disabled = true;
      }
      const examFilterBranch = document.getElementById("exam-filter-branch");
      if (examFilterBranch) {
        examFilterBranch.value = currentAdmin.branch;
        examFilterBranch.disabled = true;
      }
    }

    // Set default academic year date range
    const acadRange = getAcademicYearRange();
    const startDateInput = document.getElementById("att-start-date");
    const endDateInput = document.getElementById("att-end-date");
    if (startDateInput && !startDateInput.value) {
      startDateInput.value = acadRange.startIso;
    }
    if (endDateInput && !endDateInput.value) {
      endDateInput.value = acadRange.endIso;
    }

    await refreshLeaderboard();
  } catch (err) {
    console.error("Reports refresh error:", err);
  } finally {
    document.getElementById("page-loader")?.classList.add("done");
  }
})();

async function refreshLeaderboard() {
  const branchEl = document.getElementById("filter-branch");
  const clsEl = document.getElementById("filter-class");
  const rankByEl = document.getElementById("rank-by");

  const branch = branchEl ? branchEl.value : "";
  const cls = clsEl ? clsEl.value : "";
  const rankBy = rankByEl ? rankByEl.value : "streak";

  let students = await listStudents({ branch, class: cls });

  const logsByStudentId = {};
  await Promise.all(
    students.map(async (s) => {
      logsByStudentId[s.id] = await getStudentLogs(s.id, 500);
    })
  );

  currentLeaderboardRows = buildLeaderboard(students, logsByStudentId, rankBy);
  renderLeaderboardTable(currentLeaderboardRows);
}

function renderLeaderboardTable(rows) {
  const body = document.getElementById("leaderboard-body");
  if (!body) return;
  if (!rows.length) {
    body.innerHTML = `<tr><td colspan="8"><div class="empty-state">No students match these filters.</div></td></tr>`;
    return;
  }
  body.innerHTML = rows
    .map(
      (r) => `<tr>
      <td><strong>#${r.rank}</strong></td>
      <td>${escapeHtml(r.name)}</td>
      <td>${escapeHtml(r.admissionNumber)}</td>
      <td>Class ${escapeHtml(r.class)}</td>
      <td>${escapeHtml(r.branch)}</td>
      <td><span class="badge badge-success">${r.streak} days</span></td>
      <td>${r.hours} hrs</td>
      <td>${r.activeCount}</td>
    </tr>`
    )
    .join("");
}

async function refreshAttendance() {
  const body = document.getElementById("attendance-report-body");
  if (body) {
    body.innerHTML = `<tr><td colspan="12"><div class="empty-state">Loading attendance data…</div></td></tr>`;
  }

  const branchEl = document.getElementById("att-filter-branch");
  const clsEl = document.getElementById("att-filter-class");
  const startDateEl = document.getElementById("att-start-date");
  const endDateEl = document.getElementById("att-end-date");

  const branch = branchEl ? branchEl.value : "";
  const cls = clsEl ? clsEl.value : "";
  const startDate = startDateEl ? startDateEl.value : "";
  const endDate = endDateEl ? endDateEl.value : "";

  try {
    const reportData = await getAttendanceReport({
      branch,
      class: cls,
      startDate,
      endDate
    });

    currentAttendanceRows = reportData.rows || [];
    currentAttendanceTotalSessions = reportData.totalSessions || 0;

    renderAttendanceView();
  } catch (err) {
    console.error("Attendance report fetch error:", err);
    if (body) {
      body.innerHTML = `<tr><td colspan="12"><div class="empty-state" style="color:var(--c-danger);">Error loading attendance report: ${escapeHtml(err.message)}</div></td></tr>`;
    }
  }
}

function renderAttendanceView() {
  const thresholdInput = document.getElementById("att-threshold");
  const threshold = parseFloat(thresholdInput?.value) || 75;
  const onlyLow = document.getElementById("att-only-low")?.checked || false;

  const totalStudents = currentAttendanceRows.length;
  const belowThresholdCount = currentAttendanceRows.filter(
    (r) => r.attendancePercentage < threshold
  ).length;

  const avgAttendance =
    totalStudents > 0
      ? (
          currentAttendanceRows.reduce((sum, r) => sum + r.attendancePercentage, 0) /
          totalStudents
        ).toFixed(1)
      : "0";

  // Update stat cards
  const statStudents = document.getElementById("att-stat-students");
  const statSessions = document.getElementById("att-stat-sessions");
  const statAvg = document.getElementById("att-stat-avg");
  const statLow = document.getElementById("att-stat-low");

  if (statStudents) statStudents.textContent = String(totalStudents);
  if (statSessions) statSessions.textContent = String(currentAttendanceTotalSessions);
  if (statAvg) statAvg.textContent = `${avgAttendance}%`;
  if (statLow) statLow.textContent = String(belowThresholdCount);

  // Filter rows if "Only < threshold" is checked
  const displayedRows = onlyLow
    ? currentAttendanceRows.filter((r) => r.attendancePercentage < threshold)
    : currentAttendanceRows;

  const body = document.getElementById("attendance-report-body");
  if (!body) return;

  if (displayedRows.length === 0) {
    body.innerHTML = `<tr><td colspan="12"><div class="empty-state">No students match these attendance criteria.</div></td></tr>`;
    return;
  }

  body.innerHTML = displayedRows
    .map((r) => {
      const isLow = r.attendancePercentage < threshold;
      const rowBg = isLow ? "background-color: rgba(239, 68, 68, 0.05);" : "";
      const badgeClass = isLow ? "badge badge-danger" : "badge badge-success";

      let actionHtml = `<span style="font-size:var(--fs-2xs); color:var(--c-text-muted);">Normal</span>`;
      if (isLow) {
        const waLink = generateWhatsAppAttendanceLink(r);
        if (waLink) {
          actionHtml = `<a href="${escapeHtml(waLink)}" target="_blank" rel="noopener noreferrer" class="btn btn-ghost btn-sm" style="color:var(--c-success, #16a34a); padding:3px 8px; font-size:var(--fs-xs); display:inline-flex; align-items:center; gap:4px;" title="Send WhatsApp alert to parent">
            💬 Alert
          </a>`;
        } else {
          actionHtml = `<span class="badge badge-neutral" style="font-size:var(--fs-2xs);">No Phone</span>`;
        }
      }

      return `<tr style="${rowBg}">
        <td><strong>${escapeHtml(r.admissionNumber || "—")}</strong></td>
        <td>
          <div style="font-weight:600;">${escapeHtml(r.name)}</div>
          ${r.parentName ? `<div style="font-size:var(--fs-2xs); color:var(--c-text-muted);">Parent: ${escapeHtml(r.parentName)}</div>` : ""}
        </td>
        <td>Class ${escapeHtml(r.class)}</td>
        <td>${escapeHtml(r.branch)}</td>
        <td style="text-align:right;">${r.totalSessions}</td>
        <td style="text-align:right;">${r.present}</td>
        <td style="text-align:right;">${r.late}</td>
        <td style="text-align:right;">${r.absent}</td>
        <td style="text-align:right;">${r.unmarked}</td>
        <td style="text-align:right;"><strong>${r.attended}</strong></td>
        <td style="text-align:right;"><span class="${badgeClass}">${r.attendancePercentage}%</span></td>
        <td style="text-align:center;">${actionHtml}</td>
      </tr>`;
    })
    .join("");
}

function exportAttendanceCSV() {
  const columns = [
    { key: "admissionNumber", label: "Admission Number" },
    { key: "name", label: "Student Name" },
    { key: "class", label: "Class" },
    { key: "branch", label: "Branch" },
    { key: "phone", label: "Phone" },
    { key: "parentName", label: "Parent Name" },
    { key: "totalSessions", label: "Total Sessions" },
    { key: "present", label: "Present" },
    { key: "late", label: "Late" },
    { key: "absent", label: "Absent" },
    { key: "unmarked", label: "Unmarked" },
    { key: "attended", label: "Attended" },
    { key: "attendancePercentage", label: "Attendance %" }
  ];
  const csv = toCSV(currentAttendanceRows, columns);
  downloadCSV("success-academy-attendance-report.csv", csv);
}

function exportAttendanceExcel() {
  downloadExcel("success-academy-attendance-report.xlsx", currentAttendanceRows, "Attendance Report");
}

function exportLeaderboardCSV() {
  const csv = toCSV(currentLeaderboardRows, [
    { key: "rank", label: "Rank" },
    { key: "name", label: "Name" },
    { key: "admissionNumber", label: "Admission Number" },
    { key: "class", label: "Class" },
    { key: "branch", label: "Branch" },
    { key: "streak", label: "Streak (days)" },
    { key: "hours", label: "Total Hours" },
    { key: "activeCount", label: "Logs Approved" }
  ]);
  downloadCSV("success-academy-leaderboard.csv", csv);
}

function exportLeaderboardExcel() {
  downloadExcel("success-academy-leaderboard.xlsx", currentLeaderboardRows, "Leaderboard");
}

async function refreshExamsReport() {
  const branchFilter = document.getElementById("exam-filter-branch")?.value || "";
  const classFilter = document.getElementById("exam-filter-class")?.value || "";
  const statusFilter = document.getElementById("exam-filter-status")?.value || "";

  try {
    const [exams, students, marks] = await Promise.all([
      listExams(),
      listStudents(),
      getAllExamMarks()
    ]);

    allExamsData = exams;
    allStudentsData = students;
    allMarksData = marks;

    // Filter exams
    let filteredExams = exams.filter((e) => {
      if (branchFilter && e.branch && e.branch !== branchFilter) return false;
      if (classFilter && String(e.class).replace(/^class\s*/i, "") !== String(classFilter).replace(/^class\s*/i, "")) return false;
      if (statusFilter && (e.status || "scheduled") !== statusFilter) return false;
      return true;
    });

    const marksByExam = {};
    marks.forEach((m) => {
      const eid = m.examId || m.exam_id;
      if (!marksByExam[eid]) marksByExam[eid] = [];
      marksByExam[eid].push(m);
    });

    let totalMissing = 0;
    let totalRosterSum = 0;
    let totalAccountedSum = 0;
    let publishedCount = 0;

    currentExamAuditRows = filteredExams.map((e) => {
      const roster = students.filter(
        (s) => String(s.class).replace(/^class\s*/i, "") === String(e.class).replace(/^class\s*/i, "") && !s.loginDisabled
      );
      const examMarks = marksByExam[e.id] || [];
      const comp = getExamCompletionStatus(e, examMarks, roster.length);

      totalMissing += comp.missingCount;
      totalRosterSum += comp.totalStudents;
      totalAccountedSum += comp.accountedCount;
      if (e.isPublished) publishedCount++;

      return {
        exam: e,
        comp,
        title: e.title,
        class: e.class,
        subject: e.subject,
        examDate: e.examDate,
        rosterCount: comp.totalStudents,
        gradedCount: comp.gradedCount,
        absentCount: comp.absentCount,
        missingCount: comp.missingCount,
        progressPct: comp.completionPercentage,
        status: e.status || "scheduled",
        isPublished: Boolean(e.isPublished)
      };
    });

    // Update Summary Cards
    const totalEl = document.getElementById("exam-stat-total");
    const pubEl = document.getElementById("exam-stat-published");
    const compEl = document.getElementById("exam-stat-completion");
    const missingEl = document.getElementById("exam-stat-missing");

    if (totalEl) totalEl.textContent = filteredExams.length;
    if (pubEl) pubEl.textContent = publishedCount;
    const overallCompPct = totalRosterSum > 0 ? Math.round((totalAccountedSum / totalRosterSum) * 100) : 0;
    if (compEl) compEl.textContent = `${overallCompPct}%`;
    if (missingEl) {
      missingEl.textContent = totalMissing;
      missingEl.style.color = totalMissing > 0 ? "var(--c-danger, #ef4444)" : "var(--c-success, #16a34a)";
    }

    // Render Section 1: Completion Audit Body
    const auditBody = document.getElementById("exam-completion-body");
    if (auditBody) {
      if (!currentExamAuditRows.length) {
        auditBody.innerHTML = `<tr><td colspan="11"><div class="empty-state">No examinations match the selected filters.</div></td></tr>`;
      } else {
        auditBody.innerHTML = currentExamAuditRows.map((r) => {
          const e = r.exam;
          const progressColor = r.comp.isComplete ? "#0FA15D" : (r.progressPct > 50 ? "#2563EB" : "#D97706");
          const statusBadge = `<span class="badge badge-ghost" style="text-transform:capitalize;">${escapeHtml(r.status)}</span>`;
          const pubTag = r.isPublished
            ? `<span style="display:inline-block; width:8px; height:8px; border-radius:50%; background:#0FA15D; margin-right:4px;" title="Published"></span>`
            : `<span style="display:inline-block; width:8px; height:8px; border-radius:50%; background:#9CA3AF; margin-right:4px;" title="Draft"></span>`;

          return `
            <tr>
              <td><strong>${escapeHtml(e.title)}</strong></td>
              <td>Class ${escapeHtml(e.class)}</td>
              <td><span class="badge badge-ghost">${escapeHtml(e.subject)}</span></td>
              <td>${formatLogDate(e.examDate)}</td>
              <td style="text-align:right;">${r.rosterCount}</td>
              <td style="text-align:right; font-weight:600;">${r.gradedCount}</td>
              <td style="text-align:right;">${r.absentCount}</td>
              <td style="text-align:right; font-weight:700; color:${r.missingCount > 0 ? 'var(--c-danger)' : 'var(--c-success)'};">
                ${r.missingCount}
              </td>
              <td style="text-align:center;">
                <div style="display:flex; align-items:center; gap:6px; justify-content:center;">
                  <div style="width:50px; height:6px; background:#E5E7EB; border-radius:3px; overflow:hidden;">
                    <div style="width:${r.progressPct}%; height:100%; background:${progressColor};"></div>
                  </div>
                  <span style="font-size:11px; font-weight:700; color:${progressColor};">${r.progressPct}%</span>
                </div>
              </td>
              <td style="text-align:center;">
                <div style="display:inline-flex; align-items:center;">
                  ${pubTag} ${statusBadge}
                </div>
              </td>
              <td style="text-align:right;">
                <a href="admin-exams.html" class="btn btn-ghost btn-sm" style="color:var(--c-primary); font-size:11px; padding:3px 8px;">
                  Manage Marks
                </a>
              </td>
            </tr>
          `;
        }).join("");
      }
    }

    // Render Section 2: Consolidated Class Marksheet
    renderConsolidatedMarksheet(classFilter, branchFilter);
  } catch (err) {
    console.error("Error refreshing exams report:", err);
  }
}

function renderConsolidatedMarksheet(classFilter, branchFilter) {
  const thead = document.getElementById("marksheet-table-head");
  const tbody = document.getElementById("marksheet-table-body");
  const badge = document.getElementById("marksheet-class-badge");
  if (!thead || !tbody) return;

  if (!classFilter) {
    if (badge) badge.textContent = "Select a Class Above";
    thead.innerHTML = `<tr><th>Roll / Adm</th><th>Student Name</th><th style="text-align:center;">Select Class Above</th></tr>`;
    tbody.innerHTML = `<tr><td colspan="3"><div class="empty-state">Select a class from the filter bar above to view the consolidated marksheet.</div></td></tr>`;
    currentMarksheetRows = [];
    return;
  }

  if (badge) badge.textContent = `Class ${classFilter} Marksheet`;

  let classStudents = allStudentsData.filter(
    (s) => String(s.class).replace(/^class\s*/i, "") === String(classFilter).replace(/^class\s*/i, "") && !s.loginDisabled
  );
  if (branchFilter) {
    classStudents = classStudents.filter((s) => s.branch === branchFilter);
  }

  const classExams = allExamsData.filter(
    (e) => String(e.class).replace(/^class\s*/i, "") === String(classFilter).replace(/^class\s*/i, "")
  );

  const subjects = Array.from(new Set(classExams.map((e) => e.subject).filter((s) => s && s !== "All Subjects")));

  if (!classStudents.length) {
    thead.innerHTML = `<tr><th>Roll / Adm</th><th>Student Name</th></tr>`;
    tbody.innerHTML = `<tr><td colspan="2"><div class="empty-state">No active students registered in Class ${escapeHtml(classFilter)}.</div></td></tr>`;
    currentMarksheetRows = [];
    return;
  }

  if (!subjects.length) {
    thead.innerHTML = `<tr><th>Roll / Adm</th><th>Student Name</th></tr>`;
    tbody.innerHTML = `<tr><td colspan="2"><div class="empty-state">No subject examinations scheduled for Class ${escapeHtml(classFilter)}.</div></td></tr>`;
    currentMarksheetRows = [];
    return;
  }

  const subjectHeaders = subjects.map((subj) => `<th style="text-align:right;">${escapeHtml(subj)}</th>`).join("");
  thead.innerHTML = `
    <tr>
      <th style="width:12%;">Roll / Adm</th>
      <th style="width:24%;">Student Name</th>
      ${subjectHeaders}
      <th style="text-align:right; width:12%;">Grand Total</th>
      <th style="text-align:right; width:10%;">Percentage</th>
      <th style="text-align:center; width:10%;">Grade</th>
      <th style="text-align:center; width:10%;">Result</th>
    </tr>
  `;

  const markMap = {};
  allMarksData.forEach((m) => {
    const sId = m.studentId || m.student_id;
    const subj = m.subject || "";
    markMap[`${sId}::${subj}`] = m;
  });

  currentMarksheetRows = classStudents.map((s) => {
    let grandTotal = 0;
    let maxTotal = 0;
    let anyFailed = false;
    let anyAbsent = false;
    let subjectsRecorded = 0;

    const subjectScores = {};

    subjects.forEach((subj) => {
      const mark = markMap[`${s.id}::${subj}`];
      const exam = classExams.find((e) => e.subject === subj);
      const max = mark ? Number(mark.maxMarks || mark.max_marks || 100) : (exam ? Number(exam.maxMarks || 100) : 100);
      const pass = exam ? Number(exam.passingMarks || 35) : 35;

      if (mark?.isAbsent) {
        anyAbsent = true;
        maxTotal += max;
        subjectScores[subj] = "ABS";
      } else if (mark && mark.marksObtained !== null && mark.marksObtained !== undefined) {
        const score = Number(mark.marksObtained);
        grandTotal += score;
        maxTotal += max;
        subjectsRecorded++;
        if (score < pass) anyFailed = true;
        subjectScores[subj] = score;
      } else {
        subjectScores[subj] = "—";
      }
    });

    const pct = maxTotal > 0 ? Number(((grandTotal / maxTotal) * 100).toFixed(1)) : 0;
    const gradeObj = calcGrade(grandTotal, maxTotal > 0 ? maxTotal : 100);

    let status = "PASSED";
    if (anyAbsent && subjectsRecorded === 0) status = "ABSENT";
    else if (anyAbsent) status = "INCOMPLETE";
    else if (anyFailed) status = "FAILED";
    else if (subjectsRecorded === 0) status = "UNGRADED";

    return {
      student: s,
      admissionNumber: s.admissionNumber || "—",
      name: s.name,
      class: s.class,
      branch: s.branch,
      subjectScores,
      grandTotal,
      maxTotal,
      percentage: pct,
      grade: gradeObj.grade,
      status
    };
  });

  currentMarksheetRows.sort((a, b) => b.grandTotal - a.grandTotal);

  tbody.innerHTML = currentMarksheetRows.map((r, idx) => {
    const s = r.student;
    const scoresCells = subjects.map((subj) => {
      const val = r.subjectScores[subj];
      const isAbsent = val === "ABS";
      return `<td style="text-align:right; font-weight:600; color:${isAbsent ? 'var(--c-danger)' : 'var(--c-dark)'};">${val}</td>`;
    }).join("");

    const statusBadge = r.status === "PASSED"
      ? `<span class="badge badge-success" style="font-size:11px;">PASS</span>`
      : `<span class="badge badge-danger" style="font-size:11px;">${r.status}</span>`;

    return `
      <tr>
        <td><strong>${escapeHtml(s.admissionNumber || `R-${idx + 1}`)}</strong></td>
        <td>
          <div style="font-weight:700;">${escapeHtml(s.name)}</div>
          <div style="font-size:11px; color:var(--c-text-muted);">Rank #${idx + 1}</div>
        </td>
        ${scoresCells}
        <td style="text-align:right; font-weight:800; color:var(--c-primary);">${r.grandTotal} / ${r.maxTotal}</td>
        <td style="text-align:right; font-weight:700;">${r.percentage}%</td>
        <td style="text-align:center;"><span class="badge" style="background:#0FA15D18; color:#0FA15D; font-weight:800;">${r.grade}</span></td>
        <td style="text-align:center;">${statusBadge}</td>
      </tr>
    `;
  }).join("");
}

function exportExamAuditCSV() {
  const columns = [
    { key: "title", label: "Exam Title" },
    { key: "class", label: "Class" },
    { key: "subject", label: "Subject" },
    { key: "examDate", label: "Exam Date" },
    { key: "rosterCount", label: "Total Students" },
    { key: "gradedCount", label: "Graded" },
    { key: "absentCount", label: "Absent" },
    { key: "missingCount", label: "Missing" },
    { key: "progressPct", label: "Completion (%)" },
    { key: "status", label: "Status" },
    { key: "isPublished", label: "Published" }
  ];
  const csv = toCSV(currentExamAuditRows, columns);
  downloadCSV("success-academy-exam-completion-audit.csv", csv);
}

function exportMarksheetExcel() {
  if (!currentMarksheetRows.length) {
    exportExamAuditCSV();
    return;
  }
  const rows = currentMarksheetRows.map((r, idx) => {
    const flat = {
      "Rank": idx + 1,
      "Admission No": r.admissionNumber,
      "Student Name": r.name,
      "Class": r.class,
      "Branch": r.branch,
      ...r.subjectScores,
      "Grand Total": r.grandTotal,
      "Max Marks": r.maxTotal,
      "Percentage (%)": r.percentage,
      "Grade": r.grade,
      "Result": r.status
    };
    return flat;
  });
  downloadExcel("success-academy-consolidated-marksheet.xlsx", rows, "Class Marksheet");
}

function wireEvents() {
  // Tab Switching
  const tabLeaderboardBtn = document.getElementById("tab-leaderboard-btn");
  const tabAttendanceBtn = document.getElementById("tab-attendance-btn");
  const tabExamsBtn = document.getElementById("tab-exams-btn");
  const paneLeaderboard = document.getElementById("pane-leaderboard");
  const paneAttendance = document.getElementById("pane-attendance");
  const paneExams = document.getElementById("pane-exams");

  function switchTab(tab) {
    currentTab = tab;
    tabLeaderboardBtn?.classList.toggle("active", tab === "leaderboard");
    tabLeaderboardBtn?.setAttribute("aria-selected", String(tab === "leaderboard"));
    tabAttendanceBtn?.classList.toggle("active", tab === "attendance");
    tabAttendanceBtn?.setAttribute("aria-selected", String(tab === "attendance"));
    tabExamsBtn?.classList.toggle("active", tab === "exams");
    tabExamsBtn?.setAttribute("aria-selected", String(tab === "exams"));

    if (paneLeaderboard) paneLeaderboard.style.display = tab === "leaderboard" ? "" : "none";
    if (paneAttendance) paneAttendance.style.display = tab === "attendance" ? "" : "none";
    if (paneExams) paneExams.style.display = tab === "exams" ? "" : "none";

    if (tab === "attendance" && currentAttendanceRows.length === 0) {
      refreshAttendance();
    } else if (tab === "exams" && currentExamAuditRows.length === 0) {
      refreshExamsReport();
    }
  }

  tabLeaderboardBtn?.addEventListener("click", () => switchTab("leaderboard"));
  tabAttendanceBtn?.addEventListener("click", () => switchTab("attendance"));
  tabExamsBtn?.addEventListener("click", () => switchTab("exams"));

  // Leaderboard filters
  ["filter-branch", "filter-class", "rank-by"].forEach((id) =>
    document.getElementById(id)?.addEventListener("change", refreshLeaderboard)
  );

  // Attendance filters
  ["att-filter-branch", "att-filter-class", "att-start-date", "att-end-date"].forEach((id) =>
    document.getElementById(id)?.addEventListener("change", refreshAttendance)
  );

  document.getElementById("att-threshold")?.addEventListener("input", renderAttendanceView);
  document.getElementById("att-only-low")?.addEventListener("change", renderAttendanceView);

  // Exam Report filters
  ["exam-filter-branch", "exam-filter-class", "exam-filter-status"].forEach((id) =>
    document.getElementById(id)?.addEventListener("change", refreshExamsReport)
  );

  // Topbar exports (active tab aware)
  document.getElementById("export-csv-btn")?.addEventListener("click", () => {
    if (currentTab === "leaderboard") exportLeaderboardCSV();
    else if (currentTab === "attendance") exportAttendanceCSV();
    else exportExamAuditCSV();
  });

  document.getElementById("export-excel-btn")?.addEventListener("click", () => {
    if (currentTab === "leaderboard") exportLeaderboardExcel();
    else if (currentTab === "attendance") exportAttendanceExcel();
    else exportMarksheetExcel();
  });

  // Dedicated Attendance exports
  document.getElementById("export-att-csv-btn")?.addEventListener("click", exportAttendanceCSV);
  document.getElementById("export-att-excel-btn")?.addEventListener("click", exportAttendanceExcel);

  // Dedicated Exam exports
  document.getElementById("export-exam-audit-btn")?.addEventListener("click", exportExamAuditCSV);
  document.getElementById("export-marksheet-excel-btn")?.addEventListener("click", exportMarksheetExcel);
}
