// ==========================================================================
// TEACHER SERVICE — SUPABASE
// Handles Teacher Master Management, Teacher Diary / Class Log Tracking,
// Duration Calculation, Analytics & CSV Export.
// ==========================================================================

import { SUPABASE_URL, SUPABASE_ANON_KEY, TABLES, supabase, createClient } from "../config/supabase-config.js";
import {
  createRow,
  updateRowById,
  deleteRowById,
  getRowById,
  toSnakeCase,
  toCamelCase
} from "./supabase-service.js";
import { parseTimeToMinutes, getISTTodayIso, getAcademicYear } from "../utils/date-time.js";
import { sanitizeCsvValue } from "./report-service.js";

export const TEACHER_STATUS = {
  ACTIVE: "Active",
  INACTIVE: "Inactive"
};

/**
 * Calculates duration in minutes given start and end time strings.
 * Supports "HH:MM" (24h) and "hh:mm AM/PM" (12h).
 * If end time is not provided or invalid, returns 0.
 * @param {string} startTime e.g. "09:00" or "09:00 AM"
 * @param {string} endTime e.g. "10:30" or "10:30 AM"
 * @returns {number} duration in minutes
 */
export function calculateDurationMinutes(startTime, endTime) {
  if (!startTime || !endTime) return 0;
  const startMins = parseTimeToMinutes(startTime);
  const endMins = parseTimeToMinutes(endTime);

  if (startMins === null || endMins === null) return 0;

  if (endMins >= startMins) {
    return endMins - startMins;
  }
  // If session crosses midnight (rare for daytime class), handle wrap-around:
  return (24 * 60 - startMins) + endMins;
}

/**
 * Formats duration in minutes to human-readable string.
 * e.g. 90 -> "1 hr 30 mins", 60 -> "1 hr", 45 -> "45 mins"
 * @param {number} minutes
 * @returns {string}
 */
export function formatDurationDisplay(minutes) {
  const m = Math.max(0, parseInt(minutes, 10) || 0);
  if (m === 0) return "0 mins";
  const hours = Math.floor(m / 60);
  const mins = m % 60;

  if (hours > 0 && mins > 0) {
    return `${hours} hr ${mins} min${mins > 1 ? "s" : ""}`;
  }
  if (hours > 0) {
    return `${hours} hr${hours > 1 ? "s" : ""}`;
  }
  return `${mins} min${mins > 1 ? "s" : ""}`;
}

// ==========================================================================
// 1. TEACHER MASTER CRUD
// ==========================================================================

/**
 * Lists teachers with optional filters.
 * @param {Object} filters { branch, status, search }
 * @returns {Promise<Array>} List of teacher objects
 */
export async function listTeachers(filters = {}) {
  let query = supabase
    .from(TABLES.TEACHERS)
    .select("*")
    .order("name", { ascending: true });

  if (filters.branch && filters.branch !== "ALL") {
    // Teachers may be designated for a specific branch or "ALL"
    query = query.or(`branch.eq.${filters.branch},branch.eq.ALL`);
  }

  if (filters.status) {
    query = query.eq("status", filters.status);
  }

  const { data, error } = await query;
  if (error) throw new Error(error.message);

  let teachers = (data || []).map((row) => toCamelCase(row));

  if (filters.search) {
    const q = filters.search.trim().toLowerCase();
    teachers = teachers.filter((t) => {
      const name = (t.name || "").toLowerCase();
      const phone = (t.phone || "").toLowerCase();
      const email = (t.email || "").toLowerCase();
      const subjects = Array.isArray(t.subjects) ? t.subjects.join(" ").toLowerCase() : "";
      return name.includes(q) || phone.includes(q) || email.includes(q) || subjects.includes(q);
    });
  }

  return teachers;
}

/**
 * Retrieves a single teacher by ID.
 * @param {string} id
 * @returns {Promise<Object>}
 */
