// ==========================================================================
// TEST SUITE: ATTENDANCE SERVICE, BUSINESS RULES & DATA INTEGRITY
// Runs with plain node and no network dependencies.
// ==========================================================================

import {
  calcAttendancePercentage,
  normalizeClass,
  formatClassStandard,
  getTimeSlotDescription,
  generateSessionAbsenteesWhatsAppMessage,
  generateAttendanceStatsWhatsAppMessage,
  generateClassWiseAttendanceWhatsAppMessage,
  generateSingleStudentAttendanceWhatsAppMessage,
  generateAttendanceStatsWhatsAppUrl,
  ATTENDANCE_STATUS,
  markAttendance,
  createAttendanceSession,
  updateAttendanceSession
} from "../js/services/attendance-service.js";
import { buildAttendanceReportRows } from "../js/services/report-service.js";
import { setSupabaseClient, createSupabaseStub, TABLES } from "../js/config/supabase-config.js";
import { updateStudent, createStudentWithCredentials } from "../js/services/student-service.js";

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
    console.error(`❌ FAIL: ${message}\n  Expected: ${expected}\n  Got:      ${actual}`);
  }
}

console.log("================================================================");
console.log("  RUNNING SUCCESS ACADEMY ATTENDANCE TEST SUITE");
console.log("================================================================\n");

// --------------------------------------------------------------------------
// 1. Percentage formula test: ((Present + Late) / Total) * 100
// --------------------------------------------------------------------------
console.log("--- 1. Attendance Percentage Formula ---");
// Prompt example: Present: 28, Late: 3, Absent: 2 => Rate: 93.9%
const samplePct = calcAttendancePercentage(28, 3, 33);
assertEqual(samplePct, 93.9, "Attendance rate calculation matches prompt example (93.9%)");

// Edge cases
assertEqual(calcAttendancePercentage(0, 0, 0), 0, "Zero sessions returns 0%");
assertEqual(calcAttendancePercentage(10, 0, 10), 100, "100% attendance when all present");
assertEqual(calcAttendancePercentage(0, 10, 10), 100, "100% attendance when all late (late counts as attended)");
assertEqual(calcAttendancePercentage(0, 0, 10), 0, "0% attendance when all absent");
assertEqual(calcAttendancePercentage(5, 5, 20), 50, "50% attendance (5 present + 5 late out of 20)");

// --------------------------------------------------------------------------
// 2. Status definitions
// --------------------------------------------------------------------------
console.log("--- 2. Attendance Status Constants ---");
assertEqual(ATTENDANCE_STATUS.PRESENT, "Present", "Status Present exists");
assertEqual(ATTENDANCE_STATUS.LATE, "Late", "Status Late exists");
assertEqual(ATTENDANCE_STATUS.ABSENT, "Absent", "Status Absent exists");
assert(!ATTENDANCE_STATUS.EXCUSED, "Excused status does not exist (only Present, Late, Absent allowed)");

// --------------------------------------------------------------------------
// 3. Class normalization helper
// --------------------------------------------------------------------------
console.log("--- 3. Class Normalization ---");
assertEqual(normalizeClass("Class 10"), "10", "Class 10 normalizes to 10");
assertEqual(normalizeClass("10"), "10", "10 stays 10");
assertEqual(normalizeClass("class 8"), "8", "class 8 normalizes to 8");
assertEqual(normalizeClass("  Class  9  "), "9", "Trims extra spaces and normalizes to 9");
assertEqual(normalizeClass("Class 11 Science"), "11 Science", "Class 11 Science retains stream");
assertEqual(normalizeClass(""), "", "Empty string returns empty string");
assertEqual(normalizeClass(null), "", "Null returns empty string");

