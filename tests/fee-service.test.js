// ==========================================================================
// TEST SUITE: FEE SERVICE & FEES MODULE
// Tests:
// - Class monthly fee calculations (5: 700, 6: 750, ..., 11: 1400)
// - Admission fee = 1000
// - Validation of Cash / UPI payment methods
// - Automated payment date assignment
// - Student monthly fee alert condition (strictly after 5th of month if unpaid)
// - Payment recording and duplicate prevention
// ==========================================================================

import {
  normalizeClassForFee,
  getMonthlyFeeForClass,
  ADMISSION_FEE_AMOUNT,
  DEFAULT_MONTHLY_FEES,
  PAYMENT_METHODS,
  FEE_TYPES,
  formatMonthYear,
  recordPayment,
  getStudentFeeStatus,
  allocatePayment,
  formatIndianCurrency,
  calculateDiscountedFee,
  sanitizeWhatsAppPhone,
  formatWhatsAppReminderMessage,
  generateWhatsAppReminderLink,
  filterDefaultersQueue,
  logReminder,
  normalizeExcelDateToIso,
  parseExcelRegisterMatrix,
  commitExcelRegisterImport,
  getFeeRegisterData
} from "../js/services/fee-service.js";

import { setSupabaseClient } from "../js/config/supabase-config.js";

let testsRun = 0;
let testsPassed = 0;
let testsFailed = 0;

function assert(condition, message) {
  testsRun++;
  if (condition) {
    testsPassed++;
  } else {
    testsFailed++;
    console.error(`❌ FAIL: ${message}`);
  }
}

function assertEqual(actual, expected, message) {
  testsRun++;
  if (actual === expected) {
    testsPassed++;
  } else {
    testsFailed++;
    console.error(`❌ FAIL: ${message} | Expected: ${expected}, Got: ${actual}`);
  }
}

console.log("================================================================");
console.log("  RUNNING SUCCESS ACADEMY FEES MODULE TEST SUITE");
console.log("================================================================\n");

// -----------------------------------------------------------------------------
// 1. Fee Schedule Rate Verification
// -----------------------------------------------------------------------------
console.log("--- 1. Monthly Fee Schedule by Class ---");

assertEqual(getMonthlyFeeForClass("5"), 700, "Class 5 fee should be 700");
assertEqual(getMonthlyFeeForClass("Class 5"), 700, "Class 5 with prefix fee should be 700");
assertEqual(getMonthlyFeeForClass("6"), 750, "Class 6 fee should be 750");
assertEqual(getMonthlyFeeForClass("Class 6"), 750, "Class 6 with prefix fee should be 750");
assertEqual(getMonthlyFeeForClass("7"), 800, "Class 7 fee should be 800");
assertEqual(getMonthlyFeeForClass("Class 7"), 800, "Class 7 with prefix fee should be 800");
assertEqual(getMonthlyFeeForClass("8"), 850, "Class 8 fee should be 850");
assertEqual(getMonthlyFeeForClass("Class 8"), 850, "Class 8 with prefix fee should be 850");
assertEqual(getMonthlyFeeForClass("9"), 900, "Class 9 fee should be 900");
assertEqual(getMonthlyFeeForClass("Class 9"), 900, "Class 9 with prefix fee should be 900");
assertEqual(getMonthlyFeeForClass("10"), 1000, "Class 10 fee should be 1000");
assertEqual(getMonthlyFeeForClass("Class 10"), 1000, "Class 10 with prefix fee should be 1000");
assertEqual(getMonthlyFeeForClass("11"), 1400, "Class 11 fee should be 1400");
assertEqual(getMonthlyFeeForClass("11 Commerce"), 1400, "Class 11 Commerce fee should be 1400");
assertEqual(getMonthlyFeeForClass("Class 11 Commerce"), 1400, "Class 11 Commerce prefixed fee should be 1400");
assertEqual(getMonthlyFeeForClass("11 Science"), 1400, "Class 11 Science fee should be 1400");
assertEqual(getMonthlyFeeForClass("12"), 1400, "Class 12 fee should be 1400");
assertEqual(getMonthlyFeeForClass("12 Commerce"), 1400, "Class 12 Commerce fee should be 1400");
assertEqual(getMonthlyFeeForClass("12 Science"), 1400, "Class 12 Science fee should be 1400");

