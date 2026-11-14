// ==========================================================================
// TEST SUITE: TEACHER PORTAL & FACULTY WORKFLOWS
// Tests:
// - Teacher Profile & Role Resolution
// - Teacher Schedule & Timetable Filtering
// - Teacher Dashboard Metrics Aggregation
// - Class Diary / Teaching Log Tracking
// - Attendance Marking & Absentee WhatsApp Link
// - Exam Marks Entry & Validation
// ==========================================================================

import {
  calculateDurationMinutes,
  formatDurationDisplay,
  getTeacherSchedule,
  getTeacherDashboardMetrics,
  createClassLog,
  listClassLogs,
  exportClassLogsToCSV,
  randomTeacherPassword,
  facultyIdentifierToEmail,
  createTeacherWithCredentials,
  resetTeacherPassword
} from "../js/services/teacher-service.js";

import {
  calculateGrade
} from "../js/services/grading-service.js";

import {
  generateStudentExamMarkMessage,
  generateStudentExamMarkWhatsAppUrl
} from "../js/services/exam-service.js";
import { getISTTodayIso } from "../js/utils/date-time.js";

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
console.log("  RUNNING SUCCESS ACADEMY TEACHER PORTAL TEST SUITE");
console.log("================================================================\n");

// -----------------------------------------------------------------------------
// 1. Session Duration & Formatting Tests
// -----------------------------------------------------------------------------
console.log("--- 1. Session Duration & Formatting Tests ---");

assertEqual(calculateDurationMinutes("08:30", "10:00"), 90, "8:30 to 10:00 is 90 mins");
assertEqual(calculateDurationMinutes("10:00 AM", "11:30 AM"), 90, "10:00 AM to 11:30 AM is 90 mins");
assertEqual(calculateDurationMinutes("11:30 AM", "01:00 PM"), 90, "11:30 AM to 1:00 PM is 90 mins");
assertEqual(formatDurationDisplay(90), "1 hr 30 mins", "90 mins displays as '1 hr 30 mins'");
assertEqual(formatDurationDisplay(60), "1 hr", "60 mins displays as '1 hr'");
assertEqual(formatDurationDisplay(45), "45 mins", "45 mins displays as '45 mins'");
assertEqual(formatDurationDisplay(0), "0 mins", "0 mins displays as '0 mins'");

// -----------------------------------------------------------------------------
// 2. Mock In-Memory Database Tests
// -----------------------------------------------------------------------------
console.log("\n--- 2. In-Memory Mock Database & Teacher Workflows ---");

const testToday = getISTTodayIso();

const mockDb = {
  teachers: [
    {
      id: "tea-1",
      uid: "uid-farook",
      name: "Farook Sir",
      email: "farook@successacademy.app",
      phone: "+919876543210",
      branch: "MAN",
      subjects: ["Mathematics", "Physics"],
      classes: ["10", "11"],
      status: "Active"
    }
  ],
  class_logs: [
    {
      id: "log-1",
      teacher_id: "tea-1",
      teacher_name: "Farook Sir",
      date: testToday,
      start_time: "09:00",
      end_time: "10:30",
      duration_minutes: 90,
      class: "10",
      subject: "Mathematics",
      branch: "MAN",
      topic: "Quadratic Equations: Derivation and formula",
      notes: "Homework: Exercise 4.2"
    },
    {
      id: "log-2",
      teacher_id: "tea-1",
      teacher_name: "Farook Sir",
      date: testToday,
      start_time: "10:30",
      end_time: "11:30",
      duration_minutes: 60,
      class: "11",
      subject: "Physics",
      branch: "MAN",
      topic: "Kinematics: Velocity-time graphs",
      notes: "Lab session scheduled"
    }
  ],
  timetable_entries: [
    {
      id: "tt-1",
      teacher_id: "tea-1",
      teacher_name: "Farook Sir",
      class: "10",
      subject: "Mathematics",
      branch: "MAN",
      date: testToday,
      start_time: "09:00",
      end_time: "10:30",
      session_type: "Class",
      location: "Room 101"
    },
    {
      id: "tt-2",
      teacher_id: "tea-1",
      teacher_name: "Farook Sir",
      class: "11",
      subject: "Physics",
      branch: "MAN",
      date: testToday,
      start_time: "11:00",
      end_time: "12:30",
      session_type: "Class",
      location: "Physics Lab"
    }
  ]
};