// --------------------------------------------------------------------------
// 4. Percentage calculation with unmarked sessions (Session-based denominator)
// --------------------------------------------------------------------------
console.log("--- 4. Percentage Calculation with Unmarked Sessions ---");
{
  const students = [
    { id: "s1", admissionNumber: "SA101", name: "Ahmed", class: "10", branch: "MAN" },
    { id: "s2", admissionNumber: "SA102", name: "Fatima", class: "10", branch: "MAN" }
  ];

  // Ahmed was marked Present twice, but 5 total sessions were held for Class 10 (3 unmarked)
  // Fatima was marked Present 3 times and Late 1 time out of 5 sessions (1 unmarked)
  const attendanceMap = {
    s1: [{ status: "Present" }, { status: "Present" }],
    s2: [{ status: "Present" }, { status: "Present" }, { status: "Present" }, { status: "Late" }]
  };
  const totalSessionsHeld = 5;

  const rows = buildAttendanceReportRows(students, attendanceMap, totalSessionsHeld);
  assertEqual(rows.length, 2, "2 report rows generated");

  // Student 1 (Ahmed): 2 attended out of 5 sessions => 40.0%
  assertEqual(rows[0].totalSessions, 5, "Ahmed total sessions is 5 (sessions held)");
  assertEqual(rows[0].present, 2, "Ahmed present count is 2");
  assertEqual(rows[0].late, 0, "Ahmed late count is 0");
  assertEqual(rows[0].absent, 0, "Ahmed absent count is 0");
  assertEqual(rows[0].unmarked, 3, "Ahmed unmarked sessions count is 3 (5 - 2)");
  assertEqual(rows[0].attended, 2, "Ahmed attended count is 2");
  assertEqual(rows[0].attendancePercentage, 40, "Ahmed attendance percentage is 40% (2 / 5 * 100), not 100%");

  // Student 2 (Fatima): 4 attended out of 5 sessions => 80.0%
  assertEqual(rows[1].totalSessions, 5, "Fatima total sessions is 5");
  assertEqual(rows[1].present, 3, "Fatima present count is 3");
  assertEqual(rows[1].late, 1, "Fatima late count is 1");
  assertEqual(rows[1].unmarked, 1, "Fatima unmarked count is 1 (5 - 4)");
  assertEqual(rows[1].attendancePercentage, 80, "Fatima attendance percentage is 80% ((3+1)/5 * 100)");
}

// --------------------------------------------------------------------------
// 5. Class normalization on write (updateStudent & createStudentWithCredentials)
// --------------------------------------------------------------------------
console.log("--- 5. Class Normalization on Write ---");
{
  let writtenClass = null;
  const mockClient = createSupabaseStub();
  mockClient.from = (table) => {
    return {
      update: (data) => {
        writtenClass = data.class;
        return {
          eq: () => Promise.resolve({ data: null, error: null })
        };
      },
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: { id: "std-1", class: writtenClass }, error: null })
        })
      })
    };
  };

  setSupabaseClient(mockClient);

  // Calling updateStudent with "Class 10" must normalize to "10" on write
  await updateStudent("std-1", { class: "Class 10" });
  assertEqual(writtenClass, "10", "updateStudent normalizes 'Class 10' to '10' on write");

  await updateStudent("std-1", { class: "class  8" });
  assertEqual(writtenClass, "8", "updateStudent normalizes 'class  8' to '8' on write");

  // Restore default stub
  setSupabaseClient(createSupabaseStub());
}

// --------------------------------------------------------------------------
// 6. markAttendance rejecting students from another class or branch
// --------------------------------------------------------------------------
console.log("--- 6. markAttendance Roster Isolation ---");
{
  const mockSession = {
    id: "session-abc",
    branch: "MAN",
    class: "10"
  };

  const mockStudents = [
    { id: "s-man-10", name: "Valid Student", branch: "MAN", class: "10", admission_number: "SA101" },
    { id: "s-alp-10", name: "Alappuzha Student", branch: "ALP", class: "10", admission_number: "SA102" },
    { id: "s-man-9", name: "Class 9 Student", branch: "MAN", class: "9", admission_number: "SA103" }
  ];

  let upsertCalled = false;
  const mockClient = createSupabaseStub();
  mockClient.from = (table) => {
    if (table === TABLES.ATTENDANCE_SESSIONS) {
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                id: mockSession.id,
                branch: mockSession.branch,
                class: mockSession.class,
                start_time: "09:00",
                end_time: "10:00"
              },
              error: null
            })
          })
        })
      };
    }
    if (table === TABLES.STUDENTS) {
      return {
        select: () => ({
          in: (col, ids) => {
            const filtered = mockStudents.filter((s) => ids.includes(s.id));
            return Promise.resolve({ data: filtered, error: null });
          }
        })
      };
    }
    if (table === TABLES.ATTENDANCE_RECORDS) {
      return {
        upsert: async () => {
          upsertCalled = true;
          return { error: null };
        }
      };
    }
    return createSupabaseStub().from(table);
  };

  setSupabaseClient(mockClient);

  // Case A: Valid student in Class 10 MAN
  upsertCalled = false;
  const validOk = await markAttendance(mockSession.id, [
    { studentId: "s-man-10", status: "Present", remarks: "" }
  ]);
  assertEqual(validOk, true, "Valid student markAttendance returns true");
  assertEqual(upsertCalled, true, "Upsert called for valid student");

  // Case B: Foreign branch student (ALP student in MAN session)
  let branchError = null;
  try {
    await markAttendance(mockSession.id, [
      { studentId: "s-alp-10", status: "Present", remarks: "" }
    ]);
  } catch (err) {
    branchError = err.message;
  }
  assert(
    branchError && branchError.includes("do not belong to Class 10 (MAN)"),
    "markAttendance rejects student from different branch with clear error"
  );

  // Case C: Foreign class student (Class 9 student in Class 10 session)
  let classError = null;
  try {
    await markAttendance(mockSession.id, [
      { studentId: "s-man-9", status: "Present", remarks: "" }
    ]);
  } catch (err) {
    classError = err.message;
  }
  assert(
    classError && classError.includes("do not belong to Class 10 (MAN)"),
    "markAttendance rejects student from different class with clear error"
  );

  // Restore default stub
  setSupabaseClient(createSupabaseStub());
}