assertEqual(ADMISSION_FEE_AMOUNT, 1000, "Standard admission fee should be 1000 rupees for every student");

// -----------------------------------------------------------------------------
// 2. Class Normalization
// -----------------------------------------------------------------------------
console.log("\n--- 2. Class Normalization ---");
assertEqual(normalizeClassForFee("10"), "10", "Normalizes '10'");
assertEqual(normalizeClassForFee("Class 10"), "10", "Normalizes 'Class 10'");
assertEqual(normalizeClassForFee("11 Commerce"), "11", "Normalizes '11 Commerce' to '11'");
assertEqual(normalizeClassForFee("11 Science"), "11", "Normalizes '11 Science' to '11'");
assertEqual(normalizeClassForFee("Class 8"), "8", "Normalizes 'Class 8'");
assertEqual(normalizeClassForFee("8th"), "8", "Normalizes '8th'");
assertEqual(normalizeClassForFee("VI"), "6", "Normalizes Roman numeral 'VI'");
assertEqual(normalizeClassForFee("X"), "10", "Normalizes Roman numeral 'X'");
assertEqual(normalizeClassForFee("XI"), "11", "Normalizes Roman numeral 'XI'");

// -----------------------------------------------------------------------------
// 3. Payment Validation (Cash / UPI / Types)
// -----------------------------------------------------------------------------
console.log("\n--- 3. Payment Method & Type Validation ---");

// Test validation without studentId
try {
  await recordPayment({});
  assert(false, "Should fail when studentId is missing");
} catch (e) {
  assert(e.message.includes("Student ID is required"), "Correctly rejects missing studentId");
}

// Test validation with invalid feeType
try {
  await recordPayment({ studentId: "s-1", feeType: "invalid_type", paymentMethod: "cash", amount: 1000 });
  assert(false, "Should fail with invalid feeType");
} catch (e) {
  assert(e.message.includes("Invalid fee type"), "Correctly rejects invalid feeType");
}

// Test validation with missing payment method
try {
  await recordPayment({ studentId: "s-1", feeType: "admission", paymentMethod: "crypto", amount: 1000 });
  assert(false, "Should fail with invalid paymentMethod");
} catch (e) {
  assert(e.message.includes("valid payment method: Cash or UPI"), "Correctly enforces Cash or UPI method");
}

// Test validation for monthly fee missing monthYear
try {
  await recordPayment({ studentId: "s-1", feeType: "monthly", paymentMethod: "cash", amount: 1000 });
  assert(false, "Should fail with missing monthYear for monthly fee");
} catch (e) {
  assert(e.message.includes("valid month (YYYY-MM) is required"), "Correctly requires YYYY-MM for monthly fees");
}

// -----------------------------------------------------------------------------
// 4. In-Memory Mock Store for Payment CRUD & Alert Rules
// -----------------------------------------------------------------------------
console.log("\n--- 4. Payment Recording & 5th-of-Month Alert Rules ---");

const paymentStore = [];

