// ==========================================================================
// ATTENDANCE SERVICE — SUPABASE
// Handles session-based attendance management, fast roster marking,
// branch isolation, duplicate prevention, and analytics summaries.
// ==========================================================================

import { TABLES, supabase } from "../config/supabase-config.js";
import {
  createRow,
  updateRowById,
  deleteRowById,
  getRowById,
  toSnakeCase,
  toCamelCase
} from "./supabase-service.js";
import {
  getISTNowIsoTimestamp,
  getISTTodayIso,
  getAcademicYear,
  format12Hour,
  parseTimeToMinutes
} from "../utils/date-time.js";
import { listStudents, getStudent } from "./student-service.js";
import { buildAttendanceReportRows, sanitizeWhatsAppPhone } from "./report-service.js";

export const ATTENDANCE_STATUS = {
  PRESENT: "Present",
  LATE: "Late",
  ABSENT: "Absent"
};

/**
 * Calculates attendance percentage:
 * Formula: ((Present + Late) / Total) * 100
 * @param {number} present 
 * @param {number} late 
 * @param {number} total 
 * @returns {number} Rounded to 1 decimal place (e.g. 93.9)
 */
export function calcAttendancePercentage(present = 0, late = 0, total = 0) {
  const p = Number(present) || 0;
  const l = Number(late) || 0;
  const t = Number(total) || 0;
  if (t <= 0) return 0;
  const pct = ((p + l) / t) * 100;
  return Math.round(pct * 10) / 10;
}

/**
 * Normalizes class string representation (e.g., "Class 10" -> "10")
 * @param {string|number} cls
 * @returns {string}
 */
export function normalizeClass(cls) {
  if (!cls) return "";
  return String(cls).trim().replace(/^class\s*/i, "").trim();
}

/**
 * Formats class into ordinal Standard representation (e.g. "10" -> "10th Standard").
 * Supports standard class numbers, "Class 10", "Plus One", "Plus Two", etc.
 * @param {string|number} cls
 * @returns {string}
 */
export function formatClassStandard(cls) {
  const raw = String(cls || "").trim();
  const lower = raw.toLowerCase();
  if (lower.includes("plus one") || lower.includes("plus 1") || lower.includes("+1")) {
    return "11th Standard";
  }
  if (lower.includes("plus two") || lower.includes("plus 2") || lower.includes("+2")) {
    return "12th Standard";
  }
  const num = parseInt(raw.replace(/\D/g, ""), 10);
  if (!isNaN(num)) {
    const s = ["th", "st", "nd", "rd"];
    const v = num % 100;
    const suffix = s[(v - 20) % 10] || s[v] || s[0];
    return `${num}${suffix} Standard`;
  }
  return raw ? `${raw} Standard` : "10th Standard";
}

/**
 * Returns time of day slot string for a session ("morning class", "afternoon class", "evening class").
 * Accurately determines time slot based on session start time or current Indian Standard Time (IST):
 * - Morning: 12:00 AM – 11:59 AM (< 12:00 PM) -> "morning class"
 * - Afternoon: 12:00 PM – 3:59 PM (< 4:00 PM) -> "afternoon class"
 * - Evening: 4:00 PM onward (>= 4:00 PM) -> "evening class"
 * 
 * @param {string} [startTime] - e.g. "09:00", "09:00:00", "14:30", "04:30 PM"
 * @returns {string} "morning class" | "afternoon class" | "evening class"
 */
export function getTimeSlotDescription(startTime) {
  let mins = null;
  if (startTime) {
    mins = parseTimeToMinutes(startTime);
  }

  // If no startTime or parsing failed, determine by current IST wall-clock time
  if (mins === null) {
    const now = new Date();
    const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
    const istMs = utcMs + 5.5 * 3600000;
    const istDate = new Date(istMs);
    mins = istDate.getHours() * 60 + istDate.getMinutes();
  }

  if (mins < 12 * 60) {
    return "morning class";
  } else if (mins < 16 * 60) {
    return "afternoon class";
  } else {
    return "evening class";
  }
}

/**
 * Generates the WhatsApp absentees announcement message for a session.
 * 
 * Format:
 * Today morning class – 10th Standard absentees🌆
 * (or "Today afternoon class – 10th Standard absentees🌆" / "Today evening class – 10th Standard absentees🌆")
 * 
 * • Student 1
 * • Student 2
 * 
 * 👉 Kindly inform Farook sir about the leave 🙌
 * 
 * @param {Object} session - The session object ({ class, startTime, start_time, ... })
 * @param {Array} absentees - Array of student records or name strings
 * @param {string} [overrideTimeSlot] - Optional explicit time slot (e.g. "morning class", "afternoon class", "evening class")
 * @returns {string}
 */
export function generateSessionAbsenteesWhatsAppMessage(session, absentees = [], overrideTimeSlot = null) {
  const classStandard = formatClassStandard(session?.class || "10");
  const timeSlot = overrideTimeSlot || getTimeSlotDescription(session?.startTime || session?.start_time);

  // Extract student names and sort alphabetically (A-Z)
  const names = (absentees || [])
    .map((s) => {
      if (!s) return "";
      if (typeof s === "string") return s.trim();
      return (s.studentName || s.name || "").trim();
    })
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));

  const listText = names.length > 0
    ? names.map((name) => `• ${name}`).join("\n")
    : "No absentees today! 🎉";

  return `Today ${timeSlot} – ${classStandard} absentees🌆\n\n${listText}\n\n👉 Kindly inform Farook sir about the leave 🙌`;
}

