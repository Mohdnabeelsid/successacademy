import { requireAuth } from "../services/auth-service.js";
import { renderSidebar } from "../components/sidebar.js";
import { toast } from "../components/toast.js";
import { listStudents, normalizeBranch } from "../services/student-service.js";
import { getAllLogs, LOG_STATUS, calcStreak } from "../services/studylog-service.js";
import { formatISTFullDate, getISTWeekRange, getISTTodayIso } from "../utils/date-time.js";
// Fix #9: import escapeHtml to prevent XSS when rendering student names/subjects into innerHTML
import { escapeHtml } from "../utils/exam-ui.js";
import { getTodayAttendanceSummary } from "../services/attendance-service.js";

let allStudents = [];
let allLogs = [];

(async function init() {
  setTimeout(() => {
    const loader = document.getElementById("page-loader");
    if (loader && !loader.classList.contains("done")) {
      loader.classList.add("done");
    }
  }, 2000);

  try {
    const admin = await requireAuth("admin", "admin-login.html");
    renderSidebar("admin", "dashboard", { name: admin.name || admin.email, sub: "Branch Admin" });

    document.getElementById("today-label").textContent = formatISTFullDate();

    // Branch context
    const isAllBranch = !admin.branch || admin.branch === "ALL" || admin.branch === "";
    const branch = isAllBranch ? null : admin.branch;
    const branchName = isAllBranch ? "All Campuses" : (branch === "ALP" ? "Alappuzha Campus" : "Mannancherry Campus");
    const branchEl = document.getElementById("att-summary-branch");
    if (branchEl) branchEl.textContent = branchName;

    const [studentsResult, logsResult, attSummaryResult] = await Promise.allSettled([
      listStudents({}).catch((e) => {
        console.warn("Failed to load students:", e);
        return [];
      }),
      getAllLogs().catch((e) => {
        console.warn("Failed to load logs:", e);
        return [];
      }),
      getTodayAttendanceSummary(branch).catch((e) => {
        console.warn("Failed to load attendance summary:", e);
        return { sessionsCount: 0, presentCount: 0, lateCount: 0, absentCount: 0, attendanceRate: 0 };
      })
    ]);

    allStudents = studentsResult.status === "fulfilled" && Array.isArray(studentsResult.value)
      ? studentsResult.value
      : [];

    // Fallback: If 0 students were found with default active filter, check including disabled
    if (allStudents.length === 0) {
      try {
        const fallbackStudents = await listStudents({ includeDisabled: true });
        if (fallbackStudents && fallbackStudents.length > 0) {
          allStudents = fallbackStudents;
        }
      } catch (_) {}
    }

    allLogs = logsResult.status === "fulfilled" && Array.isArray(logsResult.value)
      ? logsResult.value
      : [];

    const attSummary = attSummaryResult.status === "fulfilled" && attSummaryResult.value
      ? attSummaryResult.value
      : { sessionsCount: 0, presentCount: 0, lateCount: 0, absentCount: 0, attendanceRate: 0 };

    // Populate attendance summary
    const sessionsEl = document.getElementById("stat-att-today-sessions");
    const presentEl = document.getElementById("stat-att-today-present");
    const absentEl = document.getElementById("stat-att-today-absent");
    const rateEl = document.getElementById("stat-att-overall-rate");
    if (sessionsEl) sessionsEl.textContent = attSummary.sessionsCount || 0;
    if (presentEl) presentEl.textContent = attSummary.presentCount || 0;
    if (absentEl) absentEl.textContent = attSummary.absentCount || 0;
    if (rateEl) rateEl.textContent = `${attSummary.attendanceRate || 0}%`;

    const studentsEl = document.getElementById("stat-students");
    if (studentsEl) studentsEl.textContent = allStudents.length;

    // Use branch logs if branch admin has scoped logs, otherwise use all logs
    let activeLogs = allLogs;
    if (!isAllBranch && allStudents.length > 0) {
      const branchStudents = allStudents.filter((s) => {
        const sb = normalizeBranch(s.branch);
        return sb === branch || sb === "ALL";
      });
      if (branchStudents.length > 0) {
        const studentIdSet = new Set(branchStudents.map((s) => s.id));
        const matchedLogs = allLogs.filter((l) => studentIdSet.has(l.studentId));
        if (matchedLogs.length > 0) {
          activeLogs = matchedLogs;
        }
      }
    }

    const pending = activeLogs.filter((l) => l.status === LOG_STATUS.PENDING);
    const pendingEl = document.getElementById("stat-pending");
    if (pendingEl) pendingEl.textContent = pending.length;

    const { startIso: weekStartIso } = getISTWeekRange();
    const weekLogs = activeLogs.filter((l) => (l.date || "") >= weekStartIso);
    const weekLogsEl = document.getElementById("stat-weeklogs");
    if (weekLogsEl) weekLogsEl.textContent = weekLogs.length;

    // Average streak across students
    const logsByStudent = {};
    branchLogs.forEach((l) => {
      (logsByStudent[l.studentId] = logsByStudent[l.studentId] || []).push(l);
    });
    const streaks = allStudents.map((s) => calcStreak(logsByStudent[s.id] || []));
    const avgStreak = streaks.length ? (streaks.reduce((a, b) => a + b, 0) / streaks.length).toFixed(1) : "0";
    const streakEl = document.getElementById("stat-streak");
    if (streakEl) streakEl.textContent = avgStreak;

    // Pending table
    const tbody = document.getElementById("pending-table-body");
    const studentMap = Object.fromEntries(allStudents.map((s) => [s.id, s]));
    if (tbody) {
      if (!pending.length) {
        tbody.innerHTML = `<tr><td colspan="5"><div class="empty-state"><h4>All caught up</h4>No study logs waiting for review.</div></td></tr>`;
      } else {
        // Fix #9: escape all dynamic values before inserting into innerHTML
        tbody.innerHTML = pending
          .slice(0, 8)
          .map((l) => {
            const s = studentMap[l.studentId];
            return `<tr>
              <td>${s ? escapeHtml(s.name) : "Unknown"}</td>
              <td>${escapeHtml(l.date || "—")}</td>
              <td>${escapeHtml(l.subject || "—")}</td>
              <td>${Number(l.durationMinutes || 0)} min</td>
              <td><span class="badge badge-warning">Pending</span></td>
            </tr>`;
          })
          .join("");
      }
    }

    // Mini leaderboard (top 5 by streak)
    const ranked = allStudents
      .map((s) => ({ s, streak: calcStreak(logsByStudent[s.id] || []) }))
      .sort((a, b) => b.streak - a.streak)
      .slice(0, 5);
    const lbEl = document.getElementById("leaderboard-mini");
    if (lbEl) {
      lbEl.innerHTML = ranked.length
        ? ranked
            .map(
              (r, i) => `
          <div class="flex items-center justify-between" style="padding:10px 0;border-bottom:1px solid var(--c-border);">
            <div class="flex items-center gap-3">
              <div class="avatar" style="width:32px;height:32px;font-size:var(--fs-xs);">${i + 1}</div>
              <div style="font-size:var(--fs-sm);font-weight:600;">${escapeHtml(r.s.name)}</div>
            </div>
            <span class="badge badge-success">${r.streak} day streak</span>
          </div>`
            )
            .join("")
        : `<div class="empty-state">No data yet</div>`;
    }

    try {
      wireWhatsAppEvents();
    } catch (waErr) {
      console.warn("Could not wire WhatsApp events:", waErr);
    }
  } catch (err) {
    console.error("Admin dashboard initialization error:", err);
  } finally {
    const loader = document.getElementById("page-loader");
    if (loader) loader.classList.add("done");
  }
})();

