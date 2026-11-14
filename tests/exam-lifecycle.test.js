// ==========================================================================
// TEST SUITE: EXAMINATION LIFECYCLE & MARKS FINALIZATION
// Tests:
// - Duration & End Time Calculations
// - Class Normalization
// - Completion Status & Missing Marks Tracking
// - Multi-Subject Terminal Aggregator
// - In-Memory Mock DB CRUD & Status Transitions
// - Finalization, Locking & Audit Trail
// - Publication Gating
// ==========================================================================

import {
  EXAM_TYPES,
  EXAM_STATUSES,
  MARKS_STATUSES,
  computeExamEndTime,
  normalizeClass,
  getExamCompletionStatus,
  calcTerminalExamSummary,
  calcClassExamStats,
  createExam,
  getExam,
  createMultipleExams,
  updateExam,
  deleteExam,
  listExams,
  getExamMarksForExam,
  upsertExamMark,
  bulkSaveExamMarks,
  finalizeExamMarks,
  unlockExamMarks,
  publishExamResults,
  generateExamWhatsAppMessage,
  generateExamWhatsAppUrl
} from "../js/services/exam-service.js";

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
console.log("  RUNNING SUCCESS ACADEMY EXAM LIFECYCLE TEST SUITE");
console.log("================================================================\n");

// --------------------------------------------------------------------------
// 1. Duration and End Time Calculation
// --------------------------------------------------------------------------
console.log("--- 1. Duration and End Time Calculation ---");

assertEqual(computeExamEndTime("09:30", 90), "11:00", "09:30 + 90 mins -> 11:00");
assertEqual(computeExamEndTime("14:00", 60), "15:00", "14:00 + 60 mins -> 15:00");
assertEqual(computeExamEndTime("11:45", 30), "12:15", "11:45 + 30 mins -> 12:15");
assertEqual(computeExamEndTime("09:15 AM", 45), "10:00", "9:15 AM + 45 mins -> 10:00");
assertEqual(computeExamEndTime("01:30 PM", 120), "15:30", "1:30 PM + 120 mins -> 15:30");
assertEqual(computeExamEndTime("", 60), "", "Empty startTime returns empty string");
assertEqual(computeExamEndTime("invalid", 60), "", "Invalid startTime returns empty string");

// --------------------------------------------------------------------------
// 2. Class Normalization & Constants
// --------------------------------------------------------------------------
console.log("\n--- 2. Class Normalization & Constants ---");

assertEqual(normalizeClass("Class 10"), "10", "Normalizes 'Class 10' to '10'");
assertEqual(normalizeClass("10"), "10", "Keeps '10' as '10'");
assertEqual(normalizeClass(" Class 8 "), "8", "Trims and normalizes ' Class 8 ' to '8'");
assertEqual(normalizeClass(""), "", "Empty returns empty string");

assert(EXAM_STATUSES.includes("scheduled"), "EXAM_STATUSES includes 'scheduled'");
assert(EXAM_STATUSES.includes("completed"), "EXAM_STATUSES includes 'completed'");
assert(MARKS_STATUSES.includes("draft"), "MARKS_STATUSES includes 'draft'");
assert(MARKS_STATUSES.includes("locked"), "MARKS_STATUSES includes 'locked'");

// --------------------------------------------------------------------------
// 3. Exam Completion Status Tracker
// --------------------------------------------------------------------------
console.log("\n--- 3. Exam Completion Status Tracker ---");

const mockExam = { id: "ex-1", isPublished: false };
const sampleMarks = [
  { studentId: "s-1", marksObtained: 85, isAbsent: false, status: "draft" },
  { studentId: "s-2", marksObtained: null, isAbsent: true, status: "draft" },
  { studentId: "s-3", marksObtained: 72, isAbsent: false, status: "draft" }
];

