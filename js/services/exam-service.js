// ==========================================================================
// EXAM & ASSESSMENT SERVICE — SUPABASE
// Handles exam scheduling, duration, marks recording, verification,
// publication gating, multi-subject aggregation, and analytics.
// ==========================================================================

import { TABLES, supabase } from "../config/supabase-config.js";
import {
  createRow,
  updateRowById,
  deleteRowById,
  getAllRows,
  getRowsWhere,
  getRowById,
  toSnakeCase,
  toCamelCase
} from "./supabase-service.js";
import {
  getISTNowIsoTimestamp,
  getISTTodayIso,
  formatLogDate,
  format12Hour,
  getAcademicYear
} from "../utils/date-time.js";
import { sanitizeWhatsAppPhone } from "./report-service.js";

export const EXAM_TYPES = [
  "Onam Exam",
  "Christmas Exam",
  "Final Exam",
  "Unit Test",
  "Model Exam",
  "Class Test",
  "Special Assessment"
];

export const EXAM_STATUSES = [
  "scheduled",
  "ongoing",
  "completed",
  "cancelled"
];

export const MARKS_STATUSES = [
  "draft",
  "locked"
];

export {
  DEFAULT_GRADE_CONFIG,
  validateMarks,
  generateGradeScale,
  calculateGrade,
  renderGradeBadge
} from "./grading-service.js";
import { calculateGrade } from "./grading-service.js";

/**
 * Calculates grade badge & label.
 * Supports both calcGrade(percentage) and calcGrade(obtainedMarks, totalMarks, options).
 * @param {number} arg1 - Percentage or obtained marks
 * @param {number} [arg2] - Total marks (if omitted, arg1 is treated as percentage out of 100)
 * @param {Object} [options]
 * @returns {{grade: string, label: string, colorClass: string, colorHex: string, gradePoint: number, passed: boolean}}
 */
export function calcGrade(arg1, arg2 = 100, options = {}) {
  const obtained = Number(arg1) || 0;
  const total = Number(arg2) || 100;
  return calculateGrade(obtained, total, options);
}

/**
 * Computes end time formatted as "HH:MM" given a start time and duration in minutes.
 * Supports 24-hr ("09:30") or 12-hr with AM/PM ("9:30 AM").
 * @param {string} startTime
 * @param {number} [durationMinutes=60]
 * @returns {string} e.g. "11:00" or ""
 */
export function computeExamEndTime(startTime, durationMinutes = 60) {
  if (!startTime || typeof startTime !== "string") return "";
  const clean = startTime.trim();
  if (!clean.includes(":")) return "";

  let hours = 0;
  let minutes = 0;
  const isPM = /pm/i.test(clean);
  const isAM = /am/i.test(clean);
  const timePart = clean.replace(/\s*(am|pm)/i, "").trim();
  const parts = timePart.split(":");
  hours = parseInt(parts[0], 10) || 0;
  minutes = parseInt(parts[1], 10) || 0;

  if (isPM && hours < 12) hours += 12;
  if (isAM && hours === 12) hours = 0;

  const totalMinutes = hours * 60 + minutes + (Number(durationMinutes) || 60);
  const endHours = Math.floor(totalMinutes / 60) % 24;
  const endMinutes = totalMinutes % 60;

  return `${String(endHours).padStart(2, "0")}:${String(endMinutes).padStart(2, "0")}`;
}

/**
 * Normalizes class representation for consistent queries.
 * e.g. "Class 10" -> "10", "8" -> "8"
 * @param {string|number} cls
 * @returns {string}
 */
export function normalizeClass(cls) {
  if (!cls) return "";
  return String(cls).trim().replace(/^class\s*/i, "").trim();
}

/**
 * List all exams with optional filters (class, branch, examType, status, isPublished, search).
 */
export async function listExams(filters = {}) {
  let query = supabase.from(TABLES.EXAMS).select("*").order("exam_date", { ascending: false });

  if (filters.class) {
    const rawCls = String(filters.class).trim();
    const cleanCls = normalizeClass(rawCls);
    const variants = Array.from(new Set([rawCls, cleanCls, `Class ${cleanCls}`]));
    query = query.in("class", variants);
  }
  if (filters.branch) query = query.eq("branch", filters.branch);
  if (filters.examType) query = query.eq("exam_type", filters.examType);
  if (filters.subject && filters.subject !== "All Subjects") query = query.eq("subject", filters.subject);
  if (filters.status) query = query.eq("status", filters.status);
  if (filters.isPublished !== undefined) query = query.eq("is_published", Boolean(filters.isPublished));
  if (filters.academicYear) query = query.eq("academic_year", filters.academicYear);

  const { data, error } = await query;
  if (error) {
    console.error("Error listing exams:", error);
    return [];
  }

  let list = (data || []).map(toCamelCase);
  if (filters.search) {
    const s = filters.search.toLowerCase();
    list = list.filter((e) =>
      (e.title && e.title.toLowerCase().includes(s)) ||
      (e.subject && e.subject.toLowerCase().includes(s)) ||
      (e.examType && e.examType.toLowerCase().includes(s))
    );
  }
  return list;
}