const mockSupabase = {
  from: (table) => {
    let currentData = [...paymentStore];
    if (table === "students") {
      currentData = [
        { id: "st-7-1", name: "Ananya Class 7", admission_number: "SA2026071", class: "7", branch: "ALP", phone: "9876511111", login_disabled: false },
        { id: "st-10-1", name: "Aisha Nuha", admission_number: "SA2026017", class: "10", branch: "ALP", phone: "9876522222", login_disabled: false }
      ];
    }
    let filters = [];

    const builder = {
      select: () => builder,
      insert: (rows) => {
        const row = rows[0];
        // Enforce admission uniqueness
        if (row.fee_type === "admission") {
          const exists = paymentStore.some((p) => p.student_id === row.student_id && p.fee_type === "admission");
          if (exists) {
            return {
              select: () => ({
                single: async () => ({
                  data: null,
                  error: { code: "23505", message: "uq_fee_payments_admission violation" }
                })
              })
            };
          }
        }
        // Enforce monthly uniqueness
        if (row.fee_type === "monthly" && row.month_year) {
          const exists = paymentStore.some(
            (p) => p.student_id === row.student_id && p.fee_type === "monthly" && p.month_year === row.month_year
          );
          if (exists) {
            return {
              select: () => ({
                single: async () => ({
                  data: null,
                  error: { code: "23505", message: "uq_fee_payments_monthly violation" }
                })
              })
            };
          }
        }

        const newRow = { id: `pay-${paymentStore.length + 1}`, ...row, created_at: new Date().toISOString() };
        paymentStore.push(newRow);
        return {
          select: () => ({
            single: async () => ({ data: newRow, error: null })
          })
        };
      },
      upsert: () => {
        return Promise.resolve({ error: null });
      },
      update: () => {
        const chain = {
          eq: () => chain,
          then: (res) => res({ error: null })
        };
        return chain;
      },
      eq: (col, val) => {
        filters.push((r) => r[col] === val);
        return builder;
      },
      in: (col, vals) => {
        filters.push((r) => Array.isArray(vals) ? vals.includes(r[col]) : true);
        return builder;
      },
      order: () => builder,
      then: (resolve) => {
        const filtered = currentData.filter((r) => filters.every((f) => f(r)));
        resolve({ data: filtered, error: null });
      }
    };

    return builder;
  }
};

setSupabaseClient(mockSupabase);

// Record Admission Fee via UPI
const admPayment = await recordPayment({
  studentId: "student-101",
  feeType: "admission",
  amount: 1000,
  paymentMethod: "upi",
  branch: "MAN",
  remarks: "GPay payment"
});

assertEqual(admPayment.feeType, "admission", "Recorded admission fee");
assertEqual(admPayment.amount, 1000, "Admission fee amount recorded as 1000");
assertEqual(admPayment.paymentMethod, "upi", "Payment method recorded as UPI");
assert(Boolean(admPayment.paymentDate), "Payment date automatically populated");

// Duplicate admission fee should throw
try {
  await recordPayment({
    studentId: "student-101",
    feeType: "admission",
    amount: 1000,
    paymentMethod: "cash",
    branch: "MAN"
  });
  assert(false, "Should reject duplicate admission fee for same student");
} catch (err) {
  assert(err.message.includes("Admission fee has already been recorded"), "Correctly prevented duplicate admission fee");
}

// -----------------------------------------------------------------------------
// 5. Test 5th-of-Month Alert Logic
// -----------------------------------------------------------------------------
console.log("\n--- 5. 5th-of-Month Alert Rules ---");

// Date: 3rd of November 2026 (Before 5th, unpaid)
const statusNov3 = await getStudentFeeStatus("student-101", "10", new Date(2026, 10, 3));
assertEqual(statusNov3.admissionPaid, true, "Admission fee detected as paid");
assertEqual(statusNov3.currentMonthPaid, false, "November fee is not yet paid");
assertEqual(statusNov3.shouldAlert, false, "Before 5th of month (Nov 3): should NOT alert yet");

// Date: 5th of November 2026 (On 5th, unpaid)
const statusNov5 = await getStudentFeeStatus("student-101", "10", new Date(2026, 10, 5));
assertEqual(statusNov5.shouldAlert, false, "On 5th of month (Nov 5): should NOT alert yet");

// Date: 6th of November 2026 (After 5th, unpaid)
const statusNov6 = await getStudentFeeStatus("student-101", "10", new Date(2026, 10, 6));
assertEqual(statusNov6.shouldAlert, true, "After 5th of month (Nov 6): SHOULD alert student!");
assertEqual(statusNov6.daysPastDue, 1, "1 day past due");
assertEqual(statusNov6.expectedMonthlyFee, 1000, "Expected fee for Class 10 is 1000");

