/**
 * SUCCESS ACADEMY — Admin Portal Dashboard Controller
 * Role-aware institutional control center for branch staff and administration.
 * "From Classrooms to Careers."
 */

import { requireAuth } from "../services/auth-service.js";
import { renderSidebar } from "../components/sidebar.js";
import { toast } from "../components/toast.js";
import { listStudents, normalizeBranch } from "../services/student-service.js";
import { getAllLogs, LOG_STATUS, calcStreak } from "../services/studylog-service.js";
import { formatISTFullDate, getISTWeekRange, getISTTodayIso } from "../utils/date-time.js";
import { escapeHtml } from "../utils/exam-ui.js";
import { getTodayAttendanceSummary } from "../services/attendance-service.js";
import { getLiveSessionInfo, getUpcomingSessionInfo } from "../services/nextgen-service.js";
import { supabase } from "../config/supabase-config.js";

let allStudents = [];
let allLogs = [];
let allEnquiries = [];
let currentAdmin = null;
let selectedCampusFilter = null; // null = all campuses for super-admin

(async function init() {
  // Safety timeout ensuring the page loader never traps the screen
  setTimeout(() => {
    const loader = document.getElementById("page-loader");
    if (loader && !loader.classList.contains("done")) {
      loader.classList.add("done");
    }
  }, 2000);

  try {
    const admin = await requireAuth("admin", "admin-login.html");
    currentAdmin = admin;
    renderSidebar("admin", "dashboard", { name: admin.name || admin.email, sub: "Branch Admin" });

    const todayLabel = document.getElementById("today-label");
    if (todayLabel) todayLabel.textContent = formatISTFullDate();

    // Branch context
    const isAllBranch = !admin.branch || admin.branch === "ALL" || admin.branch === "";
    const branch = isAllBranch ? null : admin.branch;
    selectedCampusFilter = branch;

    // Show campus switcher for super admins
    const campusSwitcher = document.getElementById("campus-switcher");
    if (campusSwitcher) {
      if (isAllBranch) {
        campusSwitcher.classList.remove("u-hidden");
        setupCampusSwitcher();
      } else {
        campusSwitcher.classList.add("u-hidden");
      }
    }

    // Parallel fetch of core institutional metrics
    const [studentsResult, logsResult, attSummaryResult, enquiriesResult, nextgenLiveResult, nextgenUpcomingResult] = await Promise.allSettled([
      listStudents({}).catch((e) => {
        console.warn("Failed to load students:", e);
        return [];
      }),
      getAllLogs().catch((e) => {
        console.warn("Failed to load logs:", e);
        return [];
      }),
      getTodayAttendanceSummary(selectedCampusFilter).catch((e) => {
        console.warn("Failed to load attendance summary:", e);
        return { sessionsCount: 0, presentCount: 0, lateCount: 0, absentCount: 0, attendanceRate: 0 };
      }),
      fetchRecentEnquiries().catch((e) => {
        console.warn("Failed to load admission enquiries:", e);
        return [];
      }),
      getLiveSessionInfo().catch((e) => {
        console.warn("Failed to load live NEXTGEN session:", e);
        return null;
      }),
      getUpcomingSessionInfo().catch((e) => {
        console.warn("Failed to load upcoming NEXTGEN session:", e);
        return null;
      })
    ]);

    allStudents = studentsResult.status === "fulfilled" && Array.isArray(studentsResult.value)
      ? studentsResult.value
      : [];

    // Fallback: If 0 students were found with active filter, check including disabled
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

    allEnquiries = enquiriesResult.status === "fulfilled" && Array.isArray(enquiriesResult.value)
      ? enquiriesResult.value
      : [];

    const liveNextgen = nextgenLiveResult.status === "fulfilled" ? nextgenLiveResult.value : null;
    const upcomingNextgen = nextgenUpcomingResult.status === "fulfilled" ? nextgenUpcomingResult.value : null;

    // Render dashboard components
    renderAttendanceSummary(attSummary, selectedCampusFilter);
    renderMetricsAndTables(selectedCampusFilter);
    renderEnquiriesStrip(allEnquiries);
    renderNextgenPulse(liveNextgen, upcomingNextgen);

    // Wire accessible modals and user interactions
    wireWhatsAppEvents();
    wireEnquiriesModalEvents();

  } catch (err) {
    console.error("Admin dashboard initialization error:", err);
  } finally {
    const loader = document.getElementById("page-loader");
    if (loader) loader.classList.add("done");
  }
})();

