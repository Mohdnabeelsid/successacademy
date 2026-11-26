// ==========================================================================
// NEXTGEN SERVICE — SUPABASE
// Handles NEXTGEN Online Student-Development Sessions & Attendance Check-In,
// Atomic Single-Live Session Lifecycle, Verification, and Protected CSV Export.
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
  formatISTTimestamp,
  formatLogDate
} from "../utils/date-time.js";
import { sanitizeCsvValue, toCSV, downloadCSV } from "./report-service.js";
export { sanitizeCsvValue };

export const NEXTGEN_STATUS = {
  SCHEDULED: "scheduled",
  LIVE: "live",
  FINISHED: "finished"
};

export const ALLOWED_CLASSES = [5, 6, 7, 8, 9, 10, 11, 12];

/**
 * Normalizes a NEXTGEN session object so both camelCase and snake_case properties
 * are present, preventing frontend rendering mismatches.
 * Deliberately preserves undefined for meet_url if not present (e.g. in public safe info).
 * @param {Object} raw
 * @returns {Object|null}
 */
export function normalizeSession(raw) {
  if (!raw || typeof raw !== "object") return null;
  const item = toCamelCase(raw);

  if (item.facilitatorName !== undefined || raw.facilitator_name !== undefined) {
    const val = item.facilitatorName !== undefined ? item.facilitatorName : raw.facilitator_name;
    item.facilitator_name = val;
    item.facilitatorName = val;
  }
  if (item.scheduledAt !== undefined || raw.scheduled_at !== undefined) {
    const val = item.scheduledAt !== undefined ? item.scheduledAt : raw.scheduled_at;
    item.scheduled_at = val;
    item.scheduledAt = val;
  }
  if (item.meetUrl !== undefined || raw.meet_url !== undefined) {
    const val = item.meetUrl !== undefined ? item.meetUrl : raw.meet_url;
    item.meet_url = val;
    item.meetUrl = val;
  }
  if (item.liveAt !== undefined || raw.live_at !== undefined) {
    const val = item.liveAt !== undefined ? item.liveAt : raw.live_at;
    item.live_at = val;
    item.liveAt = val;
  }
  if (item.finishedAt !== undefined || raw.finished_at !== undefined) {
    const val = item.finishedAt !== undefined ? item.finishedAt : raw.finished_at;
    item.finished_at = val;
    item.finishedAt = val;
  }
  if (item.createdAt !== undefined || raw.created_at !== undefined) {
    const val = item.createdAt !== undefined ? item.createdAt : raw.created_at;
    item.created_at = val;
    item.createdAt = val;
  }
  if (item.updatedAt !== undefined || raw.updated_at !== undefined) {
    const val = item.updatedAt !== undefined ? item.updatedAt : raw.updated_at;
    item.updated_at = val;
    item.updatedAt = val;
  }

  // Handle attendee count
  let count = 0;
  if (item.attendeeCount !== undefined) {
    count = item.attendeeCount;
  } else if (raw.attendee_count !== undefined) {
    count = raw.attendee_count;
  } else if (Array.isArray(raw.nextgen_attendees) && raw.nextgen_attendees[0]?.count !== undefined) {
    count = raw.nextgen_attendees[0].count;
  }
  item.attendee_count = Number(count) || 0;
  item.attendeeCount = Number(count) || 0;

  return item;
}

/**
 * Validates Google Meet URL.
 * Accepts official Google Meet links: e.g. https://meet.google.com/abc-defg-hij
 * Also tolerates http:// or bare meet.google.com/
 * @param {string} url
 * @returns {boolean}
 */
export function isValidGoogleMeetUrl(url) {
  if (!url || typeof url !== "string") return false;
  const trimmed = url.trim();
  const pattern = /^(https?:\/\/)?meet\.google\.com\/[a-zA-Z0-9_\-]+(\?.*)?$/;
  return pattern.test(trimmed);
}

/**
 * Normalizes and validates Indian 10-digit mobile numbers.
 * Validates leading digit 6, 7, 8, or 9.
 * Handles numbers with or without +91 / 91 / 0 prefix.
 * Returns normalized string "+91XXXXXXXXXX" or null if invalid.
 * If strict is true, throws an Error on invalid input.
 * @param {string|number} phone
 * @param {boolean} [strict=false]
 * @returns {string|null}
 */
export function normalizeIndianPhone(phone, strict = false) {
  if (!phone) {
    if (strict) throw new Error("Phone number is required.");
    return null;
  }
  let digits = String(phone).replace(/\D/g, "");

  if (digits.length === 12 && digits.startsWith("91")) {
    digits = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith("0")) {
    digits = digits.slice(1);
  }

  if (digits.length === 10 && /^[6-9]\d{9}$/.test(digits)) {
    return `+91${digits}`;
  }
  if (strict) {
    if (digits.length !== 10) throw new Error("Phone number must be exactly 10 digits.");
    throw new Error("Please enter a valid Indian mobile number starting with 6, 7, 8, or 9.");
  }
  return null;
}

/**
 * Validates student check-in form input.
 * @param {Object} data
 * @param {Object} [options]
 * @param {boolean} [options.throwOnError=false]
 * @returns {{ valid: boolean, errors: string[], studentName: string, classLevel: number, schoolName: string, phone: string }}
 */