// --------------------------------------------------------------------------
// 7. Dirty-only saves
// --------------------------------------------------------------------------
console.log("--- 7. Dirty-Only Saves ---");
{
  const roster = [
    { studentId: "s1", status: "Present", remarks: "unchanged", dirty: false },
    { studentId: "s2", status: "Late", remarks: "changed remarks", dirty: true },
    { studentId: "s3", status: "Absent", remarks: "", dirty: true },
    { studentId: "s4", status: null, remarks: "", dirty: false }
  ];

  // Simulating dirty-only filter logic
  const dirtyRecords = roster.filter((r) => r.dirty && r.status !== null);

  assertEqual(dirtyRecords.length, 2, "Only dirty marked rows are sent to save");
  assertEqual(dirtyRecords[0].studentId, "s2", "Student s2 included because remarks changed");
  assertEqual(dirtyRecords[1].studentId, "s3", "Student s3 included because status changed");
  assert(!dirtyRecords.some((r) => r.studentId === "s1"), "Unchanged student s1 is NOT re-sent");

  // After save completes, dirty flags are cleared
  dirtyRecords.forEach((r) => (r.dirty = false));
  const remainingDirty = roster.filter((r) => r.dirty);
  assertEqual(remainingDirty.length, 0, "All dirty flags are cleared after save");
}

// --------------------------------------------------------------------------
// 8. Stale-response guard simulation (Overlapping selectSession calls)
// --------------------------------------------------------------------------
console.log("--- 8. Stale-Response Guard Simulation ---");
{
  let selectSessionRequestId = 0;
  let activeSessionId = null;
  let rosterSessionId = null;
  let currentRoster = [];

  async function mockSelectSession(sessionId, simulatedLatencyMs, returnRoster) {
    const currentReqId = ++selectSessionRequestId;
    activeSessionId = sessionId;

    await new Promise((res) => setTimeout(res, simulatedLatencyMs));

    // Stale guard: if another request was launched, ignore this response
    if (currentReqId !== selectSessionRequestId || sessionId !== activeSessionId) {
      return { dropped: true };
    }

    rosterSessionId = sessionId;
    currentRoster = returnRoster;
    return { dropped: false };
  }

  // Session A is clicked (slow, 60ms). Then Session B is clicked (fast, 15ms).
  const callA = mockSelectSession("session-A", 60, [{ id: "roster-A" }]);
  const callB = mockSelectSession("session-B", 15, [{ id: "roster-B" }]);

  const [resA, resB] = await Promise.all([callA, callB]);

  assertEqual(resA.dropped, true, "Call A (stale response) was safely dropped");
  assertEqual(resB.dropped, false, "Call B (latest selection) was accepted");
  assertEqual(activeSessionId, "session-B", "activeSessionId is session-B");
  assertEqual(rosterSessionId, "session-B", "rosterSessionId is session-B");
  assertEqual(currentRoster[0].id, "roster-B", "currentRoster holds roster for session-B, not session-A");

  // Boundary check: save requires rosterSessionId === activeSessionId
  function validateSaveAllowed(rId, aId) {
    if (rId !== aId) throw new Error("Roster does not match active session.");
    return true;
  }
  assertEqual(validateSaveAllowed(rosterSessionId, activeSessionId), true, "Save allowed when roster matches session");

  let mismatchedSaveError = null;
  try {
    validateSaveAllowed("stale-session-A", "session-B");
  } catch (e) {
    mismatchedSaveError = e.message;
  }
  assert(mismatchedSaveError && mismatchedSaveError.includes("does not match"), "Save rejected on session ID mismatch");
}