/**
 * Fetch prospective parent enquiries (Migration 012)
 */
async function fetchRecentEnquiries() {
  if (!supabase || typeof supabase.from !== "function") return [];
  try {
    const { data, error } = await supabase
      .from("enquiries")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(30);

    if (error) {
      console.warn("Enquiries query notice:", error.message);
      return [];
    }
    return data || [];
  } catch (err) {
    console.warn("Could not query enquiries:", err);
    return [];
  }
}

/**
 * Populate Attendance Overview Card
 */
function renderAttendanceSummary(summary, branchCode) {
  const branchEl = document.getElementById("att-summary-branch");
  if (branchEl) {
    let branchName = "All Campuses";
    if (branchCode === "ALP" || branchCode === "alappuzha") branchName = "Alappuzha Campus";
    else if (branchCode === "MAN" || branchCode === "mannancherry") branchName = "Mannancherry Campus";
    branchEl.textContent = branchName;
  }

  const sessionsEl = document.getElementById("stat-att-today-sessions");
  const presentEl = document.getElementById("stat-att-today-present");
  const absentEl = document.getElementById("stat-att-today-absent");
  const rateEl = document.getElementById("stat-att-overall-rate");

  if (sessionsEl) sessionsEl.textContent = summary.sessionsCount || 0;
  if (presentEl) presentEl.textContent = summary.presentCount || 0;
  if (absentEl) absentEl.textContent = summary.absentCount || 0;
  if (rateEl) rateEl.textContent = `${summary.attendanceRate || 0}%`;
}

/**
 * Render Core KPIs, Pending Review Table, and Streaks Leaderboard
 */
function renderMetricsAndTables(branchCode) {
  const isBranchScoped = Boolean(branchCode) && branchCode !== "ALL";
  const targetStudents = isBranchScoped
    ? allStudents.filter((s) => {
        const sb = normalizeBranch(s.branch);
        return !sb || sb === branchCode || sb === "ALL";
      })
    : allStudents;

  // 1. Total Students
  const studentsEl = document.getElementById("stat-students");
  if (studentsEl) studentsEl.textContent = targetStudents.length;

  // 2. Active Logs for Target Students
  let activeLogs = allLogs;
  if (isBranchScoped && targetStudents.length > 0) {
    const studentIdSet = new Set(targetStudents.map((s) => s.id));
    activeLogs = allLogs.filter((l) => studentIdSet.has(l.studentId));
  }

  // 3. Pending Study Logs
  const pending = activeLogs.filter((l) => l.status === LOG_STATUS.PENDING);
  const pendingEl = document.getElementById("stat-pending");
  if (pendingEl) pendingEl.textContent = pending.length;

  // Urgent attention strip
  const attentionStrip = document.getElementById("attention-strip");
  const attentionBadge = document.getElementById("attention-pending-badge");
  if (attentionStrip) {
    if (pending.length > 0) {
      attentionStrip.style.display = "block";
      if (attentionBadge) attentionBadge.textContent = `${pending.length} Pending`;
    } else {
      attentionStrip.style.display = "none";
    }
  }

  // 4. Logs This Week
  const { startIso: weekStartIso } = getISTWeekRange();
  const weekLogs = activeLogs.filter((l) => (l.date || "") >= weekStartIso);
  const weekLogsEl = document.getElementById("stat-weeklogs");
  if (weekLogsEl) weekLogsEl.textContent = weekLogs.length;

  // 5. Average Streak Across Students
  const logsByStudent = {};
  activeLogs.forEach((l) => {
    (logsByStudent[l.studentId] = logsByStudent[l.studentId] || []).push(l);
  });
  const streaks = targetStudents.map((s) => calcStreak(logsByStudent[s.id] || []));
  const avgStreak = streaks.length ? (streaks.reduce((a, b) => a + b, 0) / streaks.length).toFixed(1) : "0";
  const streakEl = document.getElementById("stat-streak");
  if (streakEl) streakEl.textContent = avgStreak;

  // 6. Pending Table Rows
  const tbody = document.getElementById("pending-table-body");
  const studentMap = Object.fromEntries(allStudents.map((s) => [s.id, s]));
  if (tbody) {
    if (!pending.length) {
      tbody.innerHTML = `<tr><td colspan="5"><div class="empty-state"><h4>All caught up</h4>No study logs waiting for review.</div></td></tr>`;
    } else {
      tbody.innerHTML = pending
        .slice(0, 8)
        .map((l) => {
          const s = studentMap[l.studentId];
          return `<tr>
            <td><strong>${s ? escapeHtml(s.name) : "Unknown"}</strong></td>
            <td>${escapeHtml(l.date || "—")}</td>
            <td>${escapeHtml(l.subject || "—")}</td>
            <td>${Number(l.durationMinutes || 0)} min</td>
            <td><span class="badge badge-warning">Pending</span></td>
          </tr>`;
        })
        .join("");
    }
  }

  // 7. Mini Leaderboard (Top 5 Consistent Streaks)
  const ranked = targetStudents
    .map((s) => ({ s, streak: calcStreak(logsByStudent[s.id] || []) }))
    .sort((a, b) => b.streak - a.streak)
    .slice(0, 5);

  const lbEl = document.getElementById("leaderboard-mini");
  if (lbEl) {
    lbEl.innerHTML = ranked.length
      ? ranked
          .map(
            (r, i) => `
        <div class="leaderboard-row">
          <div class="flex items-center gap-3">
            <div class="leaderboard-rank-avatar">${i + 1}</div>
            <div>
              <div class="leaderboard-name">${escapeHtml(r.s.name)}</div>
              <div style="font-size:var(--fs-2xs); color:var(--c-text-muted);">Class ${escapeHtml(r.s.class || "-")} · ${escapeHtml(r.s.branch || "Campus")}</div>
            </div>
          </div>
          <span class="badge badge-success">${r.streak} day streak</span>
        </div>`
          )
          .join("")
      : `<div class="empty-state">No streak data yet</div>`;
  }
}