// Date: 12th of November 2026 (After 5th, unpaid)
const statusNov12 = await getStudentFeeStatus("student-101", "11 Commerce", new Date(2026, 10, 12));
assertEqual(statusNov12.shouldAlert, true, "After 5th of month (Nov 12): SHOULD alert student!");
assertEqual(statusNov12.daysPastDue, 7, "7 days past due");
assertEqual(statusNov12.expectedMonthlyFee, 1400, "Expected fee for Class 11 Commerce is 1400");

// Now record November monthly fee via Cash
const monthPayment = await recordPayment({
  studentId: "student-101",
  feeType: "monthly",
  amount: 1000,
  paymentMethod: "cash",
  monthYear: "2026-11",
  branch: "MAN",
  remarks: "Paid in cash at office"
});

assertEqual(monthPayment.feeType, "monthly", "Monthly payment recorded");
assertEqual(monthPayment.paymentMethod, "cash", "Cash payment recorded");
assertEqual(monthPayment.monthYear, "2026-11", "Month recorded as 2026-11");

// Now recheck on Nov 6 or Nov 12 with payment present
const statusNovAfterPaid = await getStudentFeeStatus("student-101", "10", new Date(2026, 10, 12));
assertEqual(statusNovAfterPaid.currentMonthPaid, true, "November fee is now detected as paid");
assertEqual(statusNovAfterPaid.shouldAlert, false, "Alert is CLEARED once current month fee is paid");

// Format test
assertEqual(formatMonthYear("2026-11"), "November 2026", "formatMonthYear produces 'November 2026'");

// -----------------------------------------------------------------------------
// 6. Multi-Charge FIFO Allocation Engine Tests
// -----------------------------------------------------------------------------
console.log("\n--- 6. Multi-Charge FIFO Allocation Engine ---");

const sampleCharges = [
  { id: "chg-adm", feeType: "admission", amount: 1000, waivedAmount: 0, paidAmount: 0, state: "due" },
  { id: "chg-oct", feeType: "monthly", monthYear: "2026-10", amount: 1000, waivedAmount: 0, paidAmount: 0, state: "due" },
  { id: "chg-nov", feeType: "monthly", monthYear: "2026-11", amount: 1000, waivedAmount: 0, paidAmount: 0, state: "due" }
];

// Test paying 2500 across 3000 dues (covers Admission 1000 + Oct 1000 + partial Nov 500)
const allocRes = allocatePayment(2500, sampleCharges, { mode: "auto" });
assertEqual(allocRes.totalAllocated, 2500, "Allocates full 2500");
assertEqual(allocRes.unallocatedCredit, 0, "No unallocated credit");
assertEqual(allocRes.allocations.length, 3, "Allocates across 3 charges");
assertEqual(allocRes.allocations[0].amount, 1000, "Admission charge fully covered (1000)");
assertEqual(allocRes.allocations[0].isCleared, true, "Admission isCleared is true");
assertEqual(allocRes.allocations[1].amount, 1000, "October charge fully covered (1000)");
assertEqual(allocRes.allocations[1].isCleared, true, "October isCleared is true");
assertEqual(allocRes.allocations[2].amount, 500, "November charge partially covered (500)");
assertEqual(allocRes.allocations[2].isPartial, true, "November isPartial is true");

// Test paying 3500 across 3000 dues (covers all 3 charges + 500 advance credit)
const advanceRes = allocatePayment(3500, sampleCharges, { mode: "auto" });
assertEqual(advanceRes.totalAllocated, 3000, "Total allocated is 3000");
assertEqual(advanceRes.unallocatedCredit, 500, "Unallocated advance credit is 500");

// -----------------------------------------------------------------------------
// 7. Split-Tender Payment Recording (Cash + UPI)
// -----------------------------------------------------------------------------
console.log("\n--- 7. Split-Tender Payment Recording ---");

const splitRes = await recordPayment({
  studentId: "student-102",
  amount: 2400,
  paymentMethod: "split",
  branch: "ALP",
  remarks: "Partial cash + UPI payment",
  splitDetails: {
    cashAmount: 1000,
    upiAmount: 1400,
    upiReference: "UPI-REF-998877"
  }
});

