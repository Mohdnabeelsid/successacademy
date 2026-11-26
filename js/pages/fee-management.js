// ==========================================================================
// FEE MANAGEMENT PAGE CONTROLLER (ADMIN) — SUCCESS ACADEMY
// Features:
// - 3-Tab Architecture: Fee Register (Excel View), Payment History, Overdue Queue
// - Class-wide June–March Register Grid replacing Excel sheet
// - Multi-charge auto-allocation (FIFO) & double-entry ledger compatibility
// - Split-Tender Support (Cash + UPI) with linked transaction receipts
// - Institutional Receipt Generation & WhatsApp Sharing
// - Soft-voiding with mandatory audit reason (prohibits destructive delete)
// ==========================================================================

import { requireAuth } from "../services/auth-service.js";
import { renderSidebar } from "../components/sidebar.js";
import { toast } from "../components/toast.js";
import { showConfirmModal } from "../components/confirm-modal.js";
import { setButtonLoading } from "../utils/ui-helpers.js";
import { getISTTodayIso, formatISTFullDate, formatLogDate, getAcademicYear } from "../utils/date-time.js";
import { getStudentsByBranch } from "../services/student-service.js";
import {
  recordPayment,
  getAllPayments,
  voidPayment,
  getFeeRegisterData,
  getFeeSummaryStats,
  getStudentCharges,
  getStudentFeeStatus,
  getMonthlyFeeForClass,
  ADMISSION_FEE_AMOUNT,
  FEE_TYPES,
  PAYMENT_METHODS,
  formatMonthYear,
  normalizeClassForFee,
  generateReceiptWhatsAppMessage,
  logReminder,
  getReminderLogs,
  formatIndianCurrency,
  roundCurrency,
  allocatePayment,
  sanitizeWhatsAppPhone,
  formatWhatsAppReminderMessage,
  generateWhatsAppReminderLink,
  filterDefaultersQueue,
  parseExcelRegisterMatrix,
  commitExcelRegisterImport
} from "../services/fee-service.js";

let admin = null;
let allStudents = [];
let studentMap = {};
let allPayments = [];
let admissionPaidSet = new Set();
let activeTab = "register";
let currentRegisterData = null;
let selectedPaymentForVoid = null;
let selectedPaymentForReceipt = null;

// Tab 3 Reminders & Defaulters state
let allDefaultersList = [];
let filteredDefaultersList = [];
let selectedDefaulterIds = new Set();
let latestReminderLogsMap = new Map();
let activeReminderDefaulter = null;

// Modal multi-charge & allocation state
let currentStudentCharges = [];
let currentStudentCredit = 0;
let allocationMode = "multi"; // "multi" | "auto" | "single"

(async function init() {
  // Safety timeout to guarantee loader never hangs indefinitely
  setTimeout(() => {
    const loader = document.getElementById("page-loader");
    if (loader && !loader.classList.contains("done")) {
      loader.classList.add("done");
    }
  }, 2500);

  try {
    admin = await requireAuth("admin", "admin-login.html");
    const adminBranch = admin.branch || "ALL";
    const subLabel = adminBranch === "ALL" ? "All-Branch Admin" : `${adminBranch} Branch Admin`;

    renderSidebar("admin", "fees", {
      name: admin.name,
      sub: subLabel
    });

    const metaLabel = document.getElementById("branch-meta-label");
    if (metaLabel) {
      metaLabel.textContent = adminBranch === "ALL"
        ? "All Campuses · Fees Ledger & Register"
        : `${adminBranch} Campus · Fees Ledger & Register`;
    }

    // Set auto-recorded date preview
    const autoDateDisplay = document.getElementById("auto-recorded-date-display");
    if (autoDateDisplay) {
      autoDateDisplay.textContent = formatISTFullDate();
    }

    // Default month inputs to current month
    const todayIso = getISTTodayIso();
    const currentMonthKey = todayIso.substring(0, 7);
    const payMonthInput = document.getElementById("pay-month-input");
    if (payMonthInput) payMonthInput.value = currentMonthKey;

    // Default academic year select
    const currentAcadYear = getAcademicYear();
    const yearSelect = document.getElementById("register-year-select");
    if (yearSelect) {
      let exists = Array.from(yearSelect.options).some((o) => o.value === currentAcadYear);
      if (!exists) {
        const opt = document.createElement("option");
        opt.value = currentAcadYear;
        opt.textContent = currentAcadYear.replace("-", "–");
        yearSelect.prepend(opt);
      }
      yearSelect.value = currentAcadYear;
    }

    wireEventListeners();
    await loadInitialData();
  } catch (err) {
    console.error("Initialization error:", err);
    toast.error("Failed to load fees dashboard.");
  } finally {
    const loader = document.getElementById("page-loader");
    if (loader) loader.classList.add("done");
  }
})();

// -----------------------------------------------------------------------------
// 1. DATA INITIALIZATION & STATS REFRESH
// -----------------------------------------------------------------------------

async function loadInitialData() {
  try {
    const adminBranch = admin.branch || "ALL";
    const studentsRes = await getStudentsByBranch(adminBranch);
    allStudents = (studentsRes || []).filter(
      (s) => s.loginDisabled !== true && s.loginDisabled !== "true" && s.login_disabled !== true && s.login_disabled !== "true"
    );
    studentMap = {};
    allStudents.forEach((s) => {
      studentMap[s.id] = s;
    });

    populateStudentSelect();
    await Promise.all([refreshSummaryStats(), refreshPayments()]);
    await refreshRegisterView();
    await refreshRemindersQueue();
  } catch (err) {
    console.error("Error loading initial fees data:", err);
    toast.error("Could not fetch fees data.");
  }
}

async function refreshSummaryStats() {
  try {
    const adminBranch = admin.branch || "ALL";
    const currentAcadYear = document.getElementById("register-year-select")?.value || getAcademicYear();
    const stats = await getFeeSummaryStats(adminBranch, currentAcadYear);

    const elTotal = document.getElementById("stat-total-collected");
    if (elTotal) elTotal.textContent = `₹${(stats.totalCollected || 0).toLocaleString("en-IN")}`;

    const elYear = document.getElementById("stat-year-label");
    if (elYear) elYear.textContent = `Academic Year ${currentAcadYear.replace("-", "–")}`;

    const elMonth = document.getElementById("stat-month-collected");
    if (elMonth) elMonth.textContent = `₹${(stats.monthCollected || 0).toLocaleString("en-IN")}`;

    const elMonthLabel = document.getElementById("stat-month-label");
    if (elMonthLabel) elMonthLabel.textContent = formatMonthYear(getISTTodayIso().substring(0, 7));

    const elAdm = document.getElementById("stat-admission-collected");
    if (elAdm) elAdm.textContent = `₹${(stats.admissionCollected || 0).toLocaleString("en-IN")}`;

    const elAdmCount = document.getElementById("stat-admission-count");
    const admCount = Math.round((stats.admissionCollected || 0) / ADMISSION_FEE_AMOUNT);
    if (elAdmCount) elAdmCount.textContent = `${admCount} enrolled student${admCount === 1 ? "" : "s"}`;

    const elUnpaidAmt = document.getElementById("stat-unpaid-amount");
    if (elUnpaidAmt) elUnpaidAmt.textContent = `₹${(stats.totalUnpaidAmount || 0).toLocaleString("en-IN")}`;

    const elUnpaidCount = document.getElementById("stat-unpaid-count");
    if (elUnpaidCount) elUnpaidCount.textContent = `${stats.unpaidStudentsCount || 0} overdue student${stats.unpaidStudentsCount === 1 ? "" : "s"}`;

    const remindersBadge = document.getElementById("reminders-badge");
    if (remindersBadge) {
      if (stats.unpaidStudentsCount > 0) {
        remindersBadge.textContent = stats.unpaidStudentsCount;
        remindersBadge.style.display = "inline-block";
      } else {
        remindersBadge.style.display = "none";
      }
    }
  } catch (err) {
    console.warn("Could not refresh summary stats:", err);
  }
}

async function refreshPayments() {
  try {
    const adminBranch = admin.branch || "ALL";
    allPayments = await getAllPayments({
      branch: adminBranch
    });

    admissionPaidSet = new Set();
    allPayments.forEach((p) => {
      if (p.feeType === FEE_TYPES.ADMISSION && p.status !== "void") {
        admissionPaidSet.add(p.studentId);
      }
    });

    renderTransactionsTable();
  } catch (err) {
    console.error("Error refreshing payments:", err);
  }
}

// -----------------------------------------------------------------------------
// 2. TAB 1: FEE REGISTER (EXCEL SHEET GRID REPLACER)
// -----------------------------------------------------------------------------

async function refreshRegisterView() {
  const tbody = document.getElementById("fee-register-tbody");
  if (!tbody) return;

  const classGroup = document.getElementById("register-class-select")?.value || "10";
  const academicYear = document.getElementById("register-year-select")?.value || getAcademicYear();
  const search = (document.getElementById("register-search-input")?.value || "").toLowerCase().trim();
  const adminBranch = admin.branch || "ALL";

  tbody.innerHTML = `
    <tr>
      <td colspan="15" style="text-align: center; padding: 48px; color: var(--c-text-muted);">
        <div class="spinner spinner-dark" style="margin: 0 auto 12px auto;"></div>
        <div>Loading Class ${escapeHtml(classGroup)} Fee Register (${academicYear})...</div>
      </td>
    </tr>
  `;

  try {
    const data = await getFeeRegisterData({
      branch: adminBranch,
      classVal: classGroup,
      classGroup,
      academicYear
    });

    currentRegisterData = data;
    renderRegisterTable(data, search);
  } catch (err) {
    console.error("Error loading register data:", err);
    tbody.innerHTML = `
      <tr>
        <td colspan="15" style="text-align: center; padding: 36px; color: var(--c-danger);">
          Failed to load fee register: ${escapeHtml(err.message)}
        </td>
      </tr>
    `;
  }
}