/**
 * Render Prospective Parent Enquiries Strip (Migration 012)
 */
function renderEnquiriesStrip(enquiries) {
  const strip = document.getElementById("enquiries-strip");
  const badge = document.getElementById("enquiries-count-badge");
  const subText = document.getElementById("enquiries-sub-text");
  const waBtn = document.getElementById("enquiries-whatsapp-btn");

  if (!strip) return;

  const newEnquiries = enquiries.filter((e) => e.status === "new");
  if (newEnquiries.length > 0) {
    strip.style.display = "block";
    if (badge) badge.textContent = `${newEnquiries.length} New`;
    if (subText) {
      const latest = newEnquiries[0];
      subText.textContent = `${newEnquiries.length} prospective parent(s) waiting. Latest: ${latest.parent_name || latest.student_name} (Class ${latest.student_class || "-"})`;
    }
    if (waBtn && newEnquiries[0].phone) {
      const cleanPhone = String(newEnquiries[0].phone).replace(/\D/g, "");
      const msg = encodeURIComponent(`Hello! Thank you for your admission enquiry regarding ${newEnquiries[0].student_name} at SUCCESS ACADEMY. We would be pleased to schedule an orientation for you.`);
      waBtn.href = `https://wa.me/91${cleanPhone}?text=${msg}`;
      waBtn.classList.remove("u-hidden");
    }
  } else {
    strip.style.display = "none";
    if (waBtn) waBtn.classList.add("u-hidden");
  }
}

/**
 * Render NEXTGEN Live / Scheduled Pulse Strip
 */