/**
 * Generates a formatted WhatsApp message with student attendance statistics:
 * student name, number of present, number of absent, and attendance percentage.
 *
 * Can format for:
 * 1. An entire class (listing each student in alphabetical or percentage order)
 * 2. An individual student (detailed attendance note)
 *
 * @param {Object} params
 * @param {string} [params.class] - e.g. "10" or "Class 10"
 * @param {string} [params.branch] - "MAN" or "ALP"
 * @param {string} [params.title] - Optional period or session title (e.g. "Academic Year 2026-2027", "Today's Session")
 * @param {Array<Object>} [params.rows] - Array of student stats rows from buildAttendanceReportRows or live roster:
 *   [{ name, admissionNumber, present, absent, attendancePercentage, totalSessions, late, ... }]
 * @param {Object} [params.options]
 * @param {boolean} [params.options.includeSummary=true] - Include class summary header
 * @param {boolean} [params.options.includeAdmn=true] - Include admission numbers
 * @param {string} [params.options.sortBy='alpha'] - 'alpha' (A-Z), 'percent-desc', or 'percent-asc'
 * @returns {string} Formatted WhatsApp message ready to send
 */
export function generateAttendanceStatsWhatsAppMessage({
  class: classVal = "10",
  branch = "MAN",
  title = "",
  rows = [],
  options = {}
} = {}) {
  const {
    includeSummary = true,
    includeAdmn = true,
    sortBy = "alpha"
  } = options;

  // If "all", "all-detailed", "all-overview", or groupByClass is requested, route to class-wise generator
  if (
    classVal === "all" ||
    classVal === "all-detailed" ||
    classVal === "all-overview" ||
    options.groupByClass
  ) {
    return generateClassWiseAttendanceWhatsAppMessage({
      branch,
      title,
      rows,
      options: {
        ...options,
        mode: classVal === "all-overview" ? "overview" : (options.mode || "detailed")
      }
    });
  }

  const classStandard = formatClassStandard(classVal);
  const branchName = branch === "ALP" ? "Alappuzha" : "Mannancherry";

  // Normalize student rows
  const studentRows = (rows || []).map((r) => {
    const name = r.name || r.studentName || "Student";
    const admn = r.admissionNumber || r.admission_number || "";
    const present = Number(r.present ?? r.presentCount ?? (r.status === ATTENDANCE_STATUS.PRESENT ? 1 : 0));
    const absent = Number(r.absent ?? r.absentCount ?? (r.status === ATTENDANCE_STATUS.ABSENT ? 1 : 0));
    const late = Number(r.late ?? r.lateCount ?? (r.status === ATTENDANCE_STATUS.LATE ? 1 : 0));

    // Percentage
    let pct = 0;
    if (r.attendancePercentage !== undefined && r.attendancePercentage !== null) {
      pct = Number(r.attendancePercentage);
    } else {
      const tot = Number(r.totalSessions ?? (present + absent + late));
      pct = tot > 0 ? Math.round(((present + late) / tot) * 1000) / 10 : 0;
    }

    return {
      name: String(name).trim(),
      admissionNumber: String(admn).trim(),
      present,
      absent,
      late,
      percentage: pct,
      percentageStr: `${pct.toFixed(1)}%`
    };
  });

  // Sort rows based on option
  if (sortBy === "percent-desc") {
    studentRows.sort((a, b) => b.percentage - a.percentage || a.name.localeCompare(b.name));
  } else if (sortBy === "percent-asc") {
    studentRows.sort((a, b) => a.percentage - b.percentage || a.name.localeCompare(b.name));
  } else {
    // Default alphabetical A-Z
    studentRows.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  }

  // Summary statistics
  const totalCount = studentRows.length;
  let totalPctSum = 0;

  studentRows.forEach((s) => {
    totalPctSum += s.percentage;
  });

  const avgPct = totalCount > 0 ? (totalPctSum / totalCount).toFixed(1) : "0.0";

  // Build message lines
  const lines = [
    `📊 *SUCCESS ACADEMY — ATTENDANCE REPORT*`,
    `━━━━━━━━━━━━━━━━━━━━━━`,
    `🏫 *Class:* ${classStandard} (${branchName} Branch)`
  ];

  if (title) {
    lines.push(`📅 *Period / Session:* ${title}`);
  }

  if (includeSummary && totalCount > 0) {
    lines.push(
      `👥 *Total Students:* ${totalCount}`,
      `🎯 *Class Average Attendance:* *${avgPct}%*`
    );
  }

  lines.push(
    ``,
    `📋 *STUDENT ATTENDANCE DETAILS:*`,
    `━━━━━━━━━━━━━━━━━━━━━━`
  );

  if (studentRows.length === 0) {
    lines.push(`_No attendance records found._`);
  } else {
    studentRows.forEach((item, idx) => {
      const admnStr = includeAdmn && item.admissionNumber ? ` (${item.admissionNumber})` : "";
      lines.push(
        `${idx + 1}. *${item.name}*${admnStr}`,
        `   └ Present: *${item.present}* | Absent: *${item.absent}* | Attendance: *${item.percentageStr}*`
      );
    });
  }

  lines.push(
    ``,
    `━━━━━━━━━━━━━━━━━━━━━━`,
    `_SUCCESS Learning Log Academic System_`
  );

  return lines.join("\n");
}

/**
 * Generates a formatted WhatsApp message grouping attendance statistics class-by-class.
 * Under each class, lists each student with:
 * name, no of present, no of absent, and percentage.
 *
 * @param {Object} params
 * @param {string} [params.branch='MAN'] - 'MAN' or 'ALP'
 * @param {string} [params.title=''] - Period title e.g. "All Sessions to Date"
 * @param {Array<Object>} [params.rows=[]] - All student rows across classes with { name, class, present, absent, attendancePercentage, ... }
 * @param {Object} [params.options={}] - { includeSummary, includeAdmn, sortBy, mode: 'detailed'|'overview' }
 * @returns {string} Formatted WhatsApp message ready to send
 */