/**
 * Get a single exam by ID.
 */
export async function getExam(examId) {
  return getRowById(TABLES.EXAMS, examId);
}

/**
 * Create a new Exam.
 */
export async function createExam(examData) {
  const now = getISTNowIsoTimestamp();
  const duration = Number(examData.durationMinutes) || 60;
  const startTime = examData.startTime || "";
  const endTime = examData.endTime || (startTime ? computeExamEndTime(startTime, duration) : "");
  const isPublished = Boolean(examData.isPublished);

  return createRow(TABLES.EXAMS, {
    title: examData.title,
    examType: examData.examType || "Onam Exam",
    class: String(examData.class),
    branch: examData.branch || "MAN",
    subject: examData.subject || "All Subjects",
    examDate: examData.examDate || getISTTodayIso(),
    startTime: startTime,
    durationMinutes: duration,
    endTime: endTime,
    maxMarks: Number(examData.maxMarks) || 100,
    passingMarks: Number(examData.passingMarks) || 35,
    status: examData.status || "scheduled",
    isPublished: isPublished,
    publishedAt: isPublished ? (examData.publishedAt || now) : null,
    academicYear: examData.academicYear || getAcademicYear(examData.examDate),
    createdAt: now,
    updatedAt: now
  });
}

/**
 * Create multiple exams in batch (e.g. multi-class, multi-subject scheduling).
 */
export async function createMultipleExams(examsList) {
  if (!examsList || !examsList.length) return [];
  const now = getISTNowIsoTimestamp();
  const rows = examsList.map((e) => {
    const duration = Number(e.durationMinutes) || 60;
    const startTime = e.startTime || "";
    const endTime = e.endTime || (startTime ? computeExamEndTime(startTime, duration) : "");
    const isPublished = Boolean(e.isPublished);

    return {
      title: e.title,
      exam_type: e.examType || "Onam Exam",
      class: String(e.class),
      branch: e.branch || "MAN",
      subject: e.subject || "All Subjects",
      exam_date: e.examDate || getISTTodayIso(),
      start_time: startTime,
      duration_minutes: duration,
      end_time: endTime,
      max_marks: Number(e.maxMarks) || 100,
      passing_marks: Number(e.passingMarks) || 35,
      status: e.status || "scheduled",
      is_published: isPublished,
      published_at: isPublished ? (e.publishedAt || now) : null,
      academic_year: e.academicYear || getAcademicYear(e.examDate),
      created_at: now,
      updated_at: now
    };
  });

  const { data, error } = await supabase
    .from(TABLES.EXAMS)
    .insert(rows)
    .select();

  if (error) throw new Error(error.message);
  return (data || []).map(toCamelCase);
}

/**
 * Update an existing Exam.
 */
export async function updateExam(examId, examData) {
  const updates = { ...examData };
  if (updates.startTime !== undefined || updates.durationMinutes !== undefined) {
    const start = updates.startTime !== undefined ? updates.startTime : "";
    const dur = updates.durationMinutes !== undefined ? Number(updates.durationMinutes) : 60;
    if (updates.endTime === undefined && start) {
      updates.endTime = computeExamEndTime(start, dur);
    }
  }
  if (updates.isPublished === true && !updates.publishedAt) {
    updates.publishedAt = getISTNowIsoTimestamp();
  } else if (updates.isPublished === false) {
    updates.publishedAt = null;
  }
  return updateRowById(TABLES.EXAMS, examId, {
    ...updates,
    updatedAt: getISTNowIsoTimestamp()
  });
}

/**
 * Delete an Exam and all associated marks.
 */
export async function deleteExam(examId) {
  return deleteRowById(TABLES.EXAMS, examId);
}

/**
 * Retrieve all marks for a specific exam.
 */
export async function getExamMarksForExam(examId) {
  const { data, error } = await supabase
    .from(TABLES.EXAM_MARKS)
    .select("*")
    .eq("exam_id", examId);

  if (error) {
    console.error("Error getting exam marks:", error);
    return [];
  }
  return (data || []).map(toCamelCase);
}

/**
 * Retrieve all marks for a specific student.
 */
export async function getExamMarksForStudent(studentId) {
  const { data, error } = await supabase
    .from(TABLES.EXAM_MARKS)
    .select("*")
    .eq("student_id", studentId);

  if (error) {
    console.error("Error getting student exam marks:", error);
    return [];
  }
  return (data || []).map(toCamelCase);
}

/**
 * Retrieve all exam marks across all exams (single query).
 */
export async function getAllExamMarks() {
  const { data, error } = await supabase
    .from(TABLES.EXAM_MARKS)
    .select("*");

  if (error) {
    console.error("Error getting all exam marks:", error);
    return [];
  }
  return (data || []).map(toCamelCase);
}

/**
 * Upsert / Save a single student mark for an exam and subject.
 */