export function validateCheckInInput(data = {}, options = {}) {
  const errors = [];

  const name = String(data.studentName || data.student_name || "").trim();
  if (name.length < 2) {
    errors.push("Please enter your full student name (at least 2 characters).");
  }

  const cls = Number(data.classLevel || data.class_level);
  if (!ALLOWED_CLASSES.includes(cls)) {
    errors.push(`Please select a valid class (${ALLOWED_CLASSES.join(", ")}).`);
  }

  const school = String(data.schoolName || data.school_name || "").trim();
  if (school.length < 2) {
    errors.push("Please enter your school name (at least 2 characters).");
  }

  const normalizedPhone = normalizeIndianPhone(data.phone);
  if (!normalizedPhone) {
    errors.push("Please enter a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9.");
  }

  const admissionNumber = String(data.admissionNumber || data.admission_number || "").trim();
  const isSuccessStudent = Boolean(data.isSuccessStudent || data.is_success_student || Boolean(admissionNumber));

  if (errors.length > 0 && options.throwOnError) {
    throw new Error(errors.join(" "));
  }

  return {
    valid: errors.length === 0,
    errors,
    studentName: name,
    student_name: name,
    classLevel: cls,
    class_level: cls,
    schoolName: school,
    school_name: school,
    phone: normalizedPhone,
    phone_normalized: normalizedPhone,
    admissionNumber,
    admission_number: admissionNumber,
    isSuccessStudent,
    is_success_student: isSuccessStudent
  };
}

/**
 * Validates administrator session creation/edit input.
 * @param {Object} data
 * @param {Object} [options]
 * @param {boolean} [options.throwOnError=false]
 * @returns {{ valid: boolean, errors: string[], title: string, facilitatorName: string, scheduledAt: string, meetUrl: string }}
 */
export function validateSessionInput(data = {}, options = {}) {
  const errors = [];

  const title = String(data.title || "").trim();
  if (title.length < 3) {
    errors.push("Session title is required (at least 3 characters).");
  }

  const facilitator = String(data.facilitatorName || data.facilitator_name || "").trim();
  if (facilitator.length < 2) {
    errors.push("Facilitator name is required.");
  }

  const scheduledAt = data.scheduledAt || data.scheduled_at;
  if (!scheduledAt) {
    errors.push("Session scheduled date and time is required.");
  }

  const meetUrl = String(data.meetUrl || data.meet_url || "").trim();
  if (!isValidGoogleMeetUrl(meetUrl)) {
    errors.push("Please enter a valid Google Meet link (e.g. https://meet.google.com/abc-defg-hij).");
  }

  if (errors.length > 0 && options.throwOnError) {
    throw new Error(errors.join(" "));
  }

  return {
    valid: errors.length === 0,
    errors,
    title,
    facilitatorName: facilitator,
    facilitator_name: facilitator,
    scheduledAt,
    scheduled_at: scheduledAt,
    meetUrl,
    meet_url: meetUrl
  };
}

// ==========================================================================
// PUBLIC ATTENDANCE CHECK-IN APIS
// ==========================================================================

/**
 * Retrieves the currently live NEXTGEN session safe info for public check-in.
 * Deliberately excludes the meet_url so it cannot be scraped prior to check-in.
 * @returns {Promise<Object|null>}
 */
export async function getLiveSessionInfo() {
  try {
    // Attempt RPC first (Security Definer with strictly safe fields)
    const { data, error } = await supabase.rpc("get_live_nextgen_session");
    const rpcRow = Array.isArray(data) ? data[0] : data;
    if (!error && rpcRow && rpcRow.title) {
      const safe = normalizeSession(rpcRow);
      delete safe.meetUrl;
      delete safe.meet_url;
      return safe;
    }

    // Fallback query for live session
    const { data: rows, error: qErr } = await supabase
      .from(TABLES.NEXTGEN_SESSIONS)
      .select("id, title, facilitator_name, scheduled_at, status")
      .eq("status", NEXTGEN_STATUS.LIVE)
      .limit(1);

    if (qErr) {
      console.warn("Could not query live session:", qErr);
      return null;
    }

    if (rows && rows.length > 0) {
      const safe = normalizeSession(rows[0]);
      delete safe.meetUrl;
      delete safe.meet_url;
      return safe;
    }
    return null;
  } catch (err) {
    console.error("Error fetching live NEXTGEN session:", err);
    return null;
  }
}

/**
 * Calculates countdown remaining time components.
 * @param {string|Date} targetDate
 * @param {number} [nowMs=Date.now()]
 * @returns {{ days: number, hours: number, minutes: number, seconds: number, totalMs: number, isPassed: boolean, formatted: string }}
 */