assertEqual(splitRes.success, true, "Split tender payment recorded successfully");
assertEqual(splitRes.amount, 2400, "Consolidated amount is 2400");
assertEqual(splitRes.cashAmount, 1000, "Cash portion recorded as 1000");
assertEqual(splitRes.upiAmount, 1400, "UPI portion recorded as 1400");
assertEqual(splitRes.paymentMethod, "split", "Method flagged as split tender");

// Currency formatting verification
assertEqual(formatIndianCurrency(2400), "₹2,400", "Indian currency formats 2400 as ₹2,400");
assertEqual(formatIndianCurrency(125000), "₹1,25,000", "Indian currency formats 125000 as ₹1,25,000");
assertEqual(calculateDiscountedFee(1000, "percent", 20), 800, "20% discount on 1000 produces 800");

// -----------------------------------------------------------------------------
// 8. Student Ledger View & Integration Fields
// -----------------------------------------------------------------------------
console.log("\n--- 8. Student Ledger View & Integration Fields ---");

const ledgerStatus = await getStudentFeeStatus("student-101", "10", new Date(2026, 10, 15));
assert(ledgerStatus.outstanding !== undefined, "Ledger status includes outstanding field");
assert(Array.isArray(ledgerStatus.overdueMonths), "Ledger status includes overdueMonths array");
assert(typeof ledgerStatus.creditBalance === "number", "Ledger status includes creditBalance number");
assert(Array.isArray(ledgerStatus.allPayments), "Ledger status includes allPayments array");
assertEqual(typeof ledgerStatus.daysPastDue, "number", "Ledger status has daysPastDue");

// -----------------------------------------------------------------------------
// 9. WhatsApp Reminder Formatting & Defaulters Queue Filtering
// -----------------------------------------------------------------------------
console.log("\n--- 9. WhatsApp Reminder Formatting & Defaulters Queue Filtering ---");

// Test phone sanitization
assertEqual(sanitizeWhatsAppPhone("9876543210"), "919876543210", "Prefixes 10-digit Indian number with 91");
assertEqual(sanitizeWhatsAppPhone("919876543210"), "919876543210", "Preserves existing 91 prefix");
assertEqual(sanitizeWhatsAppPhone("+91 98765-43210"), "919876543210", "Strips non-digits and spaces");
assertEqual(sanitizeWhatsAppPhone(""), "", "Returns empty string for empty input");

// Test reminder message template
const reminderMsg = formatWhatsAppReminderMessage({
  parentName: "Abdul Rahman",
  branch: "ALP",
  studentName: "Fayas",
  studentClass: "11 Commerce",
  months: ["October 2026", "November 2026"],
  totalAmount: 2800
});

assert(reminderMsg.includes("Dear Abdul Rahman"), "Message includes parent name");
assert(reminderMsg.includes("Success Academy (ALP)"), "Message includes branch");
assert(reminderMsg.includes("Fayas (Class 11 Commerce)"), "Message includes student name and class");
assert(reminderMsg.includes("October 2026, November 2026"), "Message includes overdue months");
assert(reminderMsg.includes("₹2,800"), "Message includes formatted arrears amount");
assert(reminderMsg.includes("Tuition fee for"), "Message matches exact polite reminder structure");

// Test WhatsApp URL generation
const waUrl = generateWhatsAppReminderLink({
  phone: "9876543210",
  message: reminderMsg
});
assert(waUrl.startsWith("https://wa.me/919876543210?text="), "Link targets sanitized wa.me phone number");
assert(waUrl.includes(encodeURIComponent("Fayas")), "Link contains URL-encoded reminder message");

// Test Defaulters Queue Filtering
const mockDefaulters = [
  { id: "d-1", studentName: "Risana Fathima", parentName: "Fathima", phone: "9876500001", class: "11", normalizedClass: "11", branch: "ALP", arrearsAmount: 2800, maxDaysOverdue: 45 },
  { id: "d-2", studentName: "Riswan Ansil", parentName: "Ansil", phone: "9876500002", class: "11", normalizedClass: "11", branch: "MAN", arrearsAmount: 1400, maxDaysOverdue: 19 },
  { id: "d-3", studentName: "Muhammed Bilal", parentName: "Bilal", phone: "9876500003", class: "10", normalizedClass: "10", branch: "ALP", arrearsAmount: 1000, maxDaysOverdue: 8 }
];