export async function upsertExamMark(examId, studentId, markData, options = {}) {
  const isAbsent = Boolean(markData.isAbsent);
  const marksObtained = isAbsent ? null : (markData.marksObtained !== undefined && markData.marksObtained !== null && markData.marksObtained !== "" ? Number(markData.marksObtained) : null);
  const maxMarks = Number(markData.maxMarks) || 100;
  const subject = markData.subject || "";
  const markStatus = markData.status || "draft";

  // Server-side validation — marks cannot exceed maxMarks or be negative
  if (!isAbsent && marksObtained !== null && marksObtained > maxMarks) {
    throw new Error(`Marks obtained (${marksObtained}) cannot exceed maximum marks (${maxMarks}).`);
  }
  if (!isAbsent && marksObtained !== null && marksObtained < 0) {
    throw new Error(`Marks obtained cannot be negative.`);
  }

  const payload = {
    exam_id: examId,
    student_id: studentId,
    subject: subject,
    marks_obtained: marksObtained,
    max_marks: maxMarks,
    is_absent: isAbsent,
    remarks: markData.remarks || "",
    entered_by: markData.enteredBy || "admin",
    status: markStatus,
    updated_at: getISTNowIsoTimestamp()
  };

  if (markData.verifiedBy) payload.verified_by = markData.verifiedBy;
  if (markData.verifiedAt) payload.verified_at = markData.verifiedAt;
  if (markData.changeHistory) payload.change_history = markData.changeHistory;

  const { data, error } = await supabase
    .from(TABLES.EXAM_MARKS)
    .upsert([payload], { onConflict: "exam_id, student_id, subject" })
    .select();

  if (error) throw new Error(error.message);
  return data;
}

/**
 * Bulk save / upsert student marks for an exam.
 */
export async function bulkSaveExamMarks(examId, marksList, options = {}) {
  if (!marksList || marksList.length === 0) return;

  for (const m of marksList) {
    if (!m.isAbsent && m.marksObtained !== null && m.marksObtained !== undefined && m.marksObtained !== "") {
      const obtained = Number(m.marksObtained);
      const max = Number(m.maxMarks) || 100;
      if (obtained > max) {
        throw new Error(`Marks for student exceed maximum (${obtained} > ${max}). Please review and correct.`);
      }
      if (obtained < 0) {
        throw new Error(`Marks cannot be negative.`);
      }
    }
  }

  const now = getISTNowIsoTimestamp();
  const payloads = marksList.map((m) => {
    const row = {
      exam_id: examId,
      student_id: m.studentId,
      subject: m.subject || "",
      marks_obtained: m.isAbsent ? null : (m.marksObtained !== null && m.marksObtained !== undefined && m.marksObtained !== "" ? Number(m.marksObtained) : null),
      max_marks: Number(m.maxMarks) || 100,
      is_absent: Boolean(m.isAbsent),
      remarks: m.remarks || "",
      entered_by: m.enteredBy || "admin",
      status: m.status || options.status || "draft",
      updated_at: now
    };
    if (m.verifiedBy || options.verifiedBy) row.verified_by = m.verifiedBy || options.verifiedBy;
    if (m.verifiedAt || options.verifiedAt) row.verified_at = m.verifiedAt || options.verifiedAt;
    if (m.changeHistory) row.change_history = m.changeHistory;
    return row;
  });

  const { error } = await supabase
    .from(TABLES.EXAM_MARKS)
    .upsert(payloads, { onConflict: "exam_id, student_id, subject" });

  if (error) throw new Error(error.message);
}

/**
 * Compatibility alias for bulkSaveExamMarks when called with flat records.
 * @param {Array<Object>} records
 * @param {Object} [options={}]
 */
export async function saveExamMarksBulk(records, options = {}) {
  if (!Array.isArray(records) || records.length === 0) return;
  const examId = records[0]?.examId || records[0]?.exam_id;
  if (!examId) throw new Error("Exam ID is required to save exam marks.");
  return bulkSaveExamMarks(examId, records, options);
}

/**
 * Finalizes and locks exam marks.
 * Sets all marks for this exam to 'locked', timestamps verification,
 * and marks the exam as 'completed'.
 * @param {string} examId
 * @param {Object} [options={}]
 * @returns {Promise<{success: boolean, count: number, finalizedAt: string}>}
 */
export async function finalizeExamMarks(examId, options = {}) {
  const now = getISTNowIsoTimestamp();
  const verifiedBy = options.verifiedBy || null;

  // 1. Fetch current marks
  const { data: marks, error: fetchErr } = await supabase
    .from(TABLES.EXAM_MARKS)
    .select("*")
    .eq("exam_id", examId);

  if (fetchErr) throw new Error(fetchErr.message);
  if (!marks || marks.length === 0) {
    throw new Error("Cannot finalize examination: No student marks have been entered.");
  }

  // 2. Lock all marks for this exam
  const { error: lockErr } = await supabase
    .from(TABLES.EXAM_MARKS)
    .update({
      status: "locked",
      verified_by: verifiedBy,
      verified_at: now,
      updated_at: now
    })
    .eq("exam_id", examId);

  if (lockErr) throw new Error(lockErr.message);

  // 3. Update exam status to completed and record finalized_at
  const { error: examErr } = await supabase
    .from(TABLES.EXAMS)
    .update({
      status: "completed",
      finalized_at: now,
      finalized_by: verifiedBy,
      updated_at: now
    })
    .eq("id", examId);

  if (examErr) throw new Error(examErr.message);

  return { success: true, count: marks.length, finalizedAt: now };
}