function renderRegisterTable(registerData, search = "") {
  const tbody = document.getElementById("fee-register-tbody");
  const countEl = document.getElementById("reg-student-count");
  const collectedEl = document.getElementById("reg-collected-amount");
  const unpaidEl = document.getElementById("reg-unpaid-amount");
  if (!tbody) return;

  const students = (registerData?.students || []).filter((st) => {
    if (!search) return true;
    const nameMatch = (st.name || "").toLowerCase().includes(search);
    const admMatch = (st.admissionNumber || "").toLowerCase().includes(search);
    return nameMatch || admMatch;
  });

  if (countEl) countEl.textContent = students.length;
  if (collectedEl) collectedEl.textContent = `₹${(registerData?.totalCollected || 0).toLocaleString("en-IN")}`;
  if (unpaidEl) unpaidEl.textContent = `₹${(registerData?.totalUnpaid || 0).toLocaleString("en-IN")}`;

  if (students.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="15" style="text-align: center; padding: 48px; color: var(--c-text-muted);">
          <div style="font-weight: 700; font-size: var(--fs-sm); color: var(--c-forest);">No students found in Class ${escapeHtml(registerData?.classGroup || "")}</div>
          <div style="font-size: var(--fs-xs); margin-top: 4px;">Select another class or adjust your search filter.</div>
        </td>
      </tr>
    `;
    return;
  }

  const billableMonths = registerData.billableMonths || [];

  tbody.innerHTML = students
    .map((st, idx) => {
      // Admission cell
      let admCellHtml = `<span class="reg-cell reg-cell--nil">NIL</span>`;
      if (st.admCell?.paid) {
        admCellHtml = `<span class="reg-cell reg-cell--paid">PAID<span class="reg-cell-sub">₹1k</span></span>`;
      } else if (st.admCell?.status === "partial") {
        admCellHtml = `<span class="reg-cell reg-cell--partial">${escapeHtml(st.admCell.text)}</span>`;
      } else if (st.admCell?.status === "due" || st.admCell?.status === "overdue") {
        admCellHtml = `
          <button type="button" class="reg-cell reg-cell--overdue btn-cell-quickpay" data-student-id="${st.studentId}" data-type="admission" data-amount="1000" title="Click to pay Admission Fee">
            UNPAID<span class="reg-cell-sub">₹1k</span>
          </button>
        `;
      }

      // 10 Month cells
      const monthTds = billableMonths
        .map((bm) => {
          const cell = st.monthCells?.[bm.key];
          if (!cell) {
            return `<td><span class="reg-cell reg-cell--upcoming">—</span></td>`;
          }

          if (cell.status === "paid") {
            return `<td><span class="reg-cell reg-cell--paid" title="Paid">₹${cell.amount || registerData.classRate}<span class="reg-cell-sub">${escapeHtml(cell.text)}</span></span></td>`;
          }

          if (cell.status === "partial") {
            return `<td><span class="reg-cell reg-cell--partial">${escapeHtml(cell.text)}</span></td>`;
          }

          if (cell.status === "not_applicable") {
            return `<td><span class="reg-cell reg-cell--nil">NIL</span></td>`;
          }

          if (cell.status === "overdue" || cell.status === "due") {
            return `
              <td>
                <button type="button" class="reg-cell reg-cell--overdue btn-cell-quickpay" data-student-id="${st.studentId}" data-type="monthly" data-month="${bm.key}" data-amount="${cell.amount || registerData.classRate}" title="Click to record payment for ${bm.label}">
                  UNPAID<span class="reg-cell-sub">₹${cell.amount || registerData.classRate}</span>
                </button>
              </td>
            `;
          }

          return `<td><span class="reg-cell reg-cell--upcoming">—</span></td>`;
        })
        .join("");

      // Unpaid total badge
      const unpaidBadge = st.unpaidTotal > 0
        ? `<span class="reg-unpaid-badge reg-unpaid-badge--debt">₹${st.unpaidTotal.toLocaleString("en-IN")}</span>`
        : `<span class="reg-unpaid-badge reg-unpaid-badge--clear">₹0</span>`;

      return `
        <tr data-student-id="${st.studentId}">
          <td class="col-sticky-sl">${idx + 1}</td>
          <td class="col-sticky-student">
            <div style="font-weight: 700; color: var(--c-forest);">${escapeHtml(st.name)}</div>
            <div style="font-size: 11px; color: var(--c-text-muted); font-family: monospace;">Adm: ${escapeHtml(st.admissionNumber || "—")}</div>
          </td>
          <td>${admCellHtml}</td>
          ${monthTds}
          <td style="font-weight: 700;">${unpaidBadge}</td>
          <td style="text-align: center;">
            <button type="button" class="btn btn-ghost btn-sm btn-quick-record-row" data-student-id="${st.studentId}" style="padding: 3px 8px; font-size: 11px;">
              Pay
            </button>
          </td>
        </tr>
      `;
    })
    .join("");
}

// -----------------------------------------------------------------------------
// 3. TAB 2: AUDITED PAYMENT TRANSACTIONS LOG
// -----------------------------------------------------------------------------

function getFilteredPayments() {
  const search = (document.getElementById("filter-search")?.value || "").toLowerCase().trim();
  const filterClass = document.getElementById("filter-class")?.value || "";
  const filterFeeType = document.getElementById("filter-fee-type")?.value || "all";
  const filterMethod = document.getElementById("filter-method")?.value || "all";
  const filterStatus = document.getElementById("filter-status")?.value || "active";
  const filterMonth = document.getElementById("filter-month")?.value || "";

  return allPayments.filter((p) => {
    const student = p.student || studentMap[p.studentId] || {};
    if (student.loginDisabled === true || student.loginDisabled === "true" || student.login_disabled === true || student.login_disabled === "true") {
      return false;
    }
    const studentName = (student.name || "").toLowerCase();
    const admNo = (student.admissionNumber || "").toLowerCase();
    const receiptNo = (p.receiptNo || "").toLowerCase();
    const studentClass = student.class || "";

    if (search) {
      const match = studentName.includes(search) || admNo.includes(search) || receiptNo.includes(search);
      if (!match) return false;
    }

    if (filterClass) {
      const studentNorm = normalizeClassForFee(studentClass);
      const targetNorm = normalizeClassForFee(filterClass);
      if (studentNorm !== targetNorm) return false;
    }

    if (filterFeeType !== "all" && p.feeType !== filterFeeType) {
      return false;
    }

    if (filterMethod !== "all" && p.paymentMethod !== filterMethod) {
      return false;
    }

    if (filterStatus !== "all") {
      const isVoid = p.status === "void";
      if (filterStatus === "active" && isVoid) return false;
      if (filterStatus === "void" && !isVoid) return false;
    }

    if (filterMonth) {
      const pMonth = p.monthYear || (p.paymentDate ? String(p.paymentDate).substring(0, 7) : "");
      if (pMonth !== filterMonth) return false;
    }

    return true;
  });
}

function renderTransactionsTable() {
  const tbody = document.getElementById("payments-tbody");
  const countPill = document.getElementById("payment-count-pill");
  const summaryText = document.getElementById("table-summary-text");
  if (!tbody) return;

  const filtered = getFilteredPayments();
  if (countPill) countPill.textContent = filtered.length;

  if (summaryText) {
    const totalAmount = filtered
      .filter((p) => p.status !== "void")
      .reduce((acc, p) => acc + (Number(p.amount) || 0), 0);
    summaryText.textContent = `Showing ${filtered.length} of ${allPayments.length} entries · Active Volume: ₹${totalAmount.toLocaleString("en-IN")}`;
  }

  if (filtered.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="9" style="text-align: center; padding: 48px; color: var(--c-text-muted);">
          <div style="font-weight: 600; font-size: var(--fs-sm);">No payment transactions found</div>
          <div style="font-size: var(--fs-xs); margin-top: 4px;">Click "Record Payment" to log student fees.</div>
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = filtered
    .map((p) => {
      const student = p.student || studentMap[p.studentId] || {};
      const studentName = student.name || "Unknown Student";
      const admNo = student.admissionNumber || "—";
      const sClass = student.class || "—";
      const isVoid = p.status === "void";

      const formattedDate = p.paymentDate ? formatLogDate(p.paymentDate) : "—";
      const receiptDisplay = p.receiptNo || `SA-${student.branch || "ALP"}-${(p.id || "").substring(0, 6).toUpperCase()}`;

      const isAdmission = p.feeType === FEE_TYPES.ADMISSION;
      const typeBadge = isAdmission
        ? `<span class="method-badge type-badge-admission">Admission Fee</span>`
        : `<span class="method-badge type-badge-monthly">Monthly Fee</span>`;

      const periodText = isAdmission
        ? `<span style="color:var(--c-text-muted); font-size:var(--fs-xs);">One-time</span>`
        : `<strong>${formatMonthYear(p.monthYear)}</strong>`;

      let methodBadge = `<span class="method-badge method-badge-cash">Cash</span>`;
      if (p.paymentMethod === PAYMENT_METHODS.UPI) {
        methodBadge = `<span class="method-badge method-badge-upi">UPI</span>`;
      } else if (p.paymentMethod === PAYMENT_METHODS.SPLIT) {
        methodBadge = `<span class="method-badge" style="background: var(--c-warning-soft); color: var(--c-warning);">Split</span>`;
      }

      const amountFormatted = `₹${(Number(p.amount) || 0).toLocaleString("en-IN")}`;

      const statusBadge = isVoid
        ? `<span class="badge badge--danger" title="Voided: ${escapeHtml(p.voidReason || 'No reason recorded')}">VOID</span>`
        : `<span class="badge badge--success">ACTIVE</span>`;

      return `
        <tr data-payment-id="${p.id}" class="${isVoid ? 'row-voided' : ''}" style="${isVoid ? 'opacity: 0.65; background: var(--surface-page);' : ''}">
          <td style="white-space: nowrap; font-size: var(--fs-xs); font-weight: 600;">
            ${formattedDate}
          </td>
          <td style="font-family: monospace; font-size: var(--fs-xs); font-weight: 700; color: var(--c-primary-strong);">
            ${escapeHtml(receiptDisplay)}
          </td>
          <td>
            <div style="font-weight: 700; font-size: var(--fs-sm);">${escapeHtml(studentName)}</div>
            <div style="font-size: var(--fs-xs); color: var(--c-text-muted); font-family: monospace;">Adm: ${escapeHtml(admNo)}</div>
          </td>
          <td>
            <span class="badge">Class ${escapeHtml(sClass)}</span>
          </td>
          <td>${typeBadge} &nbsp; ${periodText}</td>
          <td style="font-weight: 700; color: var(--c-forest); font-size: var(--fs-sm);">
            ${amountFormatted}
          </td>
          <td>${methodBadge}</td>
          <td>${statusBadge}</td>
          <td style="text-align: right; white-space: nowrap;">
            <button 
              type="button" 
              class="btn btn-ghost btn-sm btn-view-receipt" 
              data-id="${p.id}" 
              title="View & Print Official Receipt"
              style="padding: 4px 8px; font-size: 11px;">
              Receipt
            </button>
            ${
              !isVoid
                ? `
                  <button 
                    type="button" 
                    class="btn btn-ghost btn-sm btn-void-payment" 
                    data-id="${p.id}" 
                    data-receipt="${escapeHtml(receiptDisplay)}"
                    data-student="${escapeHtml(studentName)}"
                    data-amount="${p.amount}"
                    style="color: var(--c-danger); padding: 4px 8px;"
                    title="Void this payment with audit reason">
                    Void
                  </button>
                `
                : ""
            }
          </td>
        </tr>
      `;
    })
    .join("");
}

// -----------------------------------------------------------------------------
// 4. TAB 3: OVERDUE & DEFAULTERS REMINDERS QUEUE
// -----------------------------------------------------------------------------

async function loadReminderLogsMap() {
  try {
    const logs = await getReminderLogs(null, 500);
    latestReminderLogsMap.clear();
    // logs are sorted sent_at desc, so the first entry per student is their latest reminder
    logs.forEach((log) => {
      if (log.studentId && !latestReminderLogsMap.has(log.studentId)) {
        latestReminderLogsMap.set(log.studentId, log);
      }
    });
  } catch (err) {
    console.warn("Could not load reminder logs:", err);
  }
}

async function buildDefaultersList() {
  await loadReminderLogsMap();
  const currentMonthKey = getISTTodayIso().substring(0, 7);
  const today = new Date();
  const dayOfMonth = today.getDate();

  allDefaultersList = [];

  allStudents.forEach((st) => {
    if (st.loginDisabled === true || st.loginDisabled === "true" || st.login_disabled === true || st.login_disabled === "true") {
      return;
    }
    // Respect admin branch scoping if admin has branch restriction
    if (admin.branch && admin.branch !== "ALL" && st.branch && st.branch !== admin.branch) {
      return;
    }

    const hasPaidAdm = admissionPaidSet.has(st.id);
    const stPayments = allPayments.filter((p) => p.studentId === st.id && p.status !== "void");
    const classFee = getMonthlyFeeForClass(st.class);

    const overdueMonths = [];
    let arrearsAmount = 0;
    let maxDaysOverdue = 0;

    // 1. Admission Fee check
    if (!hasPaidAdm) {
      overdueMonths.push("Admission Fee");
      arrearsAmount += ADMISSION_FEE_AMOUNT;
      const admDueDate = new Date(today.getFullYear(), 5, 5); // June 5
      const days = Math.max(0, Math.floor((today - admDueDate) / (1000 * 60 * 60 * 24)));
      if (days > maxDaysOverdue) maxDaysOverdue = days;
    }

    // 2. Monthly Fees check (June to current month)
    const currentYear = today.getFullYear();
    const monthsToCheck = ["06", "07", "08", "09", "10", "11", "12", "01", "02", "03"]
      .map((m) => {
        const y = Number(m) >= 6 ? currentYear : currentYear + 1;
        return `${y}-${m}`;
      })
      .filter((mKey) => mKey <= currentMonthKey);

    monthsToCheck.forEach((mKey) => {
      // Current month grace rule: before or on 5th is not overdue
      if (mKey === currentMonthKey && dayOfMonth <= 5) return;

      const paid = stPayments.some((p) => p.monthYear === mKey && p.feeType !== FEE_TYPES.ADMISSION);
      if (!paid) {
        overdueMonths.push(formatMonthYear(mKey));
        arrearsAmount += classFee;

        const [yStr, mStr] = mKey.split("-");
        const dueDate = new Date(Number(yStr), Number(mStr) - 1, 5);
        const days = Math.max(0, Math.floor((today - dueDate) / (1000 * 60 * 60 * 24)));
        if (days > maxDaysOverdue) maxDaysOverdue = days;
      }
    });

    if (overdueMonths.length > 0) {
      const lastLog = latestReminderLogsMap.get(st.id) || null;
      allDefaultersList.push({
        id: st.id,
        studentId: st.id,
        student: st,
        studentName: st.name || "Student",
        admissionNumber: st.admissionNumber || "—",
        class: st.class || "—",
        normalizedClass: normalizeClassForFee(st.class),
        branch: st.branch || "MAN",
        parentName: st.parentName || "Parent",
        phone: st.phone || st.parentPhone || "",
        overdueMonths,
        arrearsAmount,
        maxDaysOverdue,
        lastReminder: lastLog
      });
    }
  });
}

async function refreshRemindersQueue() {
  const tbody = document.getElementById("reminders-tbody");
  if (!tbody) return;

  await buildDefaultersList();

  const classFilter = document.getElementById("reminders-class-select")?.value || "";
  const branchFilter = document.getElementById("reminders-branch-select")?.value || "";
  const daysFilter = Number(document.getElementById("reminders-days-select")?.value || 0);
  const minAmtFilter = Number(document.getElementById("reminders-min-amount-input")?.value || 0);
  const searchFilter = document.getElementById("reminders-search-input")?.value || "";

  filteredDefaultersList = filterDefaultersQueue(allDefaultersList, {
    classGroup: classFilter,
    branch: branchFilter,
    daysOverdue: daysFilter,
    minAmount: minAmtFilter,
    searchQuery: searchFilter
  });

  renderRemindersTable(filteredDefaultersList);
  updateRemindersSummary(filteredDefaultersList);
  updateBulkSelectionBar();
}

function renderRemindersTable(defaulters = []) {
  const tbody = document.getElementById("reminders-tbody");
  const selectAllCb = document.getElementById("cb-select-all-defaulters");
  if (!tbody) return;

  if (defaulters.length === 0) {
    if (selectAllCb) {
      selectAllCb.checked = false;
      selectAllCb.indeterminate = false;
    }
    tbody.innerHTML = `
      <tr>
        <td colspan="8" style="text-align: center; padding: 48px; color: var(--c-success);">
          <div style="font-weight: 700; font-size: var(--fs-sm);">🎉 No overdue fee accounts matching criteria</div>
          <div style="font-size: var(--fs-xs); color: var(--c-text-muted); margin-top: 4px;">All student fees are fully cleared or covered by grace period.</div>
        </td>
      </tr>
    `;
    return;
  }

  // Update select all checkbox state
  if (selectAllCb) {
    const allSelected = defaulters.length > 0 && defaulters.every((d) => selectedDefaulterIds.has(d.id));
    const someSelected = defaulters.some((d) => selectedDefaulterIds.has(d.id));
    selectAllCb.checked = allSelected;
    selectAllCb.indeterminate = !allSelected && someSelected;
  }

  tbody.innerHTML = defaulters
    .map((item) => {
      const isSelected = selectedDefaulterIds.has(item.id);
      const parentPhone = item.phone || "";
      const phoneDisplay = parentPhone
        ? `<a href="tel:${escapeHtml(parentPhone)}" style="color:var(--c-primary-strong); font-weight:600; font-size:11px;">${escapeHtml(parentPhone)}</a>`
        : `<span style="color:var(--c-text-muted); font-size:11px;">No phone</span>`;

      const monthsBadges = item.overdueMonths
        .map((m) => `<span class="badge badge--warning" style="margin: 2px;">${escapeHtml(m)}</span>`)
        .join(" ");

      let lastContactedHtml = `<span style="color:var(--c-text-muted); font-size:11px;">Never</span>`;
      if (item.lastReminder) {
        const lr = item.lastReminder;
        const channelColor = lr.channel === "whatsapp" ? "#25D366" : (lr.channel === "call" ? "var(--c-teal)" : "var(--c-text-muted)");
        const channelLabel = lr.channel ? lr.channel.toUpperCase() : "LOG";
        const dateStr = lr.sentAt ? formatLogDate(lr.sentAt) : "Recently";
        const noteAttr = lr.note ? `title="${escapeHtml(lr.note)}"` : "";
        lastContactedHtml = `
          <div style="font-size:11px; font-weight:600;" ${noteAttr}>
            <span style="color:${channelColor};">${escapeHtml(channelLabel)}</span> · ${escapeHtml(dateStr)}
          </div>
          ${lr.note ? `<div style="font-size:10px; color:var(--c-text-muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:140px;" ${noteAttr}>${escapeHtml(lr.note)}</div>` : ""}
        `;
      }

      return `
        <tr data-student-id="${item.id}" style="${isSelected ? 'background: rgba(16, 168, 115, 0.05);' : ''}">
          <td style="text-align: center;">
            <input type="checkbox" class="cb-reminder-student" data-student-id="${item.id}" ${isSelected ? 'checked' : ''} style="cursor: pointer;">
          </td>
          <td>
            <div style="font-weight: 700; color: var(--c-forest);">${escapeHtml(item.studentName)}</div>
            <div style="font-size: 11px; color: var(--c-text-muted); font-family: monospace;">Adm: ${escapeHtml(item.admissionNumber)}</div>
          </td>
          <td>
            <span class="badge">Class ${escapeHtml(item.class)}</span>
            <span style="font-size: 11px; color: var(--c-text-muted); margin-left: 4px;">(${escapeHtml(item.branch)})</span>
          </td>
          <td>
            <div style="font-size: 12px; font-weight: 600;">${escapeHtml(item.parentName)}</div>
            <div>${phoneDisplay}</div>
          </td>
          <td style="max-width: 220px;">${monthsBadges}</td>
          <td style="font-weight: 800; color: var(--c-danger); font-size: var(--fs-sm);">
            ${formatIndianCurrency(item.arrearsAmount)}
          </td>
          <td class="last-contacted-cell" data-student-id="${item.id}">
            ${lastContactedHtml}
          </td>
          <td style="text-align: right; white-space: nowrap;">
            <div style="display: inline-flex; gap: 4px;">
              <button 
                type="button" 
                class="btn btn-primary btn-sm btn-whatsapp-reminder" 
                data-student-id="${item.id}"
                style="background: #25D366; border-color: #25D366; color: #fff; font-size: 11px; padding: 3px 8px; display: inline-flex; align-items: center; gap: 4px;">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M.057 24l1.687-6.163c-1.041-1.804-1.588-3.849-1.587-5.946.003-6.556 5.338-11.891 11.893-11.891 3.181.001 6.167 1.24 8.413 3.488 2.245 2.248 3.481 5.236 3.48 8.414-.003 6.557-5.338 11.892-11.893 11.892-1.99-.001-3.951-.5-5.688-1.448l-6.305 1.654zm6.597-3.807c1.676.995 3.276 1.591 5.392 1.592 5.448 0 9.886-4.434 9.889-9.885.002-5.462-4.415-9.89-9.881-9.892-5.452 0-9.887 4.434-9.889 9.884-.001 2.225.651 3.891 1.746 5.634l-.999 3.648 3.742-.981z"/></svg>
                WhatsApp
              </button>
              <button 
                type="button" 
                class="btn btn-ghost btn-sm btn-log-call" 
                data-student-id="${item.id}"
                style="border: 1px solid var(--c-border); font-size: 11px; padding: 3px 8px;">
                Log Call
              </button>
            </div>
          </td>
        </tr>
      `;
    })
    .join("");
}

function updateRemindersSummary(defaulters = []) {
  const summaryEl = document.getElementById("reminders-queue-summary");
  if (!summaryEl) return;

  const totalArrears = defaulters.reduce((sum, d) => sum + (Number(d.arrearsAmount) || 0), 0);
  summaryEl.innerHTML = `Showing <strong>${defaulters.length}</strong> students with <strong>${formatIndianCurrency(totalArrears)}</strong> total unpaid dues past the 5th`;
}

function updateBulkSelectionBar() {
  const bar = document.getElementById("reminders-bulk-bar");
  const countEl = document.getElementById("bulk-selected-count");
  if (!bar) return;

  const count = selectedDefaulterIds.size;
  if (count > 0) {
    bar.style.display = "flex";
    if (countEl) countEl.textContent = count;
  } else {
    bar.style.display = "none";
  }
}

function exportDefaultersToCSV() {
  const targetList = selectedDefaulterIds.size > 0
    ? allDefaultersList.filter((d) => selectedDefaulterIds.has(d.id))
    : filteredDefaultersList;

  if (!targetList || targetList.length === 0) {
    toast.error("No defaulter records to export.");
    return;
  }

  const sanitize = (val) => {
    let str = String(val ?? "").replace(/"/g, '""');
    if (/^[=+\-@]/.test(str)) str = `'${str}`;
    return `"${str}"`;
  };

  const headers = [
    "Sl No",
    "Admission No",
    "Student Name",
    "Class",
    "Branch",
    "Parent Name",
    "Phone",
    "Overdue Months",
    "Total Arrears (INR)",
    "Days Overdue",
    "Last Contacted"
  ];

  const rows = targetList.map((d, idx) => {
    const lastContactStr = d.lastReminder
      ? `${(d.lastReminder.channel || "").toUpperCase()} on ${formatLogDate(d.lastReminder.sentAt)}: ${d.lastReminder.note || ""}`
      : "Never";

    return [
      idx + 1,
      d.admissionNumber,
      d.studentName,
      d.class,
      d.branch,
      d.parentName,
      d.phone,
      d.overdueMonths.join("; "),
      d.arrearsAmount,
      d.maxDaysOverdue,
      lastContactStr
    ].map(sanitize).join(",");
  });

  const csvContent = "\uFEFF" + [headers.map(sanitize).join(","), ...rows].join("\r\n");
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.setAttribute("href", url);
  link.setAttribute("download", `Fee_Defaulters_Queue_${getISTTodayIso()}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);

  toast.success(`Exported ${targetList.length} fee defaulters to CSV.`);
}

// -----------------------------------------------------------------------------
// 5. EXPORT REGISTER TO CSV
// -----------------------------------------------------------------------------

function exportFeeRegisterToCSV() {
  if (!currentRegisterData || !currentRegisterData.students) {
    toast.error("No register data available to export.");
    return;
  }

  const { students, billableMonths, classGroup, academicYear, totalCollected, totalUnpaid } = currentRegisterData;
  const sanitize = (val) => {
    let str = String(val ?? "").replace(/"/g, '""');
    if (/^[=+\-@]/.test(str)) str = `'${str}`;
    return `"${str}"`;
  };

  const headers = [
    "Sl No",
    "Admission No",
    "Student Name",
    "Class",
    "Branch",
    "Admission Fee",
    ...billableMonths.map((bm) => bm.label),
    "Total Unpaid",
    "Total Collected"
  ];

  const rows = students.map((st, idx) => {
    const row = [
      idx + 1,
      st.admissionNumber || "",
      st.name || "",
      st.class || "",
      st.branch || "",
      st.admCell?.paid ? "PAID" : "UNPAID",
      ...billableMonths.map((bm) => {
        const c = st.monthCells?.[bm.key];
        return c?.status === "paid" ? `PAID (${c.text})` : c?.text || "—";
      }),
      st.unpaidTotal || 0,
      st.totalCollected || 0
    ];
    return row.map(sanitize).join(",");
  });

  const summaryRow = [
    "TOTAL",
    "",
    "",
    `Class ${classGroup}`,
    "",
    "",
    ...billableMonths.map(() => ""),
    totalUnpaid,
    totalCollected
  ].map(sanitize).join(",");

  const csvContent = "\uFEFF" + [headers.map(sanitize).join(","), ...rows, summaryRow].join("\r\n");
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.setAttribute("href", url);
  link.setAttribute("download", `Fee_Register_Class_${classGroup}_${academicYear}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);

  toast.success(`Exported Class ${classGroup} Fee Register.`);
}

function exportFeeRegisterToExcel() {
  if (!currentRegisterData || !currentRegisterData.students) {
    toast.error("No register data available to export.");
    return;
  }

  if (typeof XLSX === "undefined") {
    toast.info("XLSX library not loaded, falling back to CSV export.");
    exportFeeRegisterToCSV();
    return;
  }

  const { students, billableMonths, classGroup, academicYear, totalCollected, totalUnpaid } = currentRegisterData;

  const headers = [
    "Sl No",
    "Admission No",
    "Student Name",
    "Class",
    "Branch",
    "Admission Fee",
    ...billableMonths.map((bm) => bm.label),
    "Total Unpaid",
    "Total Collected"
  ];

  const rows = students.map((st, idx) => {
    return [
      idx + 1,
      st.admissionNumber || "",
      st.name || "",
      st.class || "",
      st.branch || "",
      st.admCell?.paid ? "PAID" : "UNPAID",
      ...billableMonths.map((bm) => {
        const c = st.monthCells?.[bm.key];
        return c?.status === "paid" ? `PAID (${c.text})` : c?.text || "—";
      }),
      st.unpaidTotal || 0,
      st.totalCollected || 0
    ];
  });

  const summaryRow = [
    "TOTAL",
    "",
    "",
    `Class ${classGroup}`,
    "",
    "",
    ...billableMonths.map(() => ""),
    totalUnpaid,
    totalCollected
  ];

  const sheetData = [headers, ...rows, summaryRow];
  const ws = XLSX.utils.aoa_to_sheet(sheetData);

  // Auto column widths
  const colWidths = headers.map((h, i) => {
    let maxLen = h.length;
    sheetData.forEach((row) => {
      const valStr = String(row[i] || "");
      if (valStr.length > maxLen) maxLen = valStr.length;
    });
    return { wch: Math.min(30, maxLen + 2) };
  });
  ws["!cols"] = colWidths;

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, `Class ${classGroup} Register`);
  XLSX.writeFile(wb, `Fee_Register_Class_${classGroup}_${academicYear}.xlsx`);

  toast.success(`Exported Class ${classGroup} Fee Register (.xlsx).`);
}

// -----------------------------------------------------------------------------
// 5B. EXCEL REGISTER IMPORT TOOL
// -----------------------------------------------------------------------------

let currentParsedImportData = null;

function openExcelImportModal() {
  const modal = document.getElementById("excel-import-modal");
  if (!modal) return;

  const classSel = document.getElementById("import-class-select");
  const yearSel = document.getElementById("import-year-select");
  const feeInput = document.getElementById("import-monthly-fee-input");

  if (classSel && currentRegisterData?.classGroup) {
    classSel.value = currentRegisterData.classGroup;
  }
  if (yearSel && currentRegisterData?.academicYear) {
    yearSel.value = currentRegisterData.academicYear;
  }
  if (feeInput && classSel) {
    feeInput.value = getMonthlyFeeForClass(classSel.value);
  }

  // Reset state
  currentParsedImportData = null;
  const summaryEl = document.getElementById("import-validation-summary");
  const previewEl = document.getElementById("import-preview-wrapper");
  const placeholderEl = document.getElementById("import-placeholder-state");
  const confirmBtn = document.getElementById("btn-confirm-import");

  if (summaryEl) summaryEl.style.display = "none";
  if (previewEl) previewEl.style.display = "none";
  if (placeholderEl) placeholderEl.style.display = "block";
  if (confirmBtn) confirmBtn.disabled = true;

  modal.classList.add("active");
}

function closeExcelImportModal() {
  const modal = document.getElementById("excel-import-modal");
  if (modal) modal.classList.remove("active");
  currentParsedImportData = null;
}

async function handleExcelFileSelect(e) {
  const file = e.target.files?.[0];
  if (!file) return;

  e.target.value = "";

  if (typeof XLSX === "undefined") {
    toast.error("SheetJS XLSX library is not loaded. Please check your connection.");
    return;
  }

  const classGroup = document.getElementById("import-class-select")?.value || "11";
  const academicYear = document.getElementById("import-year-select")?.value || "2026-2027";
  const defaultFee = Number(document.getElementById("import-monthly-fee-input")?.value) || getMonthlyFeeForClass(classGroup);

  try {
    const arrayBuffer = await file.arrayBuffer();
    const data = new Uint8Array(arrayBuffer);
    const wb = XLSX.read(data, { type: "array" });

    let targetSheetName = wb.SheetNames[0];
    const matchSheet = wb.SheetNames.find((s) => s.toLowerCase().includes(classGroup) || (classGroup === "11" && s.toLowerCase().includes("plus one")));
    if (matchSheet) targetSheetName = matchSheet;

    const ws = wb.Sheets[targetSheetName];
    const matrix = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "" });

    const parseRes = parseExcelRegisterMatrix(matrix, {
      classGroup,
      academicYear,
      studentRoster: allStudents,
      defaultMonthlyFee: defaultFee
    });

    if (!parseRes.success) {
      toast.error(parseRes.error || "Failed to parse register sheet.");
      return;
    }

    currentParsedImportData = parseRes;
    renderImportPreview(parseRes);
    toast.success(`Parsed ${parseRes.summary.totalRows} student rows from ${file.name}.`);
  } catch (err) {
    console.error("Error reading Excel file:", err);
    toast.error("Failed to read Excel file: " + (err.message || "Invalid format"));
  }
}

function renderImportPreview(parseRes) {
  const summaryBar = document.getElementById("import-validation-summary");
  const previewWrapper = document.getElementById("import-preview-wrapper");
  const placeholder = document.getElementById("import-placeholder-state");
  const tbody = document.getElementById("import-preview-tbody");
  const confirmBtn = document.getElementById("btn-confirm-import");

  if (!tbody || !summaryBar) return;

  const { summary, parsedRows } = parseRes;

  summaryBar.style.display = "block";
  if (placeholder) placeholder.style.display = "none";
  if (previewWrapper) previewWrapper.style.display = "block";

  const pill = document.getElementById("summary-reconciliation-pill");
  if (pill) {
    if (summary.isFullyReconciled) {
      pill.className = "badge badge--success";
      pill.textContent = "100% Reconciled with Excel";
    } else {
      pill.className = "badge badge--warning";
      pill.textContent = `${summary.reconciledCount}/${summary.totalRows} Reconciled`;
    }
  }

  const sCount = document.getElementById("summary-students-count");
  const mCount = document.getElementById("summary-matched-count");
  const aCount = document.getElementById("summary-ambiguous-count");
  const pCount = document.getElementById("summary-payments-count");
  const pAmt = document.getElementById("summary-payments-amount");
  const nCount = document.getElementById("summary-nil-count");

  if (sCount) sCount.textContent = summary.totalRows;
  if (mCount) mCount.textContent = `${summary.matchedCount} matched`;
  if (aCount) aCount.textContent = `${summary.ambiguousCount} unmatched`;
  if (pCount) pCount.textContent = summary.paymentsToCreateCount;
  if (pAmt) pAmt.textContent = formatIndianCurrency(summary.totalPaymentAmount);
  if (nCount) nCount.textContent = summary.nilChargesCount;

  tbody.innerHTML = parsedRows.map((r, idx) => {
    let matchHtml = "";
    if (r.matchStatus === "matched" && r.matchedStudent) {
      matchHtml = `
        <div style="font-weight:700; color:#059669; display:flex; align-items:center; gap:4px;">
          <span>✓ ${escapeHtml(r.matchedStudent.name)}</span>
        </div>
        <div style="font-size:10px; color:var(--c-text-muted);">Adm: ${escapeHtml(r.matchedStudent.admissionNumber || "—")} · Class ${escapeHtml(r.matchedStudent.class)}</div>
      `;
    } else {
      const options = allStudents
        .filter((st) => normalizeClassForFee(st.class) === normalizeClassForFee(parseRes.classGroup))
        .map((st) => `<option value="${st.id}" ${r.matchedStudent?.id === st.id ? "selected" : ""}>${escapeHtml(st.name)} (${st.admissionNumber || "No Adm"})</option>`)
        .join("");

      matchHtml = `
        <select class="select-disambiguate-student" data-row-index="${idx}" style="font-size:11px; padding:2px 6px; border:1px solid #d97706; border-radius:4px; width:100%;">
          <option value="">-- Select matching student --</option>
          ${options}
        </select>
        <div style="font-size:10px; color:#d97706; margin-top:2px;">⚠️ Ambiguous match</div>
      `;
    }

    const admBadge = r.admissionPaid
      ? `<span class="badge badge--success" style="font-size:10px;">PAID ₹1,000</span>`
      : `<span class="badge badge--neutral" style="font-size:10px;">NIL (Waived/Pre)</span>`;

    const monthBadges = Object.values(r.monthStatuses).map((ms) => {
      if (ms.status === "paid") {
        return `<span class="badge badge--success" style="font-size:10px; margin:1px;" title="${ms.date}">${escapeHtml(ms.raw)}</span>`;
      } else if (ms.status === "not_applicable") {
        return `<span class="badge" style="background:rgba(239,68,68,0.1); color:#dc2626; font-size:10px; margin:1px;">NIL</span>`;
      } else {
        return `<span class="badge badge--warning" style="font-size:10px; margin:1px;">Due</span>`;
      }
    }).join(" ");

    const recClass = r.isReconciled ? "color:#059669;" : "color:var(--c-danger); font-weight:700;";
    const recIcon = r.isReconciled ? "✓" : "⚠️";
    const sheetUnpaidDisplay = r.sheetUnpaid !== null ? formatIndianCurrency(r.sheetUnpaid) : "—";
    const calcUnpaidDisplay = formatIndianCurrency(r.calculatedUnpaid);

    const recHtml = `
      <div style="font-size:11px; ${recClass}">
        ${recIcon} Calc: <strong>${calcUnpaidDisplay}</strong>
      </div>
      <div style="font-size:10px; color:var(--c-text-muted);">Sheet: ${sheetUnpaidDisplay}</div>
    `;

    const statusBadge = r.matchStatus === "matched"
      ? '<span class="badge badge--success" style="font-size:10px;">Ready</span>'
      : '<span class="badge badge--warning" style="font-size:10px;">Select Student</span>';

    return `
      <tr style="${r.isHighlight ? 'background:rgba(14,165,233,0.04);' : ''}">
        <td>${idx + 1}</td>
        <td>
          <div style="font-weight:700;">${escapeHtml(r.cleanName)}</div>
          ${r.isHighlight ? '<span class="badge" style="font-size:9px; background:rgba(14,165,233,0.15); color:var(--c-teal);">Highlight</span>' : ''}
          ${r.phone ? `<div style="font-size:10px; color:var(--c-text-muted);">${escapeHtml(r.phone)}</div>` : ''}
        </td>
        <td>${matchHtml}</td>
        <td>${admBadge}</td>
        <td style="max-width:260px;">${monthBadges}</td>
        <td>${recHtml}</td>
        <td>${statusBadge}</td>
      </tr>
    `;
  }).join("");

  if (confirmBtn) {
    confirmBtn.disabled = false;
  }
}

function handleDisambiguateStudentSelect(e) {
  const select = e.target.closest(".select-disambiguate-student");
  if (!select || !currentParsedImportData) return;

  const idx = Number(select.dataset.rowIndex);
  const studentId = select.value;
  const targetRow = currentParsedImportData.parsedRows[idx];

  if (!targetRow) return;

  if (studentId) {
    const student = allStudents.find((st) => st.id === studentId);
    targetRow.matchedStudent = student || null;
    targetRow.matchStatus = student ? "matched" : "unmatched";
  } else {
    targetRow.matchedStudent = null;
    targetRow.matchStatus = "unmatched";
  }

  const summary = currentParsedImportData.summary;
  summary.matchedCount = currentParsedImportData.parsedRows.filter((r) => r.matchStatus === "matched").length;
  summary.ambiguousCount = currentParsedImportData.parsedRows.filter((r) => r.matchStatus !== "matched").length;

  const mCount = document.getElementById("summary-matched-count");
  const aCount = document.getElementById("summary-ambiguous-count");
  if (mCount) mCount.textContent = `${summary.matchedCount} matched`;
  if (aCount) aCount.textContent = `${summary.ambiguousCount} unmatched`;
}

async function handleConfirmCommitImport() {
  if (!currentParsedImportData) {
    toast.error("No parsed import data to commit.");
    return;
  }

  const { parsedRows, academicYear } = currentParsedImportData;
  const readyRows = parsedRows.filter((r) => r.matchedStudent && r.matchedStudent.id);

  if (readyRows.length === 0) {
    toast.error("Please match at least one student before committing.");
    return;
  }

  const confirmBtn = document.getElementById("btn-confirm-import");
  setButtonLoading(confirmBtn, true);

  try {
    const result = await commitExcelRegisterImport({
      rows: readyRows,
      academicYear,
      branch: admin.branch || "ALP",
      adminId: admin.id
    });

    toast.success(`Import complete: Created ${result.createdPayments} payments (${formatIndianCurrency(result.totalCommittedAmount)}) and marked ${result.markedNilCharges} NIL charges.`);
    closeExcelImportModal();

    await Promise.all([refreshSummaryStats(), refreshPayments()]);
    await refreshRegisterView();
    await refreshRemindersQueue();
  } catch (err) {
    console.error("Error committing import:", err);
    toast.error("Failed to commit import: " + (err.message || "Unknown error"));
  } finally {
    setButtonLoading(confirmBtn, false);
  }
}

// -----------------------------------------------------------------------------
// 6. EVENT LISTENERS & TAB CONTROLLERS
// -----------------------------------------------------------------------------

function wireEventListeners() {
  // Tab Switching
  document.querySelectorAll(".tabs .tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tabId = btn.dataset.tab;
      switchTab(tabId);
    });
  });

  // Tab 1: Register Filters
  document.getElementById("register-class-select")?.addEventListener("change", refreshRegisterView);
  document.getElementById("register-year-select")?.addEventListener("change", () => {
    refreshRegisterView();
    refreshSummaryStats();
  });
  document.getElementById("register-search-input")?.addEventListener("input", (e) => {
    if (currentRegisterData) {
      renderRegisterTable(currentRegisterData, e.target.value.toLowerCase().trim());
    }
  });

  // Register Quick Pay Clicks
  document.getElementById("fee-register-tbody")?.addEventListener("click", (e) => {
    const quickCell = e.target.closest(".btn-cell-quickpay");
    const quickRow = e.target.closest(".btn-quick-record-row");

    if (quickCell) {
      const studentId = quickCell.dataset.studentId;
      const type = quickCell.dataset.type;
      const month = quickCell.dataset.month;
      const amount = quickCell.dataset.amount;
      openPaymentModal({ studentId, feeType: type, monthYear: month, amount });
      return;
    }

    if (quickRow) {
      const studentId = quickRow.dataset.studentId;
      openPaymentModal({ studentId });
    }
  });

  document.getElementById("btn-export-register")?.addEventListener("click", exportFeeRegisterToCSV);

  // Tab 2: Transaction Filters
  document.getElementById("filter-search")?.addEventListener("input", renderTransactionsTable);
  document.getElementById("filter-class")?.addEventListener("change", renderTransactionsTable);
  document.getElementById("filter-fee-type")?.addEventListener("change", renderTransactionsTable);
  document.getElementById("filter-method")?.addEventListener("change", renderTransactionsTable);
  document.getElementById("filter-status")?.addEventListener("change", renderTransactionsTable);
  document.getElementById("filter-month")?.addEventListener("change", renderTransactionsTable);

  document.getElementById("btn-reset-filters")?.addEventListener("click", () => {
    const s = document.getElementById("filter-search");
    const c = document.getElementById("filter-class");
    const t = document.getElementById("filter-fee-type");
    const m = document.getElementById("filter-method");
    const st = document.getElementById("filter-status");
    const mo = document.getElementById("filter-month");
    if (s) s.value = "";
    if (c) c.value = "";
    if (t) t.value = "all";
    if (m) m.value = "all";
    if (st) st.value = "active";
    if (mo) mo.value = "";
    renderTransactionsTable();
  });

  // Tab 2 Action Delegation
  document.getElementById("payments-tbody")?.addEventListener("click", (e) => {
    const voidBtn = e.target.closest(".btn-void-payment");
    const receiptBtn = e.target.closest(".btn-view-receipt");

    if (voidBtn) {
      openVoidModal({
        id: voidBtn.dataset.id,
        receiptNo: voidBtn.dataset.receipt,
        studentName: voidBtn.dataset.student,
        amount: voidBtn.dataset.amount
      });
      return;
    }

    if (receiptBtn) {
      const paymentId = receiptBtn.dataset.id;
      const payment = allPayments.find((p) => p.id === paymentId);
      if (payment) openReceiptModal(payment);
    }
  });

  // Tab 3: Reminders filters
  document.getElementById("reminders-class-select")?.addEventListener("change", refreshRemindersQueue);
  document.getElementById("reminders-branch-select")?.addEventListener("change", refreshRemindersQueue);
  document.getElementById("reminders-days-select")?.addEventListener("change", refreshRemindersQueue);
  document.getElementById("reminders-min-amount-input")?.addEventListener("input", refreshRemindersQueue);
  document.getElementById("reminders-search-input")?.addEventListener("input", refreshRemindersQueue);

  // Tab 3: Selection controls & export
  document.getElementById("cb-select-all-defaulters")?.addEventListener("change", handleSelectAllDefaulters);
  document.getElementById("btn-clear-selection")?.addEventListener("click", handleClearDefaultersSelection);
  document.getElementById("btn-export-defaulters-csv")?.addEventListener("click", exportDefaultersToCSV);

  // Tab 3: Row Action Delegation (Checkboxes, WhatsApp, Log Call)
  document.getElementById("reminders-tbody")?.addEventListener("change", handleDefaulterRowCheckboxChange);
  document.getElementById("reminders-tbody")?.addEventListener("click", handleDefaulterRowActionClick);

  // Tab 3: WhatsApp Customizer Modal
  document.getElementById("btn-close-wa-modal")?.addEventListener("click", closeWhatsAppModal);
  document.getElementById("btn-cancel-wa-modal")?.addEventListener("click", closeWhatsAppModal);
  document.getElementById("btn-reset-wa-text")?.addEventListener("click", handleResetWhatsAppText);
  document.getElementById("btn-dispatch-whatsapp")?.addEventListener("click", handleDispatchWhatsAppReminder);

  // Tab 3: Log Call Modal
  document.getElementById("btn-close-call-modal")?.addEventListener("click", closeLogCallModal);
  document.getElementById("btn-cancel-call-modal")?.addEventListener("click", closeLogCallModal);
  document.getElementById("log-call-modal")?.addEventListener("click", handleQuickCallChipClick);
  document.getElementById("log-call-form")?.addEventListener("submit", handleSaveCallLogSubmit);

  // Tab 3: Batch WhatsApp Modal
  document.getElementById("btn-batch-whatsapp-open")?.addEventListener("click", openBatchWhatsAppModal);
  document.getElementById("btn-close-batch-modal")?.addEventListener("click", closeBatchWhatsAppModal);
  document.getElementById("btn-close-batch-modal-footer")?.addEventListener("click", closeBatchWhatsAppModal);
  document.getElementById("btn-copy-bulk-list")?.addEventListener("click", handleCopyBulkBroadcastList);
  document.getElementById("batch-modal-tbody")?.addEventListener("click", handleBatchRowSendClick);

  // Tab 1: Export Actions (CSV + XLSX)
  document.getElementById("btn-export-register")?.addEventListener("click", exportFeeRegisterToCSV);
  document.getElementById("btn-export-excel")?.addEventListener("click", exportFeeRegisterToExcel);

  // Tab 1: Excel Import Modal Events
  document.getElementById("btn-open-import-modal")?.addEventListener("click", openExcelImportModal);
  document.getElementById("btn-close-import-modal")?.addEventListener("click", closeExcelImportModal);
  document.getElementById("btn-cancel-import-modal")?.addEventListener("click", closeExcelImportModal);
  document.getElementById("btn-trigger-file-select")?.addEventListener("click", () => {
    document.getElementById("excel-import-file-input")?.click();
  });
  document.getElementById("excel-import-file-input")?.addEventListener("change", handleExcelFileSelect);
  document.getElementById("import-preview-tbody")?.addEventListener("change", handleDisambiguateStudentSelect);
  document.getElementById("btn-confirm-import")?.addEventListener("click", handleConfirmCommitImport);
  document.getElementById("import-class-select")?.addEventListener("change", (e) => {
    const input = document.getElementById("import-monthly-fee-input");
    if (input) input.value = getMonthlyFeeForClass(e.target.value);
  });

  // Modal Open/Close Controls
  document.getElementById("btn-open-record-modal")?.addEventListener("click", () => openPaymentModal());
  document.getElementById("btn-close-record-modal")?.addEventListener("click", () => closeRecordModal());
  document.getElementById("btn-cancel-record-modal")?.addEventListener("click", () => closeRecordModal());

  // Allocation Mode Buttons
  document.getElementById("btn-mode-multi")?.addEventListener("click", () => setAllocationMode("multi"));
  document.getElementById("btn-mode-auto")?.addEventListener("click", () => setAllocationMode("auto"));
  document.getElementById("btn-mode-single")?.addEventListener("click", () => setAllocationMode("single"));

  // Multi-charge Quick Buttons
  document.getElementById("btn-select-all-charges")?.addEventListener("click", handleSelectAllCharges);
  document.getElementById("btn-clear-charges")?.addEventListener("click", handleClearCharges);
  document.getElementById("btn-trigger-fifo")?.addEventListener("click", handleTriggerFifo);

  // Split Tender Inputs
  document.getElementById("split-cash-amount")?.addEventListener("input", validateSplitBalance);
  document.getElementById("split-upi-amount")?.addEventListener("input", validateSplitBalance);

  // Payment Amount Input Listener
  document.getElementById("pay-amount-input")?.addEventListener("input", onPaymentAmountInput);

  // Void Modal Events
  document.getElementById("btn-close-void-modal")?.addEventListener("click", () => closeVoidModal());
  document.getElementById("btn-cancel-void-modal")?.addEventListener("click", () => closeVoidModal());
  document.getElementById("void-payment-form")?.addEventListener("submit", handleVoidPaymentSubmit);

  // Receipt Preview Modal Events
  document.getElementById("btn-close-receipt-modal")?.addEventListener("click", () => closeReceiptModal());
  document.getElementById("btn-print-receipt")?.addEventListener("click", () => window.print());
  document.getElementById("btn-copy-receipt-text")?.addEventListener("click", handleCopyReceiptText);
  document.getElementById("btn-share-whatsapp-receipt")?.addEventListener("click", handleShareWhatsAppReceipt);

  // Modal backdrop close on ESC
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeRecordModal();
      closeVoidModal();
      closeReceiptModal();
      closeExcelImportModal();
      closeWhatsAppModal();
      closeLogCallModal();
      closeBatchWhatsAppModal();
    }
  });

  // Modal student selector & fee types
  document.getElementById("pay-student-select")?.addEventListener("change", onStudentSelected);
  document.querySelectorAll('input[name="fee_type"]').forEach((r) => r.addEventListener("change", onFeeTypeChanged));
  document.querySelectorAll('input[name="payment_method"]').forEach((r) => r.addEventListener("change", onPaymentMethodChanged));
  document.getElementById("record-payment-form")?.addEventListener("submit", handleRecordPaymentSubmit);
}

function switchTab(tabId) {
  activeTab = tabId;

  document.querySelectorAll(".tabs .tab-btn").forEach((btn) => {
    const isActive = btn.dataset.tab === tabId;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-selected", isActive ? "true" : "false");
  });

  document.querySelectorAll(".tab-pane").forEach((pane) => {
    pane.classList.remove("active");
  });

  const activePane = document.getElementById(`pane-${tabId}`);
  if (activePane) activePane.classList.add("active");

  if (tabId === "register") {
    refreshRegisterView();
  } else if (tabId === "transactions") {
    renderTransactionsTable();
  } else if (tabId === "reminders") {
    refreshRemindersQueue();
  }
}

// -----------------------------------------------------------------------------
// 7. UPGRADED MULTI-CHARGE & SPLIT-TENDER PAYMENT MODAL
// -----------------------------------------------------------------------------

function populateStudentSelect() {
  const select = document.getElementById("pay-student-select");
  if (!select) return;

  const sortedStudents = [...allStudents]
    .filter((s) => s.loginDisabled !== true && s.loginDisabled !== "true" && s.login_disabled !== true && s.login_disabled !== "true")
    .sort((a, b) => (a.name || "").localeCompare(b.name || ""));

  let html = `<option value="">-- Choose student (${sortedStudents.length}) --</option>`;
  sortedStudents.forEach((s) => {
    const adm = s.admissionNumber || "—";
    const cls = s.class || "—";
    const branch = s.branch || "";
    html += `<option value="${s.id}" data-class="${cls}" data-branch="${branch}">[${adm}] ${s.name} (Class ${cls})</option>`;
  });
  select.innerHTML = html;
}

function setAllocationMode(mode) {
  allocationMode = mode;

  const btnMulti = document.getElementById("btn-mode-multi");
  const btnAuto = document.getElementById("btn-mode-auto");
  const btnSingle = document.getElementById("btn-mode-single");

  if (btnMulti) btnMulti.className = mode === "multi" ? "btn btn-sm btn-primary" : "btn btn-sm btn-ghost";
  if (btnAuto) btnAuto.className = mode === "auto" ? "btn btn-sm btn-primary" : "btn btn-sm btn-ghost";
  if (btnSingle) btnSingle.className = mode === "single" ? "btn btn-sm btn-primary" : "btn btn-sm btn-ghost";

  const chargesWrapper = document.getElementById("modal-charges-wrapper");
  const singleWrapper = document.getElementById("field-single-wrapper");
  const fifoBtn = document.getElementById("btn-trigger-fifo");
  const summaryCard = document.getElementById("allocation-summary-card");

  if (mode === "single") {
    if (chargesWrapper) chargesWrapper.style.display = "none";
    if (singleWrapper) singleWrapper.style.display = "block";
    if (fifoBtn) fifoBtn.style.display = "none";
    if (summaryCard) summaryCard.style.display = "none";
  } else if (mode === "auto") {
    if (chargesWrapper) chargesWrapper.style.display = "block";
    if (singleWrapper) singleWrapper.style.display = "none";
    if (fifoBtn) fifoBtn.style.display = "inline-block";
    if (summaryCard) summaryCard.style.display = "block";
  } else {
    // "multi"
    if (chargesWrapper) chargesWrapper.style.display = "block";
    if (singleWrapper) singleWrapper.style.display = "none";
    if (fifoBtn) fifoBtn.style.display = "none";
    if (summaryCard) summaryCard.style.display = "block";
  }

  recalculateAllocationsSummary();
}

async function openPaymentModal(prefill = {}) {
  const modal = document.getElementById("record-payment-modal");
  const form = document.getElementById("record-payment-form");
  if (!modal || !form) return;

  form.reset();

  // Reset method cards
  const cashRadio = document.querySelector('input[name="payment_method"][value="cash"]');
  if (cashRadio) cashRadio.checked = true;
  onPaymentMethodChanged();

  const studentSelect = document.getElementById("pay-student-select");
  if (prefill.studentId && studentSelect) {
    studentSelect.value = prefill.studentId;
    await onStudentSelected();
  } else {
    const preview = document.getElementById("pay-student-preview");
    if (preview) preview.style.display = "none";
    currentStudentCharges = [];
    renderChargesChecklist([]);
  }

  // Pre-select charge if clicked from register cell
  if (prefill.monthYear || prefill.feeType) {
    const match = currentStudentCharges.find(
      (c) => (prefill.feeType === "admission" && c.feeType === "admission") ||
        (prefill.monthYear && c.monthYear === prefill.monthYear)
    );
    if (match) {
      const box = document.querySelector(`.charge-check-box[value="${match.id}"]`);
      if (box) box.checked = true;
      const row = box?.closest(".charge-check-row");
      if (row) row.classList.add("selected");
    }
  }

  // Default to multi-charge mode
  setAllocationMode(prefill.feeType && !prefill.monthYear ? "single" : "multi");

  if (prefill.amount) {
    const amtInput = document.getElementById("pay-amount-input");
    if (amtInput) amtInput.value = prefill.amount;
  }

  recalculateAllocationsSummary();
  modal.classList.add("active");
}

function closeRecordModal() {
  document.getElementById("record-payment-modal")?.classList.remove("active");
}

async function onStudentSelected() {
  const studentId = document.getElementById("pay-student-select")?.value;
  const preview = document.getElementById("pay-student-preview");
  const previewClass = document.getElementById("preview-student-class");
  const previewBranch = document.getElementById("preview-student-branch");
  const previewAdmission = document.getElementById("preview-admission-status");
  const previewCredit = document.getElementById("preview-credit-balance");

  if (!studentId || !studentMap[studentId]) {
    if (preview) preview.style.display = "none";
    currentStudentCharges = [];
    renderChargesChecklist([]);
    return;
  }

  const student = studentMap[studentId];
  if (preview) preview.style.display = "block";
  if (previewClass) previewClass.textContent = student.class || "—";
  if (previewBranch) previewBranch.textContent = student.branch || "—";

  const isAdmissionPaid = admissionPaidSet.has(studentId);
  if (previewAdmission) {
    previewAdmission.innerHTML = isAdmissionPaid
      ? `<span class="badge badge--success">Admission Paid</span>`
      : `<span class="badge badge--warning">Admission Pending</span>`;
  }

  // Fetch full student charges & fee ledger status
  try {
    const acadYear = document.getElementById("register-year-select")?.value || getAcademicYear();
    const [charges, status] = await Promise.all([
      getStudentCharges(studentId, acadYear),
      getStudentFeeStatus(studentId, student.class)
    ]);

    currentStudentCharges = charges || [];
    currentStudentCredit = status?.creditBalance || 0;

    if (previewCredit) {
      previewCredit.textContent = `₹${currentStudentCredit.toLocaleString("en-IN")}`;
      if (currentStudentCredit > 0) {
        previewCredit.textContent += " (Advance Credit)";
      }
    }

    renderChargesChecklist(currentStudentCharges);
  } catch (err) {
    console.error("Error loading student charges:", err);
  }

  recalculateAllocationsSummary();
}

function renderChargesChecklist(charges = []) {
  const container = document.getElementById("modal-charges-checklist");
  if (!container) return;

  if (charges.length === 0) {
    container.innerHTML = `
      <div style="padding: 16px; text-align: center; color: var(--c-text-muted); font-size: var(--fs-xs);">
        Select a student above to inspect their fee charges.
      </div>
    `;
    return;
  }

  container.innerHTML = charges
    .map((c) => {
      const isPaid = c.status === "paid" || c.outstanding <= 0;
      let badge = `<span class="badge badge--success">Paid</span>`;

      if (c.status === "overdue") {
        badge = `<span class="badge badge--danger">Overdue</span>`;
      } else if (c.status === "due") {
        badge = `<span class="badge badge--warning">Due</span>`;
      } else if (c.status === "partial") {
        badge = `<span class="badge badge--warning">Partial (Bal: ₹${c.outstanding})</span>`;
      } else if (c.status === "upcoming") {
        badge = `<span class="badge">Upcoming</span>`;
      }

      return `
        <div class="charge-check-row ${isPaid ? 'row-paid' : ''}" data-charge-id="${c.id}" style="${isPaid ? 'opacity: 0.55;' : ''}">
          <label>
            <input 
              type="checkbox" 
              class="charge-check-box" 
              value="${c.id}" 
              ${isPaid ? 'disabled' : ''}
              data-outstanding="${c.outstanding}">
            <div>
              <div style="font-weight: 700; color: var(--c-forest);">${escapeHtml(c.label)}</div>
              <div style="font-size: 11px; color: var(--c-text-muted);">Payable: ₹${c.payableAmount || c.amount}</div>
            </div>
          </label>
          <div style="display: flex; align-items: center; gap: 8px;">
            ${badge}
            <input 
              type="number" 
              class="charge-alloc-amount-input" 
              data-charge-id="${c.id}" 
              value="${c.outstanding}" 
              max="${c.outstanding}" 
              min="0"
              ${isPaid ? 'disabled' : ''}>
          </div>
        </div>
      `;
    })
    .join("");

  // Attach change listeners to checklist rows
  container.querySelectorAll(".charge-check-box").forEach((box) => {
    box.addEventListener("change", (e) => {
      const row = e.target.closest(".charge-check-row");
      row?.classList.toggle("selected", e.target.checked);
      syncTotalFromCheckedCharges();
      recalculateAllocationsSummary();
    });
  });

  container.querySelectorAll(".charge-alloc-amount-input").forEach((inp) => {
    inp.addEventListener("input", () => {
      syncTotalFromCheckedCharges();
      recalculateAllocationsSummary();
    });
  });
}

function handleSelectAllCharges() {
  const boxes = document.querySelectorAll("#modal-charges-checklist .charge-check-box:not(:disabled)");
  boxes.forEach((box) => {
    box.checked = true;
    box.closest(".charge-check-row")?.classList.add("selected");
  });
  syncTotalFromCheckedCharges();
  recalculateAllocationsSummary();
}

function handleClearCharges() {
  const boxes = document.querySelectorAll("#modal-charges-checklist .charge-check-box");
  boxes.forEach((box) => {
    box.checked = false;
    box.closest(".charge-check-row")?.classList.remove("selected");
  });
  syncTotalFromCheckedCharges();
  recalculateAllocationsSummary();
}

function syncTotalFromCheckedCharges() {
  if (allocationMode !== "multi") return;

  const boxes = document.querySelectorAll("#modal-charges-checklist .charge-check-box:checked");
  let sum = 0;
  boxes.forEach((box) => {
    const row = box.closest(".charge-check-row");
    const amtInput = row?.querySelector(".charge-alloc-amount-input");
    sum += Number(amtInput?.value) || Number(box.dataset.outstanding) || 0;
  });

  const amtInput = document.getElementById("pay-amount-input");
  if (amtInput && sum > 0) {
    amtInput.value = roundCurrency(sum);
  }
}

function onPaymentAmountInput() {
  if (allocationMode === "auto") {
    handleTriggerFifo();
  } else {
    recalculateAllocationsSummary();
  }
}

function handleTriggerFifo() {
  const amtInput = document.getElementById("pay-amount-input");
  const enteredAmount = parseFloat(amtInput?.value) || 0;
  if (enteredAmount <= 0) return;

  const result = allocatePayment(enteredAmount, currentStudentCharges, { mode: "auto" });

  // Uncheck all boxes first
  document.querySelectorAll("#modal-charges-checklist .charge-check-box").forEach((box) => {
    box.checked = false;
    box.closest(".charge-check-row")?.classList.remove("selected");
  });

  // Check and populate allocated charges
  result.allocations.forEach((al) => {
    const box = document.querySelector(`.charge-check-box[value="${al.chargeId}"]`);
    if (box) {
      box.checked = true;
      const row = box.closest(".charge-check-row");
      row?.classList.add("selected");
      const numInput = row?.querySelector(".charge-alloc-amount-input");
      if (numInput) numInput.value = al.amount;
    }
  });

  recalculateAllocationsSummary();
}

function recalculateAllocationsSummary() {
  const summaryCard = document.getElementById("allocation-summary-card");
  const allocAmtEl = document.getElementById("summary-allocated-amt");
  const creditAmtEl = document.getElementById("summary-credit-amt");
  const textEl = document.getElementById("summary-breakdown-text");
  const amtInput = document.getElementById("pay-amount-input");
  if (!summaryCard) return;

  const totalAmount = parseFloat(amtInput?.value) || 0;

  if (allocationMode === "single") {
    summaryCard.style.display = "none";
    return;
  }

  summaryCard.style.display = "block";

  // Calculate sum of active allocations
  let allocatedSum = 0;
  const checkedBoxes = document.querySelectorAll("#modal-charges-checklist .charge-check-box:checked");
  const allocatedItems = [];

  checkedBoxes.forEach((box) => {
    const row = box.closest(".charge-check-row");
    const numInput = row?.querySelector(".charge-alloc-amount-input");
    const allocVal = parseFloat(numInput?.value) || parseFloat(box.dataset.outstanding) || 0;
    allocatedSum += allocVal;

    const chargeObj = currentStudentCharges.find((c) => c.id === box.value);
    if (chargeObj) {
      allocatedItems.push(`${chargeObj.label} (₹${allocVal})`);
    }
  });

  const unallocatedCredit = Math.max(0, roundCurrency(totalAmount - allocatedSum));

  if (allocAmtEl) allocAmtEl.textContent = `₹${allocatedSum.toLocaleString("en-IN")}`;
  if (creditAmtEl) {
    creditAmtEl.textContent = `+₹${unallocatedCredit.toLocaleString("en-IN")}`;
    creditAmtEl.style.color = unallocatedCredit > 0 ? "var(--c-success)" : "var(--c-text-muted)";
  }

  if (textEl) {
    if (allocatedItems.length === 0) {
      textEl.textContent = totalAmount > 0
        ? `Entire ₹${totalAmount.toLocaleString("en-IN")} will be retained as unallocated Advance Credit.`
        : "No charges selected yet.";
    } else {
      let desc = `Covering: ${allocatedItems.join(", ")}`;
      if (unallocatedCredit > 0) {
        desc += ` · Surplus ₹${unallocatedCredit.toLocaleString("en-IN")} stored as Advance Credit.`;
      }
      textEl.textContent = desc;
    }
  }

  // Update split tender balance if split mode active
  validateSplitBalance();
}

function onPaymentMethodChanged() {
  const selectedMethod = document.querySelector('input[name="payment_method"]:checked')?.value || "cash";
  const splitBox = document.getElementById("split-tender-box");
  const upiRefField = document.getElementById("field-upi-ref");

  // Update cards active state
  document.querySelectorAll(".payment-method-toggle .method-radio-card").forEach((card) => {
    const radio = card.querySelector('input[type="radio"]');
    card.classList.toggle("active", radio?.checked);
  });

  if (selectedMethod === "split") {
    if (splitBox) splitBox.style.display = "block";
    if (upiRefField) upiRefField.style.display = "none";
    // Initialize split amounts
    const totalAmount = parseFloat(document.getElementById("pay-amount-input")?.value) || 0;
    const cashInput = document.getElementById("split-cash-amount");
    const upiInput = document.getElementById("split-upi-amount");
    if (cashInput && (!cashInput.value || Number(cashInput.value) <= 0)) {
      cashInput.value = Math.floor(totalAmount / 2);
    }
    if (upiInput && (!upiInput.value || Number(upiInput.value) <= 0)) {
      upiInput.value = totalAmount - (Number(cashInput?.value) || 0);
    }
    validateSplitBalance();
  } else if (selectedMethod === "upi") {
    if (splitBox) splitBox.style.display = "none";
    if (upiRefField) upiRefField.style.display = "block";
  } else {
    // cash
    if (splitBox) splitBox.style.display = "none";
    if (upiRefField) upiRefField.style.display = "none";
  }
}

function validateSplitBalance() {
  const selectedMethod = document.querySelector('input[name="payment_method"]:checked')?.value;
  if (selectedMethod !== "split") return true;

  const totalAmount = roundCurrency(parseFloat(document.getElementById("pay-amount-input")?.value) || 0);
  const cashAmount = roundCurrency(parseFloat(document.getElementById("split-cash-amount")?.value) || 0);
  const upiAmount = roundCurrency(parseFloat(document.getElementById("split-upi-amount")?.value) || 0);
  const indicator = document.getElementById("split-balance-indicator");

  const sum = roundCurrency(cashAmount + upiAmount);
  const diff = roundCurrency(totalAmount - sum);

  if (!indicator) return true;

  if (diff === 0 && totalAmount > 0) {
    indicator.innerHTML = `<span style="color: var(--c-success);">✓ Balanced: Cash ₹${cashAmount} + UPI ₹${upiAmount} = Total ₹${totalAmount}</span>`;
    return true;
  } else {
    indicator.innerHTML = `<span style="color: var(--c-danger);">⚠️ Sum (₹${sum}) does not equal Total Amount (₹${totalAmount}). Difference: ₹${diff}</span>`;
    return false;
  }
}

function onFeeTypeChanged() {
  const selectedType = document.querySelector('input[name="fee_type"]:checked')?.value;
  const monthWrapper = document.getElementById("field-single-month-wrapper");
  const monthInput = document.getElementById("pay-month-input");

  if (selectedType === FEE_TYPES.ADMISSION) {
    if (monthWrapper) monthWrapper.style.display = "none";
    if (monthInput) monthInput.required = false;
  } else {
    if (monthWrapper) monthWrapper.style.display = "block";
    if (monthInput) monthInput.required = true;
  }
}

async function handleRecordPaymentSubmit(e) {
  e.preventDefault();
  const submitBtn = document.getElementById("btn-save-payment");
  const studentId = document.getElementById("pay-student-select")?.value;
  const amount = parseFloat(document.getElementById("pay-amount-input")?.value);
  const paymentMethod = document.querySelector('input[name="payment_method"]:checked')?.value;
  const remarks = document.getElementById("pay-remarks-input")?.value?.trim() || "";

  if (!studentId) {
    toast.error("Please select a student.");
    return;
  }
  if (!amount || amount <= 0) {
    toast.error("Please enter a valid amount greater than 0.");
    return;
  }
  if (!paymentMethod) {
    toast.error("Please select a payment method.");
    return;
  }

  if (paymentMethod === "split") {
    if (!validateSplitBalance()) {
      toast.error("Split tender amounts must equal the total amount.");
      return;
    }
  }

  const student = studentMap[studentId];
  const branch = student?.branch || admin.branch || "MAN";
  const academicYear = document.getElementById("register-year-select")?.value || getAcademicYear();

  let allocations = [];
  let feeType = "monthly";
  let monthYear = null;

  if (allocationMode === "single") {
    feeType = document.querySelector('input[name="fee_type"]:checked')?.value || "monthly";
    monthYear = document.getElementById("pay-month-input")?.value || null;
    if (feeType === "monthly" && !monthYear) {
      toast.error("Please select the fee month.");
      return;
    }
  } else {
    // Multi or Auto mode: extract allocations from checked boxes
    const checkedBoxes = document.querySelectorAll("#modal-charges-checklist .charge-check-box:checked");
    checkedBoxes.forEach((box) => {
      const row = box.closest(".charge-check-row");
      const numInput = row?.querySelector(".charge-alloc-amount-input");
      const allocAmount = parseFloat(numInput?.value) || parseFloat(box.dataset.outstanding) || 0;
      if (allocAmount > 0) {
        allocations.push({
          chargeId: box.value,
          amount: roundCurrency(allocAmount)
        });
      }
    });
  }

  const payload = {
    studentId,
    amount,
    paymentMethod,
    branch,
    remarks,
    recordedBy: admin.id,
    academicYear,
    allocations: allocations.length > 0 ? allocations : null
  };

  if (allocationMode === "single") {
    payload.feeType = feeType;
    payload.monthYear = monthYear;
  }

  if (paymentMethod === "split") {
    payload.splitDetails = {
      cashAmount: parseFloat(document.getElementById("split-cash-amount")?.value) || 0,
      upiAmount: parseFloat(document.getElementById("split-upi-amount")?.value) || 0,
      upiReference: document.getElementById("split-upi-ref")?.value?.trim() || null
    };
  } else if (paymentMethod === "upi") {
    payload.referenceNo = document.getElementById("pay-reference-input")?.value?.trim() || null;
  }

  try {
    setButtonLoading(submitBtn, true);

    const createdPayment = await recordPayment(payload);

    toast.success(`Fee receipt generated for ₹${amount.toLocaleString("en-IN")}.`);
    closeRecordModal();

    await Promise.all([refreshSummaryStats(), refreshPayments()]);
    await refreshRegisterView();
    await refreshRemindersQueue();

    // Open instant receipt modal with itemized breakdown
    if (createdPayment) {
      openReceiptModal(createdPayment);
    }
  } catch (err) {
    console.error("Error saving fee payment:", err);
    toast.error(err.message || "Failed to record payment.");
  } finally {
    setButtonLoading(submitBtn, false);
  }
}

// -----------------------------------------------------------------------------
// 8. VOID PAYMENT MODAL HANDLERS (AUDIT TRAIL COMPLIANCE)
// -----------------------------------------------------------------------------

function openVoidModal(info) {
  selectedPaymentForVoid = info;
  const modal = document.getElementById("void-payment-modal");
  if (!modal) return;

  const rcptEl = document.getElementById("void-receipt-no");
  const studentEl = document.getElementById("void-student-name");
  const amtEl = document.getElementById("void-amount");
  const reasonInput = document.getElementById("void-reason-input");

  if (rcptEl) rcptEl.textContent = info.receiptNo || "—";
  if (studentEl) studentEl.textContent = info.studentName || "—";
  if (amtEl) amtEl.textContent = `₹${(Number(info.amount) || 0).toLocaleString("en-IN")}`;
  if (reasonInput) reasonInput.value = "";

  modal.classList.add("active");
}

function closeVoidModal() {
  document.getElementById("void-payment-modal")?.classList.remove("active");
  selectedPaymentForVoid = null;
}

async function handleVoidPaymentSubmit(e) {
  e.preventDefault();
  if (!selectedPaymentForVoid) return;

  const reasonInput = document.getElementById("void-reason-input");
  const reason = String(reasonInput?.value || "").trim();

  if (reason.length < 3) {
    toast.error("Please enter a valid reason for voiding (min 3 characters).");
    return;
  }

  const submitBtn = document.getElementById("btn-confirm-void");

  try {
    setButtonLoading(submitBtn, true);

    await voidPayment(selectedPaymentForVoid.id, reason);
    toast.success("Receipt has been voided. Audit log updated.");
    closeVoidModal();

    await Promise.all([refreshSummaryStats(), refreshPayments()]);
    await refreshRegisterView();
    await refreshRemindersQueue();
  } catch (err) {
    console.error("Error voiding payment:", err);
    toast.error(err.message || "Failed to void payment.");
  } finally {
    setButtonLoading(submitBtn, false);
  }
}

// -----------------------------------------------------------------------------
// 9. RECEIPT PREVIEW & WHATSAPP SHARING
// -----------------------------------------------------------------------------

function openReceiptModal(payment) {
  selectedPaymentForReceipt = payment;
  const modal = document.getElementById("receipt-preview-modal");
  if (!modal) return;

  const student = payment.student || studentMap[payment.studentId] || {};
  const branch = student.branch || payment.branch || "ALP";
  const receiptNo = payment.receiptNo || `SA-${branch}-${payment.id?.substring(0, 6).toUpperCase()}`;

  const numEl = document.getElementById("rcpt-number");
  const dateEl = document.getElementById("rcpt-date");
  const studentEl = document.getElementById("rcpt-student");
  const admEl = document.getElementById("rcpt-adm");
  const classEl = document.getElementById("rcpt-class");
  const methodEl = document.getElementById("rcpt-method");
  const totalEl = document.getElementById("rcpt-total-amount");
  const branchEl = document.getElementById("rcpt-branch-address");
  const tbody = document.getElementById("rcpt-items-tbody");

  if (numEl) numEl.textContent = receiptNo;
  if (dateEl) dateEl.textContent = payment.paymentDate ? formatLogDate(payment.paymentDate) : formatISTFullDate();
  if (studentEl) studentEl.textContent = student.name || "Student";
  if (admEl) admEl.textContent = student.admissionNumber || "—";
  if (classEl) classEl.textContent = `Class ${student.class || "—"}`;

  let methodText = (payment.paymentMethod || "Cash").toUpperCase();
  if (payment.paymentMethod === "split") {
    methodText = `SPLIT (Cash: ₹${payment.cashAmount || 0} + UPI: ₹${payment.upiAmount || 0})`;
  }
  if (methodEl) methodEl.textContent = methodText;
  if (totalEl) totalEl.textContent = `₹${(Number(payment.amount) || 0).toLocaleString("en-IN")}`;

  if (branchEl) {
    branchEl.textContent = branch === "MAN"
      ? "Mannancherry Campus · Alappuzha, Kerala"
      : "Alappuzha Main Campus · Kerala";
  }

  if (tbody) {
    if (payment.allocations && payment.allocations.length > 0) {
      tbody.innerHTML = payment.allocations
        .map((al) => {
          const chg = currentStudentCharges.find((c) => c.id === al.chargeId);
          const desc = chg ? chg.label : (al.chargeLabel || "Tuition Fee Charge");
          return `
            <tr>
              <td>${escapeHtml(desc)}</td>
              <td style="text-align: right; font-weight: 600;">₹${(Number(al.amount) || 0).toLocaleString("en-IN")}</td>
            </tr>
          `;
        })
        .join("");
    } else {
      const isAdmission = payment.feeType === FEE_TYPES.ADMISSION;
      const desc = isAdmission
        ? "One-time Admission & Registration Fee"
        : `Monthly Tuition Fee (${formatMonthYear(payment.monthYear)})`;

      tbody.innerHTML = `
        <tr>
          <td>${escapeHtml(desc)}</td>
          <td style="text-align: right; font-weight: 600;">₹${(Number(payment.amount) || 0).toLocaleString("en-IN")}</td>
        </tr>
      `;
    }
  }

  modal.classList.add("active");
}

function closeReceiptModal() {
  document.getElementById("receipt-preview-modal")?.classList.remove("active");
  selectedPaymentForReceipt = null;
}

function handleCopyReceiptText() {
  if (!selectedPaymentForReceipt) return;
  const p = selectedPaymentForReceipt;
  const student = p.student || studentMap[p.studentId] || {};
  const msg = generateReceiptWhatsAppMessage({
    receiptNo: p.receiptNo || "SA-RCPT",
    paymentDate: p.paymentDate || getISTTodayIso(),
    studentName: student.name || "Student",
    studentClass: student.class || "",
    admissionNumber: student.admissionNumber || "",
    branch: student.branch || p.branch || "ALP",
    amount: p.amount,
    paymentMethod: p.paymentMethod || "Cash",
    items: p.allocations && p.allocations.length > 0
      ? p.allocations.map((al) => ({
          description: al.chargeLabel || "Tuition Charge",
          amount: al.amount
        }))
      : [
          {
            description: p.feeType === FEE_TYPES.ADMISSION ? "Admission Fee" : `Monthly Fee (${formatMonthYear(p.monthYear)})`,
            amount: p.amount
          }
        ]
  });

  navigator.clipboard.writeText(msg).then(() => {
    toast.success("Receipt text copied to clipboard.");
  }).catch(() => {
    toast.error("Could not copy to clipboard.");
  });
}

function handleShareWhatsAppReceipt() {
  if (!selectedPaymentForReceipt) return;
  const p = selectedPaymentForReceipt;
  const student = p.student || studentMap[p.studentId] || {};
  const phone = student.phone || student.parentPhone || "";

  const msg = generateReceiptWhatsAppMessage({
    receiptNo: p.receiptNo || "SA-RCPT",
    paymentDate: p.paymentDate || getISTTodayIso(),
    studentName: student.name || "Student",
    studentClass: student.class || "",
    admissionNumber: student.admissionNumber || "",
    branch: student.branch || p.branch || "ALP",
    amount: p.amount,
    paymentMethod: p.paymentMethod || "Cash",
    items: p.allocations && p.allocations.length > 0
      ? p.allocations.map((al) => ({
          description: al.chargeLabel || "Tuition Charge",
          amount: al.amount
        }))
      : [
          {
            description: p.feeType === FEE_TYPES.ADMISSION ? "Admission Fee" : `Monthly Fee (${formatMonthYear(p.monthYear)})`,
            amount: p.amount
          }
        ]
  });

  let cleanPhone = String(phone).replace(/\D/g, "");
  if (cleanPhone.length === 10) cleanPhone = `91${cleanPhone}`;

  const waUrl = cleanPhone
    ? `https://wa.me/${cleanPhone}?text=${encodeURIComponent(msg)}`
    : `https://wa.me/?text=${encodeURIComponent(msg)}`;

  window.open(waUrl, "_blank");
}

// -----------------------------------------------------------------------------
// 10. OVERDUE REMINDERS & CALL LOGGING DISPATCH
// -----------------------------------------------------------------------------

function updateLastContactedCell(studentId, channel, note) {
  const cell = document.querySelector(`.last-contacted-cell[data-student-id="${studentId}"]`);
  if (!cell) return;
  const channelColor = channel === "whatsapp" ? "#25D366" : (channel === "call" ? "var(--c-teal)" : "var(--c-text-muted)");
  const channelLabel = channel ? channel.toUpperCase() : "LOG";
  cell.innerHTML = `
    <div style="font-size:11px; font-weight:600;" title="${escapeHtml(note || "")}">
      <span style="color:${channelColor};">${escapeHtml(channelLabel)}</span> · Today
    </div>
    ${note ? `<div style="font-size:10px; color:var(--c-text-muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:140px;" title="${escapeHtml(note)}">${escapeHtml(note)}</div>` : ""}
  `;
}

function handleSelectAllDefaulters(e) {
  const checked = e.target.checked;
  filteredDefaultersList.forEach((d) => {
    if (checked) {
      selectedDefaulterIds.add(d.id);
    } else {
      selectedDefaulterIds.delete(d.id);
    }
  });
  renderRemindersTable(filteredDefaultersList);
  updateBulkSelectionBar();
}

function handleClearDefaultersSelection() {
  selectedDefaulterIds.clear();
  renderRemindersTable(filteredDefaultersList);
  updateBulkSelectionBar();
}

function handleDefaulterRowCheckboxChange(e) {
  const cb = e.target.closest(".cb-reminder-student");
  if (!cb) return;
  const studentId = cb.dataset.studentId;
  if (cb.checked) {
    selectedDefaulterIds.add(studentId);
  } else {
    selectedDefaulterIds.delete(studentId);
  }
  const selectAllCb = document.getElementById("cb-select-all-defaulters");
  if (selectAllCb) {
    const allSelected = filteredDefaultersList.length > 0 && filteredDefaultersList.every((d) => selectedDefaulterIds.has(d.id));
    const someSelected = filteredDefaultersList.some((d) => selectedDefaulterIds.has(d.id));
    selectAllCb.checked = allSelected;
    selectAllCb.indeterminate = !allSelected && someSelected;
  }
  updateBulkSelectionBar();
}

function handleDefaulterRowActionClick(e) {
  const waBtn = e.target.closest(".btn-whatsapp-reminder");
  const callBtn = e.target.closest(".btn-log-call");

  if (waBtn) {
    const studentId = waBtn.dataset.studentId;
    const defaulter = allDefaultersList.find((d) => d.id === studentId);
    if (defaulter) openWhatsAppModal(defaulter);
    return;
  }

  if (callBtn) {
    const studentId = callBtn.dataset.studentId;
    const defaulter = allDefaultersList.find((d) => d.id === studentId);
    if (defaulter) openLogCallModal(defaulter);
    return;
  }
}

// Single WhatsApp Reminder Modal
function openWhatsAppModal(defaulter) {
  activeReminderDefaulter = defaulter;
  const modal = document.getElementById("whatsapp-reminder-modal");
  if (!modal) return;

  const nameEl = document.getElementById("wa-modal-student-name");
  const classEl = document.getElementById("wa-modal-student-class");
  const parentEl = document.getElementById("wa-modal-parent-name");
  const phoneEl = document.getElementById("wa-modal-phone");
  const txtInput = document.getElementById("wa-reminder-text-input");

  if (nameEl) nameEl.textContent = defaulter.studentName;
  if (classEl) classEl.textContent = `Class ${defaulter.class} (${defaulter.branch})`;
  if (parentEl) parentEl.textContent = defaulter.parentName;
  if (phoneEl) phoneEl.textContent = defaulter.phone || "No phone recorded";

  const defaultMsg = formatWhatsAppReminderMessage({
    parentName: defaulter.parentName,
    branch: defaulter.branch,
    studentName: defaulter.studentName,
    studentClass: defaulter.class,
    months: defaulter.overdueMonths,
    totalAmount: defaulter.arrearsAmount
  });

  if (txtInput) txtInput.value = defaultMsg;
  modal.classList.add("active");
}

function closeWhatsAppModal() {
  const modal = document.getElementById("whatsapp-reminder-modal");
  if (modal) modal.classList.remove("active");
  activeReminderDefaulter = null;
}

function handleResetWhatsAppText() {
  if (!activeReminderDefaulter) return;
  const d = activeReminderDefaulter;
  const defaultMsg = formatWhatsAppReminderMessage({
    parentName: d.parentName,
    branch: d.branch,
    studentName: d.studentName,
    studentClass: d.class,
    months: d.overdueMonths,
    totalAmount: d.arrearsAmount
  });
  const txtInput = document.getElementById("wa-reminder-text-input");
  if (txtInput) txtInput.value = defaultMsg;
}

async function handleDispatchWhatsAppReminder() {
  if (!activeReminderDefaulter) return;
  const d = activeReminderDefaulter;
  const txtInput = document.getElementById("wa-reminder-text-input");
  const message = txtInput ? txtInput.value.trim() : "";

  const waUrl = generateWhatsAppReminderLink({
    phone: d.phone,
    message
  });

  window.open(waUrl, "_blank");

  try {
    await logReminder({
      studentId: d.id,
      channel: "whatsapp",
      sentBy: admin.id,
      note: `WhatsApp reminder dispatched for ${d.overdueMonths.join(", ")}`
    });
    latestReminderLogsMap.set(d.id, {
      channel: "whatsapp",
      sentAt: new Date().toISOString(),
      note: `WhatsApp sent for ${d.overdueMonths.join(", ")}`
    });
    updateLastContactedCell(d.id, "whatsapp", `WhatsApp sent for ${d.overdueMonths.join(", ")}`);
    toast.success(`WhatsApp reminder opened for ${d.studentName}.`);
  } catch (err) {
    console.warn("Could not log reminder:", err);
  }

  closeWhatsAppModal();
}

// Log Call Modal
function openLogCallModal(defaulter) {
  activeReminderDefaulter = defaulter;
  const modal = document.getElementById("log-call-modal");
  if (!modal) return;

  const sNameEl = document.getElementById("call-modal-student-name");
  const arrEl = document.getElementById("call-modal-arrears");
  const pNameEl = document.getElementById("call-modal-parent-name");
  const telLink = document.getElementById("call-modal-tel-link");
  const noteInput = document.getElementById("call-note-input");

  if (sNameEl) sNameEl.textContent = `${defaulter.studentName} (Class ${defaulter.class})`;
  if (arrEl) arrEl.textContent = formatIndianCurrency(defaulter.arrearsAmount);
  if (pNameEl) pNameEl.textContent = defaulter.parentName;
  if (telLink) {
    telLink.textContent = defaulter.phone || "No phone";
    telLink.href = defaulter.phone ? `tel:${defaulter.phone}` : "#";
  }
  if (noteInput) noteInput.value = "";

  modal.classList.add("active");
}

function closeLogCallModal() {
  const modal = document.getElementById("log-call-modal");
  if (modal) modal.classList.remove("active");
  activeReminderDefaulter = null;
}

function handleQuickCallChipClick(e) {
  const chip = e.target.closest(".quick-call-chip");
  if (!chip) return;
  const text = chip.dataset.text;
  const noteInput = document.getElementById("call-note-input");
  if (noteInput && text) {
    noteInput.value = text;
    noteInput.focus();
  }
}

async function handleSaveCallLogSubmit(e) {
  e.preventDefault();
  if (!activeReminderDefaulter) return;
  const d = activeReminderDefaulter;
  const noteInput = document.getElementById("call-note-input");
  const note = noteInput ? noteInput.value.trim() : "";
  if (!note) {
    toast.error("Please enter call notes.");
    return;
  }

  const btn = document.getElementById("btn-save-call-log");
  setButtonLoading(btn, true);

  try {
    await logReminder({
      studentId: d.id,
      channel: "call",
      sentBy: admin.id,
      note
    });

    latestReminderLogsMap.set(d.id, {
      channel: "call",
      sentAt: new Date().toISOString(),
      note
    });
    updateLastContactedCell(d.id, "call", note);

    toast.success(`Call record logged for ${d.studentName}.`);
    closeLogCallModal();
  } catch (err) {
    console.error("Error logging call:", err);
    toast.error("Failed to save call log.");
  } finally {
    setButtonLoading(btn, false);
  }
}

// Batch WhatsApp Modal
function openBatchWhatsAppModal() {
  const selected = allDefaultersList.filter((d) => selectedDefaulterIds.has(d.id));
  if (selected.length === 0) {
    toast.error("Please select at least one student.");
    return;
  }

  const modal = document.getElementById("batch-whatsapp-modal");
  const tbody = document.getElementById("batch-modal-tbody");
  if (!modal || !tbody) return;

  tbody.innerHTML = selected.map((d) => {
    return `
      <tr data-student-id="${d.id}">
        <td><strong>${escapeHtml(d.studentName)}</strong> (Class ${escapeHtml(d.class)})</td>
        <td>${escapeHtml(d.parentName)}</td>
        <td style="font-family:monospace; font-size:11px;">${escapeHtml(d.phone || "—")}</td>
        <td style="font-weight:700; color:var(--c-danger);">${formatIndianCurrency(d.arrearsAmount)}</td>
        <td style="text-align:right;">
          <button type="button" class="btn btn-primary btn-sm btn-batch-row-send" data-student-id="${d.id}" style="background:#25D366; border-color:#25D366; color:#fff; font-size:11px; padding:2px 8px;">
            Send WhatsApp
          </button>
        </td>
      </tr>
    `;
  }).join("");

  modal.classList.add("active");
}

function closeBatchWhatsAppModal() {
  const modal = document.getElementById("batch-whatsapp-modal");
  if (modal) modal.classList.remove("active");
}

async function handleBatchRowSendClick(e) {
  const btn = e.target.closest(".btn-batch-row-send");
  if (!btn) return;
  const studentId = btn.dataset.studentId;
  const d = allDefaultersList.find((item) => item.id === studentId);
  if (!d) return;

  const message = formatWhatsAppReminderMessage({
    parentName: d.parentName,
    branch: d.branch,
    studentName: d.studentName,
    studentClass: d.class,
    months: d.overdueMonths,
    totalAmount: d.arrearsAmount
  });

  const waUrl = generateWhatsAppReminderLink({
    phone: d.phone,
    message
  });

  window.open(waUrl, "_blank");

  try {
    await logReminder({
      studentId: d.id,
      channel: "whatsapp",
      sentBy: admin.id,
      note: `Batch WhatsApp reminder sent for ${d.overdueMonths.join(", ")}`
    });
    latestReminderLogsMap.set(d.id, {
      channel: "whatsapp",
      sentAt: new Date().toISOString(),
      note: "Batch WhatsApp sent"
    });
    updateLastContactedCell(d.id, "whatsapp", "Batch WhatsApp sent");
  } catch (err) {
    console.warn("Could not log reminder:", err);
  }

  btn.textContent = "Sent ✓";
  btn.style.background = "var(--c-primary-strong)";
  btn.style.borderColor = "var(--c-primary-strong)";
}

function handleCopyBulkBroadcastList() {
  const selected = allDefaultersList.filter((d) => selectedDefaulterIds.has(d.id));
  if (selected.length === 0) return;

  const lines = [
    `*SUCCESS ACADEMY — FEE DEFAULTERS SUMMARY (${getISTTodayIso()})*`,
    `Total Students: ${selected.length}`,
    "",
    ...selected.map((d, i) => `${i + 1}. ${d.studentName} (Class ${d.class}, ${d.branch}) | Parent: ${d.parentName} (${d.phone || "No phone"}) | Due: ${formatIndianCurrency(d.arrearsAmount)} (${d.overdueMonths.join(", ")})`)
  ];

  const text = lines.join("\n");
  navigator.clipboard.writeText(text).then(() => {
    toast.success("Copied broadcast summary to clipboard.");
  }).catch(() => {
    toast.error("Could not copy to clipboard.");
  });
}

function escapeHtml(str) {
  if (!str) return "";
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}