// Setup Mock Supabase Stub
const mockClient = {
  from(tableName) {
    let rows = mockDb[tableName] ? [...mockDb[tableName]] : [];
    let filters = [];
    let orderCol = null;
    let orderAsc = true;

    const builder = {
      select(cols = "*") {
        return builder;
      },
      insert(newRows) {
        const toInsert = Array.isArray(newRows) ? newRows : [newRows];
        const insertedRows = toInsert.map((r) => {
          const rowWithId = { id: r.id || `${tableName}-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`, ...r };
          if (!mockDb[tableName]) mockDb[tableName] = [];
          mockDb[tableName].push(rowWithId);
          return rowWithId;
        });
        return {
          select: () => ({
            single: async () => ({ data: insertedRows[0], error: null }),
            then: (resolve) => resolve({ data: insertedRows, error: null })
          }),
          then: (resolve) => resolve({ data: insertedRows, error: null })
        };
      },
      update(updates) {
        return {
          eq(col, val) {
            rows = rows.map((r) => (r[col] === val ? { ...r, ...updates } : r));
            mockDb[tableName] = rows;
            return {
              select: () => ({
                single: async () => ({ data: rows.find((r) => r[col] === val), error: null }),
                then: (resolve) => resolve({ data: rows, error: null })
              }),
              then: (resolve) => resolve({ data: rows, error: null })
            };
          }
        };
      },
      delete() {
        return {
          eq(col, val) {
            mockDb[tableName] = (mockDb[tableName] || []).filter((r) => r[col] !== val);
            return Promise.resolve({ data: null, error: null });
          }
        };
      },
      eq(col, val) {
        filters.push((r) => r[col] === val);
        return builder;
      },
      or(clause) {
        return builder;
      },
      ilike(col, pattern) {
        const clean = pattern.replace(/%/g, "").toLowerCase();
        filters.push((r) => (r[col] || "").toLowerCase().includes(clean));
        return builder;
      },
      order(col, { ascending = true } = {}) {
        orderCol = col;
        orderAsc = ascending;
        return builder;
      },
      maybeSingle() {
        let result = mockDb[tableName] ? [...mockDb[tableName]] : [];
        filters.forEach((f) => {
          result = result.filter(f);
        });
        return Promise.resolve({ data: result[0] || null, error: null });
      },
      single() {
        let result = mockDb[tableName] ? [...mockDb[tableName]] : [];
        filters.forEach((f) => {
          result = result.filter(f);
        });
        return Promise.resolve({ data: result[0] || null, error: null });
      },
      then(resolve) {
        let result = mockDb[tableName] ? [...mockDb[tableName]] : [];
        filters.forEach((f) => {
          result = result.filter(f);
        });
        resolve({ data: result, error: null });
      }
    };
    return builder;
  },
  rpc: async (fn, params) => ({ data: true, error: null }),
  auth: {
    signInWithPassword: async ({ email, password }) => ({
      data: { user: { id: "uid-farook", email } },
      error: null
    }),
    signOut: async () => ({ error: null })
  }
};

setSupabaseClient(mockClient);