function wireWhatsAppEvents() {
  const modal = document.getElementById("whatsapp-modal");
  const openBtn = document.getElementById("open-whatsapp-modal-btn");
  const closeBtn = document.getElementById("close-wa-modal");
  const classSelect = document.getElementById("wa-class-select");
  const dateInput = document.getElementById("wa-date-input");
  const templateInput = document.getElementById("wa-message-template");
  const copyBtn = document.getElementById("wa-copy-btn");
  const sendBtn = document.getElementById("wa-send-btn");

  if (!modal || !openBtn) return;

  const todayIso = getISTTodayIso();
  dateInput.value = todayIso;

  openBtn.addEventListener("click", () => {
    modal.classList.add("active");
    updateWhatsAppPreview();
  });

  closeBtn?.addEventListener("click", () => modal.classList.remove("active"));
  modal.addEventListener("click", (e) => { if (e.target === modal) modal.classList.remove("active"); });

  classSelect?.addEventListener("change", updateWhatsAppPreview);
  dateInput?.addEventListener("change", updateWhatsAppPreview);
  templateInput?.addEventListener("input", updateWhatsAppPreview);

  copyBtn?.addEventListener("click", () => {
    const preview = document.getElementById("wa-message-preview")?.textContent || "";
    if (!preview) return;
    navigator.clipboard.writeText(preview).then(() => {
      toast.success("WhatsApp reminder message copied to clipboard!");
    }).catch(() => {
      toast.error("Could not copy message.");
    });
  });

  sendBtn?.addEventListener("click", () => {
    const preview = document.getElementById("wa-message-preview")?.textContent || "";
    if (!preview) {
      toast.error("No message to send.");
      return;
    }
    const encoded = encodeURIComponent(preview);
    window.open(`https://api.whatsapp.com/send?text=${encoded}`, "_blank");
  });
}