/**
 * Unlocks exam marks for authorized corrections.
 * Sets marks back to 'draft', appends an audit entry to change_history,
 * and sets exam status to 'scheduled'.
 * @param {string} examId
 * @param {Object} [options={}]
 * @returns {Promise<{success: boolean, count: number}>}
 */
export async function unlockExamMarks(examId, options = {}) {
  const now = getISTNowIsoTimestamp();
  const reason = options.reason || "Administrative correction";
  const user = options.user || "admin";

  const { data: marks, error: fetchErr } = await supabase
    .from(TABLES.EXAM_MARKS)
    .select("*")
    .eq("exam_id", examId);

  if (fetchErr) throw new Error(fetchErr.message);

  for (const m of (marks || [])) {
    const history = Array.isArray(m.change_history) ? [...m.change_history] : [];
    history.push({
      action: "unlocked",
      reason: reason,
      by: user,
      timestamp: now
    });

    await supabase
      .from(TABLES.EXAM_MARKS)
      .update({
        status: "draft",
        change_history: history,
        updated_at: now
      })
      .eq("id", m.id);
  }

  await supabase
    .from(TABLES.EXAMS)
    .update({
      status: "scheduled",
      updated_at: now
    })
    .eq("id", examId);

  return { success: true, count: (marks || []).length };
}

/**
 * Toggles result publication for an exam.
 * When isPublished is true, students and parents can view their results.
 * @param {string} examId
 * @param {boolean} [isPublished=true]
 * @returns {Promise<Object>}
 */
export async function publishExamResults(examId, isPublished = true) {
  const now = getISTNowIsoTimestamp();
  const isPub = Boolean(isPublished);
  const { error } = await supabase
    .from(TABLES.EXAMS)
    .update({
      is_published: isPub,
      published_at: isPub ? now : null,
      updated_at: now
    })
    .eq("id", examId);

  if (error) throw new Error(error.message);
  return getExam(examId);
}

/**
 * Computes completion metrics for an examination given its marks list and class roster size.
 * @param {Object} exam
 * @param {Array} marksList
 * @param {number} totalStudentsCount
 * @returns {Object}
 */
export function getExamCompletionStatus(exam, marksList = [], totalStudentsCount = 0) {
  const marks = marksList || [];
  const gradedList = marks.filter((m) => !m.isAbsent && m.marksObtained !== null && m.marksObtained !== undefined);
  const absentList = marks.filter((m) => Boolean(m.isAbsent));
  const rosterSize = Math.max(totalStudentsCount || 0, marks.length);
  const accountedCount = gradedList.length + absentList.length;
  const missingCount = Math.max(0, rosterSize - accountedCount);
  const isLocked = marks.length > 0 && marks.every((m) => (m.status === "locked" || m.status === "completed"));
  const isPublished = Boolean(exam?.isPublished);
  const isComplete = rosterSize > 0 && missingCount === 0;

  return {
    totalStudents: rosterSize,
    gradedCount: gradedList.length,
    absentCount: absentList.length,
    accountedCount,
    missingCount,
    isComplete,
    isLocked,
    isPublished,
    completionPercentage: rosterSize > 0 ? Math.round((accountedCount / rosterSize) * 100) : 0
  };
}

/**
 * Aggregates multi-subject performance for a terminal examination.
 * @param {Array} studentMarks
 * @param {Array} examsList
 * @returns {Object}
 */
export function calcTerminalExamSummary(studentMarks, examsList = []) {
  if (!studentMarks || !studentMarks.length) {
    return {
      totalObtained: 0,
      totalMax: 0,
      percentage: "0",
      grade: calcGrade(0, 100),
      passed: false,
      status: "NO_DATA",
      subjectsCount: 0,
      passedSubjectsCount: 0,
      failedSubjectsCount: 0,
      absentCount: 0,
      breakdown: []
    };
  }

  const examMap = new Map();
  if (Array.isArray(examsList)) {
    for (const ex of examsList) {
      examMap.set(ex.id, ex);
    }
  }

  let totalObtained = 0;
  let totalMax = 0;
  let absentCount = 0;
  let passedCount = 0;
  let failedCount = 0;
  const breakdown = [];

  for (const m of studentMarks) {
    const exam = examMap.get(m.examId) || {};
    const maxMarks = Number(m.maxMarks) || Number(exam.maxMarks) || 100;
    const passingMarks = Number(exam.passingMarks) || 35;
    const isAbsent = Boolean(m.isAbsent);
    const marksObtained = isAbsent ? null : (m.marksObtained !== null && m.marksObtained !== undefined ? Number(m.marksObtained) : null);
    const subject = m.subject || exam.subject || "Subject";

    let subjectPassed = false;
    let gradeObj = null;

    if (isAbsent) {
      absentCount++;
      totalMax += maxMarks;
      gradeObj = { grade: "ABS", label: "Absent", colorClass: "badge-warning", colorHex: "#f59e0b", gradePoint: 0, passed: false };
    } else if (marksObtained !== null) {
      totalObtained += marksObtained;
      totalMax += maxMarks;
      subjectPassed = marksObtained >= passingMarks;
      if (subjectPassed) passedCount++; else failedCount++;
      gradeObj = calcGrade(marksObtained, maxMarks);
    }

    breakdown.push({
      subject,
      examTitle: exam.title || "",
      marksObtained,
      maxMarks,
      passingMarks,
      isAbsent,
      passed: subjectPassed,
      grade: gradeObj,
      remarks: m.remarks || ""
    });
  }

  const overallPct = totalMax > 0 ? ((totalObtained / totalMax) * 100).toFixed(1) : "0";
  const overallGrade = calcGrade(totalObtained, totalMax > 0 ? totalMax : 100);

  let overallStatus = "PASSED";
  if (absentCount > 0 && (passedCount + failedCount === 0)) {
    overallStatus = "ABSENT";
  } else if (absentCount > 0) {
    overallStatus = "INCOMPLETE";
  } else if (failedCount > 0) {
    overallStatus = "NEEDS IMPROVEMENT";
  } else if (passedCount === 0) {
    overallStatus = "UNGRADED";
  }

  return {
    totalObtained,
    totalMax,
    percentage: overallPct,
    grade: overallGrade,
    passed: overallStatus === "PASSED",
    status: overallStatus,
    subjectsCount: studentMarks.length,
    passedSubjectsCount: passedCount,
    failedSubjectsCount: failedCount,
    absentCount: absentCount,
    breakdown
  };
}