async function runAsyncTests() {
  // Test 1: getTeacherSchedule
  const schedule = await getTeacherSchedule({
    teacherId: "tea-1",
    teacherName: "Farook Sir",
    branch: "MAN",
    date: testToday
  });

  assert(Array.isArray(schedule), "Schedule returns array");
  assertEqual(schedule.length, 2, "Teacher has 2 timetable entries today");
  assertEqual(schedule[0].subject, "Mathematics", "First session is Mathematics");
  assertEqual(schedule[1].subject, "Physics", "Second session is Physics");

  // Test 2: getTeacherDashboardMetrics
  const metrics = await getTeacherDashboardMetrics("tea-1", "Farook Sir", "MAN");
  assertEqual(metrics.todayClassesCount, 2, "Today classes count matches");
  assertEqual(metrics.monthClassesCount, 2, "Month classes count matches");
  assertEqual(metrics.monthHoursTaught, "2.5", "Total hours is 2.5 (90m + 60m = 150m = 2.5h)");

  // Test 3: createClassLog
  const newLogId = await createClassLog({
    teacherId: "tea-1",
    teacherName: "Farook Sir",
    date: testToday,
    startTime: "14:00",
    endTime: "15:00",
    durationMinutes: 60,
    class: "10",
    subject: "Mathematics",
    branch: "MAN",
    topic: "Problem solving session",
    notes: "All students completed worksheet"
  });

  assert(Boolean(newLogId), "New class log was created with ID");

  // Test 4: Export Class Logs CSV
  const csvStr = exportClassLogsToCSV(mockDb.class_logs);
  assert(csvStr.includes("Farook Sir"), "CSV contains teacher name");
  assert(csvStr.includes("Quadratic Equations"), "CSV contains topic");
  assert(csvStr.includes("Mathematics"), "CSV contains subject");

  // Test 5: WhatsApp Score Sharing for Exam Marks
  const testStudent = {
    id: "stu-1",
    name: "Aditya Nair",
    admissionNumber: "SA-2026-089",
    class: "10",
    phone: "9876543210",
    parentName: "Suresh Nair"
  };

  const testExam = {
    id: "ex-1",
    title: "Mid-Term Examination 2026",
    subject: "Mathematics",
    maxMarks: 100,
    passMarks: 35
  };

  const testMark = {
    score: 88,
    marksObtained: 88,
    isAbsent: false
  };

  const waMsg = generateStudentExamMarkMessage(testStudent, testExam, testMark);
  assert(waMsg.includes("Aditya Nair"), "WhatsApp message contains student name");
  assert(waMsg.includes("Mathematics"), "WhatsApp message contains exam subject");
  assert(waMsg.includes("88 / 100"), "WhatsApp message contains score");
  assert(waMsg.includes("PASS"), "WhatsApp message contains pass status");

  const waUrl = generateStudentExamMarkWhatsAppUrl(testStudent, testExam, testMark);
  assert(waUrl.includes("wa.me/919876543210"), "WhatsApp link contains student parent phone with +91 prefix");

  // Test 6: Teacher Password Generation & Credential Provisioning
  const autoPass = randomTeacherPassword(8);
  assert(typeof autoPass === "string" && autoPass.length === 8, "randomTeacherPassword returns 8-character string");

  const emailId = facultyIdentifierToEmail("teacher@success.com", "9876543210");
  assertEqual(emailId, "teacher@success.com", "facultyIdentifierToEmail prioritizes standard email");

  const phoneId = facultyIdentifierToEmail("", "9876543210");
  assertEqual(phoneId, "9876543210@faculty.successacademy.app", "facultyIdentifierToEmail generates synthetic email from phone");

  const newFaculty = await createTeacherWithCredentials({
    name: "Amina Teacher",
    phone: "9847123456",
    branch: "ALP",
    subjects: ["English"],
    classes: ["10"]
  });
  assert(Boolean(newFaculty.id), "createTeacherWithCredentials returns created teacher ID");
  assert(Boolean(newFaculty.password) && newFaculty.password.length === 8, "createTeacherWithCredentials assigns generated password");
  assertEqual(newFaculty.loginEmail, "9847123456@faculty.successacademy.app", "createTeacherWithCredentials sets loginEmail");

  const resetResult = await resetTeacherPassword(newFaculty.id);
  assert(Boolean(resetResult.password) && resetResult.password.length === 8, "resetTeacherPassword returns new password");
  assertEqual(resetResult.teacherId, newFaculty.id, "resetTeacherPassword preserves teacher ID");

  // ---------------------------------------------------------------------------
  // Summary
  // ---------------------------------------------------------------------------
  console.log("\n================================================================");
  console.log(`  TEACHER PORTAL TEST SUMMARY: ${testsPassed}/${testsRun} PASSED (${testsFailed} FAILED)`);
  console.log("================================================================\n");

  if (testsFailed > 0) {
    process.exit(1);
  }
}

runAsyncTests().catch((err) => {
  console.error("Test Suite Fatal Error:", err);
  process.exit(1);
});
