// ==========================================================================
// AUTH SERVICE — SUPABASE
// Admins sign in with email + password (standard Supabase Auth).
// Students sign in with Admission Number + password — internally mapped to
// a synthetic email (admissionNumber@students.successacademy.app).
// ==========================================================================

import { supabase, TABLES } from "../config/supabase-config.js";

const STUDENT_EMAIL_DOMAIN = "students.successacademy.app";

export function admissionNumberToEmail(admissionNumber) {
  return `${admissionNumber.trim().toLowerCase()}@${STUDENT_EMAIL_DOMAIN}`;
}

export function parseAuthError(err) {
  if (!err) return "An unexpected error occurred. Please try again.";
  const msg = (err.message || "").toLowerCase();
  if (msg.includes("invalid login credentials") || msg.includes("invalid credentials")) {
    return "Invalid email or password. Please verify your credentials or ensure the account has been created in Supabase.";
  }
  if (msg.includes("email not confirmed")) {
    return "Email address has not been confirmed.";
  }
  if (msg.includes("too many requests")) {
    return "Too many failed login attempts. Please wait a few minutes and try again.";
  }
  return err.message || "Sign in failed. Please try again.";
}

/** Get admin user profile from /users table */
export async function getUserProfile(uid) {
  const { data, error } = await supabase
    .from(TABLES.USERS)
    .select("*")
    .eq("id", uid)
    .maybeSingle();

  if (error) {
    console.error("Error fetching user profile:", error);
    return null;
  }
  return data ? { id: data.id, role: data.role, name: data.name, branch: data.branch, email: data.email } : null;
}

/** Get student profile from /students table */
export async function getStudentByUid(uid) {
  const { data, error } = await supabase
    .from(TABLES.STUDENTS)
    .select("*")
    .eq("uid", uid)
    .maybeSingle();

  if (error) {
    console.error("Error fetching student profile:", error);
    return null;
  }
  if (!data) return null;
  return {
    id: data.id,
    uid: data.uid,
    admissionNumber: data.admission_number,
    name: data.name,
    class: data.class,
    branch: data.branch,
    phone: data.phone,
    parentName: data.parent_name,
    email: data.email,
    loginDisabled: data.login_disabled,
    subjects: data.subjects
  };
}

/** Get teacher profile from /teachers table by uid, email, or phone */
export async function getTeacherProfile(uid, email = null, phone = null) {
  try {
    // 1. Try search by uid
    if (uid) {
      const { data: byUid, error: errUid } = await supabase
        .from(TABLES.TEACHERS)
        .select("*")
        .eq("uid", uid)
        .maybeSingle();
      if (!errUid && byUid) {
        return {
          id: byUid.id,
          uid: byUid.uid,
          name: byUid.name,
          email: byUid.email,
          phone: byUid.phone,
          branch: byUid.branch,
          subjects: byUid.subjects || [],
          classes: byUid.classes || [],
          status: byUid.status || "Active",
          notes: byUid.notes || "",
          role: "teacher"
        };
      }
    }

    // 2. Fallback search by email
    if (email) {
      const cleanEmail = String(email).trim().toLowerCase();
      const { data: byEmail, error: errEmail } = await supabase
        .from(TABLES.TEACHERS)
        .select("*")
        .ilike("email", cleanEmail)
        .maybeSingle();
      if (!errEmail && byEmail) {
        return {
          id: byEmail.id,
          uid: byEmail.uid || uid,
          name: byEmail.name,
          email: byEmail.email,
          phone: byEmail.phone,
          branch: byEmail.branch,
          subjects: byEmail.subjects || [],
          classes: byEmail.classes || [],
          status: byEmail.status || "Active",
          notes: byEmail.notes || "",
          role: "teacher"
        };
      }
    }

    // 3. Fallback search by phone
    if (phone) {
      const cleanPhone = String(phone).replace(/\D/g, "");
      const { data: byPhone, error: errPhone } = await supabase
        .from(TABLES.TEACHERS)
        .select("*")
        .ilike("phone", `%${cleanPhone}%`)
        .maybeSingle();
      if (!errPhone && byPhone) {
        return {
          id: byPhone.id,
          uid: byPhone.uid || uid,
          name: byPhone.name,
          email: byPhone.email,
          phone: byPhone.phone,
          branch: byPhone.branch,
          subjects: byPhone.subjects || [],
          classes: byPhone.classes || [],
          status: byPhone.status || "Active",
          notes: byPhone.notes || "",
          role: "teacher"
        };
      }
    }

    return null;
  } catch (err) {
    console.error("Error fetching teacher profile:", err);
    return null;
  }
}

