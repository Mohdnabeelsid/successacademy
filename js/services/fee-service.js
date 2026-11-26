// ==========================================================================
// FEE SERVICE — SUPABASE & INSTITUTIONAL FEE LEDGER
// Handles multi-year fee schedules, individualized student fee plans,
// automated charge generation, double-entry allocations, atomic receipts,
// 5th-of-month alert rules, credit advances, soft-voids, and Excel register queries.
// ==========================================================================

import { TABLES, supabase } from "../config/supabase-config.js";
import { toSnakeCase, toCamelCase } from "./supabase-service.js";
import { getISTTodayIso, getAcademicYear } from "../utils/date-time.js";
import {
  roundCurrency,
  formatIndianCurrency,
  calculateDiscountedFee,
  deriveChargeStatus,
  isChargeUnpaidInRegister,
  calculateRegisterUnpaidTotal,
  allocatePayment,
  generateAllocationSummaryText,
  generateReceiptWhatsAppMessage,
  parseExcelRegisterCell,
  sanitizeWhatsAppPhone,
  formatWhatsAppReminderMessage,
  generateWhatsAppReminderLink,
  filterDefaultersQueue,
  normalizeExcelDateToIso,
  parseExcelRegisterMatrix
} from "./fee-allocator.js";

// Re-export pure allocator utilities
export {
  roundCurrency,
  formatIndianCurrency,
  calculateDiscountedFee,
  deriveChargeStatus,
  isChargeUnpaidInRegister,
  calculateRegisterUnpaidTotal,
  allocatePayment,
  generateAllocationSummaryText,
  generateReceiptWhatsAppMessage,
  parseExcelRegisterCell,
  sanitizeWhatsAppPhone,
  formatWhatsAppReminderMessage,
  generateWhatsAppReminderLink,
  filterDefaultersQueue,
  normalizeExcelDateToIso,
  parseExcelRegisterMatrix
};

export const ADMISSION_FEE_AMOUNT = 1000;

export const DEFAULT_MONTHLY_FEES = {
  "5": 700,
  "6": 750,
  "7": 800,
  "8": 850,
  "9": 900,
  "10": 1000,
  "11": 1400,
  "12": 1400
};

export const PAYMENT_METHODS = {
  CASH: "cash",
  UPI: "upi",
  BANK: "bank",
  CHEQUE: "cheque",
  SPLIT: "split"
};

export const FEE_TYPES = {
  ADMISSION: "admission",
  MONTHLY: "monthly",
  OTHER: "other"
};

export const PLAN_STATUS = {
  ACTIVE: "active",
  PAUSED: "paused",
  LEFT: "left"
};

export const DISCOUNT_TYPES = {
  NONE: "none",
  PERCENT: "percent",
  FLAT: "flat"
};

/**
 * Normalizes class string to a standard fee key ("5" - "12").
 * @param {string} studentClass 
 * @returns {string}
 */
export function normalizeClassForFee(studentClass) {
  const str = String(studentClass || "").trim().toLowerCase();
  const match = str.match(/\b(12|11|10|9|8|7|6|5)\b/) || str.match(/(12|11|10|9|8|7|6|5)/);
  if (match) return match[1];
  if (str.includes("xii")) return "12";
  if (str.includes("xi")) return "11";
  if (str.includes("x")) return "10";
  if (str.includes("ix")) return "9";
  if (str.includes("viii")) return "8";
  if (str.includes("vii")) return "7";
  if (str.includes("vi")) return "6";
  if (str.includes("v")) return "5";
  return str;
}

/**
 * Computes standard monthly fee for a given class name.
 * @param {string} studentClass
 * @returns {number}
 */
export function getMonthlyFeeForClass(studentClass) {
  const norm = normalizeClassForFee(studentClass);
  return DEFAULT_MONTHLY_FEES[norm] || 0;
}

/**
 * Formats a monthYear key (e.g. "2026-11") to human readable "November 2026".
 * @param {string} monthYear 
 * @returns {string}
 */