export async function getTeacher(id) {
  const row = await getRowById(TABLES.TEACHERS, id);
  return toCamelCase(row);
}

export function randomTeacherPassword(len = 8) {
  const chars = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  let out = "";
  for (let i = 0; i < len; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

export function facultyIdentifierToEmail(email, phone) {
  if (email && String(email).trim().includes("@")) {
    return String(email).trim().toLowerCase();
  }
  if (phone) {
    const digits = String(phone).replace(/\D/g, "");
    if (digits) {
      return `${digits}@faculty.successacademy.app`;
    }
  }
  return null;
}

function getSecondaryClient() {
  if (typeof createClient !== "function" || !SUPABASE_URL || !SUPABASE_ANON_KEY) return null;
  try {
    return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
  } catch (err) {
    return null;
  }
}

async function createAuthUserSecondary(email, password) {
  try {
    const secondaryClient = getSecondaryClient();
    if (!secondaryClient || !secondaryClient.auth || typeof secondaryClient.auth.signUp !== "function") {
      return null;
    }
    const { data, error } = await secondaryClient.auth.signUp({
      email,
      password
    });
    if (error) {
      if (error.message.includes("User already registered") || error.message.includes("already exists")) {
        if (typeof secondaryClient.auth.signInWithPassword === "function") {
          const { data: signInData, error: signInErr } = await secondaryClient.auth.signInWithPassword({
            email,
            password
          });
          if (!signInErr && signInData?.user) {
            return signInData.user.id;
          }
        }
      }
      console.warn("Could not sign up secondary faculty auth user:", error.message);
      return null;
    }
    return data?.user?.id || null;
  } catch (err) {
    console.warn("createAuthUserSecondary faculty error:", err);
    return null;
  }
}

/**
 * Creates a new teacher record along with optional portal credentials.
 * @param {Object} teacherData
 * @returns {Promise<Object>} { id, uid, password, loginEmail, name }
 */
export async function createTeacherWithCredentials(teacherData) {
  if (!teacherData.name || !teacherData.name.trim()) {
    throw new Error("Teacher name is required.");
  }

  const name = teacherData.name.trim();
  const phone = (teacherData.phone || "").trim();
  const email = (teacherData.email || "").trim();
  const branch = teacherData.branch || "MAN";
  const subjects = Array.isArray(teacherData.subjects) ? teacherData.subjects : [];
  const classes = Array.isArray(teacherData.classes) ? teacherData.classes : [];
  const status = teacherData.status || TEACHER_STATUS.ACTIVE;
  const notes = (teacherData.notes || "").trim();

  const password = teacherData.password ? String(teacherData.password).trim() : randomTeacherPassword(8);
  const loginEmail = facultyIdentifierToEmail(email, phone);

  let uid = teacherData.uid || null;
  if (!uid && loginEmail) {
    uid = await createAuthUserSecondary(loginEmail, password);
  }

  const cleanData = {
    name,
    phone,
    email,
    branch,
    subjects,
    classes,
    status,
    notes,
    password
  };

  if (uid) {
    cleanData.uid = uid;
  }

  const id = await createRow(TABLES.TEACHERS, cleanData);

  return {
    id,
    uid,
    name,
    password,
    loginEmail: loginEmail || phone || email || name,
    phone,
    email
  };
}

/**
 * Creates a new teacher record.
 * @param {Object} teacherData
 * @returns {Promise<string>} Created teacher ID
 */
export async function createTeacher(teacherData) {
  const result = await createTeacherWithCredentials(teacherData);
  return result.id;
}

/**
 * Resets a teacher's password, updating both database and Supabase Auth.
 * @param {string} teacherId
 * @param {string} [customPassword]
 * @returns {Promise<Object>} { teacherId, name, password, loginEmail, phone, email }
 */
export async function resetTeacherPassword(teacherId, customPassword = null) {
  const teacher = await getTeacher(teacherId);
  if (!teacher) throw new Error("Teacher not found.");

  const newPassword = customPassword ? String(customPassword).trim() : randomTeacherPassword(8);
  const loginEmail = facultyIdentifierToEmail(teacher.email, teacher.phone);

  // 1. Attempt RPC reset_teacher_password
  try {
    if (supabase && typeof supabase.rpc === "function") {
      const { error: rpcErr } = await supabase.rpc("reset_teacher_password", {
        p_teacher_id: teacherId,
        p_new_password: newPassword
      });
      if (rpcErr) {
        console.warn("RPC reset_teacher_password notice:", rpcErr.message);
      }
    }
  } catch (err) {
    console.warn("RPC error during reset_teacher_password:", err);
  }

  // 2. Ensure Supabase Auth user exists if missing
  let uid = teacher.uid;
  if (!uid && loginEmail) {
    uid = await createAuthUserSecondary(loginEmail, newPassword);
  }

  // 3. Update public.teachers table
  const updatePayload = { password: newPassword };
  if (uid && !teacher.uid) {
    updatePayload.uid = uid;
  }
  await updateRowById(TABLES.TEACHERS, teacherId, updatePayload);

  return {
    teacherId,
    name: teacher.name,
    password: newPassword,
    loginEmail: loginEmail || teacher.phone || teacher.email || teacher.name,
    phone: teacher.phone,
    email: teacher.email
  };
}

/**
 * Updates an existing teacher.
 * @param {string} id
 * @param {Object} teacherData
 */
export async function updateTeacher(id, teacherData) {
  if (!id) throw new Error("Teacher ID is required for update.");

  const payload = {};
  if (teacherData.name !== undefined) payload.name = teacherData.name.trim();
  if (teacherData.phone !== undefined) payload.phone = teacherData.phone.trim();
  if (teacherData.email !== undefined) payload.email = teacherData.email.trim();
  if (teacherData.branch !== undefined) payload.branch = teacherData.branch;
  if (teacherData.subjects !== undefined) payload.subjects = teacherData.subjects;
  if (teacherData.classes !== undefined) payload.classes = teacherData.classes;
  if (teacherData.status !== undefined) payload.status = teacherData.status;
  if (teacherData.notes !== undefined) payload.notes = teacherData.notes.trim();
  if (teacherData.password) payload.password = String(teacherData.password).trim();

  await updateRowById(TABLES.TEACHERS, id, payload);

  // If password was updated, also trigger reset RPC or secondary auth update
  if (teacherData.password) {
    try {
      if (supabase && typeof supabase.rpc === "function") {
        await supabase.rpc("reset_teacher_password", {
          p_teacher_id: id,
          p_new_password: String(teacherData.password).trim()
        });
      }
    } catch (e) {
      console.warn("Could not sync updated password via RPC:", e);
    }
  }
}

/**
 * Deletes a teacher record.
 * @param {string} id
 */
export async function deleteTeacher(id) {
  if (!id) throw new Error("Teacher ID is required for deletion.");
  await deleteRowById(TABLES.TEACHERS, id);
}

/**
 * Toggles a teacher's status between Active and Inactive.
 * @param {string} id
 * @param {string} currentStatus
 */
export async function toggleTeacherStatus(id, currentStatus) {
  const nextStatus = currentStatus === TEACHER_STATUS.ACTIVE ? TEACHER_STATUS.INACTIVE : TEACHER_STATUS.ACTIVE;
  await updateRowById(TABLES.TEACHERS, id, { status: nextStatus });
  return nextStatus;
}

// ==========================================================================
// 2. CLASS LOG TRACKING (TEACHER'S DIARY)
// ==========================================================================

/**
 * Lists class logs with filtering options.
 * @param {Object} filters { branch, class, teacherId, teacherName, date, dateFrom, dateTo, academicYear }
 * @returns {Promise<Array>} List of class logs
 */
export async function listClassLogs(filters = {}) {
  let query = supabase
    .from(TABLES.CLASS_LOGS)
    .select("*")
    .order("date", { ascending: false })
    .order("start_time", { ascending: true });

  if (filters.branch && filters.branch !== "ALL") {
    query = query.eq("branch", filters.branch);
  }
  if (filters.class) {
    query = query.eq("class", filters.class);
  }
  if (filters.teacherId) {
    query = query.eq("teacher_id", filters.teacherId);
  }
  if (filters.date) {
    query = query.eq("date", filters.date);
  }
  if (filters.dateFrom) {
    query = query.gte("date", filters.dateFrom);
  }
  if (filters.dateTo) {
    query = query.lte("date", filters.dateTo);
  }
  if (filters.academicYear) {
    query = query.eq("academic_year", filters.academicYear);
  }

  const { data, error } = await query;
  if (error) throw new Error(error.message);

  let logs = (data || []).map((row) => toCamelCase(row));

  if (filters.teacherName) {
    const q = filters.teacherName.trim().toLowerCase();
    logs = logs.filter((l) => (l.teacherName || "").toLowerCase().includes(q));
  }

  return logs;
}

/**
 * Retrieves a single class log by ID.
 * @param {string} id
 * @returns {Promise<Object>}
 */
export async function getClassLog(id) {
  const row = await getRowById(TABLES.CLASS_LOGS, id);
  return toCamelCase(row);
}

/**
 * Records a new class teaching session log.
 * @param {Object} logData
 * @returns {Promise<string>}
 */
export async function createClassLog(logData) {
  if (!logData.teacherName || !logData.teacherName.trim()) {
    throw new Error("Teacher name is required.");
  }
  if (!logData.class) {
    throw new Error("Class is required.");
  }
  if (!logData.subject) {
    throw new Error("Subject is required.");
  }

  const date = logData.date || getISTTodayIso();
  const startTime = (logData.startTime || "").trim();
  const endTime = (logData.endTime || "").trim();
  const durationMinutes = logData.durationMinutes !== undefined && logData.durationMinutes !== null
    ? Number(logData.durationMinutes)
    : calculateDurationMinutes(startTime, endTime);

  const cleanData = {
    teacherId: logData.teacherId || null,
    teacherName: logData.teacherName.trim(),
    date,
    startTime,
    endTime,
    durationMinutes,
    class: String(logData.class).trim(),
    subject: String(logData.subject).trim(),
    branch: logData.branch || "MAN",
    topic: (logData.topic || "").trim(),
    notes: (logData.notes || "").trim(),
    academicYear: logData.academicYear || getAcademicYear(date),
    createdBy: logData.createdBy || null
  };

  return await createRow(TABLES.CLASS_LOGS, cleanData);
}

/**
 * Updates an existing class log.
 * @param {string} id
 * @param {Object} logData
 */
export async function updateClassLog(id, logData) {
  if (!id) throw new Error("Log ID is required for update.");

  const payload = {};
  if (logData.teacherId !== undefined) payload.teacherId = logData.teacherId;
  if (logData.teacherName !== undefined) payload.teacherName = logData.teacherName.trim();
  if (logData.date !== undefined) payload.date = logData.date;
  if (logData.startTime !== undefined) payload.startTime = logData.startTime.trim();
  if (logData.endTime !== undefined) payload.endTime = logData.endTime.trim();
  if (logData.class !== undefined) payload.class = String(logData.class).trim();
  if (logData.subject !== undefined) payload.subject = String(logData.subject).trim();
  if (logData.branch !== undefined) payload.branch = logData.branch;
  if (logData.topic !== undefined) payload.topic = (logData.topic || "").trim();
  if (logData.notes !== undefined) payload.notes = (logData.notes || "").trim();
  if (logData.academicYear !== undefined) payload.academicYear = logData.academicYear;

  // Auto recalculate duration if times updated and duration not explicitly specified
  if (payload.startTime || payload.endTime) {
    const existing = await getClassLog(id);
    const s = payload.startTime !== undefined ? payload.startTime : existing.startTime;
    const e = payload.endTime !== undefined ? payload.endTime : existing.endTime;
    payload.durationMinutes = calculateDurationMinutes(s, e);
  } else if (logData.durationMinutes !== undefined) {
    payload.durationMinutes = Number(logData.durationMinutes);
  }

  await updateRowById(TABLES.CLASS_LOGS, id, payload);
}

/**
 * Deletes a class log entry.
 * @param {string} id
 */
export async function deleteClassLog(id) {
  if (!id) throw new Error("Log ID is required for deletion.");
  await deleteRowById(TABLES.CLASS_LOGS, id);
}

// ==========================================================================
// 3. ANALYTICS & SUMMARIES
// ==========================================================================

/**
 * Calculates analytics for a specific teacher.
 * @param {string} teacherId
 * @param {Array} classLogs all logs or filtered logs
 * @returns {Object}
 */
export function getTeacherAnalytics(teacherId, classLogs = []) {
  const teacherLogs = classLogs.filter(
    (l) => l.teacherId === teacherId || (l.teacherId === null && l.teacherName)
  );

  const totalSessions = teacherLogs.length;
  const totalMinutes = teacherLogs.reduce((sum, l) => sum + (Number(l.durationMinutes) || 0), 0);

  const subjectCounts = {};
  const classCounts = {};

  teacherLogs.forEach((l) => {
    if (l.subject) {
      subjectCounts[l.subject] = (subjectCounts[l.subject] || 0) + 1;
    }
    if (l.class) {
      classCounts[l.class] = (classCounts[l.class] || 0) + 1;
    }
  });

  const topSubject = Object.entries(subjectCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || "—";
  const topClass = Object.entries(classCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || "—";

  return {
    totalSessions,
    totalMinutes,
    totalHours: (totalMinutes / 60).toFixed(1),
    topSubject,
    topClass,
    subjectCounts,
    classCounts,
    recentLogs: teacherLogs.slice(0, 10)
  };
}

/**
 * Calculates high-level metrics for dashboard cards.
 * @param {Array} logs
 * @param {string} targetDate ISO date (defaults to today)
 * @returns {Object}
 */
export function getClassLogsOverviewStats(logs = [], targetDate = null) {
  const today = targetDate || getISTTodayIso();
  const todayLogs = logs.filter((l) => l.date === today);

  const activeTeachersToday = new Set(todayLogs.map((l) => l.teacherName).filter(Boolean)).size;
  const classesCoveredToday = new Set(todayLogs.map((l) => l.class).filter(Boolean)).size;
  const todayMinutes = todayLogs.reduce((sum, l) => sum + (Number(l.durationMinutes) || 0), 0);

  const totalSessions = logs.length;
  const totalMinutes = logs.reduce((sum, l) => sum + (Number(l.durationMinutes) || 0), 0);

  return {
    todaySessions: todayLogs.length,
    activeTeachersToday,
    classesCoveredToday,
    todayMinutes,
    todayHours: (todayMinutes / 60).toFixed(1),
    totalSessions,
    totalMinutes,
    totalHours: (totalMinutes / 60).toFixed(1)
  };
}

// ==========================================================================
// 4. CSV EXPORT FOR CLASS LOGS (DIARY)
// ==========================================================================

/**
 * Builds CSV string from class logs with formula injection sanitization.
 * @param {Array} logs
 * @returns {string} Safe CSV string
 */
export function exportClassLogsToCSV(logs = []) {
  const headers = [
    "Date",
    "Branch",
    "Teacher Name",
    "Class",
    "Subject",
    "Start Time",
    "End Time",
    "Duration (Mins)",
    "Topic Covered",
    "Notes"
  ];

  const headerRow = headers.map((h) => `"${h.replace(/"/g, '""')}"`).join(",");

  const rows = logs.map((l) => [
    sanitizeCsvValue(l.date || ""),
    sanitizeCsvValue(l.branch || ""),
    sanitizeCsvValue(l.teacherName || l.teacher_name || ""),
    sanitizeCsvValue(l.class || ""),
    sanitizeCsvValue(l.subject || ""),
    sanitizeCsvValue(l.startTime || l.start_time || ""),
    sanitizeCsvValue(l.endTime || l.end_time || ""),
    sanitizeCsvValue(l.durationMinutes || l.duration_minutes || 0),
    sanitizeCsvValue(l.topic || ""),
    sanitizeCsvValue(l.notes || "")
  ].join(","));

  return [headerRow, ...rows].join("\n");
}

// ==========================================================================
// 5. TEACHER PORTAL SPECIFIC HELPERS
// ==========================================================================

/**
 * Retrieves timetable schedule entries for a specific teacher.
 * Matches by teacher_id, teacher_name, or branch/class.
 * @param {Object} params { teacherId, teacherName, branch, date, day }
 * @returns {Promise<Array>} List of timetable entries
 */
export async function getTeacherSchedule(params = {}) {
  try {
    let query = supabase
      .from(TABLES.TIMETABLE_ENTRIES)
      .select("*")
      .order("start_time", { ascending: true });

    if (params.branch && params.branch !== "ALL") {
      query = query.or(`branch.eq.${params.branch},branch.eq.ALL`);
    }

    if (params.date) {
      query = query.eq("date", params.date);
    }

    const { data, error } = await query;
    if (error) {
      console.warn("Could not query teacher schedule:", error);
      return [];
    }

    let entries = (data || []).map((row) => toCamelCase(row));

    // Filter by teacherId or teacherName if provided
    if (params.teacherId || params.teacherName) {
      const tId = params.teacherId;
      const tName = (params.teacherName || "").toLowerCase().trim();

      entries = entries.filter((e) => {
        if (tId && (e.teacherId === tId || e.teacher_id === tId)) return true;
        if (tName && (e.teacherName || e.teacher_name || "").toLowerCase().includes(tName)) return true;
        // If entry has no specific teacher assigned, include if subject or class matches teacher's subjects/classes
        if (Array.isArray(params.subjects) && params.subjects.length > 0 && e.subject) {
          return params.subjects.some((s) => s.toLowerCase() === e.subject.toLowerCase());
        }
        return false;
      });
    }

    return entries;
  } catch (err) {
    console.error("Error in getTeacherSchedule:", err);
    return [];
  }
}

/**
 * Retrieves dashboard summary metrics for a teacher.
 * @param {string} teacherId
 * @param {string} teacherName
 * @param {string} [branch="ALL"]
 * @returns {Promise<Object>}
 */
export async function getTeacherDashboardMetrics(teacherId, teacherName, branch = "ALL") {
  try {
    const today = getISTTodayIso();
    const [allLogs, todaySchedule] = await Promise.all([
      listClassLogs({ teacherId, branch }),
      getTeacherSchedule({ teacherId, teacherName, branch, date: today })
    ]);

    // Current month calculation
    const currentMonthPrefix = today.slice(0, 7); // e.g. "2026-11"
    const monthLogs = (allLogs || []).filter((l) => (l.date || "").startsWith(currentMonthPrefix));

    const totalMinutes = monthLogs.reduce((sum, l) => sum + (Number(l.durationMinutes) || 0), 0);
    const totalHours = (totalMinutes / 60).toFixed(1);

    return {
      todayClassesCount: todaySchedule.length,
      monthClassesCount: monthLogs.length,
      totalLogsCount: (allLogs || []).length,
      monthHoursTaught: totalHours,
      todaySchedule,
      recentLogs: (allLogs || []).slice(0, 5)
    };
  } catch (err) {
    console.error("Error calculating teacher dashboard metrics:", err);
    return {
      todayClassesCount: 0,
      monthClassesCount: 0,
      totalLogsCount: 0,
      monthHoursTaught: "0.0",
      todaySchedule: [],
      recentLogs: []
    };
  }
}