/** Sign in an admin using email + password. Verifies role === 'admin' in /users. */
export async function adminLogin(email, password) {
  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim(),
    password
  });

  if (error) throw new Error(parseAuthError(error));

  const uid = data.user.id;
  const profile = await getUserProfile(uid);

  if (!profile || profile.role !== "admin") {
    await supabase.auth.signOut();
    throw new Error("This account is not authorized for admin access.");
  }

  const result = { uid, ...profile };
  sessionStorage.setItem("success_user_admin", JSON.stringify(result));
  return result;
}

/** Sign in a student using Admission Number + password. */
export async function studentLogin(admissionNumber, password) {
  const email = admissionNumberToEmail(admissionNumber);
  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password
  });

  if (error) throw new Error("Invalid admission number or password.");

  const uid = data.user.id;
  const student = await getStudentByUid(uid);

  if (!student) {
    await supabase.auth.signOut();
    throw new Error("No student record found for this account. Contact your branch admin.");
  }

  if (student.loginDisabled) {
    await supabase.auth.signOut();
    throw new Error("This account has been disabled. Contact your branch admin.");
  }

  const result = { uid, ...student };
  sessionStorage.setItem("success_user_student", JSON.stringify(result));
  return result;
}

/** Sign in a teacher using email/phone + password. */
export async function teacherLogin(emailOrPhone, password) {
  const input = String(emailOrPhone || "").trim();
  let email = input;

  // If input looks like phone number without @, synthesize faculty email or lookup
  if (!input.includes("@")) {
    const digits = input.replace(/\D/g, "");
    email = `${digits}@faculty.successacademy.app`;
  }

  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password
  });

  if (error) {
    // If synthetic email failed, also try raw input
    if (email !== input) {
      const { data: retryData, error: retryErr } = await supabase.auth.signInWithPassword({
        email: input,
        password
      });
      if (retryErr) throw new Error(parseAuthError(retryErr));
      return await resolveTeacherSession(retryData.user.id, input, input);
    }
    throw new Error(parseAuthError(error));
  }

  return await resolveTeacherSession(data.user.id, email, input);
}

async function resolveTeacherSession(uid, email, originalInput) {
  const teacher = await getTeacherProfile(uid, email, originalInput);
  if (!teacher) {
    // Check if user has teacher role in users table
    const userProfile = await getUserProfile(uid);
    if (userProfile && (userProfile.role === "teacher" || userProfile.role === "admin")) {
      const fallbackResult = {
        id: userProfile.id,
        uid: userProfile.id,
        name: userProfile.name,
        email: userProfile.email,
        branch: userProfile.branch || "ALL",
        role: "teacher",
        subjects: [],
        classes: ["8", "9", "10", "11", "12"],
        status: "Active"
      };
      sessionStorage.setItem("success_user_teacher", JSON.stringify(fallbackResult));
      return fallbackResult;
    }

    await supabase.auth.signOut();
    throw new Error("No faculty profile found for this account. Contact your branch admin.");
  }

  if (teacher.status === "Inactive") {
    await supabase.auth.signOut();
    throw new Error("This faculty account has been set to Inactive. Contact your branch admin.");
  }

  const result = { uid, ...teacher };
  sessionStorage.setItem("success_user_teacher", JSON.stringify(result));
  return result;
}