// Roster has 4 students, 3 accounted for (2 graded, 1 absent), 1 missing
const compStatus = getExamCompletionStatus(mockExam, sampleMarks, 4);
assertEqual(compStatus.totalStudents, 4, "Total students = 4");
assertEqual(compStatus.gradedCount, 2, "Graded count = 2");
assertEqual(compStatus.absentCount, 1, "Absent count = 1");
assertEqual(compStatus.missingCount, 1, "Missing count = 1");
assert(!compStatus.isComplete, "isComplete is false when missingCount > 0");
assert(!compStatus.isLocked, "isLocked is false when marks status is draft");
assert(!compStatus.isPublished, "isPublished matches exam");

// Fully accounted roster with locked marks
const lockedMarks = [
  { studentId: "s-1", marksObtained: 85, isAbsent: false, status: "locked" },
  { studentId: "s-2", marksObtained: null, isAbsent: true, status: "locked" }
];
const completeStatus = getExamCompletionStatus({ id: "ex-2", isPublished: true }, lockedMarks, 2);
assertEqual(completeStatus.missingCount, 0, "Missing count = 0");
assert(completeStatus.isComplete, "isComplete is true");
assert(completeStatus.isLocked, "isLocked is true when all marks locked");
assert(completeStatus.isPublished, "isPublished is true");

// --------------------------------------------------------------------------
// 4. Multi-Subject Terminal Aggregator
// --------------------------------------------------------------------------
console.log("\n--- 4. Multi-Subject Terminal Aggregator ---");

const mockExamsList = [
  { id: "e-eng", title: "Term 1 English", subject: "English", maxMarks: 100, passingMarks: 35 },
  { id: "e-mat", title: "Term 1 Mathematics", subject: "Mathematics", maxMarks: 100, passingMarks: 35 },
  { id: "e-sci", title: "Term 1 Science", subject: "Science", maxMarks: 50, passingMarks: 20 }
];

const studentMarksPassed = [
  { examId: "e-eng", marksObtained: 80, maxMarks: 100, isAbsent: false },
  { examId: "e-mat", marksObtained: 90, maxMarks: 100, isAbsent: false },
  { examId: "e-sci", marksObtained: 45, maxMarks: 50, isAbsent: false }
];

const summaryPassed = calcTerminalExamSummary(studentMarksPassed, mockExamsList);
assertEqual(summaryPassed.totalObtained, 215, "Total obtained = 215");
assertEqual(summaryPassed.totalMax, 250, "Total max = 250");
assertEqual(summaryPassed.percentage, "86.0", "Percentage = 86.0%");
assertEqual(summaryPassed.status, "PASSED", "Status = PASSED");
assert(summaryPassed.passed, "passed boolean is true");
assertEqual(summaryPassed.grade.grade, "A", "Overall grade = A");

// Test failed subject
const studentMarksFailed = [
  { examId: "e-eng", marksObtained: 80, maxMarks: 100, isAbsent: false },
  { examId: "e-mat", marksObtained: 20, maxMarks: 100, isAbsent: false } // failed (< 35)
];
const summaryFailed = calcTerminalExamSummary(studentMarksFailed, mockExamsList);
assertEqual(summaryFailed.status, "NEEDS IMPROVEMENT", "Failing 1 subject marks status as NEEDS IMPROVEMENT");
assert(!summaryFailed.passed, "passed boolean is false on failure");

// Test absent subject
const studentMarksAbsent = [
  { examId: "e-eng", marksObtained: 80, maxMarks: 100, isAbsent: false },
  { examId: "e-mat", marksObtained: null, maxMarks: 100, isAbsent: true }
];
const summaryAbsent = calcTerminalExamSummary(studentMarksAbsent, mockExamsList);
assertEqual(summaryAbsent.status, "INCOMPLETE", "Absent in 1 subject marks status as INCOMPLETE");
assertEqual(summaryAbsent.absentCount, 1, "Absent count = 1");

// --------------------------------------------------------------------------
// 5. In-Memory Mock Database Tests
// --------------------------------------------------------------------------
console.log("\n--- 5. In-Memory Mock Database Tests ---");

const mockDatabase = {
  exams: [],
  exam_marks: []
};

let autoId = 100;