export function calculateCountdown(targetDate, nowMs = Date.now()) {
  if (!targetDate) {
    return { days: 0, hours: 0, minutes: 0, seconds: 0, totalMs: 0, isPassed: true, formatted: "00:00:00" };
  }
  const target = new Date(targetDate).getTime();
  const diff = target - nowMs;
  if (isNaN(diff) || diff <= 0) {
    return { days: 0, hours: 0, minutes: 0, seconds: 0, totalMs: 0, isPassed: true, formatted: "00:00:00" };
  }
  const days = Math.floor(diff / (1000 * 60 * 60 * 24));
  const hours = Math.floor((diff / (1000 * 60 * 60)) % 24);
  const minutes = Math.floor((diff / (1000 * 60)) % 60);
  const seconds = Math.floor((diff / 1000) % 60);

  const pad = n => String(n).padStart(2, "0");
  const formatted = days > 0
    ? `${days}d ${pad(hours)}h ${pad(minutes)}m ${pad(seconds)}s`
    : `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;

  return {
    days,
    hours,
    minutes,
    seconds,
    totalMs: diff,
    isPassed: false,
    formatted
  };
}

/**
 * Retrieves the nearest upcoming scheduled NEXTGEN session safe info.
 * Excludes meet_url for public privacy until check-in.
 * @returns {Promise<Object|null>}
 */
export async function getUpcomingSessionInfo() {
  try {
    const { data, error } = await supabase.rpc("get_upcoming_nextgen_session");
    const rpcRow = Array.isArray(data) ? data[0] : data;
    if (!error && rpcRow && rpcRow.title) {
      const safe = normalizeSession(rpcRow);
      delete safe.meetUrl;
      delete safe.meet_url;
      return safe;
    }

    // Direct table query fallback for scheduled sessions
    const { data: rows, error: qErr } = await supabase
      .from(TABLES.NEXTGEN_SESSIONS)
      .select("id, title, facilitator_name, scheduled_at, status")
      .eq("status", NEXTGEN_STATUS.SCHEDULED)
      .order("scheduled_at", { ascending: true })
      .limit(1);

    if (qErr || !rows || rows.length === 0) {
      return null;
    }

    const safe = normalizeSession(rows[0]);
    delete safe.meetUrl;
    delete safe.meet_url;
    return safe;
  } catch (err) {
    console.error("Error fetching upcoming NEXTGEN session:", err);
    return null;
  }
}

/**
 * Looks up an enrolled SUCCESS ACADEMY student by admission number.
 * Safely fetches student details (name, class, branch, phone) for quick check-in auto-fill.
 * Safe for both anonymous and authenticated users.
 * @param {string} admissionNo
 * @returns {Promise<{ found: boolean, student?: Object, message?: string }>}
 */
export async function lookupStudentByAdmission(admissionNo) {
  if (!admissionNo || typeof admissionNo !== "string") {
    return { found: false, message: "Please enter an admission number." };
  }
  const clean = admissionNo.trim();
  if (clean.length === 0) {
    return { found: false, message: "Please enter an admission number." };
  }

  // 1. Try secure RPC first (Security Definer - accessible to anon on public page)
  try {
    const { data: rpcRes, error: rpcErr } = await supabase.rpc("lookup_student_for_nextgen", {
      p_admission_no: clean
    });

    if (rpcErr) {
      console.warn("RPC lookup_student_for_nextgen warning:", rpcErr);
    } else if (rpcRes) {
      let resObj = rpcRes;
      if (typeof resObj === "string") {
        try {
          resObj = JSON.parse(resObj);
        } catch (_e) {}
      }
      if (Array.isArray(resObj)) {
        resObj = resObj[0];
      }

      if (resObj && resObj.found && resObj.name) {
        return {
          found: true,
          student: {
            id: resObj.id,
            name: resObj.name,
            class: resObj.class,
            branch: resObj.branch,
            phone: resObj.phone || "",
            admissionNumber: resObj.admission_number || clean,
            isSuccessStudent: true
          }
        };
      }
      if (resObj && resObj.found === false) {
        return { found: false, message: resObj.message || `Student with admission number "${clean}" not found.` };
      }
    }
  } catch (rpcEx) {
    console.warn("RPC invocation exception:", rpcEx);
  }

  // 2. Direct table query fallback (works when authenticated or if RLS allows)
  try {
    const alphanumeric = clean.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const core = alphanumeric.replace(/^SA/, "");
    const stripped = clean.toLowerCase().replace(/^sa-?/i, "");
    const candidates = Array.from(new Set([
      clean,
      clean.toUpperCase(),
      clean.toLowerCase(),
      alphanumeric,
      core,
      `SA-${core}`,
      `SA${core}`,
      `sa-${core}`,
      `sa${core}`,
      stripped,
      `SA-${stripped}`
    ])).filter(Boolean);

    const { data: rows, error: qErr } = await supabase
      .from(TABLES.STUDENTS)
      .select("id, name, class, branch, phone, admission_number")
      .in("admission_number", candidates)
      .limit(1);

    if (!qErr && rows && rows.length > 0) {
      const row = rows[0];
      return {
        found: true,
        student: {
          id: row.id,
          name: row.name,
          class: row.class,
          branch: row.branch,
          phone: row.phone || "",
          admissionNumber: row.admission_number || clean,
          isSuccessStudent: true
        }
      };
    }
  } catch (err) {
    console.error("Direct student lookup error:", err);
  }

  return {
    found: false,
    message: `Student with admission number "${clean}" not found. Please verify your admission number or fill in your details below.`
  };
}

/**
 * Submits student check-in.
 * Atomically verifies session is live, inserts/updates attendee record, and returns Google Meet URL.
 * Enforces UNIQUE phone number per session to eliminate duplicate attendance records.
 * @param {Object} formData { studentName, classLevel, schoolName, phone, admissionNumber? }
 * @returns {Promise<{ success: boolean, meetUrl: string, sessionTitle: string, attendeeId?: string, isDuplicate?: boolean }>}
 */
export async function submitCheckIn(formData) {
  const validation = validateCheckInInput(formData);
  if (!validation.valid) {
    throw new Error(validation.errors[0]);
  }

  const cleanName = validation.studentName;
  const cleanSchool = validation.schoolName;
  const normPhone = validation.phone;
  const clsNum = validation.classLevel;
  const rawPhone = String(formData.phone || formData.phoneNumber || "").trim() || normPhone;
  const cleanAdm = validation.admissionNumber || null;
  const isSuccessStudent = validation.isSuccessStudent || Boolean(cleanAdm);

  // 1. Try atomic database RPC (prefer updated 5-arg version with admission number)
  try {
    const { data: rpcRes, error: rpcErr } = await supabase.rpc("check_in_nextgen_attendee", {
      p_student_name: cleanName,
      p_class_level: clsNum,
      p_school_name: cleanSchool,
      p_phone: normPhone,
      p_admission_number: cleanAdm || null
    });

    let resObj = rpcRes;
    if (typeof resObj === "string") {
      try { resObj = JSON.parse(resObj); } catch (_e) {}
    }
    if (Array.isArray(resObj)) resObj = resObj[0];

    if (!rpcErr && resObj && (resObj.success || resObj.meet_url)) {
      return {
        success: true,
        meetUrl: resObj.meet_url,
        sessionTitle: resObj.session_title,
        attendeeId: resObj.attendee_id,
        isDuplicate: Boolean(resObj.is_duplicate)
      };
    }

    // If 5-arg RPC does not exist yet in Postgres, try legacy 4-arg RPC
    if (rpcErr && (rpcErr.message?.includes("function") || rpcErr.message?.includes("schema cache") || rpcErr.code === "PGRST202" || rpcErr.code === "PGRST203")) {
      const { data: legRes, error: legErr } = await supabase.rpc("check_in_nextgen_attendee", {
        p_student_name: cleanName,
        p_class_level: clsNum,
        p_school_name: cleanSchool,
        p_phone: normPhone
      });

      if (!legErr && legRes && (legRes.success || legRes.meet_url)) {
        return {
          success: true,
          meetUrl: legRes.meet_url,
          sessionTitle: legRes.session_title,
          attendeeId: legRes.attendee_id,
          isDuplicate: Boolean(legRes.is_duplicate)
        };
      }
    }

    if (rpcErr && rpcErr.message) {
      // If error specifically says no live session, propagate friendly message
      if (rpcErr.message.includes("no live NEXTGEN session")) {
        throw new Error("There is currently no live NEXTGEN session. Check-in is closed.");
      }
      if (rpcErr.code === "P0001" || (!rpcErr.message.includes("function") && !rpcErr.message.includes("PGRST202") && !rpcErr.message.includes("PGRST203"))) {
        throw new Error(rpcErr.message);
      }
      console.warn("RPC check_in_nextgen_attendee warning, attempting fallback:", rpcErr);
    }
  } catch (err) {
    // If RPC doesn't exist yet on backend, execute client-side transaction fallback
    if (err.message && !err.message.includes("function") && !err.message.includes("not found") && !err.message.includes("schema cache") && !err.message.includes("PGRST202") && !err.message.includes("PGRST203")) {
      throw err;
    }
  }

  // 2. Direct Fallback Flow (validates live session, inserts/updates attendee, returns meet_url)
  const { data: liveSessions, error: liveErr } = await supabase
    .from(TABLES.NEXTGEN_SESSIONS)
    .select("id, title, meet_url, status")
    .eq("status", NEXTGEN_STATUS.LIVE)
    .limit(1);

  if (liveErr || !liveSessions || liveSessions.length === 0) {
    throw new Error("There is currently no live NEXTGEN session. Check-in is closed.");
  }

  const liveSession = liveSessions[0];
  const payload = {
    session_id: liveSession.id,
    student_name: cleanName,
    class_level: clsNum,
    school_name: cleanSchool,
    phone: rawPhone,
    phone_normalized: normPhone,
    admission_number: cleanAdm,
    is_success_student: isSuccessStudent,
    submitted_at: getISTNowIsoTimestamp()
  };

  // Enforce Phone Number Uniqueness: Check if an entry with this phone number already exists for this session
  const { data: existingAttendees } = await supabase
    .from(TABLES.NEXTGEN_ATTENDEES)
    .select("id")
    .eq("session_id", liveSession.id)
    .eq("phone_normalized", normPhone)
    .limit(1);

  if (existingAttendees && existingAttendees.length > 0) {
    const existingId = existingAttendees[0].id;
    const { data: updated, error: updErr } = await supabase
      .from(TABLES.NEXTGEN_ATTENDEES)
      .update(payload)
      .eq("id", existingId)
      .select()
      .single();

    if (updErr) {
      console.warn("Could not update existing attendee, returning meet URL:", updErr);
    }

    return {
      success: true,
      meetUrl: liveSession.meet_url,
      sessionTitle: liveSession.title,
      attendeeId: existingId,
      isDuplicate: true,
      message: "Welcome back! Your attendance check-in has been updated."
    };
  }

  const { data: inserted, error: insErr } = await supabase
    .from(TABLES.NEXTGEN_ATTENDEES)
    .insert([payload])
    .select()
    .single();

  if (insErr) {
    // If duplicate check-in caught by database unique index, update existing and allow access
    if (insErr.code === "23505" || insErr.message?.includes("duplicate key")) {
      const { data: retryUpdate } = await supabase
        .from(TABLES.NEXTGEN_ATTENDEES)
        .update(payload)
        .eq("session_id", liveSession.id)
        .eq("phone_normalized", normPhone)
        .select()
        .single();

      return {
        success: true,
        meetUrl: liveSession.meet_url,
        sessionTitle: liveSession.title,
        attendeeId: retryUpdate?.id,
        isDuplicate: true,
        message: "Welcome back! Your attendance was already recorded."
      };
    }
    if (insErr.code === "42501" || insErr.message?.includes("row-level security")) {
      throw new Error("Attendance check-in blocked by database security policy. Please ensure Migration 011 RLS policies are applied in Supabase SQL Editor.");
    }
    throw new Error(insErr.message || "Failed to record check-in.");
  }

  return {
    success: true,
    meetUrl: liveSession.meet_url,
    sessionTitle: liveSession.title,
    attendeeId: inserted?.id,
    isDuplicate: false
  };
}

// ==========================================================================
// ADMINISTRATOR SESSION & ATTENDEE MANAGEMENT
// ==========================================================================

/**
 * Lists NEXTGEN sessions with attendee counts.
 * @param {Object} [filters]
 * @param {string} [filters.status]
 * @param {string} [filters.search]
 * @returns {Promise<Array>}
 */
export async function listNextgenSessions(filters = {}) {
  let query = supabase
    .from(TABLES.NEXTGEN_SESSIONS)
    .select(`
      id,
      title,
      facilitator_name,
      scheduled_at,
      meet_url,
      status,
      created_by,
      live_at,
      finished_at,
      created_at,
      updated_at,
      nextgen_attendees (count)
    `)
    .order("scheduled_at", { ascending: false });

  if (filters.status && filters.status !== "ALL") {
    query = query.eq("status", filters.status);
  }

  const { data, error } = await query;
  if (error) {
    console.error("Error listing NEXTGEN sessions:", error);
    // Fallback to plain query if relation count fails
    const { data: simpleData, error: sErr } = await supabase
      .from(TABLES.NEXTGEN_SESSIONS)
      .select("*")
      .order("scheduled_at", { ascending: false });

    if (sErr) return [];
    return (simpleData || []).map(row => normalizeSession(row));
  }

  let list = (data || []).map(row => normalizeSession(row));

  if (filters.search && String(filters.search).trim()) {
    const q = String(filters.search).trim().toLowerCase();
    list = list.filter(s =>
      (s.title || "").toLowerCase().includes(q) ||
      (s.facilitator_name || s.facilitatorName || "").toLowerCase().includes(q)
    );
  }

  return list;
}

/**
 * Creates a new NEXTGEN session in 'scheduled' status.
 * @param {Object} sessionData
 * @returns {Promise<Object>} Created session object
 */
export async function createNextgenSession(sessionData) {
  const validation = validateSessionInput(sessionData);
  if (!validation.valid) {
    throw new Error(validation.errors.join(" "));
  }

  // Ensure meet_url has standard https:// format required by PostgreSQL check constraint
  let cleanMeetUrl = (sessionData.meetUrl || sessionData.meet_url || "").trim();
  if (!/^https?:\/\//i.test(cleanMeetUrl)) {
    cleanMeetUrl = `https://${cleanMeetUrl}`;
  } else if (/^http:\/\//i.test(cleanMeetUrl)) {
    cleanMeetUrl = cleanMeetUrl.replace(/^http:\/\//i, "https://");
  }

  const payload = {
    title: (sessionData.title || "").trim(),
    facilitatorName: (sessionData.facilitatorName || sessionData.facilitator_name || "").trim(),
    scheduledAt: sessionData.scheduledAt || sessionData.scheduled_at,
    meetUrl: cleanMeetUrl,
    status: sessionData.status || NEXTGEN_STATUS.SCHEDULED
  };

  // Only pass createdBy if it's a valid UUID
  const rawCreatedBy = sessionData.createdBy || sessionData.created_by;
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (rawCreatedBy && uuidRegex.test(String(rawCreatedBy).trim())) {
    payload.createdBy = String(rawCreatedBy).trim();
  }

  // 1. Try atomic database RPC first (bypasses RLS issues)
  try {
    const { data: rpcData, error: rpcErr } = await supabase.rpc("create_nextgen_session", {
      p_title: payload.title,
      p_facilitator_name: payload.facilitatorName,
      p_scheduled_at: payload.scheduledAt,
      p_meet_url: payload.meetUrl
    });

    if (!rpcErr && rpcData) {
      return normalizeSession(rpcData);
    }
  } catch (_e) {
    // Fall back to direct insert if RPC not present in DB
  }

  // 2. Direct table insert fallback
  try {
    const id = await createRow(TABLES.NEXTGEN_SESSIONS, payload);
    if (id) {
      const session = await getNextgenSession(id);
      if (session) return normalizeSession(session);
    }
    return normalizeSession({
      id: id || "session-" + Date.now(),
      ...payload
    });
  } catch (err) {
    // If foreign key constraint on created_by failed, retry without created_by
    if (payload.createdBy && (err.message?.includes("foreign key") || err.message?.includes("created_by") || err.message?.includes("23503"))) {
      delete payload.createdBy;
      const id = await createRow(TABLES.NEXTGEN_SESSIONS, payload);
      if (id) {
        const session = await getNextgenSession(id);
        if (session) return normalizeSession(session);
      }
      return normalizeSession({
        id: id || "session-" + Date.now(),
        ...payload
      });
    }
    throw err;
  }
}