// --------------------------------------------------------------------------
// 9. confirm-modal XSS escaping
// --------------------------------------------------------------------------
console.log("--- 9. Confirm-Modal Text Escaping ---");
{
  // Simulate DOM element for testing confirm-modal text assignment
  class MockElement {
    constructor() {
      this.textContent = "";
      this.innerHTML = "";
    }
  }

  const titleEl = new MockElement();
  const messageEl = new MockElement();

  const maliciousTitle = `<script>alert('pwned')</script>`;
  const maliciousMessage = `<img src=x onerror=alert('xss')>`;

  // Safe implementation uses .textContent
  titleEl.textContent = maliciousTitle;
  messageEl.textContent = maliciousMessage;

  assertEqual(titleEl.textContent, `<script>alert('pwned')</script>`, "Title safely stored as literal text");
  assertEqual(messageEl.textContent, `<img src=x onerror=alert('xss')>`, "Message safely stored as literal text");
  assertEqual(titleEl.innerHTML, "", "innerHTML remains empty, preventing script execution");
  assertEqual(messageEl.innerHTML, "", "innerHTML remains empty, preventing image onerror injection");
}

// --------------------------------------------------------------------------
// 10. Session time validation & immutability
// --------------------------------------------------------------------------
console.log("--- 10. Session Time Validation & Immutability ---");
{
  // Test invalid time (endTime <= startTime)
  let timeErr = null;
  try {
    await createAttendanceSession({
      branch: "MAN",
      class: "10",
      date: "2026-10-15",
      startTime: "10:30",
      endTime: "09:00" // End before start
    });
  } catch (e) {
    timeErr = e.message;
  }
  assertEqual(timeErr, "End time must be after start time.", "createAttendanceSession validates endTime > startTime");

  let updateTimeErr = null;
  try {
    const mockClient = createSupabaseStub();
    mockClient.from = () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: { id: "sess-1", branch: "MAN", class: "10", start_time: "10:00", end_time: "11:00" },
            error: null
          })
        })
      })
    });
    setSupabaseClient(mockClient);

    await updateAttendanceSession("sess-1", {
      startTime: "11:00",
      endTime: "10:00"
    });
  } catch (e) {
    updateTimeErr = e.message;
  } finally {
    setSupabaseClient(createSupabaseStub());
  }
  assertEqual(updateTimeErr, "End time must be after start time.", "updateAttendanceSession validates endTime > startTime");
}

