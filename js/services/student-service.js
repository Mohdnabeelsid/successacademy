// ==========================================================================
// STUDENT SERVICE — SUPABASE
// Handles student CRUD, credential generation (admission no + password),
// login enable/disable, and bulk Excel import.
// ==========================================================================

import {
  SUPABASE_URL,
  SUPABASE_ANON_KEY,
  TABLES,
  supabase,
  createClient
} from "../config/supabase-config.js";
import { admissionNumberToEmail } from "./auth-service.js";
import {
  createRow,
  updateRowById,
  deleteRowById,
  getAllRows,
  getRowsWhere,
  getRowById,
  toCamelCase,
  toSnakeCase
} from "./supabase-service.js";
import { getISTNowIsoTimestamp } from "../utils/date-time.js";

/**
 * Normalizes class string representation (e.g., "Class 10" -> "10")
 * @param {string|number} cls
 * @returns {string}
 */
export function normalizeClass(cls) {
  if (!cls) return "";
  return String(cls)
    .trim()
    .replace(/^class\s*/i, "")
    .replace(/(\d+)(st|nd|rd|th)\b/i, "$1")
    .trim();
}

/**
 * Normalizes branch code representation (e.g. "Mannancherry" -> "MAN", "Alappuzha" -> "ALP")
 * @param {string} branch
 * @returns {string}
 */
export function normalizeBranch(branch) {
  if (!branch) return "";
  const b = String(branch).trim().toUpperCase();
  if (b.startsWith("MAN")) return "MAN";
  if (b.startsWith("ALP")) return "ALP";
  if (b === "ALL") return "ALL";
  return b;
}