/**
 * Calculates statistics for an exam based on student marks list.
 */
export function calcClassExamStats(exam, marksList) {
  const passingMarks = Number(exam?.passingMarks ?? exam?.passing_marks ?? 35);
  const maxMarks = Number(exam?.maxMarks ?? exam?.max_marks ?? 100);

  const validMarks = (marksList || []).filter((m) => !m.isAbsent && m.marksObtained !== null && m.marksObtained !== undefined);
  const absentCount = (marksList || []).filter((m) => m.isAbsent).length;

  if (validMarks.length === 0) {
    return {
      totalGraded: 0,
      absentCount,
      highest: "—",
      lowest: "—",
      average: "—",
      averagePct: "0",
      passedCount: 0,
      failedCount: 0,
      passPct: "0"
    };
  }

  const scores = validMarks.map((m) => Number(m.marksObtained));
  const highest = Math.max(...scores);
  const lowest = Math.min(...scores);
  const sum = scores.reduce((a, b) => a + b, 0);
  const avg = sum / scores.length;
  const avgPct = ((avg / maxMarks) * 100).toFixed(1);

  const passed = validMarks.filter((m) => Number(m.marksObtained) >= passingMarks).length;
  const failed = validMarks.length - passed;
  const passPct = ((passed / validMarks.length) * 100).toFixed(1);

  return {
    totalGraded: validMarks.length,
    absentCount,
    highest: highest.toFixed(1).replace(/\.0$/, ""),
    lowest: lowest.toFixed(1).replace(/\.0$/, ""),
    average: avg.toFixed(1).replace(/\.0$/, ""),
    averagePct: avgPct,
    passedCount: passed,
    failedCount: failed,
    passPct: passPct
  };
}

/**
 * Formats a message for a single student's exam score to be sent via WhatsApp or SMS.
 * @param {Object} student
 * @param {Object} exam
 * @param {Object} mark
 * @returns {string}
 */