function renderNextgenPulse(liveSession, upcomingSession) {
  const strip = document.getElementById("nextgen-strip");
  const titleEl = document.getElementById("nextgen-title");
  const badgeEl = document.getElementById("nextgen-badge");
  const metaEl = document.getElementById("nextgen-meta");

  if (!strip) return;

  if (liveSession && liveSession.status === "live") {
    strip.style.display = "block";
    if (titleEl) titleEl.textContent = liveSession.title || "NEXTGEN Online Student Session";
    if (badgeEl) {
      const attendees = liveSession.attendee_count ? ` · ${liveSession.attendee_count} Checked In` : "";
      badgeEl.innerHTML = `<span class="nextgen-pulse-dot"></span> Live Now${attendees}`;
    }
    if (metaEl) {
      metaEl.textContent = `Facilitator: ${liveSession.facilitator_name || liveSession.facilitatorName || "Success Academy"} · Session in progress`;
    }
    return;
  }

  if (upcomingSession && (upcomingSession.scheduled_at || upcomingSession.scheduledAt)) {
    strip.style.display = "block";
    if (titleEl) titleEl.textContent = upcomingSession.title || "NEXTGEN Scheduled Session";
    if (badgeEl) {
      badgeEl.className = "badge badge-info";
      badgeEl.textContent = "Scheduled Today";
    }
    if (metaEl) {
      metaEl.textContent = `Facilitator: ${upcomingSession.facilitator_name || upcomingSession.facilitatorName || "Success Academy"}`;
    }
    return;
  }

  strip.style.display = "none";
}

/**
 * Campus Switcher Setup for Super Admins
 */
function setupCampusSwitcher() {
  const switcher = document.getElementById("campus-switcher");
  if (!switcher) return;

  const pills = switcher.querySelectorAll(".campus-pill");
  pills.forEach((pill) => {
    pill.addEventListener("click", async () => {
      pills.forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");

      const bVal = pill.getAttribute("data-branch");
      selectedCampusFilter = bVal === "ALL" ? null : bVal;

      // Update Attendance summary dynamically
      try {
        const freshAtt = await getTodayAttendanceSummary(selectedCampusFilter);
        renderAttendanceSummary(freshAtt, selectedCampusFilter);
      } catch (err) {
        console.warn("Could not reload attendance summary:", err);
      }

      // Re-filter student stats and leaderboard
      renderMetricsAndTables(selectedCampusFilter);
    });
  });
}

/**
 * Accessible Modal Focus Trap & Keyboard Handling Helper
 */
function setupAccessibleModal({ modalEl, closeBtnEl, triggerBtnEl }) {
  if (!modalEl) return;

  const focusableSelector = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

  function onKeyDown(e) {
    if (!modalEl.classList.contains("active")) return;

    // 1. Escape key closes modal
    if (e.key === "Escape") {
      e.preventDefault();
      closeModal();
      return;
    }

    // 2. Tab trap inside modal
    if (e.key === "Tab") {
      const focusables = Array.from(modalEl.querySelectorAll(focusableSelector)).filter(
        (el) => !el.disabled && el.offsetParent !== null
      );
      if (focusables.length === 0) return;

      const firstEl = focusables[0];
      const lastEl = focusables[focusables.length - 1];

      if (e.shiftKey) {
        if (document.activeElement === firstEl) {
          e.preventDefault();
          lastEl.focus();
        }
      } else {
        if (document.activeElement === lastEl) {
          e.preventDefault();
          firstEl.focus();
        }
      }
    }
  }

  function openModal() {
    modalEl.classList.add("active");
    document.addEventListener("keydown", onKeyDown);

    // Shift focus to close button or first input inside modal
    setTimeout(() => {
      const firstInput = modalEl.querySelector("input, select, textarea") || closeBtnEl;
      if (firstInput) firstInput.focus();
    }, 50);
  }

  function closeModal() {
    modalEl.classList.remove("active");
    document.removeEventListener("keydown", onKeyDown);
    if (triggerBtnEl) triggerBtnEl.focus();
  }

  closeBtnEl?.addEventListener("click", closeModal);
  modalEl.addEventListener("click", (e) => {
    if (e.target === modalEl) closeModal();
  });

  return { openModal, closeModal };
}

/**
 * WhatsApp Reminder Broadcast Modal Wiring
 */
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
  if (dateInput) dateInput.value = todayIso;

  const modalA11y = setupAccessibleModal({
    modalEl: modal,
    closeBtnEl: closeBtn,
    triggerBtnEl: openBtn
  });

  openBtn.addEventListener("click", () => {
    modalA11y.openModal();
    updateWhatsAppPreview();
  });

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