export function generateClassWiseAttendanceWhatsAppMessage({
  branch = "MAN",
  title = "",
  rows = [],
  options = {}
} = {}) {
  const {
    includeSummary = true,
    includeAdmn = true,
    sortBy = "alpha",
    mode = "detailed" // 'detailed' (shows student list per class) or 'overview' (shows class summary stats only)
  } = options;

  const branchName = branch === "ALP" ? "Alappuzha" : "Mannancherry";

  // Natural order of classes
  const CLASS_ORDER = ["10", "9", "8", "7", "6", "5", "11 Science", "11 Commerce", "12 Science", "12 Commerce"];

  // Group rows by normalized class
  const classMap = {};
  (rows || []).forEach((r) => {
    const rawClass = r.class || "Other";
    const c = normalizeClass(rawClass);
    if (!classMap[c]) classMap[c] = [];
    classMap[c].push(r);
  });

  // Sort classes by CLASS_ORDER
  const sortedClasses = Object.keys(classMap).sort((a, b) => {
    const idxA = CLASS_ORDER.indexOf(a);
    const idxB = CLASS_ORDER.indexOf(b);
    if (idxA !== -1 && idxB !== -1) return idxA - idxB;
    if (idxA !== -1) return -1;
    if (idxB !== -1) return 1;
    return a.localeCompare(b);
  });

  // Calculate overall center stats
  const totalStudents = (rows || []).length;
  let centerPctSum = 0;
  (rows || []).forEach((r) => {
    centerPctSum += Number(r.attendancePercentage ?? 0);
  });
  const centerAvgPct = totalStudents > 0 ? (centerPctSum / totalStudents).toFixed(1) : "0.0";

  const lines = [
    `📊 *SUCCESS ACADEMY — CLASS-WISE ATTENDANCE REPORT*`,
    `━━━━━━━━━━━━━━━━━━━━━━`,
    `🏢 *Center:* ${branchName} Campus`
  ];

  if (title) {
    lines.push(`📅 *Period:* ${title}`);
  }

  if (includeSummary && totalStudents > 0) {
    lines.push(
      `👥 *Total Enrolled Students:* ${totalStudents}`,
      `🎯 *Center-Wide Average:* *${centerAvgPct}%*`
    );
  }

  if (sortedClasses.length === 0) {
    lines.push(``, `_No student attendance records available._`);
    lines.push(``, `━━━━━━━━━━━━━━━━━━━━━━`, `_SUCCESS Learning Log Academic System_`);
    return lines.join("\n");
  }

  if (mode === "overview") {
    // High-level overview: Class name, student count, avg attendance %
    lines.push(
      ``,
      `📋 *CLASS-WISE SUMMARY:*`,
      `━━━━━━━━━━━━━━━━━━━━━━`
    );

    sortedClasses.forEach((cls) => {
      const classRows = classMap[cls];
      const classStd = formatClassStandard(cls);
      const count = classRows.length;
      let pSum = 0;
      let aSum = 0;
      let pctSum = 0;

      classRows.forEach((r) => {
        pSum += Number(r.present ?? 0);
        aSum += Number(r.absent ?? 0);
        pctSum += Number(r.attendancePercentage ?? 0);
      });
      const avg = count > 0 ? (pctSum / count).toFixed(1) : "0.0";

      lines.push(`• *${classStd}:* ${count} Students | Avg: *${avg}%* (Present: ${pSum}, Absent: ${aSum})`);
    });
  } else {
    // Detailed mode: Class header + student-by-student breakdown with name, present, absent, percentage
    sortedClasses.forEach((cls) => {
      const classRows = classMap[cls];
      const classStd = formatClassStandard(cls);
      const count = classRows.length;
      let pctSum = 0;
      classRows.forEach((r) => {
        pctSum += Number(r.attendancePercentage ?? 0);
      });
      const avg = count > 0 ? (pctSum / count).toFixed(1) : "0.0";

      lines.push(
        ``,
        `━━━━━━━━━━━━━━━━━━━━━━`,
        `🏫 *${classStd.toUpperCase()}* (${count} Students • Avg: *${avg}%*)`,
        `━━━━━━━━━━━━━━━━━━━━━━`
      );

      // Sort students inside class
      const sortedStudents = [...classRows].sort((a, b) => {
        if (sortBy === "percent-desc") return (b.attendancePercentage ?? 0) - (a.attendancePercentage ?? 0) || (a.name || "").localeCompare(b.name || "");
        if (sortBy === "percent-asc") return (a.attendancePercentage ?? 0) - (b.attendancePercentage ?? 0) || (a.name || "").localeCompare(b.name || "");
        return (a.name || "").localeCompare(b.name || "", undefined, { sensitivity: "base" });
      });

      sortedStudents.forEach((st, idx) => {
        const admnStr = includeAdmn && st.admissionNumber ? ` (${st.admissionNumber})` : "";
        const present = Number(st.present ?? 0);
        const absent = Number(st.absent ?? 0);
        const pct = st.attendancePercentage !== undefined ? Number(st.attendancePercentage).toFixed(1) : "0.0";

        lines.push(
          `${idx + 1}. *${st.name}*${admnStr}`,
          `   └ Present: *${present}* | Absent: *${absent}* | Attendance: *${pct}%*`
        );
      });
    });
  }

  lines.push(
    ``,
    `━━━━━━━━━━━━━━━━━━━━━━`,
    `_SUCCESS Learning Log Academic System_`
  );

  return lines.join("\n");
}

/**
 * Generates an individual student's attendance WhatsApp message for parents.
 * Contains student name, present count, absent count, and percentage.
 *
 * @param {Object} student - { name, admissionNumber, class, branch, parentName, present, absent, attendancePercentage, totalSessions }
 * @returns {string}
 */