function updateWhatsAppPreview() {
  const classVal = document.getElementById("wa-class-select")?.value || "";
  const dateVal = document.getElementById("wa-date-input")?.value || getISTTodayIso();
  const template = document.getElementById("wa-message-template")?.value || "";

  // 1. Filter target students by class
  let targetStudents = allStudents.filter((s) => !s.loginDisabled);
  if (classVal) {
    targetStudents = targetStudents.filter((s) => String(s.class) === String(classVal));
  }

  // Map studentId to leave reason for dateVal
  const leaveMap = {};
  allLogs
    .filter((l) => l.date === dateVal && (Number(l.durationMinutes) === 0 || (l.subject && l.subject.includes("Leave"))))
    .forEach((l) => {
      leaveMap[l.studentId] = l.chapter || l.notes || "Inability Reported";
    });

  // Students who submitted an actual study log (> 0 min)
  const submittedStudyIds = new Set(
    allLogs.filter((l) => l.date === dateVal && Number(l.durationMinutes) > 0).map((l) => l.studentId)
  );

  // Identify students without study hours
  const missingStudents = targetStudents.filter((s) => !submittedStudyIds.has(s.id));
  missingStudents.sort((a, b) => a.name.localeCompare(b.name));

  // Format student list string
  const studentListStr = missingStudents.length
    ? missingStudents
        .map((s, i) => {
          const reason = leaveMap[s.id];
          return reason
            ? `${i + 1}. ${s.name} (⚠️ Leave Reported: ${reason})`
            : `${i + 1}. ${s.name}`;
        })
        .join("\n")
    : "🎉 All students have submitted their study logs!";

  // Format date display
  let formattedDate = dateVal;
  try {
    const [y, m, d] = dateVal.split("-");
    formattedDate = `${d}/${m}/${y}`;
  } catch (e) {}

  const classDisplay = classVal ? `Class ${classVal}` : "All Classes";

  // Substitute placeholders
  const generatedMessage = template
    .replace(/\{class\}/g, classDisplay)
    .replace(/\{date\}/g, formattedDate)
    .replace(/\{count\}/g, missingStudents.length)
    .replace(/\{student_list\}/g, studentListStr);

  const previewEl = document.getElementById("wa-message-preview");
  if (previewEl) {
    previewEl.textContent = generatedMessage;
  }

  const countLabel = document.getElementById("wa-count-label");
  if (countLabel) {
    if (missingStudents.length === 0) {
      countLabel.textContent = "0 students pending 🎉";
      countLabel.style.color = "var(--c-success)";
    } else {
      countLabel.textContent = `${missingStudents.length} student(s) pending`;
      countLabel.style.color = "var(--c-danger)";
    }
  }

  const namesPill = document.getElementById("wa-missing-names-pill");
  if (namesPill) {
    namesPill.textContent = classVal ? `${targetStudents.length} total in Class ${classVal}` : `${targetStudents.length} total active students`;
  }
}
