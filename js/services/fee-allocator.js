// ==========================================================================
// FEE ALLOCATOR — PURE BUSINESS LOGIC & SIMULATION ENGINE
// Implements client-side fee allocation preview, charge status derivation,
// money formatting, discount calculations, and register totals reconciliation.
// The PostgreSQL RPC re-validates everything authoritatively upon submission.
// ==========================================================================

import { getISTTodayIso } from "../utils/date-time.js";

/**
 * Rounds monetary amounts to 2 decimal places to avoid floating point anomalies.
 * @param {number|string} amount
 * @returns {number}
 */
export function roundCurrency(amount) {
  const num = Number(amount);
  if (isNaN(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

/**
 * Formats a monetary number into Indian grouping format with Rupee symbol (e.g. ₹1,400 or ₹28,000.50).
 * @param {number|string} amount
 * @param {boolean} [showDecimalsIfZero=false]
 * @returns {string}
 */
export function formatIndianCurrency(amount, showDecimalsIfZero = false) {
  const num = roundCurrency(amount);
  const isNegative = num < 0;
  const absNum = Math.abs(num);

  const parts = absNum.toFixed(2).split(".");
  let intPart = parts[0];
  const decPart = parts[1];

  // Indian number formatting: last 3 digits, then groups of 2 digits
  let lastThree = intPart.substring(intPart.length - 3);
  const otherNumbers = intPart.substring(0, intPart.length - 3);
  if (otherNumbers !== "") {
    lastThree = "," + lastThree;
  }
  const formattedInt = otherNumbers.replace(/\B(?=(\d{2})+(?!\d))/g, ",") + lastThree;

  const formattedDec = (showDecimalsIfZero || decPart !== "00") ? `.${decPart}` : "";
  const sign = isNegative ? "-" : "";

  return `${sign}₹${formattedInt}${formattedDec}`;
}

/**
 * Calculates net monthly fee after applying flat or percentage discount.
 * Percentage discounts are rounded to the nearest integer rupee per academy policy.
 * @param {number} nominalFee
 * @param {'none'|'percent'|'flat'} discountType
 * @param {number} discountValue
 * @returns {number}
 */
export function calculateDiscountedFee(nominalFee, discountType = "none", discountValue = 0) {
  const base = Number(nominalFee) || 0;
  const val = Number(discountValue) || 0;

  if (base <= 0) return 0;
  if (!discountType || discountType === "none" || val <= 0) return roundCurrency(base);

  if (discountType === "percent") {
    const discountAmount = Math.round(base * (val / 100));
    return Math.max(0, roundCurrency(base - discountAmount));
  }

  if (discountType === "flat") {
    return Math.max(0, roundCurrency(base - val));
  }

  return roundCurrency(base);
}

/**
 * Determines whether a month string "YYYY-MM" is in advance relative to a reference ISO date.
 * A charge is considered in advance if its month has not started yet.
 * @param {string} monthYear e.g. "2026-11"
 * @param {string} [referenceDate] e.g. "2026-10-15" (defaults to IST today)
 * @returns {boolean}
 */
export function isMonthInAdvance(monthYear, referenceDate = getISTTodayIso()) {
  if (!monthYear || !monthYear.includes("-")) return false;
  const refMonth = referenceDate.substring(0, 7); // "YYYY-MM"
  return monthYear > refMonth;
}

/**
 * Derives the financial status of an individual fee charge.
 * Statuses:
 * - 'not_applicable': Month outside student's tenure (Excel's NIL) or fee waived
 * - 'cancelled': Admin voided or removed charge
 * - 'waived': Full waiver applied (payable = 0)
 * - 'paid': Outstanding balance is zero
 * - 'partial': 0 < paid < payable
 * - 'overdue': Outstanding > 0 and currentDate > dueDate + graceDays
 * - 'due': Outstanding > 0 and current month or past due date
 * - 'upcoming': Outstanding > 0 and future month (advance)
 * 
 * @param {Object} charge
 * @param {string} [currentDate] - ISO date YYYY-MM-DD
 * @param {number} [graceDays=0]
 * @returns {'not_applicable'|'cancelled'|'waived'|'paid'|'partial'|'overdue'|'due'|'upcoming'}
 */
export function deriveChargeStatus(charge, currentDate = getISTTodayIso(), graceDays = 0) {
  if (!charge) return "not_applicable";
  const state = charge.state || charge.chargeState || "due";

  if (state === "not_applicable") return "not_applicable";
  if (state === "cancelled") return "cancelled";

  const amount = Number(charge.amount) || 0;
  const waived = Number(charge.waivedAmount) || 0;
  const payable = Math.max(0, roundCurrency(amount - waived));
  const paid = Number(charge.paidAmount) || 0;
  const outstanding = Math.max(0, roundCurrency(payable - paid));

  if (payable === 0 && waived > 0) return "waived";
  if (outstanding === 0 && payable > 0) return "paid";
  if (paid > 0 && outstanding > 0) return "partial";

  if (outstanding > 0) {
    const dueDateStr = charge.dueDate ? String(charge.dueDate).substring(0, 10) : "";
    const grace = Number(graceDays) || 0;

    let overdueDateStr = dueDateStr;
    if (grace > 0 && dueDateStr) {
      const d = new Date(dueDateStr);
      d.setDate(d.getDate() + grace);
      overdueDateStr = d.toISOString().substring(0, 10);
    }

    if (overdueDateStr && currentDate > overdueDateStr) {
      return "overdue";
    }

    if (charge.monthYear) {
      const monthStart = `${charge.monthYear}-01`;
      if (currentDate >= monthStart) {
        return "due";
      }
      return "upcoming";
    }

    if (dueDateStr && currentDate >= dueDateStr) {
      return "due";
    }

    return "upcoming";
  }

  return "due";
}

/**
 * Checks if an outstanding charge counts towards the "Unpaid" column in the Excel Register.
 * Per the academy's Excel model:
 * Unpaid = sum of outstanding amounts for charges that are currently due or overdue (past & current months).
 * Upcoming future months (advances) and 'not_applicable' months (NIL) are EXCLUDED.
 * 
 * @param {Object} charge
 * @param {string} [currentDate]
 * @param {number} [graceDays=0]
 * @returns {boolean}
 */
export function isChargeUnpaidInRegister(charge, currentDate = getISTTodayIso(), graceDays = 0) {
  if (!charge) return false;
  const state = charge.state || charge.chargeState || "due";
  if (state !== "due") return false;

  const amount = Number(charge.amount) || 0;
  const waived = Number(charge.waivedAmount) || 0;
  const payable = Math.max(0, roundCurrency(amount - waived));
  const paid = Number(charge.paidAmount) || 0;
  const outstanding = Math.max(0, roundCurrency(payable - paid));

  if (outstanding <= 0) return false;

  const status = deriveChargeStatus(charge, currentDate, graceDays);
  return status === "due" || status === "overdue";
}

/**
 * Calculates the total Unpaid sum across an array of charges for a student or batch.
 * @param {Array<Object>} charges
 * @param {string} [currentDate]
 * @param {number} [graceDays=0]
 * @returns {number}
 */
export function calculateRegisterUnpaidTotal(charges = [], currentDate = getISTTodayIso(), graceDays = 0) {
  return roundCurrency(
    charges
      .filter((c) => isChargeUnpaidInRegister(c, currentDate, graceDays))
      .reduce((sum, c) => {
        const amount = Number(c.amount) || 0;
        const waived = Number(c.waivedAmount) || 0;
        const payable = Math.max(0, roundCurrency(amount - waived));
        const paid = Number(c.paidAmount) || 0;
        const outstanding = Math.max(0, roundCurrency(payable - paid));
        return sum + outstanding;
      }, 0)
  );
}

/**
 * Pure Allocation Engine:
 * Simulates allocation of money received across a student's outstanding fee charges.
 * 
 * Modes:
 * - "auto": Pay oldest outstanding first:
 *     1) Admission fee
 *     2) Monthly fees oldest to newest (arrears before current before advance)
 *     3) Any remainder becomes unallocated credit
 * - "manual": Allocate specific amounts to user-selected charges
 * 
 * @param {number} paymentAmount - Total money received
 * @param {Array<Object>} charges - List of student's charges
 * @param {Object} [options]
 * @param {'auto'|'manual'} [options.mode='auto']
 * @param {Object} [options.manualAllocations={}] - Map of { [chargeId]: amount }
 * @param {string} [options.currentDate]
 * @returns {{
 *   allocations: Array<{ chargeId: string, chargeLabel: string, feeType: string, monthYear: string, amount: number, isCleared: boolean, isPartial: boolean, isAdvance: boolean }>,
 *   totalAllocated: number,
 *   unallocatedCredit: number,
 *   summaryText: string
 * }}
 */
export function allocatePayment(paymentAmount, charges = [], options = {}) {
  const totalReceived = Math.max(0, roundCurrency(paymentAmount));
  const mode = options.mode || "auto";
  const currentDate = options.currentDate || getISTTodayIso();

  // Normalize charge objects
  const availableCharges = charges.map((c) => {
    const amount = Number(c.amount) || 0;
    const waived = Number(c.waivedAmount || c.waived_amount) || 0;
    const payable = Math.max(0, roundCurrency(amount - waived));
    const paid = Number(c.paidAmount || c.paid_amount) || 0;
    const outstanding = Math.max(0, roundCurrency(payable - paid));
    const monthYear = c.monthYear || c.month_year || null;
    const feeType = c.feeType || c.fee_type || "monthly";
    const label = c.label || (feeType === "admission" ? "Admission Fee" : `${monthYear} Tuition`);
    const state = c.state || c.chargeState || c.charge_state || "due";
    const isAdvance = Boolean(monthYear && isMonthInAdvance(monthYear, currentDate));

    return {
      id: String(c.id || c.chargeId || c.charge_id),
      feeType,
      monthYear,
      label,
      payable,
      paid,
      outstanding,
      state,
      isAdvance,
      raw: c
    };
  });

  const allocations = [];
  let remainingMoney = totalReceived;

  if (mode === "auto") {
    // Filter billable charges with positive outstanding balance
    const eligible = availableCharges.filter(
      (c) => c.state === "due" && c.outstanding > 0
    );

    // Sort order:
    // 1. Admission fee first
    // 2. Monthly fees oldest to newest (arrears before current before advance)
    // 3. Other charges
    eligible.sort((a, b) => {
      if (a.feeType === "admission" && b.feeType !== "admission") return -1;
      if (a.feeType !== "admission" && b.feeType === "admission") return 1;

      const dateA = a.monthYear || a.raw.dueDate || "";
      const dateB = b.monthYear || b.raw.dueDate || "";
      if (dateA < dateB) return -1;
      if (dateA > dateB) return 1;
      return 0;
    });

    for (const charge of eligible) {
      if (remainingMoney <= 0) break;

      const toAlloc = Math.min(remainingMoney, charge.outstanding);
      if (toAlloc > 0) {
        const roundedAlloc = roundCurrency(toAlloc);
        const isCleared = roundedAlloc >= charge.outstanding;
        const isPartial = !isCleared;

        allocations.push({
          chargeId: charge.id,
          chargeLabel: charge.label,
          feeType: charge.feeType,
          monthYear: charge.monthYear,
          amount: roundedAlloc,
          isCleared,
          isPartial,
          isAdvance: charge.isAdvance
        });

        remainingMoney = Math.max(0, roundCurrency(remainingMoney - roundedAlloc));
      }
    }
  } else if (mode === "manual") {
    const manualMap = options.manualAllocations || {};

    for (const [chargeId, allocVal] of Object.entries(manualMap)) {
      const charge = availableCharges.find((c) => c.id === String(chargeId));
      if (!charge) continue;

      const requestedAlloc = Math.max(0, roundCurrency(allocVal));
      if (requestedAlloc <= 0) continue;

      if (requestedAlloc > charge.outstanding) {
        throw new Error(
          `Allocation of ${formatIndianCurrency(requestedAlloc)} exceeds outstanding balance (${formatIndianCurrency(charge.outstanding)}) for ${charge.label}.`
        );
      }

      const isCleared = requestedAlloc >= charge.outstanding;
      const isPartial = !isCleared;

      allocations.push({
        chargeId: charge.id,
        chargeLabel: charge.label,
        feeType: charge.feeType,
        monthYear: charge.monthYear,
        amount: requestedAlloc,
        isCleared,
        isPartial,
        isAdvance: charge.isAdvance
      });

      remainingMoney = Math.max(0, roundCurrency(remainingMoney - requestedAlloc));
    }

    const totalManual = roundCurrency(allocations.reduce((sum, a) => sum + a.amount, 0));
    if (totalManual > totalReceived) {
      throw new Error(
        `Total allocated (${formatIndianCurrency(totalManual)}) exceeds payment amount received (${formatIndianCurrency(totalReceived)}).`
      );
    }
  }

  const totalAllocated = roundCurrency(allocations.reduce((sum, a) => sum + a.amount, 0));
  const unallocatedCredit = Math.max(0, roundCurrency(totalReceived - totalAllocated));

  // Build live summary text (e.g. "₹4,200 received → Admission ₹1,000 (cleared), Nov ₹1,400 (cleared), Dec ₹1,400 (advance), Jan ₹400 (partial), Credit ₹0")
  const summaryText = generateAllocationSummaryText(totalReceived, allocations, unallocatedCredit);

  return {
    allocations,
    totalAllocated,
    unallocatedCredit,
    summaryText
  };
}

/**
 * Builds human-readable breakdown text for live allocation preview.
 * @param {number} totalReceived
 * @param {Array<Object>} allocations
 * @param {number} creditAmount
 * @returns {string}
 */
export function generateAllocationSummaryText(totalReceived, allocations = [], creditAmount = 0) {
  const parts = [];

  for (const a of allocations) {
    let tag = "cleared";
    if (a.isPartial) tag = "partial";
    else if (a.isAdvance) tag = "advance";

    let label = a.chargeLabel || "Charge";
    if (a.feeType === "admission") label = "Admission";
    else if (a.monthYear) {
      const [y, m] = a.monthYear.split("-");
      const d = new Date(parseInt(y, 10), parseInt(m, 10) - 1, 1);
      label = d.toLocaleDateString("en-US", { month: "short" });
    }

    parts.push(`${label} ${formatIndianCurrency(a.amount)} (${tag})`);
  }

  if (creditAmount > 0 || allocations.length === 0) {
    parts.push(`Credit ${formatIndianCurrency(creditAmount)}`);
  }

  const breakdown = parts.length > 0 ? parts.join(", ") : "Credit ₹0";
  return `${formatIndianCurrency(totalReceived)} received → ${breakdown}`;
}

/**
 * Formats a WhatsApp payment receipt message.
 * Generates polite, professional, parent-first confirmation text.
 * @param {Object} receipt
 * @returns {string} URL-encoded or raw text for wa.me link
 */
export function generateReceiptWhatsAppMessage(receipt = {}) {
  const academyName = "SUCCESS ACADEMY";
  const studentName = receipt.studentName || "Student";
  const admissionNo = receipt.admissionNumber ? ` (${receipt.admissionNumber})` : "";
  const receiptNo = receipt.receiptNo || "Receipt";
  const dateStr = receipt.paymentDate || getISTTodayIso();
  const amountStr = formatIndianCurrency(receipt.amount);
  const methodStr = (receipt.paymentMethod || "Cash").toUpperCase();

  let breakdownLines = "";
  if (Array.isArray(receipt.allocations) && receipt.allocations.length > 0) {
    breakdownLines = receipt.allocations
      .map((a) => `• ${a.chargeLabel || a.label}: ${formatIndianCurrency(a.amount)}`)
      .join("\n");
  } else if (receipt.feeType === "admission") {
    breakdownLines = `• Admission Fee: ${amountStr}`;
  } else if (receipt.monthYear) {
    breakdownLines = `• Monthly Tuition (${receipt.monthYear}): ${amountStr}`;
  }

  const creditLine = receipt.creditAdded > 0 
    ? `\n• Advance Balance Credit: ${formatIndianCurrency(receipt.creditAdded)}` 
    : "";

  return `*${academyName} — Fee Payment Receipt*
----------------------------------------
*Receipt No:* ${receiptNo}
*Date:* ${dateStr}
*Student:* ${studentName}${admissionNo}
*Amount Received:* ${amountStr} (${methodStr})

*Breakdown:*
${breakdownLines}${creditLine}

Thank you for your timely payment.
_Success Academy — From Classrooms to Careers_`;
}

/**
 * Helper to parse Excel cell value in fee registers into an internal representation.
 * @param {string|number|null} cellValue
 * @param {number} [monthlyFee=1400]
 * @returns {{
 *   raw: string,
 *   type: 'date'|'paid'|'nil'|'blank'|'amount',
 *   paid: boolean,
 *   date: string|null,
 *   amount: number,
 *   isApplicable: boolean
 * }}
 */
export function parseExcelRegisterCell(cellValue, monthlyFee = 1400) {
  const val = String(cellValue || "").trim();

  if (val === "" || val.toLowerCase() === "blank") {
    return {
      raw: val,
      type: "blank",
      paid: false,
      date: null,
      amount: monthlyFee,
      isApplicable: true
    };
  }

  if (val.toUpperCase() === "NIL" || val.toUpperCase() === "N/A" || val === "—" || val === "-") {
    return {
      raw: val,
      type: "nil",
      paid: false,
      date: null,
      amount: 0,
      isApplicable: false
    };
  }

  if (val.toUpperCase() === "PAID") {
    return {
      raw: val,
      type: "paid",
      paid: true,
      date: null,
      amount: monthlyFee,
      isApplicable: true
    };
  }

  // Check date string like "14-Jul", "28-Aug", "2026-07-14", "14/07/2026"
  const dateMatch = val.match(/^(\d{1,2})[-/]([A-Za-z]{3}|\d{1,2})(?:[-/](\d{2,4}))?$/);
  if (dateMatch) {
    return {
      raw: val,
      type: "date",
      paid: true,
      date: val,
      amount: monthlyFee,
      isApplicable: true
    };
  }

  const num = parseFloat(val.replace(/[^\d.-]/g, ""));
  if (!isNaN(num) && num > 0) {
    return {
      raw: val,
      type: "amount",
      paid: true,
      date: null,
      amount: num,
      isApplicable: true
    };
  }

  return {
    raw: val,
    type: "blank",
    paid: false,
    date: null,
    amount: monthlyFee,
    isApplicable: true
  };
}

/**
 * Sanitizes phone numbers into clean 12-digit Indian format (e.g. 919876543210).
 * @param {string|number} phone
 * @returns {string}
 */
export function sanitizeWhatsAppPhone(phone) {
  if (!phone) return "";
  let digits = String(phone).replace(/\D/g, "");
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 12 && digits.startsWith("91")) return digits;
  return digits;
}

/**
 * Generates the standard Success Academy WhatsApp fee reminder message.
 * @param {Object} params
 * @param {string} [params.parentName]
 * @param {string} [params.branch]
 * @param {string} params.studentName
 * @param {string} params.studentClass
 * @param {string|Array<string>} params.months
 * @param {number|string} params.totalAmount
 * @returns {string}
 */
export function formatWhatsAppReminderMessage({
  parentName,
  branch,
  studentName,
  studentClass,
  months,
  totalAmount
}) {
  const pName = parentName && parentName.trim() ? parentName.trim() : "Parent";
  const bName = branch ? branch.toUpperCase() : "Alappuzha";
  const sName = studentName || "Student";
  const cName = studentClass || "—";
  const mList = Array.isArray(months) ? months.join(", ") : (months || "pending terms");
  const amtFormatted = typeof totalAmount === "number" ? formatIndianCurrency(totalAmount) : (totalAmount || "₹0");

  return `Dear ${pName}, this is a reminder from Success Academy (${bName}) regarding ${sName} (Class ${cName}). Tuition fee for ${mList} (${amtFormatted}) is pending. We kindly request you to clear the dues at your earliest convenience. For queries, contact the office. Thank you.`;
}

/**
 * Generates a wa.me URL with phone number and pre-filled message text.
 * @param {Object} params
 * @param {string} params.phone
 * @param {string} params.message
 * @returns {string}
 */
export function generateWhatsAppReminderLink({ phone, message }) {
  const cleanPhone = sanitizeWhatsAppPhone(phone);
  const encoded = encodeURIComponent(message || "");
  if (cleanPhone) {
    return `https://wa.me/${cleanPhone}?text=${encoded}`;
  }
  return `https://wa.me/?text=${encoded}`;
}

/**
 * Filters the defaulters queue by class, branch, days overdue, minimum amount, and search query.
 * @param {Array<Object>} defaulters
 * @param {Object} filters
 * @returns {Array<Object>}
 */
export function filterDefaultersQueue(defaulters = [], {
  classGroup = "",
  branch = "",
  daysOverdue = 0,
  minAmount = 0,
  searchQuery = ""
} = {}) {
  const normQuery = (searchQuery || "").toLowerCase().trim();
  const minAmt = Number(minAmount) || 0;
  const daysLimit = Number(daysOverdue) || 0;

  return defaulters.filter((d) => {
    if (d.loginDisabled === true || d.loginDisabled === "true" || d.login_disabled === true || d.login_disabled === "true") {
      return false;
    }
    if (classGroup && d.class !== classGroup && d.normalizedClass !== classGroup) {
      return false;
    }
    if (branch && branch !== "ALL" && d.branch !== branch) {
      return false;
    }
    if (minAmt > 0 && (Number(d.arrearsAmount) || 0) < minAmt) {
      return false;
    }
    if (daysLimit > 0 && (Number(d.maxDaysOverdue) || 0) < daysLimit) {
      return false;
    }
    if (normQuery) {
      const matchName = (d.studentName || "").toLowerCase().includes(normQuery);
      const matchParent = (d.parentName || "").toLowerCase().includes(normQuery);
      const matchPhone = (d.phone || "").includes(normQuery);
      const matchAdm = (d.admissionNumber || "").toLowerCase().includes(normQuery);
      if (!matchName && !matchParent && !matchPhone && !matchAdm) return false;
    }
    return true;
  });
}

/**
 * Maps common month header labels to academic month keys ("06" through "03").
 */
const MONTH_HEADER_MAP = {
  "JUN": "06", "JUNE": "06",
  "JUL": "07", "JULY": "07",
  "AUG": "08", "AUGUST": "08",
  "SEP": "09", "SEPT": "09", "SEPTEMBER": "09",
  "OCT": "10", "OCTOBER": "10",
  "NOV": "11", "NOVEMBER": "11",
  "DEC": "12", "DECEMBER": "12",
  "JAN": "01", "JANUARY": "01",
  "FEB": "02", "FEBRUARY": "02",
  "MAR": "03", "MARCH": "03"
};

/**
 * Normalizes an Excel date value (e.g. "14-Jul", "28-Aug", "2026-07-14", or Excel serial date)
 * into standard ISO YYYY-MM-DD.
 * @param {string|number} dateStr
 * @param {string} monthKey
 * @param {string} [academicYear="2026-2027"]
 * @returns {string|null}
 */
export function normalizeExcelDateToIso(dateStr, monthKey, academicYear = "2026-2027") {
  if (!dateStr) return null;
  const startYear = Number(academicYear.split("-")[0]) || 2026;
  const monthNum = Number(monthKey);
  const targetYear = monthNum >= 6 ? startYear : startYear + 1;

  // Check Excel serial number (e.g. 46218)
  if (typeof dateStr === "number" || (!isNaN(dateStr) && Number(dateStr) > 40000 && Number(dateStr) < 60000)) {
    const jsDate = new Date(Math.round((Number(dateStr) - 25569) * 86400 * 1000));
    return jsDate.toISOString().substring(0, 10);
  }

  const str = String(dateStr).trim();
  // Format: "14-Jul" or "5-Aug" or "28/Aug"
  const m = str.match(/^(\d{1,2})[-/]([A-Za-z]{3}|\d{1,2})(?:[-/](\d{2,4}))?$/);
  if (m) {
    const day = String(m[1]).padStart(2, "0");
    const y = m[3] ? (m[3].length === 2 ? `20${m[3]}` : m[3]) : targetYear;
    return `${y}-${String(monthKey).padStart(2, "0")}-${day}`;
  }

  // Format: "2026-07-14"
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;

  // Default fallback to 1st of that month
  return `${targetYear}-${String(monthKey).padStart(2, "0")}-01`;
}

/**
 * Parses an Excel sheet matrix (array of arrays) into structured student fee import rows.
 * Implements full parity with the academy's Excel fee sheet.
 *
 * @param {Array<Array<any>>} matrix
 * @param {Object} options
 * @param {string} options.classGroup e.g. "11"
 * @param {string} options.academicYear e.g. "2026-2027"
 * @param {Array<Object>} [options.studentRoster]
 * @param {number} [options.defaultMonthlyFee=1400]
 * @returns {Object}
 */
export function parseExcelRegisterMatrix(matrix = [], {
  classGroup = "11",
  academicYear = "2026-2027",
  studentRoster = [],
  defaultMonthlyFee = 1400
} = {}) {
  if (!Array.isArray(matrix) || matrix.length === 0) {
    return { success: false, error: "Empty or invalid Excel sheet data." };
  }

  const activeRoster = (studentRoster || []).filter(
    (st) => st.loginDisabled !== true && st.loginDisabled !== "true" && st.login_disabled !== true && st.login_disabled !== "true"
  );

  // 1. Locate the header row
  let headerRowIndex = -1;
  let nameCol = -1;
  let phoneCol = -1;
  let admCol = -1;
  let unpaidCol = -1;
  let remarkCol = -1;
  const monthCols = [];

  for (let r = 0; r < Math.min(10, matrix.length); r++) {
    const row = matrix[r];
    if (!Array.isArray(row)) continue;

    for (let c = 0; c < row.length; c++) {
      const cell = String(row[c] || "").toUpperCase().trim();
      if (cell === "NAME" || cell === "STUDENT NAME" || cell.includes("STUDENT")) {
        nameCol = c;
      } else if (cell.includes("PHONE") || cell.includes("MOBILE") || cell.includes("CONTACT")) {
        phoneCol = c;
      } else if (cell.includes("ADM") || cell.includes("ADMISSION")) {
        admCol = c;
      } else if (cell.includes("UNPAID") || cell.includes("TOTAL DUE") || cell === "DUE") {
        unpaidCol = c;
      } else if (cell.includes("REMARK") || cell.includes("NOTE")) {
        remarkCol = c;
      } else {
        const cleanCell = cell.replace(/[^A-Z]/g, "");
        if (MONTH_HEADER_MAP[cleanCell]) {
          const mKey = MONTH_HEADER_MAP[cleanCell];
          if (!monthCols.some((mc) => mc.monthKey === mKey)) {
            monthCols.push({ monthKey: mKey, colIndex: c, label: cell });
          }
        }
      }
    }

    if (nameCol !== -1 && monthCols.length > 0) {
      headerRowIndex = r;
      break;
    }
  }

  if (headerRowIndex === -1 || nameCol === -1) {
    return {
      success: false,
      error: "Could not find a valid register header row containing student names and fee month columns."
    };
  }

  const monthOrder = ["06", "07", "08", "09", "10", "11", "12", "01", "02", "03"];
  monthCols.sort((a, b) => monthOrder.indexOf(a.monthKey) - monthOrder.indexOf(b.monthKey));

  const startYear = Number(academicYear.split("-")[0]) || 2026;
  const parsedRows = [];
  let totalPaymentsToCreate = 0;
  let totalPaymentAmount = 0;
  let totalNilCharges = 0;

  // 2. Parse data rows
  for (let r = headerRowIndex + 1; r < matrix.length; r++) {
    const row = matrix[r];
    if (!Array.isArray(row)) continue;

    const rawName = String(row[nameCol] || "").trim();
    if (!rawName) continue;

    const upperName = rawName.toUpperCase();
    if (upperName.includes("TOTAL") || upperName === "GRAND TOTAL") continue;

    const isHighlight = rawName.toLowerCase().includes("(grey)") || rawName.toLowerCase().includes("grey");
    const cleanName = rawName.replace(/\((?:grey|gray|highlight)\)/gi, "").trim();

    const rawPhone = phoneCol !== -1 ? String(row[phoneCol] || "").trim() : "";
    const cleanPhone = sanitizeWhatsAppPhone(rawPhone);
    const rawRemark = remarkCol !== -1 ? String(row[remarkCol] || "").trim() : "";
    const rawUnpaid = unpaidCol !== -1 ? parseFloat(String(row[unpaidCol] || "").replace(/[^\d.-]/g, "")) : null;

    let matchedStudent = null;
    let matchStatus = "unmatched";
    const candidates = [];

    if (activeRoster && activeRoster.length > 0) {
      const exactMatches = activeRoster.filter(
        (st) => (st.name || "").toLowerCase().trim() === cleanName.toLowerCase()
      );

      if (exactMatches.length === 1) {
        matchedStudent = exactMatches[0];
        matchStatus = "matched";
      } else if (exactMatches.length > 1) {
        const classMatch = exactMatches.find((st) => normalizeClassForFee(st.class) === normalizeClassForFee(classGroup));
        if (classMatch) {
          matchedStudent = classMatch;
          matchStatus = "matched";
        } else {
          matchStatus = "ambiguous";
          candidates.push(...exactMatches);
        }
      } else {
        const subMatches = activeRoster.filter(
          (st) => (st.name || "").toLowerCase().includes(cleanName.toLowerCase()) ||
            cleanName.toLowerCase().includes((st.name || "").toLowerCase())
        );
        if (subMatches.length === 1) {
          matchedStudent = subMatches[0];
          matchStatus = "matched";
        } else if (subMatches.length > 1) {
          matchStatus = "ambiguous";
          candidates.push(...subMatches);
        }
      }
    }

    const rawAdm = admCol !== -1 ? String(row[admCol] || "").trim() : "";
    const parsedAdm = parseExcelRegisterCell(rawAdm, 1000);
    const admissionPaid = parsedAdm.type === "paid" || parsedAdm.type === "date" || (parsedAdm.type === "amount" && parsedAdm.amount >= 1000);
    const admissionNil = parsedAdm.type === "nil";

    const monthStatuses = {};
    let calculatedUnpaid = 0;
    let consecutiveTrailingNils = 0;
    let lastActiveMonth = null;

    monthCols.forEach(({ monthKey, colIndex }) => {
      const cellVal = String(row[colIndex] || "").trim();
      const parsed = parseExcelRegisterCell(cellVal, defaultMonthlyFee);

      const mNum = Number(monthKey);
      const y = mNum >= 6 ? startYear : startYear + 1;
      const monthYearKey = `${y}-${String(monthKey).padStart(2, "0")}`;

      const isRedNil = parsed.type === "nil" && (cellVal.toLowerCase().includes("red") || rawRemark.toLowerCase().includes("left") || rawRemark.toLowerCase().includes("discontinued"));

      if (parsed.paid) {
        const paymentDate = parsed.type === "date" && parsed.date
          ? normalizeExcelDateToIso(parsed.date, monthKey, academicYear)
          : `${monthYearKey}-01`;

        monthStatuses[monthYearKey] = {
          monthYear: monthYearKey,
          status: "paid",
          date: paymentDate,
          amount: defaultMonthlyFee,
          importedWithoutDate: parsed.type === "paid" && !parsed.date,
          raw: cellVal
        };
        totalPaymentsToCreate++;
        totalPaymentAmount += defaultMonthlyFee;
        lastActiveMonth = monthYearKey;
        consecutiveTrailingNils = 0;
      } else if (parsed.type === "nil") {
        monthStatuses[monthYearKey] = {
          monthYear: monthYearKey,
          status: "not_applicable",
          isRed: isRedNil,
          raw: cellVal
        };
        totalNilCharges++;
        consecutiveTrailingNils++;
      } else {
        monthStatuses[monthYearKey] = {
          monthYear: monthYearKey,
          status: "due",
          amount: defaultMonthlyFee,
          raw: cellVal
        };
        calculatedUnpaid += defaultMonthlyFee;
        lastActiveMonth = monthYearKey;
        consecutiveTrailingNils = 0;
      }
    });

    let planStatus = "active";
    let lastMonth = null;
    if (consecutiveTrailingNils >= 2 && lastActiveMonth) {
      planStatus = "left";
      lastMonth = lastActiveMonth;
    }
    if (rawRemark.toLowerCase().includes("left") || rawRemark.toLowerCase().includes("discontinued")) {
      planStatus = "left";
      if (lastActiveMonth) lastMonth = lastActiveMonth;
    }

    const isReconciled = rawUnpaid === null || isNaN(rawUnpaid) || Math.abs(calculatedUnpaid - rawUnpaid) < 1;

    parsedRows.push({
      rowIndex: r + 1,
      rawName,
      cleanName,
      rawPhone,
      phone: cleanPhone,
      isHighlight,
      matchedStudent,
      matchStatus,
      candidateStudents: candidates,
      admissionPaid,
      admissionNil,
      rawAdm,
      monthStatuses,
      calculatedUnpaid,
      sheetUnpaid: rawUnpaid,
      isReconciled,
      planStatus,
      lastMonth,
      remark: rawRemark
    });
  }

  const matchedCount = parsedRows.filter((r) => r.matchStatus === "matched").length;
  const ambiguousCount = parsedRows.filter((r) => r.matchStatus !== "matched").length;
  const reconciledCount = parsedRows.filter((r) => r.isReconciled).length;

  return {
    success: true,
    classGroup,
    academicYear,
    monthCols,
    parsedRows,
    summary: {
      totalRows: parsedRows.length,
      matchedCount,
      ambiguousCount,
      paymentsToCreateCount: totalPaymentsToCreate,
      totalPaymentAmount,
      nilChargesCount: totalNilCharges,
      reconciledCount,
      isFullyReconciled: reconciledCount === parsedRows.length
    }
  };
}