export function generateSingleStudentAttendanceWhatsAppMessage(student) {
  const name = student?.name || student?.studentName || "Student";
  const parentName = student?.parentName || student?.parent_name || "";
  const greeting = parentName ? `Dear ${parentName},` : "Dear Parent,";
  const classStandard = formatClassStandard(student?.class || "10");
  const branch = student?.branch || "MAN";
  const branchName = branch === "ALP" ? "Alappuzha" : "Mannancherry";

  const present = Number(student?.present ?? (student?.status === ATTENDANCE_STATUS.PRESENT ? 1 : 0));
  const absent = Number(student?.absent ?? (student?.status === ATTENDANCE_STATUS.ABSENT ? 1 : 0));
  const late = Number(student?.late ?? (student?.status === ATTENDANCE_STATUS.LATE ? 1 : 0));

  let pctVal = 0;
  if (student?.attendancePercentage !== undefined && student?.attendancePercentage !== null) {
    pctVal = Number(student.attendancePercentage);
  } else {
    const tot = Number(student?.totalSessions ?? (present + absent + late));
    pctVal = tot > 0 ? Math.round(((present + late) / tot) * 1000) / 10 : 0;
  }
  const pct = pctVal.toFixed(1);
  const total = Number(student?.totalSessions ?? (present + absent + late));

  return [
    `🎓 *SUCCESS ACADEMY — ATTENDANCE UPDATE*`,
    `━━━━━━━━━━━━━━━━━━━━━━`,
    `${greeting}`,
    ``,
    `Here is the official attendance summary for *${name}* (${classStandard} • ${branchName} Campus):`,
    ``,
    `📅 *Total Sessions Held:* ${total}`,
    `✅ *No. of Present:* *${present}*`,
    `❌ *No. of Absent:* *${absent}*`,
    `📈 *Attendance Rate:* *${pct}%*`,
    ``,
    `Regular attendance is essential for strong academic progress. Please feel free to reach out to SUCCESS ACADEMY for any questions.`,
    ``,
    `━━━━━━━━━━━━━━━━━━━━━━`,
    `_SUCCESS Learning Log Academic System_`
  ].join("\n");
}

/**
 * Generates a WhatsApp URL for attendance statistics.
 *
 * @param {Object} params - Same as generateAttendanceStatsWhatsAppMessage
 * @param {string} [phone] - Optional phone number to direct message
 * @returns {string} URL to open WhatsApp
 */