function randomPassword(len = 8) {
  const chars = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  let out = "";
  for (let i = 0; i < len; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

function getSecondaryClient() {
  return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
}

async function createAuthUserSecondary(email, password) {
  const secondaryClient = getSecondaryClient();
  const { data, error } = await secondaryClient.auth.signUp({
    email,
    password
  });

  if (error) {
    // If account already exists in Supabase Auth, attempt recovery by signing in
    if (error.message.includes("User already registered") || error.message.includes("already exists")) {
      const { data: signInData, error: signInErr } = await secondaryClient.auth.signInWithPassword({
        email,
        password
      });
      if (!signInErr && signInData?.user) {
        return signInData.user.id;
      }
      throw new Error(`The login account "${email}" already exists in Supabase Auth. Please remove this email from Supabase Dashboard (Authentication → Users) or check credentials.`);
    }

    if (error.message.includes("rate limit") || error.status === 429 || error.code === "over_email_send_rate_limit") {
      throw new Error(`Supabase Email Rate Limit Exceeded. Please turn OFF 'Confirm email' in Supabase Dashboard (Authentication ➔ Providers ➔ Email ➔ Confirm email = OFF).`);
    }
    throw error;
  }

  if (!data.user) {
    throw new Error("Failed to register user in Supabase Authentication.");
  }
  return data.user.id;
}

/** Create a student record + Supabase Auth login in one step. */
export async function createStudentWithCredentials(studentData) {
  const admissionNumber = String(studentData.admissionNumber || "").trim();
  const name = String(studentData.name || "").trim();
  const studentClass = normalizeClass(studentData.class);

  if (!admissionNumber) throw new Error("Admission number is required.");
  if (!name) throw new Error("Student name is required.");
  if (!studentClass) throw new Error("Class is required.");

  // 1. Check if a student with this admission number already exists in database
  const existingDocs = await getRowsWhere(TABLES.STUDENTS, "admissionNumber", "==", admissionNumber);
  if (existingDocs.length > 0) {
    throw new Error(`A student with admission number "${admissionNumber}" already exists in the database.`);
  }

  const password = studentData.password || randomPassword();
  const email = admissionNumberToEmail(admissionNumber);

  // 2. Create secondary Auth user (or reuse existing Auth account)
  const uid = await createAuthUserSecondary(email, password);

  // 3. Insert student record into Supabase table
  const id = await createRow(TABLES.STUDENTS, {
    admissionNumber,
    name,
    class: studentClass,
    branch: studentData.branch || "MAN",
    phone: studentData.phone || "",
    parentName: studentData.parentName || "",
    password,
    uid,
    email,
    loginDisabled: false
  });

  return { id, uid, admissionNumber, password };
}

/**
 * Returns students from the database.
 * By default, students whose login is disabled are excluded from all lists
 * across the portal (rosters, dashboards, reports, exam marks, attendance).
 *
 * @param {Object}  filters
 * @param {string}  [filters.branch]          - Filter by branch code
 * @param {string}  [filters.class]           - Filter by class
 * @param {string}  [filters.search]          - Filter by name / admission number / phone
 * @param {boolean} [filters.includeDisabled] - Set true ONLY on Student Management
 *                                              page so admins can manage disabled accounts.
 *                                              Everywhere else this must stay false/omitted.
 */
export async function listStudents(filters = {}) {
  let query = supabase
    .from(TABLES.STUDENTS)
    .select("*")
    .order("name", { ascending: true });

  if (filters.class) {
    const rawCls = normalizeClass(filters.class);
    const variants = Array.from(new Set([
      rawCls,
      `Class ${rawCls}`,
      `class ${rawCls}`,
      `${rawCls}th`,
      `Class ${rawCls}th`,
      `class ${rawCls}th`
    ]));
    query = query.in("class", variants);
  }

  let { data, error } = await query;
  if (error) {
    console.warn("Error listing students with class query, retrying broad query:", error);
    const retry = await supabase.from(TABLES.STUDENTS).select("*").order("name", { ascending: true });
    data = retry.data;
    error = retry.error;
    if (error) {
      console.error("Error listing students:", error);
      return [];
    }
  }

  let students = (data || []).map(toCamelCase);

  if (!filters.includeDisabled) {
    students = students.filter((s) => s.loginDisabled !== true && s.loginDisabled !== "true");
  }

  if (filters.class) {
    const targetCls = normalizeClass(filters.class);
    students = students.filter((s) => normalizeClass(s.class) === targetCls);
  }

  if (filters.branch && filters.branch !== "ALL") {
    const targetBranch = normalizeBranch(filters.branch);
    students = students.filter((s) => {
      const sb = normalizeBranch(s.branch);
      return !sb || sb === targetBranch || sb === "ALL";
    });
  }
  if (filters.search) {
    const q = filters.search.toLowerCase();
    students = students.filter(
      (s) =>
        s.name?.toLowerCase().includes(q) ||
        s.admissionNumber?.toLowerCase().includes(q) ||
        s.phone?.includes(q)
    );
  }
  return students;
}

/**
 * Convenience helper to list students filtered by branch.
 * @param {string} branch
 * @returns {Promise<Array>}
 */
export async function getStudentsByBranch(branch) {
  return listStudents({ branch });
}

export async function getStudent(id) {
  return getRowById(TABLES.STUDENTS, id);
}

export async function updateStudent(id, data) {
  const updates = { ...data };
  if (updates.class !== undefined) {
    updates.class = normalizeClass(updates.class);
  }
  return updateRowById(TABLES.STUDENTS, id, updates);
}

export async function deleteStudent(id) {
  return deleteRowById(TABLES.STUDENTS, id);
}

export async function toggleLogin(id, disabled) {
  return updateRowById(TABLES.STUDENTS, id, { loginDisabled: disabled });
}

/** Generates & stores a new random password for a student. */
export async function resetStudentPassword(studentId) {
  const student = await getStudent(studentId);
  if (!student) throw new Error("Student not found.");
  const newPassword = randomPassword();

  // Call RPC using authenticated admin client
  const { error: rpcErr } = await supabase.rpc("reset_student_password", {
    p_admission: student.admissionNumber,
    p_new_password: newPassword
  });

  if (rpcErr) {
    console.warn("RPC reset_student_password failed:", rpcErr);
    await updateRowById(TABLES.STUDENTS, studentId, {
      password: newPassword,
      pendingPasswordReset: newPassword,
      pendingPasswordResetAt: getISTNowIsoTimestamp()
    });
  }

  return newPassword;
}

function getRowVal(row, keys) {
  for (const k of keys) {
    if (row[k] !== undefined && row[k] !== null && String(row[k]).trim() !== "") {
      return String(row[k]).trim();
    }
  }
  return "";
}

export async function bulkImportStudents(rows, defaultBranch = "MAN", onProgress = null) {
  const results = { total: rows.length, success: 0, skipped: 0, failed: [] };
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const name = getRowVal(row, ["name", "Name", "Student Name", "NAME", "StudentName"]);
    const admissionNumber = getRowVal(row, ["admissionNumber", "Admission Number", "ADMISSION NUMBER", "Admission No", "AdmissionNo", "admission_number"]);
    const studentClass = normalizeClass(getRowVal(row, ["class", "Class", "CLASS", "Grade"]));
    const branch = getRowVal(row, ["branch", "Branch", "BRANCH"]) || defaultBranch || "MAN";
    const phone = getRowVal(row, ["phone", "Phone", "PHONE", "Phone Number", "Mobile"]);
    const parentName = getRowVal(row, ["parentName", "Parent Name", "PARENT NAME", "ParentName", "Guardian Name"]);

    if (onProgress) {
      onProgress({
        current: i + 1,
        total: rows.length,
        percent: Math.round(((i + 1) / rows.length) * 100),
        currentStudent: name || admissionNumber || `Row ${i + 1}`
      });
    }

    try {
      if (!admissionNumber) {
        throw new Error("Missing or invalid Admission Number.");
      }
      if (!name) {
        throw new Error("Missing student Name.");
      }
      if (!studentClass) {
        throw new Error("Missing Class.");
      }

      await createStudentWithCredentials({
        name,
        admissionNumber,
        class: studentClass,
        branch,
        phone,
        parentName
      });
      results.success++;

      if (i < rows.length - 1) {
        await new Promise((res) => setTimeout(res, 100));
      }
    } catch (err) {
      if (err.message.includes("already exists in the database")) {
        results.skipped++;
      } else {
        results.failed.push({
          rowNum: i + 1,
          admissionNumber: admissionNumber || "—",
          name: name || "—",
          error: err.message
        });
      }
    }
  }
  return results;
}

export function excelTemplateRows() {
  return [
    { "Admission Number": "SA2026001", Name: "Student Name", Class: "8", Branch: "MAN", "Parent Name": "Parent Name", Phone: "9800000000" }
  ];
}