export function logout() {
  sessionStorage.removeItem("success_user_admin");
  sessionStorage.removeItem("success_user_student");
  sessionStorage.removeItem("success_user_teacher");
  return supabase.auth.signOut();
}

/** Subscribe to auth state changes */
export function onAuthChange(callback) {
  const { data: listener } = supabase.auth.onAuthStateChange((event, session) => {
    callback(session ? session.user : null);
  });
  return () => listener.subscription.unsubscribe();
}

/** Guard a page: redirects if not authenticated as the required role. */
export function requireAuth(requiredRole, loginPath) {
  return new Promise((resolve) => {
    const cacheKey = `success_user_${requiredRole}`;
    let isResolved = false;

    // Attempt instant resolution from session storage cache
    const cached = sessionStorage.getItem(cacheKey);
    if (cached) {
      try {
        const parsed = JSON.parse(cached);
        isResolved = true;
        resolve(parsed);
      } catch (err) {
        console.warn("Failed to parse cached auth state", err);
      }
    }

    // Safety timeout: if getSession takes more than 3.5 seconds and not yet resolved, redirect
    const timer = setTimeout(() => {
      if (!isResolved) {
        const fallback = sessionStorage.getItem(cacheKey);
        if (fallback) {
          try {
            resolve(JSON.parse(fallback));
            return;
          } catch (_) {}
        }
        console.warn("Auth check timed out, redirecting to login:", loginPath);
        window.location.href = loginPath;
      }
    }, 3500);

    supabase.auth.getSession()
      .then(async ({ data: { session } }) => {
        clearTimeout(timer);
        if (!session || !session.user) {
          sessionStorage.removeItem(cacheKey);
          window.location.href = loginPath;
          return;
        }

        try {
          let profile;
          const uid = session.user.id;

          if (requiredRole === "admin") {
            profile = await getUserProfile(uid);
            if (!profile || profile.role !== "admin") {
              sessionStorage.removeItem(cacheKey);
              window.location.href = loginPath;
              return;
            }
            profile = { uid, ...profile };
          } else if (requiredRole === "teacher") {
            profile = await getTeacherProfile(uid, session.user.email);
            if (!profile) {
              const uProfile = await getUserProfile(uid);
              if (uProfile && (uProfile.role === "teacher" || uProfile.role === "admin")) {
                profile = {
                  id: uProfile.id,
                  uid: uProfile.id,
                  name: uProfile.name,
                  email: uProfile.email,
                  branch: uProfile.branch || "ALL",
                  role: "teacher",
                  subjects: [],
                  classes: ["8", "9", "10", "11", "12"],
                  status: "Active"
                };
              }
            }
            if (!profile || profile.status === "Inactive") {
              sessionStorage.removeItem(cacheKey);
              window.location.href = loginPath;
              return;
            }
            profile = { uid, ...profile };
          } else {
            profile = await getStudentByUid(uid);
            if (!profile || profile.loginDisabled) {
              sessionStorage.removeItem(cacheKey);
              window.location.href = loginPath;
              return;
            }
            profile = { uid, ...profile };
          }

          sessionStorage.setItem(cacheKey, JSON.stringify(profile));
          if (!isResolved) {
            isResolved = true;
            resolve(profile);
          }
        } catch (e) {
          console.error("Auth guard error:", e);
          sessionStorage.removeItem(cacheKey);
          window.location.href = loginPath;
        }
      })
      .catch((err) => {
        clearTimeout(timer);
        console.error("getSession error:", err);
        if (!isResolved) {
          window.location.href = loginPath;
        }
      });
  });
}

export async function changeOwnPassword(currentPassword, newPassword) {
  const { data, error } = await supabase.auth.updateUser({ password: newPassword });
  if (error) throw new Error(error.message);

  // Sync to teachers table if user is a teacher
  try {
    const user = data?.user;
    if (user?.id) {
      await supabase
        .from(TABLES.TEACHERS)
        .update({ password: newPassword })
        .eq("uid", user.id);
    }
  } catch (err) {
    console.warn("Could not sync teacher profile password:", err);
  }
}