/**
 * Updates an existing NEXTGEN session details.
 * @param {string} id
 * @param {Object} updates
 * @returns {Promise<Object>}
 */
export async function updateNextgenSession(id, updates) {
  if (!id) throw new Error("Session ID is required.");

  const payload = {};
  if (updates.title !== undefined) payload.title = updates.title.trim();
  if (updates.facilitatorName !== undefined || updates.facilitator_name !== undefined) {
    payload.facilitatorName = (updates.facilitatorName || updates.facilitator_name).trim();
  }
  if (updates.scheduledAt !== undefined || updates.scheduled_at !== undefined) {
    payload.scheduledAt = updates.scheduledAt || updates.scheduled_at;
  }
  if (updates.meetUrl !== undefined || updates.meet_url !== undefined) {
    let url = (updates.meetUrl || updates.meet_url).trim();
    if (!isValidGoogleMeetUrl(url)) {
      throw new Error("Please enter a valid Google Meet link.");
    }
    if (!/^https?:\/\//i.test(url)) {
      url = `https://${url}`;
    } else if (/^http:\/\//i.test(url)) {
      url = url.replace(/^http:\/\//i, "https://");
    }
    payload.meetUrl = url;
  }
  if (updates.status !== undefined) {
    if (updates.status === NEXTGEN_STATUS.LIVE) {
      const { data: existingLive } = await supabase
        .from(TABLES.NEXTGEN_SESSIONS)
        .select("id, title")
        .eq("status", NEXTGEN_STATUS.LIVE);
      const otherLive = (existingLive || []).find(s => s.id !== id);
      if (otherLive) {
        throw new Error(`Another session is already live: "${otherLive.title}". Please finish it first.`);
      }
      payload.liveAt = getISTNowIsoTimestamp();
    } else if (updates.status === NEXTGEN_STATUS.FINISHED) {
      payload.finishedAt = getISTNowIsoTimestamp();
    }
    payload.status = updates.status;
  }

  // 1. Try atomic PostgreSQL RPC first (bypasses RLS issues)
  try {
    const { data: rpcData, error: rpcErr } = await supabase.rpc("update_nextgen_session", {
      p_session_id: id,
      p_title: payload.title || null,
      p_facilitator_name: payload.facilitatorName || null,
      p_scheduled_at: payload.scheduledAt || null,
      p_meet_url: payload.meetUrl || null,
      p_status: payload.status || null
    });

    if (!rpcErr && rpcData) {
      return normalizeSession(rpcData);
    }
  } catch (_e) {
    // Fall back to direct table update if RPC not available
  }

  // 2. Direct table update fallback
  await updateRowById(TABLES.NEXTGEN_SESSIONS, id, payload);
  const updated = await getNextgenSession(id);
  if (updated) return updated;

  return normalizeSession({
    id,
    ...payload
  });
}

/**
 * Sets a session LIVE atomically.
 * Enforces single-live session rule: rejects if another session is already live.
 * @param {string} sessionId
 * @returns {Promise<Object>} Updated session object
 */
export async function activateNextgenSession(sessionId) {
  if (!sessionId) throw new Error("Session ID is required.");

  // 1. Try atomic PostgreSQL RPC with advisory lock
  try {
    const { data, error } = await supabase.rpc("activate_nextgen_session", {
      p_session_id: sessionId
    });

    if (!error && (data?.success || data?.session || data?.id || data?.status === NEXTGEN_STATUS.LIVE)) {
      const activeObj = data.session || data;
      return normalizeSession(activeObj);
    }
    if (error && error.message && !error.message.includes("function") && !error.message.includes("not found") && !error.message.includes("Unknown RPC")) {
      throw new Error(error.message);
    }
  } catch (err) {
    if (err.message && !err.message.includes("function") && !err.message.includes("not found") && !err.message.includes("Unknown RPC")) {
      throw err;
    }
  }

  // 2. Client-side fallback with active session check
  const { data: existingLive, error: checkErr } = await supabase
    .from(TABLES.NEXTGEN_SESSIONS)
    .select("id, title")
    .eq("status", NEXTGEN_STATUS.LIVE);

  if (checkErr) throw new Error("Failed to verify active sessions.");

  const otherLive = (existingLive || []).find(s => s.id !== sessionId);
  if (otherLive) {
    throw new Error(`Another session is already live: "${otherLive.title}". Please finish it first before activating this session.`);
  }

  const payload = {
    status: NEXTGEN_STATUS.LIVE,
    live_at: getISTNowIsoTimestamp(),
    updated_at: getISTNowIsoTimestamp()
  };

  const { error: updErr } = await supabase
    .from(TABLES.NEXTGEN_SESSIONS)
    .update(payload)
    .eq("id", sessionId);

  if (updErr) {
    // Handle database partial unique index rejection
    if (updErr.code === "23505" || updErr.message?.includes("idx_nextgen_single_live")) {
      throw new Error("Another session is already live. Only one live session is permitted.");
    }
    throw new Error(updErr.message || "Failed to activate session.");
  }

  const session = await getNextgenSession(sessionId);
  if (session) return session;
  return normalizeSession({ id: sessionId, ...payload });
}

/**
 * Finishes a live NEXTGEN session.
 * @param {string} sessionId
 * @returns {Promise<Object>} Updated session object
 */
export async function finishNextgenSession(sessionId) {
  if (!sessionId) throw new Error("Session ID is required.");

  try {
    const { data, error } = await supabase.rpc("finish_nextgen_session", {
      p_session_id: sessionId
    });

    if (!error && (data?.success || data?.session || data?.id || data?.status === NEXTGEN_STATUS.FINISHED)) {
      const finishedObj = data.session || data;
      return normalizeSession(finishedObj);
    }
    if (error && error.message && !error.message.includes("function") && !error.message.includes("not found") && !error.message.includes("Unknown RPC")) {
      throw new Error(error.message);
    }
  } catch (err) {
    if (err.message && !err.message.includes("function") && !err.message.includes("not found") && !err.message.includes("Unknown RPC")) {
      throw err;
    }
  }

  const payload = {
    status: NEXTGEN_STATUS.FINISHED,
    finished_at: getISTNowIsoTimestamp(),
    updated_at: getISTNowIsoTimestamp()
  };

  const { error } = await supabase
    .from(TABLES.NEXTGEN_SESSIONS)
    .update(payload)
    .eq("id", sessionId);

  if (error) throw new Error(error.message || "Failed to finish session.");

  const session = await getNextgenSession(sessionId);
  if (session) return session;
  return normalizeSession({ id: sessionId, ...payload });
}

/**
 * Deletes a session and optionally its attendance records if forced.
 * Prevents accidental loss of historical check-in records unless explicitly confirmed.
 * @param {string} sessionId
 * @param {Object} [options]
 * @param {boolean} [options.force=false]
 * @param {boolean} [options.deleteAttendees=false]
 * @returns {Promise<boolean>}
 */
export async function deleteNextgenSession(sessionId, options = {}) {
  if (!sessionId) throw new Error("Session ID is required.");

  // Check attendee count first to prevent accidental deletion
  const { count, error: countErr } = await supabase
    .from(TABLES.NEXTGEN_ATTENDEES)
    .select("id", { count: "exact", head: true })
    .eq("session_id", sessionId);

  if (countErr) throw new Error("Failed to verify session attendees.");

  if (count > 0 && !options.force && !options.deleteAttendees) {
    throw new Error(`Cannot delete this session because it contains ${count} recorded attendees / check-in records. Finished sessions must be preserved for historical records.`);
  }

  // 1. Try atomic database RPC
  try {
    const { data, error } = await supabase.rpc("delete_nextgen_session", {
      p_session_id: sessionId,
      p_force: Boolean(options.force || options.deleteAttendees)
    });

    if (!error && (data?.success || data?.session_id)) {
      return true;
    }
  } catch (_e) {
    // Fall back to direct delete if RPC not present in DB
  }

  // 2. Direct fallback
  if (count > 0) {
    const { error: delAttErr } = await supabase
      .from(TABLES.NEXTGEN_ATTENDEES)
      .delete()
      .eq("session_id", sessionId);

    if (delAttErr) throw new Error("Failed to delete associated session attendees: " + delAttErr.message);
  }

  await deleteRowById(TABLES.NEXTGEN_SESSIONS, sessionId);
  return true;
}

/**
 * Retrieves a single session by ID.
 * @param {string} id
 * @returns {Promise<Object|null>}
 */
export async function getNextgenSession(id) {
  if (!id) return null;
  const res = await getRowById(TABLES.NEXTGEN_SESSIONS, id);
  if (!res) return null;
  return normalizeSession(res);
}

/**
 * Lists attendees for a specific NEXTGEN session.
 * @param {string} sessionId
 * @param {Object} [filters]
 * @param {string|number} [filters.classLevel]
 * @param {string} [filters.search]
 * @returns {Promise<Array>}
 */
export async function listSessionAttendees(sessionId, filters = {}) {
  if (!sessionId) return [];

  let query = supabase
    .from(TABLES.NEXTGEN_ATTENDEES)
    .select("*")
    .eq("session_id", sessionId)
    .order("submitted_at", { ascending: false });

  if (filters.classLevel && filters.classLevel !== "ALL") {
    query = query.eq("class_level", Number(filters.classLevel));
  }

  const { data, error } = await query;
  if (error) {
    console.error("Error listing session attendees:", error);
    return [];
  }

  let list = (data || []).map(row => {
    const item = toCamelCase(row);
    item.student_name = item.studentName;
    item.class_level = item.classLevel;
    item.school_name = item.schoolName;
    item.phone_normalized = item.phoneNormalized;
    item.submitted_at = item.submittedAt;
    item.admission_number = item.admissionNumber || row.admission_number || "";
    item.is_success_student = Boolean(item.isSuccessStudent || row.is_success_student || item.admission_number);
    return item;
  });

  if (filters.search && String(filters.search).trim()) {
    const q = String(filters.search).trim().toLowerCase();
    list = list.filter(a =>
      (a.studentName || "").toLowerCase().includes(q) ||
      (a.phone || "").includes(q) ||
      (a.schoolName || "").toLowerCase().includes(q) ||
      (a.admissionNumber || a.admission_number || "").toLowerCase().includes(q)
    );
  }

  return list;
}

/**
 * Exports attendees of a specific session to a CSV file.
 * Formula-injection protected using sanitizeCsvValue().
 * @param {Object} session
 * @param {Array} attendees
 */
export function exportSessionAttendeesToCSV(session, attendees = []) {
  if (!session) {
    throw new Error("Session information is required for export.");
  }

  const columns = [
    { label: "Session Name", key: "sessionTitle" },
    { label: "Facilitator", key: "facilitatorName" },
    { label: "Session Date", key: "sessionDate" },
    { label: "Student Name", key: "studentName" },
    { label: "Admission No.", key: "admissionNumber" },
    { label: "SUCCESS Student", key: "isSuccessStudent" },
    { label: "Class", key: "classLevel" },
    { label: "School / Institution", key: "schoolName" },
    { label: "Phone Number", key: "phone" },
    { label: "Submitted At", key: "submittedAtFormatted" }
  ];

  const sessionDateFormatted = (session.scheduledAt || session.scheduled_at) ? formatLogDate(session.scheduledAt || session.scheduled_at) : "—";

  const rows = attendees.map(a => ({
    sessionTitle: session.title || "NEXTGEN Session",
    facilitatorName: session.facilitatorName || session.facilitator_name || "SUCCESS ACADEMY",
    sessionDate: sessionDateFormatted,
    studentName: a.studentName || a.student_name || "",
    admissionNumber: a.admissionNumber || a.admission_number || "—",
    isSuccessStudent: (a.isSuccessStudent || a.is_success_student || a.admissionNumber || a.admission_number) ? "Yes" : "No",
    classLevel: (a.classLevel || a.class_level) ? `Class ${a.classLevel || a.class_level}` : "",
    schoolName: a.schoolName || a.school_name || "",
    phone: a.phone || a.phoneNormalized || a.phone_normalized || "",
    submittedAtFormatted: (a.submittedAt || a.submitted_at) ? formatISTTimestamp(a.submittedAt || a.submitted_at) : ""
  }));

  const csvContent = toCSV(rows, columns);

  // Filename format: NEXTGEN_<Session_Title>_Attendees_<YYYY-MM-DD>.csv
  const safeTitle = (session.title || "Session")
    .replace(/[^a-zA-Z0-9_\-]/g, "_")
    .replace(/_+/g, "_")
    .slice(0, 30);
  const dateStr = getISTTodayIso();
  const filename = `NEXTGEN_${safeTitle}_Attendees_${dateStr}.csv`;

  downloadCSV(filename, csvContent);
  return rows.length;
}

/**
 * Calculates overview statistics for NEXTGEN admin dashboard from actual DB records.
 * @returns {Promise<{ totalSessions: number, totalCheckIns: number, totalAttendees: number, liveSession: Object|null, scheduledCount: number, finishedCount: number, finishedSessions: number }>}
 */
export async function getNextgenDashboardStats() {
  const [sessionsRes, attendeesRes] = await Promise.all([
    supabase.from(TABLES.NEXTGEN_SESSIONS).select("id, title, facilitator_name, scheduled_at, status, meet_url"),
    supabase.from(TABLES.NEXTGEN_ATTENDEES).select("id", { count: "exact", head: true })
  ]);

  const sessions = sessionsRes.data || [];
  const totalCheckIns = attendeesRes.count || 0;

  const liveSession = sessions.find(s => s.status === NEXTGEN_STATUS.LIVE);
  const scheduledCount = sessions.filter(s => s.status === NEXTGEN_STATUS.SCHEDULED).length;
  const finishedCount = sessions.filter(s => s.status === NEXTGEN_STATUS.FINISHED).length;

  return {
    totalSessions: sessions.length,
    totalCheckIns,
    totalAttendees: totalCheckIns,
    liveSession: liveSession ? normalizeSession(liveSession) : null,
    scheduledCount,
    scheduledSessions: scheduledCount,
    finishedCount,
    finishedSessions: finishedCount
  };
}