// Class filter
const filterByClass11 = filterDefaultersQueue(mockDefaulters, { classGroup: "11" });
assertEqual(filterByClass11.length, 2, "Filters 2 students in class 11");

// Branch filter
const filterByBranchMan = filterDefaultersQueue(mockDefaulters, { branch: "MAN" });
assertEqual(filterByBranchMan.length, 1, "Filters 1 student in MAN branch");
assertEqual(filterByBranchMan[0].studentName, "Riswan Ansil", "Correct student in MAN branch");

// Days overdue filter
const filterOverdue15 = filterDefaultersQueue(mockDefaulters, { daysOverdue: 15 });
assertEqual(filterOverdue15.length, 2, "Filters 2 students overdue by more than 15 days");

const filterOverdue30 = filterDefaultersQueue(mockDefaulters, { daysOverdue: 30 });
assertEqual(filterOverdue30.length, 1, "Filters 1 student overdue by more than 30 days");
assertEqual(filterOverdue30[0].studentName, "Risana Fathima", "Risana is overdue by >30 days");

// Min amount filter
const filterMin2000 = filterDefaultersQueue(mockDefaulters, { minAmount: 2000 });
assertEqual(filterMin2000.length, 1, "Filters 1 student with min arrears >= 2000");

// Search query filter
const searchRis = filterDefaultersQueue(mockDefaulters, { searchQuery: "Ris" });
assertEqual(searchRis.length, 2, "Search matches 2 students with 'Ris'");

// Reminder logging test
const loggedReminder = await logReminder({
  studentId: "d-1",
  channel: "call",
  sentBy: "admin-1",
  note: "Spoke to father, promised payment by Friday"
});
assertEqual(loggedReminder.studentId, "d-1", "Reminder log stores studentId");
assertEqual(loggedReminder.channel, "call", "Reminder log stores call channel");
assert(loggedReminder.note.includes("promised payment"), "Reminder log preserves call note");

// -----------------------------------------------------------------------------
// 10. Excel Register Importer & Academy Sheet Parity
// -----------------------------------------------------------------------------
console.log("\n--- 10. Excel Register Importer & Academy Sheet Parity ---");

// Test date normalizer
assertEqual(normalizeExcelDateToIso("14-Jul", "07", "2026-2027"), "2026-07-14", "Normalizes '14-Jul' to '2026-07-14'");
assertEqual(normalizeExcelDateToIso("5-Aug", "08", "2026-2027"), "2026-08-05", "Normalizes '5-Aug' to '2026-08-05'");
assertEqual(normalizeExcelDateToIso("28-Aug", "07", "2026-2027"), "2026-07-28", "Normalizes '28-Aug' for July to '2026-07-28'");

// Exact sample table from Academy's Excel fee sheet (Class 11 / Plus One)
const sampleExcelMatrix = [
  ["SI NO", "NAME", "PHONE", "ADM FEES", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "UNPAID", "REMARK"],
  [1, "Fayas (grey)", "9876500001", "NIL", "14-Jul", "5-Aug", "7-Sep", "4-Oct", "5-Nov", 0, ""],
  [2, "Muhammed Afnan", "9876500002", "PAID", "NIL", "NIL", "10-Sep", "5-Oct", "PAID", 0, ""],
  [3, "Risana Fathima", "9876500003", "NIL", "28-Aug", "28-Aug", "", "9-Oct", "", 2800, ""],
  [4, "Riswan Ansil", "9876500004", "NIL", "NIL", "14-Sep", "26-Sep", "1-Nov", "", 1400, ""],
  [5, "Yaseen (red)", "9876500005", "NIL", "28-Aug", "28-Aug", "12-Sep", "NIL", "NIL", 0, "Discontinued in Oct"]
];