export function generateStudentExamMarkMessage(student, exam, mark) {
  const studentName = student?.name || "Student";
  const studentClass = student?.class ? `Class ${student.class}` : (exam?.class ? `Class ${exam.class}` : "Class —");
  const admNo = student?.admissionNumber ? ` (Adm: ${student.admissionNumber})` : "";
  const parentName = student?.parentName || student?.parent_name || "";
  const greeting = parentName ? `Dear ${parentName},` : "Dear Parent,";

  const examTitle = exam?.title || "Examination";
  const subject = mark?.subject || exam?.subject || "Subject";
  const examDate = exam?.examDate ? formatLogDate(exam.examDate) : (exam?.created_at ? formatLogDate(exam.created_at) : "Recent");
  const maxMarks = Number(mark?.maxMarks || mark?.max_marks || exam?.maxMarks || exam?.max_marks || 100);
  const passingMarks = Number(exam?.passingMarks || exam?.passing_marks || 35);
  const isAbsent = Boolean(mark?.isAbsent ?? mark?.is_absent);

  if (isAbsent) {
    return [
      `*SUCCESS ACADEMY — EXAMINATION NOTICE* ⚠️`,
      ``,
      `${greeting}`,
      ``,
      `Please note that *${studentName}* (${studentClass}${admNo}) was marked *ABSENT* for the following examination:`,
      ``,
      `📚 *Exam:* ${examTitle}`,
      `📖 *Subject:* ${subject}`,
      `📅 *Date:* ${examDate}`,
      ``,
      `Regular participation in all scheduled assessments is essential for academic progress. Please contact the center if you have any questions.`,
      ``,
      `_SUCCESS ACADEMY Continuous Learning Log_`
    ].join("\n");
  }

  const score = mark?.marksObtained !== null && mark?.marksObtained !== undefined
    ? Number(mark.marksObtained)
    : (mark?.marks_obtained !== null && mark?.marks_obtained !== undefined ? Number(mark.marks_obtained) : null);

  if (score === null) {
    return [
      `*SUCCESS ACADEMY — EXAMINATION NOTICE* ℹ️`,
      ``,
      `${greeting}`,
      ``,
      `Evaluation for *${studentName}* (${studentClass}${admNo}) for *${examTitle}* (${subject}) is currently in progress.`,
      ``,
      `_SUCCESS ACADEMY Continuous Learning Log_`
    ].join("\n");
  }

  const gradeInfo = calcGrade(score, maxMarks, { passingMarks });
  const statusLabel = gradeInfo.passed ? "PASS ✓" : "NEEDS IMPROVEMENT";
  const pct = maxMarks > 0 ? ((score / maxMarks) * 100).toFixed(1) : "0";

  return [
    `*SUCCESS ACADEMY — ACADEMIC PERFORMANCE REPORT* 🎓`,
    ``,
    `${greeting}`,
    ``,
    `Examination performance update for *${studentName}* (${studentClass}${admNo}):`,
    ``,
    `📚 *Exam:* ${examTitle}`,
    `📖 *Subject:* ${subject}`,
    `📅 *Date:* ${examDate}`,
    ``,
    `📊 *Score:* ${score} / ${maxMarks}`,
    `📈 *Percentage:* ${pct}%`,
    `🏅 *Grade:* Grade ${gradeInfo.grade} (${gradeInfo.label})`,
    `🎯 *Result:* ${statusLabel}`,
    ``,
    `Consistent practice and focused revision are key to academic success. For any feedback or guidance, feel free to contact SUCCESS ACADEMY.`,
    ``,
    `_SUCCESS ACADEMY Continuous Learning Log_`
  ].join("\n");
}

/**
 * Generates a wa.me URL to send a student's exam mark to their parent via WhatsApp.
 * Falls back to https://api.whatsapp.com/send if phone is not provided.
 * @param {Object} student
 * @param {Object} exam
 * @param {Object} mark
 * @returns {string}
 */