/**
 * Calculate & Update WhatsApp Reminder Message Preview
 */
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
    : "All students have submitted their study logs.";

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
      countLabel.textContent = "0 students pending";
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

/**
 * Admission Enquiries Modal Wiring
 */
function wireEnquiriesModalEvents() {
  const modal = document.getElementById("enquiries-modal");
  const openBtn = document.getElementById("enquiries-action-btn");
  const closeBtn = document.getElementById("close-enquiries-modal");
  const tbody = document.getElementById("enquiries-table-body");

  if (!modal || !openBtn) return;

  const modalA11y = setupAccessibleModal({
    modalEl: modal,
    closeBtnEl: closeBtn,
    triggerBtnEl: openBtn
  });

  openBtn.addEventListener("click", () => {
    modalA11y.openModal();
    renderEnquiriesTable(tbody);
  });
}

/**
 * Render Enquiries Modal Table Rows
 */
function renderEnquiriesTable(tbody) {
  if (!tbody) return;

  if (allEnquiries.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6"><div class="empty-state"><h4>No enquiries yet</h4>Landing page enquiries will appear here in real-time.</div></td></tr>`;
    return;
  }

  tbody.innerHTML = allEnquiries.map((e) => {
    const cleanPhone = String(e.phone || "").replace(/\D/g, "");
    const waUrl = cleanPhone
      ? `https://wa.me/91${cleanPhone}?text=${encodeURIComponent(`Hello ${e.parent_name}! We received your admission enquiry regarding ${e.student_name} for Class ${e.student_class} at SUCCESS ACADEMY. How may we assist you?`)}`
      : "#";

    const statusBadge = e.status === "new"
      ? `<span class="badge badge-primary">New</span>`
      : (e.status === "contacted" ? `<span class="badge badge-info">Contacted</span>` : `<span class="badge badge-success">${escapeHtml(e.status)}</span>`);

    const campusLabel = e.branch === "mannancherry" ? "Mannancherry" : (e.branch === "alappuzha" ? "Alappuzha" : "Any Campus");

    return `<tr>
      <td>
        <strong>${escapeHtml(e.student_name)}</strong>
        <div style="font-size:var(--fs-2xs); color:var(--c-text-muted);">Class ${escapeHtml(e.student_class)}</div>
      </td>
      <td>${escapeHtml(e.parent_name)}</td>
      <td>
        <div>${escapeHtml(e.phone)}</div>
      </td>
      <td>${escapeHtml(campusLabel)}</td>
      <td>${statusBadge}</td>
      <td>
        <a href="${waUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-whatsapp btn-xs" ${!cleanPhone ? 'disabled' : ''}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
            <path d="M12.012 2c-5.506 0-9.989 4.478-9.99 9.984 0 1.762.459 3.48 1.332 5.001l-1.416 5.169 5.291-1.387c1.464.798 3.118 1.218 4.78 1.218h.004c5.506 0 9.99-4.479 9.991-9.985 0-2.668-1.039-5.176-2.926-7.062-1.886-1.887-4.394-2.936-7.066-2.938zm5.952 14.161c-.248.694-1.446 1.332-1.996 1.411-.5.072-1.154.103-3.342-.782-2.798-1.131-4.605-3.974-4.745-4.161-.139-.187-1.137-1.517-1.137-2.893 0-1.376.72-2.054.978-2.336.257-.282.56-.352.747-.352.187 0 .373.002.535.01.173.008.405-.065.633.482.235.565.798 1.944.868 2.086.07.142.117.307.023.493-.093.187-.14.305-.28.468-.14.164-.294.366-.42.492-.14.14-.286.294-.123.574.164.28 0.727 1.202 1.56 1.943 1.071.954 1.975 1.25 2.255 1.39.28.14.444.117.607-.07.164-.187.7-0.817.887-1.097.187-.28.373-.233.63-.14.257.093 1.633.77 1.913.91.28.14.467.21.537.327.07.117.07.676-.178 1.37z" />
          </svg>
          WhatsApp
        </a>
      </td>
    </tr>`;
  }).join("");
}