const mockClient = {
  from: (table) => {
    return {
      insert: (rows) => ({
        select: () => ({
          single: async () => {
            const row = { id: `id-${autoId++}`, ...rows[0] };
            mockDatabase[table].push(row);
            return { data: row, error: null };
          },
          then: (resolve) => {
            const inserted = rows.map(r => ({ id: `id-${autoId++}`, ...r }));
            mockDatabase[table].push(...inserted);
            resolve({ data: inserted, error: null });
          }
        })
      }),
      upsert: (rows, opts) => {
        const conflictCols = opts?.onConflict ? opts.onConflict.split(",").map(c => c.trim()) : ["id"];
        for (const row of rows) {
          const matchIdx = mockDatabase[table].findIndex(item =>
            conflictCols.every(col => item[col] === row[col])
          );
          if (matchIdx >= 0) {
            mockDatabase[table][matchIdx] = { ...mockDatabase[table][matchIdx], ...row };
          } else {
            mockDatabase[table].push({ id: `id-${autoId++}`, ...row });
          }
        }
        return {
          select: () => Promise.resolve({ data: rows, error: null }),
          then: (resolve) => resolve({ data: rows, error: null })
        };
      },
      update: (updates) => ({
        eq: async (col, val) => {
          for (let i = 0; i < mockDatabase[table].length; i++) {
            if (mockDatabase[table][i][col] === val) {
              mockDatabase[table][i] = { ...mockDatabase[table][i], ...updates };
            }
          }
          return {
            select: () => {
              const matched = mockDatabase[table].filter(r => r[col] === val);
              return Promise.resolve({ data: matched, error: null });
            },
            error: null
          };
        }
      }),
      delete: () => ({
        eq: async (col, val) => {
          const idx = mockDatabase[table].findIndex(r => r[col] === val);
          if (idx >= 0) mockDatabase[table].splice(idx, 1);
          return { error: null };
        }
      }),
      select: () => {
        let filters = [];
        const builder = {
          eq: (col, val) => {
            filters.push(r => r[col] === val);
            return builder;
          },
          in: (col, vals) => {
            filters.push(r => vals.includes(r[col]));
            return builder;
          },
          order: () => builder,
          single: async () => {
            let res = mockDatabase[table];
            for (const f of filters) res = res.filter(f);
            return { data: res[0] || null, error: null };
          },
          maybeSingle: async () => {
            let res = mockDatabase[table];
            for (const f of filters) res = res.filter(f);
            return { data: res[0] || null, error: null };
          },
          then: (resolve) => {
            let res = mockDatabase[table];
            for (const f of filters) res = res.filter(f);
            resolve({ data: res, error: null });
          }
        };
        return builder;
      }
    };
  }
};

setSupabaseClient(mockClient);