const mockRoster = [
  { id: "st-fayas", name: "Fayas", class: "11", branch: "ALP" },
  { id: "st-afnan", name: "Muhammed Afnan", class: "11", branch: "ALP" },
  { id: "st-risana", name: "Risana Fathima", class: "11", branch: "ALP" },
  { id: "st-riswan", name: "Riswan Ansil", class: "11", branch: "ALP" },
  { id: "st-yaseen", name: "Yaseen", class: "11", branch: "ALP" }
];

const parsedSheet = parseExcelRegisterMatrix(sampleExcelMatrix, {
  classGroup: "11",
  academicYear: "2026-2027",
  studentRoster: mockRoster,
  defaultMonthlyFee: 1400
});

assertEqual(parsedSheet.success, true, "Excel register parsed successfully");
assertEqual(parsedSheet.summary.totalRows, 5, "5 student rows parsed");
assertEqual(parsedSheet.summary.matchedCount, 5, "All 5 students matched with roster");
assertEqual(parsedSheet.summary.ambiguousCount, 0, "Zero ambiguous matches");
assertEqual(parsedSheet.summary.isFullyReconciled, true, "100% of rows mathematically reconciled with Excel unpaid column");

// Student 1: Fayas
const fayas = parsedSheet.parsedRows[0];
assertEqual(fayas.cleanName, "Fayas", "Fayas name cleaned");
assertEqual(fayas.isHighlight, true, "Fayas flagged as highlight from grey text");
assertEqual(fayas.monthStatuses["2026-07"].date, "2026-07-14", "Fayas July fee paid on 14-Jul");
assertEqual(fayas.calculatedUnpaid, 0, "Fayas unpaid is 0");
assertEqual(fayas.isReconciled, true, "Fayas reconciled with Excel 0");

// Student 2: Afnan
const afnan = parsedSheet.parsedRows[1];
assertEqual(afnan.admissionPaid, true, "Afnan admission fee marked PAID");
assertEqual(afnan.monthStatuses["2026-07"].status, "not_applicable", "Afnan July marked NIL (not applicable)");
assertEqual(afnan.monthStatuses["2026-08"].status, "not_applicable", "Afnan August marked NIL (not applicable)");
assertEqual(afnan.monthStatuses["2026-11"].importedWithoutDate, true, "Afnan Nov marked imported without date");
assertEqual(afnan.calculatedUnpaid, 0, "Afnan unpaid is 0");

// Student 3: Risana Fathima
const risana = parsedSheet.parsedRows[2];
assertEqual(risana.monthStatuses["2026-09"].status, "due", "Risana September marked due (blank)");
assertEqual(risana.monthStatuses["2026-11"].status, "due", "Risana November marked due (blank)");
assertEqual(risana.calculatedUnpaid, 2800, "Risana unpaid calculates to 2800 (2 × 1400)");
assertEqual(risana.sheetUnpaid, 2800, "Risana matches Excel unpaid column 2800 exactly");
assertEqual(risana.isReconciled, true, "Risana isReconciled is true");

// Student 4: Riswan Ansil
const riswan = parsedSheet.parsedRows[3];
assertEqual(riswan.monthStatuses["2026-07"].status, "not_applicable", "Riswan July marked NIL");
assertEqual(riswan.monthStatuses["2026-11"].status, "due", "Riswan November marked due (blank)");
assertEqual(riswan.calculatedUnpaid, 1400, "Riswan unpaid calculates to 1400 (1 × 1400)");
assertEqual(riswan.sheetUnpaid, 1400, "Riswan matches Excel unpaid column 1400 exactly");

// Student 5: Yaseen
const yaseen = parsedSheet.parsedRows[4];
assertEqual(yaseen.planStatus, "left", "Yaseen flagged as left / discontinued");
assertEqual(yaseen.calculatedUnpaid, 0, "Yaseen unpaid is 0");
assertEqual(yaseen.isReconciled, true, "Yaseen isReconciled is true");

// Commit Import & Idempotency Test
const commitRes = await commitExcelRegisterImport({
  rows: parsedSheet.parsedRows,
  academicYear: "2026-2027",
  branch: "ALP",
  adminId: "admin-1"
});