export function formatMonthYear(monthYear) {
  if (!monthYear || !monthYear.includes("-")) return monthYear || "—";
  const [y, m] = monthYear.split("-");
  const date = new Date(parseInt(y, 10), parseInt(m, 10) - 1, 1);
  return date.toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

/**
 * Loads fee schedule from database or returns defaults.
 * @param {string} [academicYear]
 * @returns {Promise<Array<{class: string, monthlyFee: number, academicYear: string}>>}
 */
export async function loadFeeSchedule(academicYear = getAcademicYear()) {
  try {
    const { data, error } = await supabase
      .from(TABLES.FEE_SCHEDULE)
      .select("*")
      .eq("academic_year", academicYear)
      .order("class", { ascending: true });

    if (!error && Array.isArray(data) && data.length > 0) {
      return data.map(toCamelCase);
    }
  } catch (err) {
    console.warn("Could not load fee_schedule from DB, using defaults:", err);
  }

  return Object.entries(DEFAULT_MONTHLY_FEES).map(([cls, fee]) => ({
    class: cls,
    monthlyFee: fee,
    academicYear
  }));
}

/**
 * Fetches fee settings for a specific academic year and branch.
 * @param {string} [academicYear]
 * @param {string} [branch]
 * @returns {Promise<Object>}
 */
export async function getFeeSettings(academicYear = getAcademicYear(), branch = null) {
  try {
    let query = supabase
      .from(TABLES.FEE_SETTINGS)
      .select("*")
      .eq("academic_year", academicYear);

    if (branch && branch !== "ALL") {
      query = query.or(`branch.eq.${branch},branch.is.null`);
    }

    if (typeof query.order === "function") {
      query = query.order("branch", { ascending: false });
    }
    if (typeof query.limit === "function") {
      query = query.limit(1);
    }

    const res = await query;
    if (res && !res.error && res.data && res.data.length > 0) {
      return toCamelCase(res.data[0]);
    }
  } catch (err) {
    // Silently fallback to defaults
  }

  return {
    academicYear,
    branch: null,
    feeMonths: ["06", "07", "08", "09", "10", "11", "12", "01", "02", "03"],
    dueDay: 5,
    graceDays: 0,
    admissionFeeDefault: 1000,
    lateFeeEnabled: false,
    lateFeeAmount: 0
  };
}

/**
 * Retrieves the fee plan for a student in an academic year.
 * @param {string} studentId
 * @param {string} [academicYear]
 * @returns {Promise<Object|null>}
 */
export async function getStudentFeePlan(studentId, academicYear = getAcademicYear()) {
  if (!studentId) return null;
  try {
    const { data, error } = await supabase
      .from(TABLES.STUDENT_FEE_PLANS)
      .select("*")
      .eq("student_id", studentId)
      .eq("academic_year", academicYear)
      .maybeSingle();

    if (!error && data) {
      return toCamelCase(data);
    }
  } catch (err) {
    console.warn("Error fetching student fee plan:", err);
  }
  return null;
}

/**
 * Updates or creates a student's fee plan and synchronizes unallocated future charges.
 * Calls RPC `change_student_fee_plan`.
 * @param {Object} planData
 * @returns {Promise<Object>}
 */
export async function updateStudentFeePlan(planData) {
  if (!planData?.studentId) throw new Error("Student ID is required.");

  const payload = toSnakeCase({
    studentId: planData.studentId,
    academicYear: planData.academicYear || getAcademicYear(),
    monthlyFeeOverride: planData.monthlyFeeOverride !== undefined ? planData.monthlyFeeOverride : null,
    admissionFeeAmount: planData.admissionFeeAmount !== undefined ? planData.admissionFeeAmount : null,
    firstMonth: planData.firstMonth || "2026-06",
    lastMonth: planData.lastMonth || null,
    discountType: planData.discountType || "none",
    discountValue: planData.discountValue || 0,
    discountReason: planData.discountReason || null,
    planStatus: planData.planStatus || "active",
    highlight: Boolean(planData.highlight),
    tag: planData.tag || null,
    remark: planData.remark || ""
  });

  try {
    const { data, error } = await supabase.rpc("change_student_fee_plan", {
      p_payload: payload
    });
    if (!error && data) {
      return toCamelCase(data.plan || data);
    }
    if (error) console.warn("change_student_fee_plan RPC error:", error);
  } catch (e) {
    console.warn("RPC invocation fallback:", e);
  }

  // Fallback direct table upsert for test/offline environments
  const { data: upsertData, error: upErr } = await supabase
    .from(TABLES.STUDENT_FEE_PLANS)
    .upsert([payload], { onConflict: "student_id,academic_year" })
    .select()
    .single();

  if (upErr) throw new Error(upErr.message);
  return toCamelCase(upsertData);
}

/**
 * Generates charges for a student's academic year via RPC `generate_fee_charges`.
 * @param {string} studentId
 * @param {string} [academicYear]
 * @returns {Promise<Object>}
 */
export async function generateStudentCharges(studentId, academicYear = getAcademicYear()) {
  if (!studentId) throw new Error("Student ID is required.");

  try {
    const { data, error } = await supabase.rpc("generate_fee_charges", {
      p_student_id: studentId,
      p_academic_year: academicYear
    });
    if (!error && data) return data;
  } catch (err) {
    console.warn("generate_fee_charges RPC fallback:", err);
  }
  return { success: true, studentId, academicYear };
}

/**
 * Fetches all fee charges and their live statuses for a student.
 * @param {string} studentId
 * @param {string} [academicYear]
 * @returns {Promise<Array<Object>>}
 */
export async function getStudentCharges(studentId, academicYear = getAcademicYear()) {
  if (!studentId) return [];

  try {
    const { data, error } = await supabase
      .from(TABLES.V_FEE_CHARGE_STATUS || "v_fee_charge_status")
      .select("*")
      .eq("student_id", studentId)
      .eq("academic_year", academicYear)
      .order("fee_type", { ascending: true }) // admission first
      .order("month_year", { ascending: true, nullsFirst: true })
      .order("due_date", { ascending: true });

    if (!error && data) {
      return data.map(toCamelCase);
    }
  } catch (err) {
    console.warn("Could not fetch v_fee_charge_status, querying fee_charges directly:", err);
  }

  // Fallback query directly on fee_charges
  const { data: fallbackCharges } = await supabase
    .from(TABLES.FEE_CHARGES)
    .select("*")
    .eq("student_id", studentId)
    .eq("academic_year", academicYear);

  const existingCharges = (fallbackCharges || []).map((c) => {
    const camel = toCamelCase(c);
    camel.payableAmount = Math.max(0, roundCurrency((camel.amount || 0) - (camel.waivedAmount || 0)));
    camel.paidAmount = 0;
    camel.outstanding = camel.payableAmount;
    camel.status = deriveChargeStatus(camel);
    camel.isUnpaid = isChargeUnpaidInRegister(camel);
    return camel;
  });

  if (existingCharges.length > 0) return existingCharges;

  // Synthesize student charges if not yet generated in fee_charges table
  try {
    const { data: student } = await supabase
      .from(TABLES.STUDENTS)
      .select("id, class, branch, admission_date")
      .eq("id", studentId)
      .maybeSingle();

    if (student) {
      const classFee = getMonthlyFeeForClass(student.class);
      const studentPayments = await getStudentPayments(studentId);
      const hasAdmPaid = studentPayments.some(
        (p) => (p.feeType === "admission" || p.fee_type === "admission") && p.status !== "void"
      );

      const synthesized = [];
      // 1. Admission Fee
      synthesized.push({
        id: `synth-adm-${studentId}`,
        studentId,
        feeType: "admission",
        monthYear: null,
        label: "Admission & Registration Fee",
        amount: ADMISSION_FEE_AMOUNT,
        waivedAmount: 0,
        payableAmount: ADMISSION_FEE_AMOUNT,
        paidAmount: hasAdmPaid ? ADMISSION_FEE_AMOUNT : 0,
        outstanding: hasAdmPaid ? 0 : ADMISSION_FEE_AMOUNT,
        state: "due",
        status: hasAdmPaid ? "paid" : "due",
        isUnpaid: !hasAdmPaid
      });

      // 2. 10 Academic Months (June to March)
      const acadStartYear = Number(academicYear.substring(0, 4)) || 2026;
      const monthCodes = ["06", "07", "08", "09", "10", "11", "12", "01", "02", "03"];
      const currentMonthKey = getISTTodayIso().substring(0, 7);

      for (const mCode of monthCodes) {
        const y = Number(mCode) >= 6 ? acadStartYear : acadStartYear + 1;
        const mKey = `${y}-${mCode}`;
        const paidPm = studentPayments.find(
          (p) => (p.monthYear || p.month_year) === mKey && p.feeType !== "admission" && p.status !== "void"
        );
        const paidAmt = paidPm ? Number(paidPm.amount) || classFee : 0;
        const outstanding = Math.max(0, classFee - paidAmt);
        const isPaid = outstanding === 0 && classFee > 0;

        let status = "upcoming";
        if (isPaid) {
          status = "paid";
        } else if (mKey < currentMonthKey) {
          status = "overdue";
        } else if (mKey === currentMonthKey) {
          status = new Date().getDate() > 5 ? "overdue" : "due";
        }

        synthesized.push({
          id: `synth-${mKey}-${studentId}`,
          studentId,
          feeType: "monthly",
          monthYear: mKey,
          label: `${formatMonthYear(mKey)} Tuition Fee`,
          amount: classFee,
          waivedAmount: 0,
          payableAmount: classFee,
          paidAmount: paidAmt,
          outstanding,
          state: "due",
          status,
          isUnpaid: status === "overdue" || status === "due"
        });
      }

      return synthesized;
    }
  } catch (err) {
    console.warn("Could not synthesize student charges:", err);
  }

  return [];
}

/**
 * Validates and records a fee payment.
 * Supports:
 * - Legacy single-month payment signature
 * - Advanced multi-charge ledger allocations (Auto / Manual)
 * - Atomic receipt number generation and idempotency checks
 * 
 * @param {Object} payment
 * @param {string} payment.studentId
 * @param {number} payment.amount
 * @param {'cash'|'upi'|'bank'|'cheque'} payment.paymentMethod
 * @param {string} [payment.paymentDate] - YYYY-MM-DD (defaults to IST today)
 * @param {'admission'|'monthly'} [payment.feeType]
 * @param {string} [payment.monthYear]
 * @param {Array<{chargeId: string, amount: number}>} [payment.allocations]
 * @param {string} [payment.idempotencyKey]
 * @param {string} [payment.payerName]
 * @param {string} [payment.referenceNo]
 * @param {string} [payment.receiptGroup]
 * @param {string} [payment.branch]
 * @param {string} [payment.academicYear]
 * @param {string} [payment.remarks]
 * @param {string} [payment.recordedBy]
 * @returns {Promise<Object>} Created payment receipt
 */
export async function recordPayment(payment) {
  if (!payment?.studentId) {
    throw new Error("Student ID is required to record a payment.");
  }

  const feeType = (payment.feeType || "").toLowerCase();
  if (feeType && !Object.values(FEE_TYPES).includes(feeType)) {
    throw new Error(`Invalid fee type: ${payment.feeType}. Must be 'admission' or 'monthly'.`);
  }

  const method = String(payment.paymentMethod || "").toLowerCase().trim();
  const validMethods = Object.values(PAYMENT_METHODS);
  if (!validMethods.includes(method)) {
    throw new Error("Please select a valid payment method: Cash or UPI.");
  }

  let amount = Number(payment.amount);
  if (feeType === FEE_TYPES.ADMISSION && (!amount || amount <= 0)) {
    amount = ADMISSION_FEE_AMOUNT;
  }
  if (!amount || amount <= 0) {
    throw new Error("Payment amount must be greater than zero.");
  }

  // Handle Split Tender (Cash + UPI) decomposition
  if (method === PAYMENT_METHODS.SPLIT || payment.splitDetails) {
    const cashAmt = Number(payment.splitDetails?.cashAmount) || 0;
    const upiAmt = Number(payment.splitDetails?.upiAmount) || 0;
    const upiRef = payment.splitDetails?.upiReference || payment.referenceNo || null;

    if (cashAmt <= 0 && upiAmt <= 0) {
      throw new Error("Split tender requires positive cash or UPI amount.");
    }
    if (roundCurrency(cashAmt + upiAmt) !== roundCurrency(amount)) {
      throw new Error(`Split amounts (Cash: ₹${cashAmt} + UPI: ₹${upiAmt}) must equal total amount: ₹${amount}`);
    }

    const receiptGroup = payment.receiptGroup || `GRP-${Date.now()}`;
    const allocs = payment.allocations || [];

    let cashAllocs = [];
    let upiAllocs = [];
    let cashBudget = cashAmt;

    for (const al of allocs) {
      if (cashBudget <= 0) {
        upiAllocs.push({ ...al });
      } else if (al.amount <= cashBudget) {
        cashAllocs.push({ ...al });
        cashBudget = roundCurrency(cashBudget - al.amount);
      } else {
        cashAllocs.push({ chargeId: al.chargeId, amount: cashBudget });
        upiAllocs.push({ chargeId: al.chargeId, amount: roundCurrency(al.amount - cashBudget) });
        cashBudget = 0;
      }
    }

    const cashRes = await recordPayment({
      ...payment,
      amount: cashAmt,
      paymentMethod: "cash",
      receiptGroup,
      allocations: cashAllocs,
      splitDetails: null
    });

    const upiRes = await recordPayment({
      ...payment,
      amount: upiAmt,
      paymentMethod: "upi",
      referenceNo: upiRef,
      receiptGroup,
      allocations: upiAllocs,
      splitDetails: null
    });

    return {
      success: true,
      id: cashRes.id || upiRes.id,
      receiptNo: `${cashRes.receiptNo} & ${upiRes.receiptNo}`,
      receiptGroup,
      amount,
      cashAmount: cashAmt,
      upiAmount: upiAmt,
      paymentMethod: "split",
      paymentDate: cashRes.paymentDate,
      studentId: payment.studentId,
      branch: payment.branch,
      allocations: allocs
    };
  }

  let monthYear = payment.monthYear || null;
  if (feeType === FEE_TYPES.MONTHLY && !payment.allocations) {
    if (!monthYear || !/^\d{4}-(0[1-9]|1[0-2])$/.test(monthYear)) {
      throw new Error("A valid month (YYYY-MM) is required for monthly fees.");
    }
  }

  const paymentDate = payment.paymentDate || getISTTodayIso();
  const academicYear = payment.academicYear || getAcademicYear();
  const branch = (payment.branch || "MAN").toUpperCase();

  // Try PostgreSQL RPC record_fee_payment
  const rpcPayload = toSnakeCase({
    studentId: payment.studentId,
    amount,
    paymentMethod: method,
    paymentDate,
    academicYear,
    branch,
    referenceNo: payment.referenceNo || null,
    payerName: payment.payerName || null,
    idempotencyKey: payment.idempotencyKey || null,
    receiptGroup: payment.receiptGroup || null,
    remarks: payment.remarks || "",
    allocations: payment.allocations || []
  });

  try {
    const { data: rpcRes, error: rpcErr } = await supabase.rpc("record_fee_payment", {
      p_payload: rpcPayload
    });

    if (!rpcErr && rpcRes && rpcRes.success) {
      return toCamelCase(rpcRes);
    }
    if (rpcErr && rpcErr.message && !rpcErr.message.includes("function")) {
      throw new Error(rpcErr.message);
    }
  } catch (err) {
    if (err.message && !err.message.includes("function") && !err.message.includes("not found")) {
      throw err;
    }
  }

  // Fallback direct table insert for test/stub environments
  const fallbackPayload = toSnakeCase({
    studentId: payment.studentId,
    feeType: feeType || "monthly",
    amount,
    paymentMethod: method,
    paymentDate,
    monthYear,
    academicYear,
    branch,
    remarks: payment.remarks || "",
    recordedBy: payment.recordedBy || null,
    receiptNo: `SA-${branch}-${paymentDate.substring(0, 4)}-${Math.floor(10000 + Math.random() * 90000)}`,
    status: "active"
  });

  const { data, error } = await supabase
    .from(TABLES.FEE_PAYMENTS)
    .insert([fallbackPayload])
    .select()
    .single();

  if (error) {
    if (error.code === "23505" || error.message?.includes("uq_fee_payments")) {
      if (feeType === FEE_TYPES.ADMISSION) {
        throw new Error("Admission fee has already been recorded for this student.");
      } else {
        throw new Error(`Monthly fee for ${monthYear} has already been recorded for this student.`);
      }
    }
    throw new Error(error.message || "Failed to record payment.");
  }

  const result = toCamelCase(data);

  // If allocations provided in test environment, mock save allocations
  if (Array.isArray(payment.allocations) && payment.allocations.length > 0) {
    const allocRows = payment.allocations.map((a) => toSnakeCase({
      paymentId: result.id,
      chargeId: a.chargeId,
      amount: a.amount
    }));
    await supabase.from(TABLES.FEE_ALLOCATIONS).insert(allocRows);
  }

  return result;
}

/**
 * Fetches all fee payments for a specific student.
 * @param {string} studentId
 * @returns {Promise<Array>}
 */
export async function getStudentPayments(studentId) {
  if (!studentId) return [];

  const { data, error } = await supabase
    .from(TABLES.FEE_PAYMENTS)
    .select("*, allocations:fee_allocations(amount, charge_id)")
    .eq("student_id", studentId)
    .order("payment_date", { ascending: false })
    .order("created_at", { ascending: false });

  if (error) {
    console.error("Error fetching student payments:", error);
    throw new Error(error.message);
  }

  return (data || []).map(toCamelCase);
}

/**
 * Fetches fee payments for admin view with optional filters.
 * @param {Object} filters
 * @param {string} [filters.branch]
 * @param {string} [filters.feeType]
 * @param {string} [filters.monthYear]
 * @param {string} [filters.paymentMethod]
 * @param {string} [filters.studentId]
 * @param {string} [filters.status]
 * @param {number} [filters.limit]
 * @returns {Promise<Array>}
 */
export async function getAllPayments(filters = {}) {
  let query = supabase
    .from(TABLES.FEE_PAYMENTS)
    .select("*, students:student_id(id, name, admission_number, class, branch, login_disabled), allocations:fee_allocations(amount, charge:fee_charges(label, fee_type, month_year))")
    .order("payment_date", { ascending: false })
    .order("created_at", { ascending: false });

  if (filters.branch && filters.branch !== "ALL") {
    query = query.eq("branch", filters.branch);
  }
  if (filters.feeType && filters.feeType !== "all") {
    query = query.eq("fee_type", filters.feeType);
  }
  if (filters.monthYear && filters.monthYear !== "all") {
    query = query.eq("month_year", filters.monthYear);
  }
  if (filters.paymentMethod && filters.paymentMethod !== "all") {
    query = query.eq("payment_method", filters.paymentMethod);
  }
  if (filters.studentId) {
    query = query.eq("student_id", filters.studentId);
  }
  if (filters.status && filters.status !== "all") {
    query = query.eq("status", filters.status);
  }
  if (filters.limit) {
    query = query.limit(filters.limit);
  }

  const { data, error } = await query;
  if (error) {
    console.error("Error fetching fee payments:", error);
    throw new Error(error.message);
  }

  return (data || [])
    .map((row) => {
      const item = toCamelCase(row);
      if (row.students) {
        item.student = toCamelCase(row.students);
      }
      return item;
    })
    .filter((p) => {
      if (p.student && (p.student.loginDisabled === true || p.student.loginDisabled === "true" || p.student.login_disabled === true || p.student.login_disabled === "true")) {
        return false;
      }
      return true;
    });
}

/**
 * Voids a fee payment record with a mandatory audit reason.
 * Replaces hard deletes to preserve financial integrity and receipts audit trail.
 * @param {string} paymentId
 * @param {string} reason
 * @returns {Promise<boolean>}
 */
export async function voidPayment(paymentId, reason) {
  if (!paymentId) throw new Error("Payment ID is required.");
  const cleanReason = String(reason || "").trim();
  if (cleanReason.length < 3) {
    throw new Error("A reason of at least 3 characters is required to void a payment.");
  }

  try {
    const { data, error } = await supabase.rpc("void_fee_payment", {
      p_payment_id: paymentId,
      p_reason: cleanReason
    });
    if (!error && data) return true;
    if (error && !error.message?.includes("function")) {
      throw new Error(error.message);
    }
  } catch (err) {
    if (err.message && !err.message.includes("function") && !err.message.includes("not found")) {
      throw err;
    }
  }

  // Fallback soft-update for test/offline environments
  const { error: upErr } = await supabase
    .from(TABLES.FEE_PAYMENTS)
    .update({
      status: "void",
      void_reason: cleanReason,
      voided_at: new Date().toISOString()
    })
    .eq("id", paymentId);

  if (upErr) throw new Error(upErr.message);
  return true;
}

/**
 * Backward compatibility alias: redirects deletePayment to voidPayment.
 * @param {string} id
 * @param {string} [reason]
 */
export async function deletePayment(id, reason = "Payment voided by administrator") {
  return voidPayment(id, reason);
}

/**
 * Applies a student's unallocated credit balance to their oldest outstanding charges.
 * Calls RPC `apply_credit`.
 * @param {string} studentId
 * @param {string} [academicYear]
 * @returns {Promise<{ appliedAmount: number, remainingCredit: number }>}
 */
export async function applyCredit(studentId, academicYear = getAcademicYear()) {
  if (!studentId) throw new Error("Student ID is required.");
  try {
    const { data, error } = await supabase.rpc("apply_credit", {
      p_student_id: studentId,
      p_academic_year: academicYear
    });
    if (!error && data) {
      return {
        appliedAmount: Number(data.applied_amount) || 0,
        remainingCredit: Number(data.remaining_credit) || 0
      };
    }
    if (error && !error.message?.includes("function")) throw new Error(error.message);
  } catch (err) {
    console.warn("applyCredit RPC fallback:", err);
  }
  return { appliedAmount: 0, remainingCredit: 0 };
}

/**
 * Processes a refund for advance credit held by a student.
 * Calls RPC `record_fee_refund`.
 * @param {string} studentId
 * @param {number} amount
 * @param {string} reason
 * @returns {Promise<Object>}
 */
export async function refundCredit(studentId, amount, reason) {
  if (!studentId) throw new Error("Student ID is required.");
  const numAmount = Number(amount);
  if (!numAmount || numAmount <= 0) throw new Error("Refund amount must be greater than zero.");
  const cleanReason = String(reason || "").trim();
  if (cleanReason.length < 3) throw new Error("A mandatory reason is required for fee refunds.");

  try {
    const { data, error } = await supabase.rpc("record_fee_refund", {
      p_student_id: studentId,
      p_amount: numAmount,
      p_reason: cleanReason
    });
    if (!error && data) return toCamelCase(data);
    if (error) throw new Error(error.message);
  } catch (err) {
    throw err;
  }
  return { success: true, studentId, amount: numAmount };
}

/**
 * Logs a parent reminder (WhatsApp / Call / SMS) in fee_reminder_log.
 * @param {Object} reminder
 * @returns {Promise<Object>}
 */
export async function logReminder(reminder) {
  if (!reminder?.studentId) throw new Error("Student ID is required.");
  const payload = toSnakeCase({
    studentId: reminder.studentId,
    chargeIds: reminder.chargeIds || [],
    channel: reminder.channel || "whatsapp",
    sentBy: reminder.sentBy || null,
    sentAt: new Date().toISOString(),
    note: reminder.note || null
  });

  const { data, error } = await supabase
    .from(TABLES.FEE_REMINDER_LOG)
    .insert([payload])
    .select()
    .single();

  if (error) throw new Error(error.message);
  return toCamelCase(data);
}

/**
 * Fetches recent reminder logs across students or for a specific student.
 * @param {string} [studentId]
 * @param {number} [limit=100]
 * @returns {Promise<Array>}
 */
export async function getReminderLogs(studentId = null, limit = 100) {
  try {
    let query = supabase
      .from(TABLES.FEE_REMINDER_LOG)
      .select("*")
      .order("sent_at", { ascending: false })
      .limit(limit);

    if (studentId) {
      query = query.eq("student_id", studentId);
    }

    const { data, error } = await query;
    if (error) {
      console.warn("Could not fetch reminder logs:", error);
      return [];
    }
    return (data || []).map(toCamelCase);
  } catch (err) {
    console.warn("getReminderLogs fallback:", err);
    return [];
  }
}

/**
 * Commits parsed Excel register rows into student_fee_plans, fee_charges, and fee_payments.
 * Idempotent: checks for existing payments on (student_id, fee_type, month_year) to prevent duplicates.
 * 
 * @param {Object} options
 * @param {Array<Object>} options.rows - array of parsed rows from parseExcelRegisterMatrix
 * @param {string} options.academicYear e.g. "2026-2027"
 * @param {string} options.branch e.g. "ALP" or "MAN"
 * @param {string} [options.adminId]
 * @returns {Promise<Object>}
 */
export async function commitExcelRegisterImport({
  rows = [],
  academicYear = "2026-2027",
  branch = "ALP",
  adminId = null
}) {
  let createdPayments = 0;
  let skippedPayments = 0;
  let markedNilCharges = 0;
  let updatedPlans = 0;
  let totalCommittedAmount = 0;

  for (const row of rows) {
    const student = row.matchedStudent;
    if (!student || !student.id) continue;

    // 1. Upsert student fee plan
    try {
      const planPayload = toSnakeCase({
        studentId: student.id,
        academicYear,
        branch: student.branch || branch,
        classSnapshot: student.class || "",
        planStatus: row.planStatus || "active",
        highlight: Boolean(row.isHighlight),
        tag: row.isHighlight ? "Imported Highlight" : null,
        remark: row.remark || "Imported from Excel fee sheet",
        lastMonth: row.lastMonth || null
      });

      const { error: planErr } = await supabase
        .from(TABLES.STUDENT_FEE_PLANS)
        .upsert(planPayload, { onConflict: "student_id,academic_year" });

      if (!planErr) updatedPlans++;
    } catch (err) {
      console.warn("Could not upsert fee plan for student:", student.id, err);
    }

    // 2. Fetch existing payments for student to ensure idempotency
    const existingPayments = await getStudentPayments(student.id);
    const existingPaymentMap = new Set(
      existingPayments
        .filter((p) => p.status !== "void")
        .map((p) => `${p.feeType}_${p.monthYear || ""}`)
    );

    // 3. Process Admission Fee
    if (row.admissionPaid) {
      const admKey = `${FEE_TYPES.ADMISSION}_null`;
      const admKeyEmpty = `${FEE_TYPES.ADMISSION}_`;
      if (!existingPaymentMap.has(admKey) && !existingPaymentMap.has(admKeyEmpty)) {
        try {
          await recordPayment({
            studentId: student.id,
            feeType: FEE_TYPES.ADMISSION,
            amount: ADMISSION_FEE_AMOUNT,
            paymentMethod: PAYMENT_METHODS.CASH,
            paymentDate: `${academicYear.split("-")[0]}-06-05`,
            branch: student.branch || branch,
            remarks: "Imported from Excel fee sheet (Admission Fee)"
          });
          createdPayments++;
          totalCommittedAmount += ADMISSION_FEE_AMOUNT;
          existingPaymentMap.add(admKey);
        } catch (err) {
          console.warn("Error importing admission payment for student:", student.id, err);
        }
      } else {
        skippedPayments++;
      }
    }

    // 4. Process Monthly Fees
    for (const [mKey, mStatus] of Object.entries(row.monthStatuses || {})) {
      if (mStatus.status === "paid") {
        const payKey = `${FEE_TYPES.MONTHLY}_${mKey}`;
        if (!existingPaymentMap.has(payKey)) {
          try {
            await recordPayment({
              studentId: student.id,
              feeType: FEE_TYPES.MONTHLY,
              amount: mStatus.amount,
              paymentMethod: PAYMENT_METHODS.CASH,
              paymentDate: mStatus.date,
              monthYear: mKey,
              branch: student.branch || branch,
              remarks: mStatus.importedWithoutDate ? "Imported from Excel without recorded date" : "Imported from Excel fee sheet"
            });
            createdPayments++;
            totalCommittedAmount += mStatus.amount;
            existingPaymentMap.add(payKey);
          } catch (err) {
            console.warn("Error importing monthly payment for student:", student.id, mKey, err);
          }
        } else {
          skippedPayments++;
        }
      } else if (mStatus.status === "not_applicable") {
        try {
          await supabase
            .from(TABLES.FEE_CHARGES)
            .update({ state: "not_applicable" })
            .eq("student_id", student.id)
            .eq("academic_year", academicYear)
            .eq("month_year", mKey);
          markedNilCharges++;
        } catch (err) {
          console.warn("Error setting NIL charge for student:", student.id, mKey, err);
        }
      }
    }
  }

  return {
    success: true,
    createdPayments,
    skippedPayments,
    markedNilCharges,
    updatedPlans,
    totalCommittedAmount
  };
}

/**
 * Returns fee payment status for a student with complete backward compatibility.
 * Consumed by: student-dashboard.js, student-fees.js, student-management.js.
 * 
 * Preserves all legacy fields:
 * - admissionPaid, admissionPayment, currentMonthKey, currentMonthPaid,
 *   currentMonthPayment, expectedMonthlyFee, shouldAlert, daysPastDue, allPayments.
 * Adds new ledger fields:
 * - outstanding, overdueMonths, creditBalance, lastPayment, unpaidCharges.
 * 
 * The 5th-of-month alert rule:
 * - Strictly triggers after due_day (day > due_day)
 * - Ignores non-applicable months (NIL)
 * - Ignores months already covered by advance allocations or unallocated credit balance!
 * 
 * @param {string} studentId
 * @param {string} studentClass
 * @param {Date} [currentDate] - optional date for testing/time shifts
 * @returns {Promise<Object>}
 */
export async function getStudentFeeStatus(studentId, studentClass, currentDate = new Date()) {
  const payments = await getStudentPayments(studentId);
  const activePayments = payments.filter((p) => p.status !== "void");

  const year = currentDate.getFullYear();
  const monthNum = String(currentDate.getMonth() + 1).padStart(2, "0");
  const currentMonthKey = `${year}-${monthNum}`;
  const dayOfMonth = currentDate.getDate();

  // 1. Admission Payment check
  const admissionPayment = activePayments.find((p) => p.feeType === FEE_TYPES.ADMISSION) || null;
  const admissionPaid = Boolean(admissionPayment);

  // 2. Monthly Payment check
  const currentMonthPayment = activePayments.find(
    (p) => p.feeType === FEE_TYPES.MONTHLY && p.monthYear === currentMonthKey
  ) || null;
  let currentMonthPaid = Boolean(currentMonthPayment);

  const expectedMonthlyFee = getMonthlyFeeForClass(studentClass);

  // 3. Ledger summary integration
  let outstanding = 0;
  let overdueMonths = [];
  let creditBalance = 0;
  let dueDay = 5;

  try {
    const academicYear = getAcademicYear(currentDate);
    const charges = await getStudentCharges(studentId, academicYear);
    const settings = await getFeeSettings(academicYear);
    dueDay = settings.dueDay || 5;

    // Check if current month charge exists and is paid via allocations
    const currentCharge = charges.find((c) => c.monthYear === currentMonthKey);
    if (currentCharge) {
      if (currentCharge.status === "paid" || currentCharge.state === "not_applicable") {
        currentMonthPaid = true;
      }
    }

    const isoToday = currentDate.toISOString().substring(0, 10);
    overdueMonths = charges
      .filter((c) => deriveChargeStatus(c, isoToday, settings.graceDays) === "overdue")
      .map((c) => c.monthYear || c.label);

    outstanding = calculateRegisterUnpaidTotal(charges, isoToday, settings.graceDays);

    // Compute unallocated credit balance: monthly payments sum minus monthly allocations sum
    const monthlyPaymentsAmt = activePayments
      .filter((p) => p.feeType !== FEE_TYPES.ADMISSION)
      .reduce((s, p) => s + (Number(p.amount) || 0), 0);
    const monthlyAllocationsAmt = charges
      .filter((c) => c.feeType !== FEE_TYPES.ADMISSION)
      .reduce((s, c) => s + (Number(c.paidAmount) || 0), 0);
    creditBalance = Math.max(0, roundCurrency(monthlyPaymentsAmt - monthlyAllocationsAmt));

    // If unallocated monthly credit balance covers current month fee, do not alert
    if (creditBalance >= expectedMonthlyFee && expectedMonthlyFee > 0 && charges.length > 0) {
      currentMonthPaid = true;
    }
  } catch (err) {
    console.warn("Could not calculate full fee ledger status, using legacy fallback:", err);
  }

  // Alert condition: day > dueDay (strictly after 5th) AND current month not paid
  const shouldAlert = dayOfMonth > dueDay && !currentMonthPaid;
  const daysPastDue = dayOfMonth > dueDay && !currentMonthPaid ? dayOfMonth - dueDay : 0;
  const lastPayment = activePayments.length > 0 ? activePayments[0] : null;

  return {
    // Legacy return fields (100% backward compatible)
    admissionPaid,
    admissionPayment,
    currentMonthKey,
    currentMonthPaid,
    currentMonthPayment,
    expectedMonthlyFee,
    shouldAlert,
    daysPastDue,
    allPayments: payments,

    // Upgraded ledger fields
    outstanding,
    overdueMonths,
    creditBalance,
    lastPayment,
    dueDay
  };
}

/**
 * Fetches the entire Register dataset for a class, branch, and academic year.
 * Produces the exact rows required by the Excel Fee Register view:
 * Columns: Sl No | Name | Phone | Adm Fees | [Months Jun..Mar] | Unpaid | Remark
 * 
 * @param {Object} params
 * @param {string} params.classVal e.g. "11" or "11 Science"
 * @param {string} [params.branch] e.g. "ALP" or "MAN"
 * @param {string} [params.academicYear]
 * @param {string} [params.searchQuery]
 * @returns {Promise<{
 *   students: Array<Object>,
 *   billableMonths: Array<{ key: string, label: string }>,
 *   totalUnpaid: number,
 *   totalCollected: number,
 *   classRate: number
 * }>}
 */
export async function getFeeRegisterData(params = {}) {
  const rawClass = params.classVal || params.classGroup || params.class || "10";
  const classVal = String(rawClass).trim();
  const normClass = normalizeClassForFee(classVal) || classVal;
  const branch = params.branch || "ALL";
  const academicYear = params.academicYear || getAcademicYear();
  const search = String(params.searchQuery || "").trim().toLowerCase();

  const settings = await getFeeSettings(academicYear, branch);
  const classRate = getMonthlyFeeForClass(normClass);

  const startYear = parseInt(academicYear.substring(0, 4), 10);
  const endYear = parseInt(academicYear.substring(5, 9), 10);

  // Month keys: 06..12 in startYear, 01..03 in endYear
  const billableMonths = (settings.feeMonths || ["06", "07", "08", "09", "10", "11", "12", "01", "02", "03"]).map((m) => {
    const yr = parseInt(m, 10) >= 6 ? startYear : endYear;
    const key = `${yr}-${m}`;
    const d = new Date(yr, parseInt(m, 10) - 1, 1);
    const label = d.toLocaleDateString("en-US", { month: "short" });
    return { key, label, monthNum: m, year: yr };
  });

  // 1. Fetch Students
  let studentQuery = supabase
    .from(TABLES.STUDENTS)
    .select("id, name, admission_number, class, branch, phone, parent_name, login_disabled")
    .order("name", { ascending: true });

  if (branch && branch !== "ALL") {
    studentQuery = studentQuery.eq("branch", branch);
  }

  const classVariants = Array.from(new Set([
    normClass,
    `Class ${normClass}`,
    `class ${normClass}`,
    `${normClass}th`,
    `Class ${normClass}th`,
    `class ${normClass}th`,
    `${normClass} Standard`,
    `Class ${normClass} Standard`,
    `${normClass} Science`,
    `Class ${normClass} Science`,
    `${normClass} Commerce`,
    `Class ${normClass} Commerce`,
    classVal
  ]));
  if (normClass === "11") classVariants.push("Plus One", "plus one", "+1");
  if (normClass === "12") classVariants.push("Plus Two", "plus two", "+2");

  studentQuery = studentQuery.in("class", classVariants);

  let { data: studentsData, error: stErr } = await studentQuery;
  if (stErr || !studentsData || studentsData.length === 0) {
    let broadQuery = supabase
      .from(TABLES.STUDENTS)
      .select("id, name, admission_number, class, branch, phone, parent_name, login_disabled")
      .order("name", { ascending: true });
    if (branch && branch !== "ALL") broadQuery = broadQuery.eq("branch", branch);
    const retry = await broadQuery;
    if (!retry.error && retry.data) {
      studentsData = retry.data;
    } else if (stErr) {
      throw new Error(stErr.message);
    }
  }

  let studentList = (studentsData || []).filter((s) => {
    if (s.login_disabled === true || s.login_disabled === "true" || s.loginDisabled === true || s.loginDisabled === "true") {
      return false;
    }
    return normalizeClassForFee(s.class) === normClass;
  });
  if (search) {
    studentList = studentList.filter((s) =>
      s.name?.toLowerCase().includes(search) ||
      s.admission_number?.toLowerCase().includes(search) ||
      s.phone?.includes(search)
    );
  }

  if (studentList.length === 0) {
    return {
      students: [],
      billableMonths,
      totalUnpaid: 0,
      totalCollected: 0,
      classRate,
      classGroup: normClass
    };
  }

  const studentIds = studentList.map((s) => s.id);

  // 2. Fetch Plans, Charges, and Active Payments in parallel
  const [plansRes, chargesRes, paymentsRes] = await Promise.all([
    supabase.from(TABLES.STUDENT_FEE_PLANS).select("*").in("student_id", studentIds).eq("academic_year", academicYear),
    supabase.from(TABLES.V_FEE_CHARGE_STATUS || "v_fee_charge_status").select("*").in("student_id", studentIds).eq("academic_year", academicYear),
    supabase.from(TABLES.FEE_PAYMENTS).select("id, student_id, amount, payment_date, payment_method, status").in("student_id", studentIds).eq("status", "active")
  ]);

  const plansMap = new Map();
  (plansRes.data || []).forEach((p) => plansMap.set(p.student_id, toCamelCase(p)));

  const chargesMap = new Map();
  (chargesRes.data || []).forEach((c) => {
    const camel = toCamelCase(c);
    if (!chargesMap.has(camel.studentId)) chargesMap.set(camel.studentId, []);
    chargesMap.get(camel.studentId).push(camel);
  });

  const paymentsMap = new Map();
  (paymentsRes.data || []).forEach((p) => {
    const camel = toCamelCase(p);
    if (!paymentsMap.has(camel.studentId)) paymentsMap.set(camel.studentId, []);
    paymentsMap.get(camel.studentId).push(camel);
  });

  let grandTotalUnpaid = 0;
  let grandTotalCollected = 0;

  const rows = studentList.map((st, index) => {
    const plan = plansMap.get(st.id) || {
      planStatus: "active",
      highlight: false,
      tag: null,
      remark: ""
    };

    const stCharges = chargesMap.get(st.id) || [];
    const stPayments = paymentsMap.get(st.id) || [];

    // Calculate total collected for student
    const studentTotalCollected = roundCurrency(
      stPayments.reduce((s, p) => s + (Number(p.amount) || 0), 0)
    );
    grandTotalCollected += studentTotalCollected;

    // Admission fee status
    const admCharge = stCharges.find((c) => c.feeType === "admission");
    let admCell = { text: "DUE", status: "due", paid: false };
    if (admCharge) {
      if (admCharge.status === "paid") {
        admCell = { text: "PAID", status: "paid", paid: true };
      } else if (admCharge.status === "partial") {
        admCell = { text: `₹${admCharge.paidAmount}`, status: "partial", paid: false };
      } else if (admCharge.state === "not_applicable") {
        admCell = { text: "NIL", status: "not_applicable", paid: false };
      } else {
        admCell = { text: "DUE", status: "due", paid: false };
      }
    } else {
      const hasAdmPayment = stPayments.some((p) => p.feeType === "admission" || p.fee_type === "admission");
      if (hasAdmPayment) {
        admCell = { text: "PAID", status: "paid", paid: true };
      }
    }

    // Monthly cell map
    const monthCells = {};
    const currentMonthKey = getISTTodayIso().substring(0, 7);

    for (const bm of billableMonths) {
      const chg = stCharges.find((c) => c.monthYear === bm.key);
      if (!chg) {
        // Fallback: check stPayments directly
        const p = stPayments.find(
          (pm) => (pm.monthYear || pm.month_year) === bm.key && pm.feeType !== "admission" && pm.fee_type !== "admission"
        );
        if (p) {
          const pDate = p.paymentDate || p.payment_date || "";
          const dateStr = pDate ? pDate.substring(5, 10).replace("-", "/") : "PAID";
          monthCells[bm.key] = { text: `₹${p.amount} (${dateStr})`, status: "paid", paid: true, amount: Number(p.amount) || classRate };
        } else if (bm.key < currentMonthKey) {
          monthCells[bm.key] = { text: "UNPAID", status: "overdue", paid: false, amount: classRate };
        } else if (bm.key === currentMonthKey) {
          const isOverdue = new Date().getDate() > (settings.dueDay || 5);
          monthCells[bm.key] = { text: "UNPAID", status: isOverdue ? "overdue" : "due", paid: false, amount: classRate };
        } else {
          monthCells[bm.key] = { text: "—", status: "upcoming", paid: false, amount: classRate };
        }
        continue;
      }

      if (chg.state === "not_applicable") {
        monthCells[bm.key] = { text: "NIL", status: "not_applicable", paid: false, amount: 0 };
      } else if (chg.status === "paid") {
        // Show payment date e.g. "14-Jul" if available, else "PAID"
        const displayDate = chg.raw?.paymentDate || chg.paymentDate || "PAID";
        monthCells[bm.key] = { text: displayDate, status: "paid", paid: true, amount: chg.payableAmount };
      } else if (chg.status === "partial") {
        monthCells[bm.key] = { text: `Partial ₹${chg.paidAmount}`, status: "partial", paid: false, amount: chg.outstanding };
      } else if (chg.status === "overdue") {
        monthCells[bm.key] = { text: "DUE", status: "overdue", paid: false, amount: chg.outstanding };
      } else if (chg.status === "due") {
        monthCells[bm.key] = { text: "DUE", status: "due", paid: false, amount: chg.outstanding };
      } else {
        monthCells[bm.key] = { text: "—", status: "upcoming", paid: false, amount: chg.outstanding };
      }
    }

    // Unpaid column calculation for student
    let studentUnpaid = 0;
    if (stCharges.length > 0) {
      studentUnpaid = calculateRegisterUnpaidTotal(stCharges, getISTTodayIso(), settings.graceDays);
    } else {
      if (!admCell.paid) studentUnpaid += 1000;
      for (const bm of billableMonths) {
        if (monthCells[bm.key].status === "overdue" || monthCells[bm.key].status === "due") {
          studentUnpaid += (monthCells[bm.key].amount || classRate);
        }
      }
    }
    grandTotalUnpaid += studentUnpaid;

    return {
      slNo: index + 1,
      studentId: st.id,
      name: st.name,
      admissionNumber: st.admission_number || "",
      phone: st.phone || "",
      parentName: st.parent_name || "",
      branch: st.branch,
      class: st.class,
      highlight: Boolean(plan.highlight),
      tag: plan.tag,
      remark: plan.remark || "",
      planStatus: plan.planStatus,
      admCell,
      monthCells,
      unpaidTotal: studentUnpaid,
      totalCollected: studentTotalCollected
    };
  });

  return {
    students: rows,
    billableMonths,
    totalUnpaid: roundCurrency(grandTotalUnpaid),
    totalCollected: roundCurrency(grandTotalCollected),
    classRate,
    classGroup: normClass
  };
}

/**
 * Calculates dashboard and header statistics for the Fees Module.
 * @param {string} [branch]
 * @param {string} [academicYear]
 * @returns {Promise<Object>}
 */
export async function getFeeSummaryStats(branch = "ALL", academicYear = getAcademicYear()) {
  const todayIso = getISTTodayIso();
  const currentMonthPrefix = todayIso.substring(0, 7);

  let paymentsQuery = supabase
    .from(TABLES.FEE_PAYMENTS)
    .select("amount, payment_date, status, branch")
    .eq("status", "active")
    .eq("academic_year", academicYear);

  if (branch && branch !== "ALL") {
    paymentsQuery = paymentsQuery.eq("branch", branch);
  }

  const { data: payments } = await paymentsQuery;
  const activePayments = payments || [];

  let collectedToday = 0;
  let collectedThisMonth = 0;

  activePayments.forEach((p) => {
    const amt = Number(p.amount) || 0;
    if (p.payment_date === todayIso) {
      collectedToday += amt;
    }
    if (p.payment_date && p.payment_date.startsWith(currentMonthPrefix)) {
      collectedThisMonth += amt;
    }
  });

  // Summaries from v_student_fee_summary
  let summaryQuery = supabase
    .from(TABLES.V_STUDENT_FEE_SUMMARY || "v_student_fee_summary")
    .select("outstanding, overdue, credit_balance, unpaid_due, total_payable, total_paid, branch");

  if (branch && branch !== "ALL") {
    summaryQuery = summaryQuery.eq("branch", branch);
  }

  const { data: summaries } = await summaryQuery;
  const list = summaries || [];

  let totalOutstanding = 0;
  let totalOverdue = 0;
  let totalCreditHeld = 0;
  let totalPayableSum = 0;
  let totalPaidSum = 0;

  list.forEach((s) => {
    totalOutstanding += Number(s.outstanding) || 0;
    totalOverdue += Number(s.overdue) || 0;
    totalCreditHeld += Number(s.credit_balance) || 0;
    totalPayableSum += Number(s.total_payable) || 0;
    totalPaidSum += Number(s.total_paid) || 0;
  });

  const collectionRate = totalPayableSum > 0 
    ? Math.min(100, Math.round((totalPaidSum / totalPayableSum) * 100)) 
    : 0;

  return {
    collectedToday: roundCurrency(collectedToday),
    collectedThisMonth: roundCurrency(collectedThisMonth),
    totalOutstanding: roundCurrency(totalOutstanding),
    totalOverdue: roundCurrency(totalOverdue),
    totalCreditHeld: roundCurrency(totalCreditHeld),
    collectionRate
  };
}