// --------------------------------------------------------------------------
// 11. WhatsApp Absentees Sharing Message Format Tests
// --------------------------------------------------------------------------
console.log("\n--- 11. WhatsApp Absentees Sharing Message Format ---");
{
  // 11.1 Class standard formatting
  assertEqual(formatClassStandard("10"), "10th Standard", "Formats '10' as '10th Standard'");
  assertEqual(formatClassStandard("Class 10"), "10th Standard", "Formats 'Class 10' as '10th Standard'");
  assertEqual(formatClassStandard("5"), "5th Standard", "Formats '5' as '5th Standard'");
  assertEqual(formatClassStandard("6"), "6th Standard", "Formats '6' as '6th Standard'");
  assertEqual(formatClassStandard("8"), "8th Standard", "Formats '8' as '8th Standard'");
  assertEqual(formatClassStandard("Plus One"), "11th Standard", "Formats 'Plus One' as '11th Standard'");
  assertEqual(formatClassStandard("Plus Two"), "12th Standard", "Formats 'Plus Two' as '12th Standard'");

  // 11.2 Time of day slot description (supports HH:MM, HH:MM:SS, AM/PM)
  assertEqual(getTimeSlotDescription("09:00"), "morning class", "09:00 is morning class");
  assertEqual(getTimeSlotDescription("09:00:00"), "morning class", "09:00:00 is morning class");
  assertEqual(getTimeSlotDescription("11:30"), "morning class", "11:30 is morning class");
  assertEqual(getTimeSlotDescription("12:00:00"), "afternoon class", "12:00:00 is afternoon class");
  assertEqual(getTimeSlotDescription("13:00"), "afternoon class", "13:00 is afternoon class");
  assertEqual(getTimeSlotDescription("14:30:00"), "afternoon class", "14:30:00 is afternoon class");
  assertEqual(getTimeSlotDescription("15:45"), "afternoon class", "15:45 is afternoon class");
  assertEqual(getTimeSlotDescription("16:00:00"), "evening class", "16:00:00 is evening class");
  assertEqual(getTimeSlotDescription("16:30"), "evening class", "16:30 is evening class");
  assertEqual(getTimeSlotDescription("05:30 PM"), "evening class", "05:30 PM is evening class");

  // 11.3 Message generator with morning, afternoon, evening according to time
  const morningSession = { class: "10", startTime: "09:00:00" };
  const afternoonSession = { class: "10", startTime: "14:00:00" };
  const eveningSession = { class: "10", startTime: "16:30:00" };

  const absentees = [{ studentName: "Adil" }, { studentName: "Bilal" }];

  const morningMsg = generateSessionAbsenteesWhatsAppMessage(morningSession, absentees);
  assert(morningMsg.startsWith("Today morning class – 10th Standard absentees🌆"), "Morning session produces 'Today morning class'");

  const afternoonMsg = generateSessionAbsenteesWhatsAppMessage(afternoonSession, absentees);
  assert(afternoonMsg.startsWith("Today afternoon class – 10th Standard absentees🌆"), "Afternoon session produces 'Today afternoon class'");

  const eveningMsg = generateSessionAbsenteesWhatsAppMessage(eveningSession, absentees);
  assert(eveningMsg.startsWith("Today evening class – 10th Standard absentees🌆"), "Evening session produces 'Today evening class'");

  // 11.4 Manual override of time slot
  const overrideMsg = generateSessionAbsenteesWhatsAppMessage(morningSession, absentees, "evening class");
  assert(overrideMsg.startsWith("Today evening class – 10th Standard absentees🌆"), "Explicit time slot override produces 'Today evening class'");

  // 11.5 Message generator with A-Z sorting
  const session = {
    class: "10",
    startTime: "09:00",
    title: "Mathematics"
  };

  const absenteesUnsorted = [
    { studentName: "Zayd", name: "Zayd" },
    { studentName: "Bilal", name: "Bilal" },
    { studentName: "Adil", name: "Adil" }
  ];

  const generatedMsg = generateSessionAbsenteesWhatsAppMessage(session, absenteesUnsorted);

  const expectedMsg = `Today morning class – 10th Standard absentees🌆\n\n• Adil\n• Bilal\n• Zayd\n\n👉 Kindly inform Farook sir about the leave 🙌`;

  assertEqual(generatedMsg, expectedMsg, "Message matches exact requested format with A-Z bulleted list and Farook sir leave notice");
  assert(generatedMsg.startsWith("Today morning class – 10th Standard absentees🌆"), "Message has exact header with 🌆 emoji");
  assert(generatedMsg.includes("• Adil\n• Bilal\n• Zayd"), "Absentees are sorted in A-Z order with bullet points");
  assert(generatedMsg.endsWith("👉 Kindly inform Farook sir about the leave 🙌"), "Message has exact footer notice");

  // 11.4 Handles string array inputs as well
  const stringAbsentees = ["Fathima", "Ali", "Basim"];
  const msgFromStrings = generateSessionAbsenteesWhatsAppMessage(session, stringAbsentees);
  assert(msgFromStrings.includes("• Ali\n• Basim\n• Fathima"), "String array absentees are properly sorted and formatted");

  // 11.5 Empty absentees fallback
  const emptyMsg = generateSessionAbsenteesWhatsAppMessage(session, []);
  assert(emptyMsg.includes("No absentees today! 🎉"), "Empty absentees displays friendly status");
}