export function generateAttendanceStatsWhatsAppUrl(params = {}, phone = "") {
  const text = generateAttendanceStatsWhatsAppMessage(params);
  const cleanPhone = sanitizeWhatsAppPhone(phone);
  if (cleanPhone) {
    return `https://wa.me/${cleanPhone}?text=${encodeURIComponent(text)}`;
  }
  return `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;
}

/**
 * Creates a new attendance session.
 * @param {Object} sessionData
 * @param {string} sessionData.branch - 'MAN', 'ALP', etc.
 * @param {string} sessionData.class - e.g. "10" or "Class 10"
 * @param {string} sessionData.date - "YYYY-MM-DD"
 * @param {string} sessionData.startTime - e.g. "09:00" or "09:00 AM"
 * @param {string} [sessionData.endTime] - e.g. "10:30"
 * @param {string} [sessionData.title] - e.g. "Mathematics", "Science"
 * @param {string} [sessionData.academicYear] - e.g. "2026-2027"
 * @param {string} [sessionData.createdBy] - Admin user UID
 * @returns {Promise<string>} Session ID
 */
export async function createAttendanceSession(sessionData) {
  const branch = String(sessionData.branch || "").trim().toUpperCase();
  const cls = normalizeClass(sessionData.class);
  const date = sessionData.date || getISTTodayIso();
  const startTime = String(sessionData.startTime || "").trim();
  const endTime = String(sessionData.endTime || "").trim();

  if (!branch) throw new Error("Branch is required.");
  if (!cls) throw new Error("Class is required.");
  if (!date) throw new Error("Date is required.");
  if (!startTime) throw new Error("Session start time is required.");

  const startMin = parseTimeToMinutes(startTime);
  const endMin = parseTimeToMinutes(endTime);
  if (startMin !== null && endMin !== null && endMin <= startMin) {
    throw new Error("End time must be after start time.");
  } else if (endTime && endTime <= startTime) {
    throw new Error("End time must be after start time.");
  }

  const now = getISTNowIsoTimestamp();
  const payload = {
    branch,
    class: cls,
    date,
    startTime,
    endTime: endTime || "",
    title: sessionData.title || `Class ${cls}`,
    academicYear: sessionData.academicYear || getAcademicYear(date),
    createdBy: sessionData.createdBy || null,
    createdAt: now,
    updatedAt: now
  };

  return createRow(TABLES.ATTENDANCE_SESSIONS, payload);
}

/**
 * Updates an existing attendance session.
 * @param {string} id - Session ID
 * @param {Object} sessionData
 */
export async function updateAttendanceSession(id, sessionData) {
  if (!id) throw new Error("Session ID is required.");

  const existing = await getAttendanceSession(id);
  if (!existing) {
    throw new Error(`Attendance session "${id}" not found.`);
  }

  const newClass = sessionData.class !== undefined ? normalizeClass(sessionData.class) : normalizeClass(existing.class);
  const newBranch = sessionData.branch !== undefined ? String(sessionData.branch).trim().toUpperCase() : String(existing.branch).trim().toUpperCase();

  const classChanged = newClass !== normalizeClass(existing.class);
  const branchChanged = newBranch !== String(existing.branch).trim().toUpperCase();

  // Block changing class or branch when records already exist
  if (classChanged || branchChanged) {
    const { count, error } = await supabase
      .from(TABLES.ATTENDANCE_RECORDS)
      .select("id", { count: "exact", head: true })
      .eq("session_id", id);

    if (error) {
      console.warn("Could not check existing records:", error);
    } else if (count && count > 0) {
      throw new Error("Cannot change class or branch of an attendance session that already has attendance records.");
    }
  }

  const startTime = sessionData.startTime !== undefined ? String(sessionData.startTime).trim() : existing.startTime;
  const endTime = sessionData.endTime !== undefined ? String(sessionData.endTime).trim() : existing.endTime;

  const startMin = parseTimeToMinutes(startTime);
  const endMin = parseTimeToMinutes(endTime);
  if (startMin !== null && endMin !== null && endMin <= startMin) {
    throw new Error("End time must be after start time.");
  } else if (endTime && startTime && endTime <= startTime) {
    throw new Error("End time must be after start time.");
  }

  const updates = { ...sessionData };
  if (updates.class) updates.class = normalizeClass(updates.class);
  if (updates.branch) updates.branch = String(updates.branch).trim().toUpperCase();
  updates.updatedAt = getISTNowIsoTimestamp();

  return updateRowById(TABLES.ATTENDANCE_SESSIONS, id, updates);
}

/**
 * Deletes an attendance session and its corresponding attendance records.
 * @param {string} id - Session ID
 */
export async function deleteAttendanceSession(id) {
  if (!id) throw new Error("Session ID is required.");
  try {
    await supabase
      .from(TABLES.ATTENDANCE_RECORDS)
      .delete()
      .eq("session_id", id);
  } catch (err) {
    console.warn("Could not delete child attendance records:", err);
  }
  return deleteRowById(TABLES.ATTENDANCE_SESSIONS, id);
}

/**
 * Retrieves an attendance session by ID.
 * @param {string} id - Session ID
 * @returns {Promise<Object|null>}
 */
export async function getAttendanceSession(id) {
  if (!id) return null;
  return getRowById(TABLES.ATTENDANCE_SESSIONS, id);
}

/**
 * Lists attendance sessions with filters.
 * @param {Object} [filters]
 * @param {string} [filters.branch]
 * @param {string} [filters.class]
 * @param {string} [filters.date]
 * @param {string} [filters.startDate]
 * @param {string} [filters.endDate]
 * @param {string} [filters.academicYear]
 * @param {string} [filters.search]
 * @returns {Promise<Array<Object>>}
 */
export async function listAttendanceSessions(filters = {}) {
  let query = supabase
    .from(TABLES.ATTENDANCE_SESSIONS)
    .select("*")
    .order("date", { ascending: false })
    .order("start_time", { ascending: true });

  if (filters.branch && filters.branch !== "ALL") {
    query = query.eq("branch", String(filters.branch).trim().toUpperCase());
  }
  if (filters.class) {
    const rawCls = normalizeClass(filters.class);
    query = query.in("class", [rawCls, `Class ${rawCls}`]);
  }
  if (filters.date) {
    query = query.eq("date", filters.date);
  }
  if (filters.startDate) {
    query = query.gte("date", filters.startDate);
  }
  if (filters.endDate) {
    query = query.lte("date", filters.endDate);
  }
  if (filters.academicYear) {
    query = query.eq("academic_year", filters.academicYear);
  }

  const { data, error } = await query;
  if (error) {
    console.error("Error listing attendance sessions:", error);
    return [];
  }

  let list = (data || []).map(toCamelCase);

  if (filters.search) {
    const s = filters.search.toLowerCase();
    list = list.filter((sess) =>
      (sess.title && sess.title.toLowerCase().includes(s)) ||
      (sess.class && sess.class.toLowerCase().includes(s))
    );
  }

  return list;
}

/**
 * Retrieves the full attendance roster for a session,
 * joining all active students for that class/branch and their existing status.
 * @param {string} sessionId
 * @returns {Promise<{ session: Object, roster: Array<Object>, summary: Object }>}
 */
export async function getSessionAttendance(sessionId) {
  if (!sessionId) throw new Error("Session ID is required.");

  const session = await getAttendanceSession(sessionId);
  if (!session) throw new Error("Attendance session not found.");

  // Fetch all students for the session's class and branch
  const students = await listStudents({
    branch: session.branch,
    class: session.class
  });

  // Fetch recorded attendance rows for this session
  const { data: recordRows, error } = await supabase
    .from(TABLES.ATTENDANCE_RECORDS)
    .select("*")
    .eq("session_id", sessionId);

  if (error) {
    console.error("Error fetching session attendance records:", error);
    throw new Error(error.message);
  }

  const recordMap = new Map();
  (recordRows || []).forEach((r) => {
    recordMap.set(r.student_id, toCamelCase(r));
  });

  // Merge student info with attendance record
  let presentCount = 0;
  let lateCount = 0;
  let absentCount = 0;

  const roster = students.map((st) => {
    const rec = recordMap.get(st.id);
    const status = rec ? rec.status : null; // null if unrecorded
    if (status === ATTENDANCE_STATUS.PRESENT) presentCount++;
    else if (status === ATTENDANCE_STATUS.LATE) lateCount++;
    else if (status === ATTENDANCE_STATUS.ABSENT) absentCount++;

    return {
      studentId: st.id,
      admissionNumber: st.admissionNumber,
      name: st.name,
      class: st.class,
      branch: st.branch,
      phone: st.phone,
      recordId: rec ? rec.id : null,
      status: status,
      remarks: rec ? (rec.remarks || "") : "",
      markedAt: rec ? rec.markedAt : null,
      markedBy: rec ? rec.markedBy : null
    };
  });

  // Sort roster alphabetically by student name
  roster.sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));

  const totalMarked = presentCount + lateCount + absentCount;
  const attendanceRate = students.length > 0
    ? calcAttendancePercentage(presentCount, lateCount, students.length)
    : 0;

  return {
    session,
    roster,
    summary: {
      totalStudents: students.length,
      totalMarked,
      present: presentCount,
      late: lateCount,
      absent: absentCount,
      attended: presentCount + lateCount,
      attendanceRate
    }
  };
}

/**
 * Bulk marks or updates attendance for a session.
 * Uses database unique constraint UNIQUE(session_id, student_id) for safe upsert.
 * @param {string} sessionId
 * @param {Array<{ studentId: string, status: string, remarks?: string }>} records
 * @param {string} [markedBy] - UID of the admin user marking attendance
 * @returns {Promise<boolean>}
 */
export async function markAttendance(sessionId, records, markedBy = null) {
  if (!sessionId) throw new Error("Session ID is required.");
  if (!Array.isArray(records) || records.length === 0) {
    return true;
  }

  const session = await getAttendanceSession(sessionId);
  if (!session) {
    throw new Error(`Attendance session "${sessionId}" not found.`);
  }

  const validStatuses = new Set([
    ATTENDANCE_STATUS.PRESENT,
    ATTENDANCE_STATUS.LATE,
    ATTENDANCE_STATUS.ABSENT
  ]);

  const candidateRecords = records.filter((r) => r.studentId && validStatuses.has(r.status));
  if (candidateRecords.length === 0) {
    throw new Error("No valid attendance records provided.");
  }

  // Verify that every student belongs to the session's branch and class
  const studentIds = candidateRecords.map((r) => r.studentId);
  const sessionClassNorm = normalizeClass(session.class);
  const sessionBranchNorm = String(session.branch).trim().toUpperCase();

  const { data: dbStudents, error: stdErr } = await supabase
    .from(TABLES.STUDENTS)
    .select("id, name, class, branch, admission_number")
    .in("id", studentIds);

  if (stdErr) {
    throw new Error(`Failed to verify student roster: ${stdErr.message}`);
  }

  const studentMap = new Map((dbStudents || []).map((s) => [s.id, s]));
  const invalidStudents = [];

  for (const sId of studentIds) {
    const s = studentMap.get(sId);
    if (!s) {
      invalidStudents.push(`ID ${sId} (student not found)`);
    } else {
      const sClassNorm = normalizeClass(s.class);
      const sBranchNorm = String(s.branch).trim().toUpperCase();
      if (sClassNorm !== sessionClassNorm || sBranchNorm !== sessionBranchNorm) {
        invalidStudents.push(
          `${s.name || "Student"} [${s.admission_number || sId}] is in Class ${sClassNorm} (${sBranchNorm})`
        );
      }
    }
  }

  if (invalidStudents.length > 0) {
    throw new Error(
      `Cannot mark attendance: one or more students do not belong to Class ${sessionClassNorm} (${sessionBranchNorm}): ${invalidStudents.join("; ")}`
    );
  }

  const now = getISTNowIsoTimestamp();
  const dbRows = candidateRecords.map((r) => ({
    session_id: sessionId,
    student_id: r.studentId,
    status: r.status,
    remarks: String(r.remarks || "").trim(),
    marked_by: markedBy,
    marked_at: now,
    updated_at: now
  }));

  // Supabase upsert on conflict (session_id, student_id)
  const { error } = await supabase
    .from(TABLES.ATTENDANCE_RECORDS)
    .upsert(dbRows, { onConflict: "session_id,student_id" });

  if (error) {
    console.error("Error saving attendance records:", error);
    throw new Error(`Failed to save attendance: ${error.message}`);
  }

  return true;
}

/**
 * Quick action to mark all given students as Present for a session.
 * @param {string} sessionId
 * @param {Array<string>} studentIds
 * @param {string} [markedBy]
 */
export async function markAllPresent(sessionId, studentIds, markedBy = null) {
  const records = studentIds.map((id) => ({
    studentId: id,
    status: ATTENDANCE_STATUS.PRESENT,
    remarks: ""
  }));
  return markAttendance(sessionId, records, markedBy);
}

/**
 * Quick action to mark all given students as Absent for a session.
 * @param {string} sessionId
 * @param {Array<string>} studentIds
 * @param {string} [markedBy]
 */
export async function markAllAbsent(sessionId, studentIds, markedBy = null) {
  const records = studentIds.map((id) => ({
    studentId: id,
    status: ATTENDANCE_STATUS.ABSENT,
    remarks: ""
  }));
  return markAttendance(sessionId, records, markedBy);
}

/**
 * Compatibility alias for markAttendance when called with a flat records list.
 * @param {Array<Object>} records - [{ sessionId, studentId, status, ... }]
 * @param {string} [markedBy]
 */
export async function saveAttendanceRecords(records, markedBy = null) {
  if (!Array.isArray(records) || records.length === 0) return true;
  const sessionId = records[0]?.sessionId || records[0]?.session_id;
  if (!sessionId) throw new Error("Session ID is required to save attendance records.");
  return markAttendance(sessionId, records, markedBy);
}

/**
 * Updates a single attendance record.
 * @param {string} recordId
 * @param {Object} updates - { status, remarks, markedBy }
 */
export async function updateAttendanceRecord(recordId, updates) {
  if (!recordId) throw new Error("Record ID is required.");
  const payload = {
    ...updates,
    updatedAt: getISTNowIsoTimestamp()
  };
  return updateRowById(TABLES.ATTENDANCE_RECORDS, recordId, payload);
}

/**
 * Retrieves all attendance records for a specific student,
 * joined with the corresponding session metadata.
 * @param {string} studentId
 * @param {Object} [filters]
 * @param {string} [filters.startDate]
 * @param {string} [filters.endDate]
 * @param {string} [filters.academicYear]
 * @returns {Promise<Array<Object>>}
 */
export async function getStudentAttendance(studentId, filters = {}) {
  if (!studentId) return [];

    let query = supabase
    .from(TABLES.ATTENDANCE_RECORDS)
    .select(`
      id,
      session_id,
      student_id,
      status,
      remarks,
      marked_at,
      updated_at,
      attendance_sessions (
        id,
        branch,
        class,
        date,
        start_time,
        end_time,
        title,
        academic_year
      )
    `)
    .eq("student_id", studentId)
    .order("marked_at", { ascending: false });

  if (filters.startDate) {
    query = query.gte("attendance_sessions.date", filters.startDate);
  }
  if (filters.endDate) {
    query = query.lte("attendance_sessions.date", filters.endDate);
  }
  if (filters.academicYear) {
    query = query.eq("attendance_sessions.academic_year", filters.academicYear);
  }

  const { data, error } = await query;
  if (error) {
    console.error("Error fetching student attendance:", error);
    return [];
  }

  let list = (data || []).map((row) => {
    const session = toCamelCase(row.attendance_sessions) || {};
    return {
      recordId: row.id,
      sessionId: row.session_id,
      studentId: row.student_id,
      status: row.status,
      remarks: row.remarks || "",
      markedAt: row.marked_at,
      date: session.date || "",
      startTime: session.startTime || "",
      endTime: session.endTime || "",
      formattedTime: session.startTime ? format12Hour(session.startTime) : "—",
      title: session.title || "Class Session",
      class: session.class || "",
      branch: session.branch || "",
      academicYear: session.academicYear || ""
    };
  });

  // Apply filters if passed
  if (filters.startDate) {
    list = list.filter((r) => r.date >= filters.startDate);
  }
  if (filters.endDate) {
    list = list.filter((r) => r.date <= filters.endDate);
  }
  if (filters.academicYear) {
    list = list.filter((r) => r.academicYear === filters.academicYear);
  }

  // Sort by session date descending, then startTime descending
  list.sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    return (b.startTime || "").localeCompare(a.startTime || "");
  });

  return list;
}

/**
 * Calculates a summary of attendance statistics for a single student.
 * @param {string} studentId
 * @param {Object} [dateRange]
 * @returns {Promise<{ totalSessions: number, present: number, late: number, absent: number, attended: number, percentage: number }>}
 */
export async function getStudentAttendanceSummary(studentId, dateRange = {}) {
  const student = await getStudent(studentId);
  if (!student) throw new Error("Student not found.");

  // Count total sessions held for this student's class and branch in the date range
  const sessions = await listAttendanceSessions({
    class: student.class,
    branch: student.branch,
    startDate: dateRange.startDate,
    endDate: dateRange.endDate
  });
  const totalSessions = sessions.length;

  const records = await getStudentAttendance(studentId, dateRange);

  let present = 0;
  let late = 0;
  let absent = 0;

  records.forEach((r) => {
    if (r.status === ATTENDANCE_STATUS.PRESENT) present++;
    else if (r.status === ATTENDANCE_STATUS.LATE) late++;
    else if (r.status === ATTENDANCE_STATUS.ABSENT) absent++;
  });

  const marked = present + late + absent;
  const unmarked = Math.max(0, totalSessions - marked);
  const attended = present + late;
  const percentage = totalSessions > 0 ? calcAttendancePercentage(present, late, totalSessions) : 0;

  return {
    totalSessions,
    present,
    late,
    absent,
    unmarked,
    attended,
    percentage
  };
}

/**
 * Calculates attendance summary for a class & branch over an optional date range.
 * @param {string} classId
 * @param {string} branch
 * @param {Object} [dateRange]
 * @returns {Promise<{ totalSessions: number, totalSlots: number, present: number, late: number, absent: number, attendanceRate: number }>}
 */
export async function getClassAttendanceSummary(classId, branch, dateRange = {}) {
  const branchFilter = (!branch || branch === "ALL") ? null : branch;

  // Try server-side aggregation RPC
  try {
    const { data, error } = await supabase.rpc("get_attendance_summary", {
      p_branch: branchFilter,
      p_class: classId || null,
      p_start_date: dateRange.startDate || null,
      p_end_date: dateRange.endDate || null
    });
    if (!error && data && data.length > 0) {
      const row = data[0];
      return {
        totalSessions: Number(row.sessions_count || 0),
        totalSlots: Number(row.total_records || 0),
        present: Number(row.present_count || 0),
        late: Number(row.late_count || 0),
        absent: Number(row.absent_count || 0),
        attended: Number(row.attended_count || 0),
        attendanceRate: Number(row.attendance_rate || 0)
      };
    }
  } catch (e) {
    console.warn("RPC get_attendance_summary fallback for class summary:", e);
  }

  const sessions = await listAttendanceSessions({
    class: classId,
    branch: branchFilter,
    startDate: dateRange.startDate,
    endDate: dateRange.endDate
  });

  if (sessions.length === 0) {
    return {
      totalSessions: 0,
      totalSlots: 0,
      present: 0,
      late: 0,
      absent: 0,
      attendanceRate: 0
    };
  }

  const sessionIds = sessions.map((s) => s.id);
  const { data: records, error } = await supabase
    .from(TABLES.ATTENDANCE_RECORDS)
    .select("status")
    .in("session_id", sessionIds);

  if (error) {
    console.error("Error calculating class attendance summary:", error);
    return {
      totalSessions: sessions.length,
      totalSlots: 0,
      present: 0,
      late: 0,
      absent: 0,
      attendanceRate: 0
    };
  }

  let present = 0;
  let late = 0;
  let absent = 0;

  (records || []).forEach((r) => {
    if (r.status === ATTENDANCE_STATUS.PRESENT) present++;
    else if (r.status === ATTENDANCE_STATUS.LATE) late++;
    else if (r.status === ATTENDANCE_STATUS.ABSENT) absent++;
  });

  const totalSlots = (records || []).length;
  const attendanceRate = totalSlots > 0
    ? calcAttendancePercentage(present, late, totalSlots)
    : 0;

  return {
    totalSessions: sessions.length,
    totalSlots,
    present,
    late,
    absent,
    attended: present + late,
    attendanceRate
  };
}

/**
 * Gets today's attendance summary for a branch (used by admin dashboard).
 * @param {string} branch
 * @param {string} [todayIso]
 * @returns {Promise<{ sessionsCount: number, presentCount: number, lateCount: number, absentCount: number, attendanceRate: number }>}
 */
export async function getTodayAttendanceSummary(branch, todayIso = getISTTodayIso()) {
  const branchFilter = (!branch || branch === "ALL") ? null : branch;

  // Try server-side aggregation RPC
  try {
    const { data, error } = await supabase.rpc("get_attendance_summary", {
      p_branch: branchFilter,
      p_class: null,
      p_start_date: todayIso,
      p_end_date: todayIso
    });
    if (!error && data && data.length > 0) {
      const row = data[0];
      return {
        sessionsCount: Number(row.sessions_count || 0),
        presentCount: Number(row.present_count || 0),
        lateCount: Number(row.late_count || 0),
        absentCount: Number(row.absent_count || 0),
        attendanceRate: Number(row.attendance_rate || 0)
      };
    }
  } catch (e) {
    console.warn("RPC get_attendance_summary fallback for today summary:", e);
  }

  const sessions = await listAttendanceSessions({
    branch: branchFilter,
    date: todayIso
  });

  if (!sessions || sessions.length === 0) {
    return {
      sessionsCount: 0,
      presentCount: 0,
      lateCount: 0,
      absentCount: 0,
      attendanceRate: 0
    };
  }

  const sessionIds = sessions.map((s) => s.id);
  const { data: records, error } = await supabase
    .from(TABLES.ATTENDANCE_RECORDS)
    .select("status")
    .in("session_id", sessionIds);

  if (error) {
    console.error("Error fetching today's attendance records:", error);
    return {
      sessionsCount: sessions.length,
      presentCount: 0,
      lateCount: 0,
      absentCount: 0,
      attendanceRate: 0
    };
  }

  let presentCount = 0;
  let lateCount = 0;
  let absentCount = 0;

  (records || []).forEach((r) => {
    if (r.status === ATTENDANCE_STATUS.PRESENT) presentCount++;
    else if (r.status === ATTENDANCE_STATUS.LATE) lateCount++;
    else if (r.status === ATTENDANCE_STATUS.ABSENT) absentCount++;
  });

  const total = presentCount + lateCount + absentCount;
  const attendanceRate = total > 0
    ? calcAttendancePercentage(presentCount, lateCount, total)
    : 0;

  return {
    sessionsCount: sessions.length,
    presentCount,
    lateCount,
    absentCount,
    attendanceRate
  };
}

/**
 * Fetches attendance report data for admin reporting.
 * @param {Object} [filters]
 * @param {string} [filters.branch]
 * @param {string} [filters.class]
 * @param {string} [filters.startDate]
 * @param {string} [filters.endDate]
 * @returns {Promise<{ rows: Array<Object>, totalSessions: number, totalStudents: number }>}
 */
export async function getAttendanceReport(filters = {}) {
  const branchFilter = (!filters.branch || filters.branch === "ALL") ? null : filters.branch;
  const classFilter = filters.class || null;

  // 1. Fetch students for branch & class
  const studentFilters = {};
  if (branchFilter) studentFilters.branch = branchFilter;
  if (classFilter) studentFilters.class = classFilter;
  const students = await listStudents(studentFilters);

  if (!students || students.length === 0) {
    return { rows: [], totalSessions: 0, totalStudents: 0 };
  }

  // 2. Fetch sessions in the date range
  const sessionFilters = {};
  if (branchFilter) sessionFilters.branch = branchFilter;
  if (classFilter) sessionFilters.class = classFilter;
  if (filters.startDate) sessionFilters.startDate = filters.startDate;
  if (filters.endDate) sessionFilters.endDate = filters.endDate;

  const sessions = await listAttendanceSessions(sessionFilters);

  if (!sessions || sessions.length === 0) {
    const rows = buildAttendanceReportRows(students, {}, 0);
    return { rows, totalSessions: 0, totalStudents: students.length };
  }

  // 3. Count sessions by class
  const totalSessionsMap = {};
  sessions.forEach((s) => {
    const c = normalizeClass(s.class);
    totalSessionsMap[c] = (totalSessionsMap[c] || 0) + 1;
  });

  // 4. Fetch attendance records for these sessions
  const sessionIds = sessions.map((s) => s.id);
  const attendanceByStudentId = {};

  for (let i = 0; i < sessionIds.length; i += 200) {
    const chunk = sessionIds.slice(i, i + 200);
    const { data: records, error } = await supabase
      .from(TABLES.ATTENDANCE_RECORDS)
      .select("id, session_id, student_id, status, remarks")
      .in("session_id", chunk);

    if (error) {
      console.error("Error fetching attendance records for report:", error);
    } else if (records) {
      records.forEach((r) => {
        if (!attendanceByStudentId[r.student_id]) {
          attendanceByStudentId[r.student_id] = [];
        }
        attendanceByStudentId[r.student_id].push({
          id: r.id,
          sessionId: r.session_id,
          status: r.status,
          remarks: r.remarks
        });
      });
    }
  }

  const rows = buildAttendanceReportRows(
    students,
    attendanceByStudentId,
    classFilter ? sessions.length : totalSessionsMap
  );

  return {
    rows,
    totalSessions: sessions.length,
    totalStudents: students.length
  };
}