export function generateStudentExamMarkWhatsAppUrl(student, exam, mark) {
  const text = generateStudentExamMarkMessage(student, exam, mark);
  const phone = sanitizeWhatsAppPhone(student?.phone || student?.phone_normalized || "");
  if (phone) {
    return `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
  }
  return `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;
}

/**
 * Formats a WhatsApp message for a comprehensive multi-subject terminal report card.
 * @param {Object} student
 * @param {string} examTitle
 * @param {Array} marksList
 * @param {Array} examsList
 * @returns {string}
 */
export function generateTerminalReportCardWhatsAppMessage(student, examTitle, marksList = [], examsList = []) {
  const studentName = student?.name || "Student";
  const studentClass = student?.class ? `Class ${student.class}` : "Class —";
  const admNo = student?.admissionNumber ? ` (Adm: ${student.admissionNumber})` : "";
  const parentName = student?.parentName || student?.parent_name || "";
  const greeting = parentName ? `Dear ${parentName},` : "Dear Parent,";
  const title = examTitle || "Official Examination Scorecard";

  const summary = calcTerminalExamSummary(marksList, examsList);

  const subjectLines = summary.breakdown.map((item) => {
    if (item.isAbsent) {
      return `• *${item.subject}:* ABSENT (Max: ${item.maxMarks})`;
    }
    const score = item.marksObtained !== null ? item.marksObtained : "—";
    const passTag = item.passed ? "PASS" : "FAIL";
    return `• *${item.subject}:* ${score}/${item.maxMarks} (Grade ${item.grade.grade}, ${passTag})`;
  });

  return [
    `*SUCCESS ACADEMY — OFFICIAL REPORT CARD* 🎓`,
    ``,
    `${greeting}`,
    ``,
    `Here is the official academic report card for *${studentName}* (${studentClass}${admNo}):`,
    ``,
    `📚 *Assessment:* ${title}`,
    `🏫 *Center:* SUCCESS ACADEMY`,
    `📅 *Academic Year:* 2026-2027`,
    ``,
    `*SUBJECT-WISE PERFORMANCE:*`,
    ...(subjectLines.length ? subjectLines : ["• No subject marks recorded yet"]),
    ``,
    `📊 *Grand Total:* ${summary.totalObtained} / ${summary.totalMax} (${summary.percentage}%)`,
    `🏅 *Overall Grade:* Grade ${summary.grade.grade} (${summary.grade.label})`,
    `🎯 *Final Status:* ${summary.status}`,
    ``,
    `Thank you for your partnership in your child's continuous learning!`,
    ``,
    `_SUCCESS ACADEMY Continuous Learning Log_`
  ].join("\n");
}

/**
 * Generates a wa.me URL for sending a terminal report card to a parent via WhatsApp.
 * @param {Object} student
 * @param {string} examTitle
 * @param {Array} marksList
 * @param {Array} examsList
 * @returns {string}
 */
export function generateTerminalReportCardWhatsAppUrl(student, examTitle, marksList = [], examsList = []) {
  const text = generateTerminalReportCardWhatsAppMessage(student, examTitle, marksList, examsList);
  const phone = sanitizeWhatsAppPhone(student?.phone || student?.phone_normalized || "");
  if (phone) {
    return `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
  }
  return `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;
}

/**
 * Formats a WhatsApp summary message for an entire class exam to broadcast to parent groups.
 * @param {Object} exam
 * @param {Array} marksList
 * @returns {string}
 */
export function generateClassExamSummaryWhatsAppMessage(exam, marksList = []) {
  const title = exam?.title || "Examination";
  const subject = exam?.subject || "Subject";
  const cls = exam?.class ? `Class ${exam.class}` : "Class";
  const dateStr = exam?.examDate ? formatLogDate(exam.examDate) : "Recent";
  const max = exam?.maxMarks || 100;
  const stats = calcClassExamStats(exam, marksList);

  return [
    `*SUCCESS ACADEMY — CLASS ASSESSMENT UPDATE* 📢`,
    ``,
    `Results for *${title}* (${subject}) have been evaluated:`,
    ``,
    `🏫 *Target Class:* ${cls}`,
    `📖 *Subject:* ${subject} (Max: ${max})`,
    `📅 *Exam Date:* ${dateStr}`,
    ``,
    `📊 *CLASS SUMMARY:*`,
    `• Students Evaluated: ${stats.totalGraded}`,
    `• Absentees: ${stats.absentCount}`,
    `• Class Average: ${stats.average} (${stats.averagePct}%)`,
    `• Highest Score: ${stats.highest} / ${max}`,
    `• Pass Percentage: ${stats.passPct}%`,
    ``,
    `Students and parents can access their individual scorecards on the SUCCESS ACADEMY Learning Log portal.`,
    ``,
    `_SUCCESS ACADEMY Continuous Learning Log_`
  ].join("\n");
}

export function generateClassExamSummaryWhatsAppUrl(exam, marksList = []) {
  const text = generateClassExamSummaryWhatsAppMessage(exam, marksList);
  return `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;
}

/**
 * Formats a custom WhatsApp message displaying exam results for a class.
 * All graded students are listed in STRICT DECREASING ORDER of marks obtained.
 * Also includes individual percentages, grade, pass/fail status, and optional class summary.
 * 
 * @param {Object} exam - Exam record { id, title, examType, class, subject, examDate, maxMarks, passingMarks, branch }
 * @param {Array} marksList - Array of mark objects { studentId, marksObtained, maxMarks, isAbsent, ... }
 * @param {Object} [options] - Configuration options
 * @param {boolean} [options.includeSummary=true] - Whether to include class statistics summary
 * @param {boolean} [options.includeAbsent=true] - Whether to include list of absent students
 * @param {boolean} [options.includeAdmn=true] - Whether to include admission number with student names
 * @param {Object} [studentMap={}] - Map of studentId -> { name, admissionNumber, ... }
 * @returns {string} Formatted WhatsApp message ready to send
 */
export function generateExamWhatsAppMessage(exam, marksList = [], options = {}, studentMap = {}) {
  const { includeSummary = true, includeAbsent = true, includeAdmn = true } = options;
  const title = exam?.title || "Examination";
  const examType = exam?.examType || "Assessment";
  const subject = exam?.subject || "Subject";
  const cls = exam?.class ? `Class ${exam.class}` : "Class";
  const branch = exam?.branch || "MAN";
  const maxMarks = Number(exam?.maxMarks || 100);
  const passingMarks = Number(exam?.passingMarks || 35);
  const dateStr = exam?.examDate ? formatLogDate(exam.examDate) : (exam?.created_at ? formatLogDate(exam.created_at) : "Recent");

  // Filter graded students who have entered scores and are not marked absent
  const gradedList = (marksList || [])
    .filter((m) => {
      const isAbs = Boolean(m.isAbsent ?? m.is_absent);
      const score = m.marksObtained !== null && m.marksObtained !== undefined
        ? m.marksObtained
        : (m.marks_obtained !== null && m.marks_obtained !== undefined ? m.marks_obtained : null);
      return !isAbs && score !== null && score !== "";
    })
    .map((m) => {
      const studentId = m.studentId || m.student_id;
      const student = studentMap[studentId] || {};
      const score = Number(m.marksObtained !== null && m.marksObtained !== undefined ? m.marksObtained : m.marks_obtained);
      const studentMax = Number(m.maxMarks || m.max_marks || maxMarks);
      const pctVal = studentMax > 0 ? (score / studentMax) * 100 : 0;
      return {
        ...m,
        studentId,
        studentName: student.name || "Student",
        admissionNumber: student.admissionNumber || student.admission_number || "",
        score,
        maxMarks: studentMax,
        percentage: Number(pctVal.toFixed(1)),
        percentageStr: `${pctVal.toFixed(1)}%`
      };
    })
    // CRITICAL: Sort in strict decreasing order of marks obtained
    .sort((a, b) => {
      const diff = b.score - a.score;
      if (diff !== 0) return diff;
      return (a.studentName || "").localeCompare(b.studentName || "");
    });

  // Filter absent students
  const absentList = (marksList || [])
    .filter((m) => Boolean(m.isAbsent ?? m.is_absent))
    .map((m) => {
      const studentId = m.studentId || m.student_id;
      const student = studentMap[studentId] || {};
      return {
        studentId,
        studentName: student.name || "Student",
        admissionNumber: student.admissionNumber || student.admission_number || ""
      };
    })
    .sort((a, b) => (a.studentName || "").localeCompare(b.studentName || ""));

  // Calculate statistics
  const totalGraded = gradedList.length;
  let highestScore = null;
  let lowestScore = null;
  let totalScore = 0;
  let passedCount = 0;

  gradedList.forEach((m) => {
    if (highestScore === null || m.score > highestScore) highestScore = m.score;
    if (lowestScore === null || m.score < lowestScore) lowestScore = m.score;
    totalScore += m.score;
    if (m.score >= passingMarks) passedCount++;
  });

  const avgScore = totalGraded > 0 ? (totalScore / totalGraded).toFixed(1) : "0";
  const avgPct = totalGraded > 0 ? ((Number(avgScore) / maxMarks) * 100).toFixed(1) : "0";
  const highestPct = highestScore !== null ? ((highestScore / maxMarks) * 100).toFixed(1) : "0";
  const lowestPct = lowestScore !== null ? ((lowestScore / maxMarks) * 100).toFixed(1) : "0";
  const passRate = totalGraded > 0 ? Math.round((passedCount / totalGraded) * 100) : 0;
  const failedCount = totalGraded - passedCount;

  // Build message lines
  const lines = [
    `🎓 *SUCCESS ACADEMY — EXAM RESULTS*`,
    `━━━━━━━━━━━━━━━━━━━━━━`,
    `📋 *Exam:* ${title} (${examType})`,
    `📘 *Subject:* ${subject}`,
    `🏫 *Class:* ${cls} (${branch} Branch)`,
    `📅 *Date:* ${dateStr}`,
    `🎯 *Max Marks:* ${maxMarks} | *Pass Marks:* ${passingMarks}`
  ];

  if (includeSummary && totalGraded > 0) {
    lines.push(
      ``,
      `📊 *CLASS PERFORMANCE SUMMARY*`,
      `• Total Evaluated: ${totalGraded} student${totalGraded !== 1 ? "s" : ""}`,
      `• Highest Score: ${highestScore}/${maxMarks} (${highestPct}%)`,
      `• Lowest Score: ${lowestScore}/${maxMarks} (${lowestPct}%)`,
      `• Class Average: ${avgScore}/${maxMarks} (${avgPct}%)`,
      `• Pass Rate: ${passRate}% (${passedCount} Passed, ${failedCount} Failed)`
    );
  }

  lines.push(
    ``,
    `🏅 *STUDENT MARKS (Ranked by Score)*`,
    `━━━━━━━━━━━━━━━━━━━━━━`
  );

  if (gradedList.length === 0) {
    lines.push(`_No graded marks recorded yet._`);
  } else {
    gradedList.forEach((item, idx) => {
      let rankPrefix = `${idx + 1}.`;
      if (idx === 0) rankPrefix = `🥇 1.`;
      else if (idx === 1) rankPrefix = `🥈 2.`;
      else if (idx === 2) rankPrefix = `🥉 3.`;

      const admStr = includeAdmn && item.admissionNumber ? ` (${item.admissionNumber})` : "";
      const isPass = item.score >= passingMarks;
      const statusIcon = isPass ? "✓ PASS" : "⚠️ NEEDS IMPROVEMENT";

      const gradeInfo = calcGrade(item.score, item.maxMarks, { passingMarks });
      const grade = gradeInfo.grade || "—";

      lines.push(
        `${rankPrefix} *${item.studentName}*${admStr}`,
        `   └ Marks: *${item.score}/${item.maxMarks}* (*${item.percentageStr}*) | Grade: *${grade}* | ${statusIcon}`
      );
    });
  }

  if (includeAbsent && absentList.length > 0) {
    lines.push(
      ``,
      `⚠️ *ABSENT STUDENTS (${absentList.length})*`
    );
    absentList.forEach((item) => {
      const admStr = includeAdmn && item.admissionNumber ? ` (${item.admissionNumber})` : "";
      lines.push(`• ${item.studentName}${admStr}`);
    });
  }

  lines.push(
    ``,
    `━━━━━━━━━━━━━━━━━━━━━━`,
    `_SUCCESS ACADEMY Continuous Learning Log_`
  );

  return lines.join("\n");
}

/**
 * Generates WhatsApp URL for the ranked exam results message.
 * @param {Object} exam
 * @param {Array} marksList
 * @param {string} [phone=""]
 * @param {Object} [options={}]
 * @param {Object} [studentMap={}]
 * @returns {string}
 */
export function generateExamWhatsAppUrl(exam, marksList = [], phone = "", options = {}, studentMap = {}) {
  const text = generateExamWhatsAppMessage(exam, marksList, options, studentMap);
  const cleanPhone = sanitizeWhatsAppPhone(phone);
  if (cleanPhone) {
    return `https://wa.me/${cleanPhone}?text=${encodeURIComponent(text)}`;
  }
  return `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;
}