assertEqual(commitRes.success, true, "Excel register committed successfully");
assert(commitRes.createdPayments > 0, "Payments created in ledger");
assert(commitRes.markedNilCharges > 0, "NIL charges marked in ledger");

// Re-run commit with same rows to verify strict idempotency
const commitRerunRes = await commitExcelRegisterImport({
  rows: parsedSheet.parsedRows,
  academicYear: "2026-2027",
  branch: "ALP",
  adminId: "admin-1"
});

assertEqual(commitRerunRes.createdPayments, 0, "Idempotent re-run created 0 duplicate payments");
assert(commitRerunRes.skippedPayments > 0, "Idempotent re-run skipped all existing payments");

// -----------------------------------------------------------------------------
// 11. Exclusion of Disabled Students from Fees Module
// -----------------------------------------------------------------------------
console.log("\n--- 11. Exclusion of Disabled Students from Fees Module ---");

const defaultersWithDisabled = [
  { id: "d-active-1", studentName: "Active Student 1", class: "10", normalizedClass: "10", branch: "ALP", arrearsAmount: 1000, maxDaysOverdue: 10, loginDisabled: false },
  { id: "d-disabled-1", studentName: "Disabled Student", class: "10", normalizedClass: "10", branch: "ALP", arrearsAmount: 1000, maxDaysOverdue: 15, loginDisabled: true },
  { id: "d-disabled-2", studentName: "Disabled Student 2", class: "10", normalizedClass: "10", branch: "ALP", arrearsAmount: 1000, maxDaysOverdue: 20, login_disabled: true }
];

const filteredActiveOnly = filterDefaultersQueue(defaultersWithDisabled);
assertEqual(filteredActiveOnly.length, 1, "filterDefaultersQueue excludes disabled students");
assertEqual(filteredActiveOnly[0].id, "d-active-1", "Only active non-disabled student remains in defaulters queue");

const rosterWithDisabled = [
  { id: "st-active", name: "Rahul Active", class: "10", branch: "ALP", loginDisabled: false },
  { id: "st-disabled", name: "Fayas", class: "11", branch: "ALP", loginDisabled: true }
];

const parsedWithDisabledRoster = parseExcelRegisterMatrix(sampleExcelMatrix, {
  classGroup: "11",
  academicYear: "2026-2027",
  studentRoster: rosterWithDisabled,
  defaultMonthlyFee: 1400
});

const fayasRow = parsedWithDisabledRoster.parsedRows[0];
assertEqual(fayasRow.matchStatus, "unmatched", "Disabled student 'Fayas' is not matched from roster");

// -----------------------------------------------------------------------------
// 12. Class Specificity in Fee Register (e.g. Class 7 vs Class 10)
// -----------------------------------------------------------------------------
console.log("\n--- 12. Class Specificity in Fee Register ---");

const regClass7 = await getFeeRegisterData({ classGroup: "7", branch: "ALP" });
assertEqual(regClass7.classRate, 800, "Class 7 rate is 800");
assertEqual(regClass7.classGroup, "7", "Class 7 group is '7'");
assertEqual(regClass7.students.length, 1, "Only Class 7 student returned for Class 7 query");
assertEqual(regClass7.students[0].name, "Ananya Class 7", "Correct Class 7 student returned");

const regClass10 = await getFeeRegisterData({ classGroup: "10", branch: "ALP" });
assertEqual(regClass10.classRate, 1000, "Class 10 rate is 1000");
assertEqual(regClass10.classGroup, "10", "Class 10 group is '10'");
assertEqual(regClass10.students.length, 1, "Only Class 10 student returned for Class 10 query");
assertEqual(regClass10.students[0].name, "Aisha Nuha", "Correct Class 10 student returned");

console.log("\n================================================================");
console.log(`  RESULTS: ${testsPassed} passed, ${testsFailed} failed out of ${testsRun} assertions`);
console.log("================================================================\n");

if (testsFailed > 0) {
  process.exit(1);
} else {
  process.exit(0);
}