async function runDatabaseTests() {
  // Test A: Create Exam
  const examId = await createExam({
    title: "Mid-Term Physics",
    examType: "Unit Test",
    class: "10",
    subject: "Physics",
    examDate: "2026-11-15",
    startTime: "09:30",
    durationMinutes: 90,
    maxMarks: 50,
    passingMarks: 20
  });

  assert(examId, "Exam created with generated ID");
  const exam = await getExam(examId);
  assert(exam, "Retrieved created exam by ID");
  assertEqual(exam.status, "scheduled", "Default exam status is 'scheduled'");
  assertEqual(exam.isPublished, false, "Default isPublished is false");
  assertEqual(exam.endTime, "11:00", "End time computed as 11:00");
  assertEqual(exam.durationMinutes, 90, "Duration stored as 90");

  // Test B: Batch Create Exams
  const batch = await createMultipleExams([
    { title: "Mid-Term Chemistry", class: "10", subject: "Chemistry", startTime: "11:30", durationMinutes: 60 },
    { title: "Mid-Term Biology", class: "10", subject: "Biology", startTime: "14:00", durationMinutes: 60 }
  ]);
  assertEqual(batch.length, 2, "Batch created 2 exams");
  assertEqual(batch[0].endTime, "12:30", "Chemistry end time is 12:30");
  assertEqual(batch[1].endTime, "15:00", "Biology end time is 15:00");

  // Test C: List Exams
  const listAll = await listExams({ class: "10" });
  assert(listAll.length >= 3, "Listed exams for Class 10");

  // Test D: Bulk Save Marks (with validation)
  const marksData = [
    { studentId: "std-1", subject: "Physics", marksObtained: 42, maxMarks: 50, isAbsent: false },
    { studentId: "std-2", subject: "Physics", marksObtained: null, maxMarks: 50, isAbsent: true },
    { studentId: "std-3", subject: "Physics", marksObtained: 38, maxMarks: 50, isAbsent: false }
  ];

  await bulkSaveExamMarks(exam.id, marksData);
  const savedMarks = await getExamMarksForExam(exam.id);
  assertEqual(savedMarks.length, 3, "Bulk saved 3 student marks");
  assertEqual(savedMarks[0].status, "draft", "Saved marks default to draft status");

  // Server validation check: marks cannot exceed max marks
  let threwMaxMarksError = false;
  try {
    await bulkSaveExamMarks(exam.id, [
      { studentId: "std-99", subject: "Physics", marksObtained: 55, maxMarks: 50 }
    ]);
  } catch (err) {
    threwMaxMarksError = true;
  }
  assert(threwMaxMarksError, "Rejects marks exceeding max marks (55 > 50)");

  // Test E: Finalize and Lock Marks
  const finResult = await finalizeExamMarks(exam.id, { verifiedBy: "admin-uuid" });
  assert(finResult.success, "finalizeExamMarks succeeded");

  const lockedRows = await getExamMarksForExam(exam.id);
  assert(lockedRows.every(r => r.status === "locked"), "All exam marks transitioned to 'locked'");

  // Exam row status updated to completed
  const updatedExamRow = mockDatabase.exams.find(e => e.id === exam.id);
  assertEqual(updatedExamRow.status, "completed", "Exam status transitioned to 'completed'");
  assert(updatedExamRow.finalized_at, "finalized_at timestamp set");

  // Test F: Unlock Exam Marks with Audit Reason
  const unlockResult = await unlockExamMarks(exam.id, { reason: "Re-evaluation of Physics Q3", user: "principal" });
  assert(unlockResult.success, "unlockExamMarks succeeded");

  const unlockedRows = await getExamMarksForExam(exam.id);
  assertEqual(unlockedRows[0].status, "draft", "Marks transitioned back to 'draft'");
  assert(Array.isArray(unlockedRows[0].changeHistory), "changeHistory is an array");
  assertEqual(unlockedRows[0].changeHistory[0].reason, "Re-evaluation of Physics Q3", "Audit entry logged correction reason");

  // Test G: Publish Results Gate
  const pubExam = await publishExamResults(exam.id, true);
  assertEqual(pubExam.isPublished, true, "Exam isPublished is true");
  assert(pubExam.publishedAt, "publishedAt timestamp is present");

  // Unpublish
  const unpubExam = await publishExamResults(exam.id, false);
  assertEqual(unpubExam.isPublished, false, "Exam isPublished toggled to false");
  assertEqual(unpubExam.publishedAt, null, "publishedAt cleared on unpublish");

  // --- 6. WhatsApp Ranked Exam Sharing Message & Formatting ---
  console.log("\n--- 6. WhatsApp Ranked Exam Sharing Message & Formatting ---");

  const sampleExam = {
    id: "exam-wa-1",
    title: "Onam Exam 2026",
    examType: "Onam Exam",
    class: "10",
    subject: "Mathematics",
    examDate: "2026-09-15",
    maxMarks: 100,
    passingMarks: 35,
    branch: "MAN"
  };

  const sampleStudents = {
    "s1": { name: "Ananya Ramesh", admissionNumber: "ADM-101" },
    "s2": { name: "Bilal Ahmed", admissionNumber: "ADM-102" },
    "s3": { name: "Chetan Kumar", admissionNumber: "ADM-103" },
    "s4": { name: "Devika Suresh", admissionNumber: "ADM-104" }
  };

  const sampleMarks = [
    { studentId: "s3", marksObtained: 45, maxMarks: 100, isAbsent: false }, // 45%
    { studentId: "s1", marksObtained: 96, maxMarks: 100, isAbsent: false }, // 96%
    { studentId: "s2", marksObtained: 82, maxMarks: 100, isAbsent: false }, // 82%
    { studentId: "s4", marksObtained: null, maxMarks: 100, isAbsent: true }  // Absent
  ];

  const waMsg = generateExamWhatsAppMessage(sampleExam, sampleMarks, { includeSummary: true, includeAbsent: true, includeAdmn: true }, sampleStudents);

  assert(waMsg.includes("SUCCESS ACADEMY — EXAM RESULTS"), "Message contains proper header");
  assert(waMsg.includes("Mathematics"), "Message contains subject name");
  assert(waMsg.includes("Max Marks:* 100 | *Pass Marks:* 35"), "Message displays max and pass marks");

  // Verify decreasing order: Ananya (96) MUST appear BEFORE Bilal (82), which MUST appear BEFORE Chetan (45)
  const posAnanya = waMsg.indexOf("Ananya Ramesh");
  const posBilal = waMsg.indexOf("Bilal Ahmed");
  const posChetan = waMsg.indexOf("Chetan Kumar");
  const posDevika = waMsg.indexOf("Devika Suresh");

  assert(posAnanya !== -1 && posBilal !== -1 && posChetan !== -1, "All graded students present in message");
  assert(posAnanya < posBilal, "Rank #1 (96) appears before Rank #2 (82)");
  assert(posBilal < posChetan, "Rank #2 (82) appears before Rank #3 (45)");

  // Verify percentage display
  assert(waMsg.includes("96.0%"), "Displays percentage for 96 marks (96.0%)");
  assert(waMsg.includes("82.0%"), "Displays percentage for 82 marks (82.0%)");
  assert(waMsg.includes("45.0%"), "Displays percentage for 45 marks (45.0%)");

  // Verify medals
  assert(waMsg.includes("🥇 1. *Ananya Ramesh*"), "Rank 1 student gets gold medal emoji");
  assert(waMsg.includes("🥈 2. *Bilal Ahmed*"), "Rank 2 student gets silver medal emoji");
  assert(waMsg.includes("🥉 3. *Chetan Kumar*"), "Rank 3 student gets bronze medal emoji");

  // Verify Class Performance Summary
  assert(waMsg.includes("CLASS PERFORMANCE SUMMARY"), "Class summary section is included when toggle is on");
  assert(waMsg.includes("Highest Score: 96/100 (96.0%)"), "Summary shows accurate highest score and percentage");
  assert(waMsg.includes("Lowest Score: 45/100 (45.0%)"), "Summary shows accurate lowest score and percentage");
  assert(waMsg.includes("Pass Rate: 100%"), "Pass rate calculated correctly (all 3 graded passed >= 35)");

  // Verify Absent list
  assert(waMsg.includes("ABSENT STUDENTS (1)"), "Absent section is included with count 1");
  assert(posDevika > posChetan, "Absent student appears in absent section at bottom");

  // Verify URL generation
  const genericUrl = generateExamWhatsAppUrl(sampleExam, sampleMarks, "", {}, sampleStudents);
  assert(genericUrl.startsWith("https://api.whatsapp.com/send?text="), "Generic URL generated without phone");

  const directUrl = generateExamWhatsAppUrl(sampleExam, sampleMarks, "9876543210", {}, sampleStudents);
  assert(directUrl.includes("wa.me/919876543210"), "Direct phone URL prefixes country code 91");

  console.log("\n================================================================");
  console.log(`  EXAM LIFECYCLE TEST RESULTS: ${testsPassed}/${testsRun} PASSED (${testsFailed} FAILED)`);
  console.log("================================================================\n");

  if (testsFailed > 0) {
    process.exit(1);
  }
}

runDatabaseTests().catch((err) => {
  console.error("Test execution threw exception:", err);
  process.exit(1);
});