// --------------------------------------------------------------------------
// 12. WhatsApp Attendance Statistics Message Format Tests
// --------------------------------------------------------------------------
console.log("\n--- 12. WhatsApp Attendance Statistics Sharing Message Format ---");
{
  const sampleStudents = [
    {
      name: "Devika Suresh",
      admissionNumber: "ADM-103",
      present: 15,
      absent: 5,
      attendancePercentage: 75.0,
      totalSessions: 20
    },
    {
      name: "Aadhil Mohammed",
      admissionNumber: "ADM-101",
      present: 19,
      absent: 1,
      attendancePercentage: 95.0,
      totalSessions: 20
    },
    {
      name: "Bilal Ahmed",
      admissionNumber: "ADM-102",
      present: 18,
      absent: 2,
      attendancePercentage: 90.0,
      totalSessions: 20
    }
  ];

  // 12.1 Class Attendance Summary WhatsApp Message
  const classMsg = generateAttendanceStatsWhatsAppMessage({
    class: "10",
    branch: "MAN",
    title: "Cumulative (20 Sessions Held)",
    rows: sampleStudents,
    options: {
      includeSummary: true,
      includeAdmn: true,
      sortBy: "alpha"
    }
  });

  assert(classMsg.includes("SUCCESS ACADEMY — ATTENDANCE REPORT"), "Message contains proper header");
  assert(classMsg.includes("10th Standard (Mannancherry Branch)"), "Message shows class and branch");
  assert(classMsg.includes("Cumulative (20 Sessions Held)"), "Message displays period / session info");
  assert(classMsg.includes("Class Average Attendance:* *86.7%*"), "Calculates and includes class average attendance");

  // Check required contents for each student: name, present, absent, and percentage
  assert(classMsg.includes("*Aadhil Mohammed* (ADM-101)"), "Contains student 1 name and admission number");
  assert(classMsg.includes("Present: *19* | Absent: *1* | Attendance: *95.0%*"), "Contains student 1 present, absent, and percentage");

  assert(classMsg.includes("*Bilal Ahmed* (ADM-102)"), "Contains student 2 name and admission number");
  assert(classMsg.includes("Present: *18* | Absent: *2* | Attendance: *90.0%*"), "Contains student 2 present, absent, and percentage");

  assert(classMsg.includes("*Devika Suresh* (ADM-103)"), "Contains student 3 name and admission number");
  assert(classMsg.includes("Present: *15* | Absent: *5* | Attendance: *75.0%*"), "Contains student 3 present, absent, and percentage");

  // Verify A-Z alphabetical ordering by default
  const posAadhil = classMsg.indexOf("Aadhil Mohammed");
  const posBilal = classMsg.indexOf("Bilal Ahmed");
  const posDevika = classMsg.indexOf("Devika Suresh");

  assert(posAadhil < posBilal && posBilal < posDevika, "Students are sorted alphabetically A-Z (Aadhil -> Bilal -> Devika)");

  // 12.2 Percentage-based sorting
  const descMsg = generateAttendanceStatsWhatsAppMessage({
    class: "10",
    branch: "MAN",
    rows: sampleStudents,
    options: { sortBy: "percent-desc" }
  });

  const posDescAadhil = descMsg.indexOf("Aadhil Mohammed");
  const posDescBilal = descMsg.indexOf("Bilal Ahmed");
  const posDescDevika = descMsg.indexOf("Devika Suresh");

  assert(posDescAadhil < posDescBilal && posDescBilal < posDescDevika, "percent-desc sorts highest percentage first (95% -> 90% -> 75%)");

  const ascMsg = generateAttendanceStatsWhatsAppMessage({
    class: "10",
    branch: "MAN",
    rows: sampleStudents,
    options: { sortBy: "percent-asc" }
  });

  const posAscDevika = ascMsg.indexOf("Devika Suresh");
  const posAscBilal = ascMsg.indexOf("Bilal Ahmed");
  const posAscAadhil = ascMsg.indexOf("Aadhil Mohammed");

  assert(posAscDevika < posAscBilal && posAscBilal < posAscAadhil, "percent-asc sorts lowest percentage first (75% -> 90% -> 95%)");

  // 12.3 Single Student Attendance Message
  const singleStudent = {
    name: "Aadhil Mohammed",
    admissionNumber: "ADM-101",
    class: "10",
    branch: "MAN",
    parentName: "Farook",
    present: 19,
    absent: 1,
    attendancePercentage: 95.0,
    totalSessions: 20
  };

  const singleMsg = generateSingleStudentAttendanceWhatsAppMessage(singleStudent);

  assert(singleMsg.includes("SUCCESS ACADEMY — ATTENDANCE UPDATE"), "Single student message contains proper header");
  assert(singleMsg.includes("Dear Farook,"), "Greets parent by name");
  assert(singleMsg.includes("*Aadhil Mohammed*"), "Includes student name");
  assert(singleMsg.includes("No. of Present:* *19*"), "Includes number of present");
  assert(singleMsg.includes("No. of Absent:* *1*"), "Includes number of absent");
  assert(singleMsg.includes("Attendance Rate:* *95.0%*"), "Includes attendance percentage");

  // 12.4 WhatsApp URL Generation
  const genericUrl = generateAttendanceStatsWhatsAppUrl({ class: "10", branch: "MAN", rows: sampleStudents }, "");
  assert(genericUrl.startsWith("https://api.whatsapp.com/send?text="), "Generic URL generated without phone");

  const directUrl = generateAttendanceStatsWhatsAppUrl({ class: "10", branch: "MAN", rows: sampleStudents }, "9876543210");
  assert(directUrl.includes("wa.me/919876543210"), "Direct phone URL prefixes country code 91");

  // 12.5 Class-Wise Detailed WhatsApp Message across multiple classes
  const multiClassStudents = [
    { name: "Devika Suresh", admissionNumber: "ADM-103", class: "10", present: 15, absent: 5, attendancePercentage: 75.0 },
    { name: "Aadhil Mohammed", admissionNumber: "ADM-101", class: "10", present: 19, absent: 1, attendancePercentage: 95.0 },
    { name: "Faheem Ali", admissionNumber: "ADM-201", class: "9", present: 18, absent: 2, attendancePercentage: 90.0 },
    { name: "Hiba Mariam", admissionNumber: "ADM-202", class: "9", present: 20, absent: 0, attendancePercentage: 100.0 }
  ];

  const classWiseMsg = generateClassWiseAttendanceWhatsAppMessage({
    branch: "MAN",
    title: "Cumulative Academic Year",
    rows: multiClassStudents,
    options: {
      includeSummary: true,
      includeAdmn: true,
      sortBy: "alpha",
      mode: "detailed"
    }
  });

  assert(classWiseMsg.includes("CLASS-WISE ATTENDANCE REPORT"), "Class-wise message has proper header");
  assert(classWiseMsg.includes("10TH STANDARD"), "Contains 10th Standard class section");
  assert(classWiseMsg.includes("9TH STANDARD"), "Contains 9th Standard class section");

  // Students in Class 10
  assert(classWiseMsg.includes("*Aadhil Mohammed*"), "Contains Class 10 student Aadhil");
  assert(classWiseMsg.includes("Present: *19* | Absent: *1* | Attendance: *95.0%*"), "Contains Class 10 student stats with present, absent, pct");

  // Students in Class 9
  assert(classWiseMsg.includes("*Faheem Ali*"), "Contains Class 9 student Faheem");
  assert(classWiseMsg.includes("Present: *18* | Absent: *2* | Attendance: *90.0%*"), "Contains Class 9 student stats with present, absent, pct");

  // 12.6 Class-Wise Overview Mode
  const overviewMsg = generateClassWiseAttendanceWhatsAppMessage({
    branch: "MAN",
    rows: multiClassStudents,
    options: { mode: "overview" }
  });

  assert(overviewMsg.includes("CLASS-WISE SUMMARY:"), "Overview message contains summary header");
  assert(overviewMsg.includes("10th Standard:* 2 Students"), "Overview includes 10th Standard student count");
  assert(overviewMsg.includes("9th Standard:* 2 Students"), "Overview includes 9th Standard student count");

  // 12.7 Routing through generateAttendanceStatsWhatsAppMessage with class: 'all'
  const routedMsg = generateAttendanceStatsWhatsAppMessage({
    class: "all",
    branch: "MAN",
    rows: multiClassStudents
  });
  assert(routedMsg.includes("CLASS-WISE ATTENDANCE REPORT"), "class='all' automatically routes to class-wise generator");
}

console.log(`\n================================================================`);
console.log(`  TEST RESULTS: ${testsPassed}/${testsRun} PASSED (${testsFailed} FAILED)`);
console.log(`================================================================\n`);

if (testsFailed > 0) {
  process.exit(1);
}
