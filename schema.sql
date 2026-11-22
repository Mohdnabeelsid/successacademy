-- ==========================================================================
-- SUCCESS Learning Log — Supabase Database Schema & Row Level Security (RLS)
-- Copy and run this script in your Supabase SQL Editor (SQL Editor → New Query)
-- ==========================================================================

-- 1. Enable UUID Extension
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 2. Create Users Table (Admin Profiles)
CREATE TABLE IF NOT EXISTS public.users (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'admin' CHECK (role IN ('admin', 'student', 'teacher')),
  branch TEXT DEFAULT 'MAN',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Ensure users_role_check includes 'teacher' on existing databases
DO $$
BEGIN
  ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_role_check;
  ALTER TABLE public.users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'student', 'teacher'));
EXCEPTION
  WHEN OTHERS THEN NULL;
END $$;

-- 3. Create Students Table
CREATE TABLE IF NOT EXISTS public.students (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  uid UUID UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  admission_number TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  class TEXT NOT NULL,
  branch TEXT NOT NULL,
  phone TEXT DEFAULT '',
  parent_name TEXT DEFAULT '',
  password TEXT, -- Initial or plain reference password managed by admin
  email TEXT UNIQUE NOT NULL,
  login_disabled BOOLEAN DEFAULT FALSE,
  pending_password_reset TEXT,
  pending_password_reset_at TIMESTAMPTZ,
  subjects JSONB DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Ensure subjects column exists on existing databases
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS subjects JSONB DEFAULT '[]'::jsonb;

-- 4. Create Study Logs Table
CREATE TABLE IF NOT EXISTS public.study_logs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  student_id UUID NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  date DATE NOT NULL,
  day TEXT NOT NULL,
  subject TEXT NOT NULL,
  duration_minutes INTEGER NOT NULL DEFAULT 0,
  start_time TEXT DEFAULT '',
  end_time TEXT DEFAULT '',
  chapter TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Approved', 'Needs Correction')),
  admin_comment TEXT DEFAULT '',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Ensure start_time and end_time exist on existing databases
ALTER TABLE public.study_logs ADD COLUMN IF NOT EXISTS start_time TEXT DEFAULT '';
ALTER TABLE public.study_logs ADD COLUMN IF NOT EXISTS end_time TEXT DEFAULT '';

-- 5. Create Exams Table
CREATE TABLE IF NOT EXISTS public.exams (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  title TEXT NOT NULL,
  exam_type TEXT NOT NULL DEFAULT 'Onam Exam',
  class TEXT NOT NULL,
  branch TEXT NOT NULL DEFAULT 'MAN',
  subject TEXT NOT NULL DEFAULT 'All Subjects',
  exam_date DATE NOT NULL,
  start_time TEXT DEFAULT '',
  duration_minutes INTEGER DEFAULT 60,
  end_time TEXT DEFAULT '',
  max_marks NUMERIC(5,2) NOT NULL DEFAULT 100,
  passing_marks NUMERIC(5,2) NOT NULL DEFAULT 35,
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'ongoing', 'completed', 'cancelled')),
  is_published BOOLEAN NOT NULL DEFAULT FALSE,
  published_at TIMESTAMPTZ,
  finalized_at TIMESTAMPTZ,
  finalized_by UUID,
  academic_year TEXT DEFAULT '2026-2027',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 6. Create Exam Marks Table
CREATE TABLE IF NOT EXISTS public.exam_marks (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  exam_id UUID NOT NULL REFERENCES public.exams(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  subject TEXT NOT NULL DEFAULT '',
  marks_obtained NUMERIC(5,2),
  max_marks NUMERIC(5,2) DEFAULT 100,
  is_absent BOOLEAN DEFAULT FALSE,
  remarks TEXT DEFAULT '',
  entered_by TEXT DEFAULT 'admin',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'locked')),
  verified_by UUID,
  verified_at TIMESTAMPTZ,
  change_history JSONB DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(exam_id, student_id, subject)
);

-- 7. Reference Tables
CREATE TABLE IF NOT EXISTS public.branches (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Seed official branches (Alappuzha & Mannancherry)
INSERT INTO public.branches (id, name, code) VALUES
  ('ALP', 'Alappuzha', 'ALP'),
  ('MAN', 'Mannancherry', 'MAN')
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.classes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  grade_level INTEGER,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.subjects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  code TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.academic_years (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  is_current BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 8. Indexes for Performance
CREATE INDEX IF NOT EXISTS idx_students_admission ON public.students(admission_number);
CREATE INDEX IF NOT EXISTS idx_students_uid ON public.students(uid);
CREATE INDEX IF NOT EXISTS idx_study_logs_student_id ON public.study_logs(student_id);
CREATE INDEX IF NOT EXISTS idx_study_logs_date ON public.study_logs(date);
CREATE INDEX IF NOT EXISTS idx_study_logs_status ON public.study_logs(status);
CREATE INDEX IF NOT EXISTS idx_exams_class ON public.exams(class);
CREATE INDEX IF NOT EXISTS idx_exams_date ON public.exams(exam_date);
CREATE INDEX IF NOT EXISTS idx_exam_marks_exam ON public.exam_marks(exam_id);
CREATE INDEX IF NOT EXISTS idx_exam_marks_student ON public.exam_marks(student_id);

-- 7. Updated At Trigger Function
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public;

DROP TRIGGER IF EXISTS trg_users_updated_at ON public.users;
CREATE TRIGGER trg_users_updated_at BEFORE UPDATE ON public.users FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_students_updated_at ON public.students;
CREATE TRIGGER trg_students_updated_at BEFORE UPDATE ON public.students FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 11. RPC Function to sync password resets in both auth.users and public.students
CREATE OR REPLACE FUNCTION public.reset_student_password(
  p_admission text,
  p_new_password text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_email text;
BEGIN
  -- Strict admin check: Only authenticated admins can reset passwords
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Access denied. Only administrators can reset student passwords.';
  END IF;

  v_email := lower(p_admission) || '@students.successacademy.app';
  
  -- 1. Update Supabase Auth encrypted_password
  UPDATE auth.users
  SET encrypted_password = extensions.crypt(p_new_password, extensions.gen_salt('bf'))
  WHERE lower(email) = v_email;

  -- 2. Update public.students display password
  UPDATE public.students
  SET password = p_new_password,
      pending_password_reset = NULL,
      pending_password_reset_at = NULL
  WHERE lower(admission_number) = lower(p_admission);

  RETURN true;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.reset_student_password(text, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.reset_student_password(text, text) TO authenticated;

-- Reset Teacher Password RPC
CREATE OR REPLACE FUNCTION public.reset_teacher_password(
  p_teacher_id UUID,
  p_new_password TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid UUID;
  v_email TEXT;
  v_phone TEXT;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Access denied. Only administrators can reset faculty passwords.';
  END IF;

  SELECT uid, email, phone INTO v_uid, v_email, v_phone
  FROM public.teachers
  WHERE id = p_teacher_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Faculty record not found.';
  END IF;

  UPDATE public.teachers
  SET password = p_new_password,
      updated_at = NOW()
  WHERE id = p_teacher_id;

  IF v_uid IS NOT NULL THEN
    UPDATE auth.users
    SET encrypted_password = extensions.crypt(p_new_password, extensions.gen_salt('bf'))
    WHERE id = v_uid;
  ELSIF v_email IS NOT NULL AND v_email <> '' THEN
    UPDATE auth.users
    SET encrypted_password = extensions.crypt(p_new_password, extensions.gen_salt('bf'))
    WHERE lower(email) = lower(v_email);
  END IF;

  RETURN TRUE;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.reset_teacher_password(UUID, TEXT) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.reset_teacher_password(UUID, TEXT) TO authenticated;


-- 12. Password Sync Trigger: Automatically syncs password edits in public.students to auth.users
CREATE OR REPLACE FUNCTION public.trg_sync_student_password_to_auth()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF (TG_OP = 'UPDATE') AND (NEW.password IS DISTINCT FROM OLD.password) AND (NEW.email IS NOT NULL) THEN
    UPDATE auth.users
    SET encrypted_password = extensions.crypt(NEW.password, extensions.gen_salt('bf'))
    WHERE lower(email) = lower(NEW.email);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_student_password ON public.students;
CREATE TRIGGER trg_sync_student_password
  AFTER UPDATE OF password ON public.students
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_sync_student_password_to_auth();

DROP TRIGGER IF EXISTS trg_study_logs_updated_at ON public.study_logs;
CREATE TRIGGER trg_study_logs_updated_at BEFORE UPDATE ON public.study_logs FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 8. Row Level Security (RLS) Policies
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.students ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.study_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exam_marks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.classes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.academic_years ENABLE ROW LEVEL SECURITY;

-- Helper function to check if current user is admin
CREATE OR REPLACE FUNCTION is_admin()
RETURNS BOOLEAN AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.users
    WHERE id = auth.uid() AND role = 'admin'
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- Helper function to check if current user is an all-branch admin
CREATE OR REPLACE FUNCTION public.is_all_branch_admin()
RETURNS BOOLEAN AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.users
    WHERE id = auth.uid() AND role = 'admin' AND (branch IS NULL OR branch = 'ALL' OR branch = '')
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- Backwards compatibility alias
CREATE OR REPLACE FUNCTION public.is_super_admin()
RETURNS BOOLEAN AS $$
BEGIN
  RETURN is_all_branch_admin();
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- Helper function to check if current user is teacher
CREATE OR REPLACE FUNCTION public.is_teacher()
RETURNS BOOLEAN AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.users
    WHERE id = auth.uid() AND role = 'teacher'
  ) OR EXISTS (
    SELECT 1 FROM public.teachers
    WHERE uid = auth.uid() AND status = 'Active'
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

GRANT EXECUTE ON FUNCTION public.is_teacher() TO anon, authenticated;

-- Helper function to get current teacher id
CREATE OR REPLACE FUNCTION public.get_current_teacher_id()
RETURNS UUID AS $$
DECLARE
  v_teacher_id UUID;
BEGIN
  SELECT id INTO v_teacher_id
  FROM public.teachers
  WHERE uid = auth.uid()
  LIMIT 1;
  RETURN v_teacher_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

GRANT EXECUTE ON FUNCTION public.get_current_teacher_id() TO anon, authenticated;

-- Prevent branch admin from elevating their role or changing branch to ALL
CREATE OR REPLACE FUNCTION public.trg_protect_user_roles()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF (NEW.role IS DISTINCT FROM OLD.role) OR (NEW.branch IS DISTINCT FROM OLD.branch) THEN
    IF NOT is_all_branch_admin() THEN
      RAISE EXCEPTION 'Only all-branch administrators can modify user role or branch.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_user_roles ON public.users;
CREATE TRIGGER trg_protect_user_roles
  BEFORE UPDATE ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_protect_user_roles();

-- RLS Policies for Users
DROP POLICY IF EXISTS "Admins full access to users" ON public.users;
DROP POLICY IF EXISTS "Users read own profile" ON public.users;
DROP POLICY IF EXISTS "Authenticated users read users" ON public.users;
DROP POLICY IF EXISTS "Admins manage users" ON public.users;

-- Any authenticated user can read user profiles (needed for authentication, role checks, and UI names)
CREATE POLICY "Authenticated users read users" ON public.users
  FOR SELECT
  TO authenticated
  USING (true);

-- Admins can insert, update, delete user records
CREATE POLICY "Admins manage users" ON public.users
  FOR ALL
  TO authenticated
  USING (is_admin())
  WITH CHECK (is_admin());

-- Restrict student profile updates: non-admins can only change phone and parent_name
CREATE OR REPLACE FUNCTION public.trg_protect_student_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_admin() THEN
    IF (NEW.id IS DISTINCT FROM OLD.id) OR
       (NEW.uid IS DISTINCT FROM OLD.uid) OR
       (NEW.admission_number IS DISTINCT FROM OLD.admission_number) OR
       (NEW.name IS DISTINCT FROM OLD.name) OR
       (NEW.class IS DISTINCT FROM OLD.class) OR
       (NEW.branch IS DISTINCT FROM OLD.branch) OR
       (NEW.password IS DISTINCT FROM OLD.password) OR
       (NEW.email IS DISTINCT FROM OLD.email) OR
       (NEW.login_disabled IS DISTINCT FROM OLD.login_disabled) OR
       (NEW.pending_password_reset IS DISTINCT FROM OLD.pending_password_reset) OR
       (NEW.pending_password_reset_at IS DISTINCT FROM OLD.pending_password_reset_at) OR
       (NEW.subjects IS DISTINCT FROM OLD.subjects) OR
       (NEW.created_at IS DISTINCT FROM OLD.created_at) THEN
      RAISE EXCEPTION 'Non-admins can only update phone and parent_name.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_student_fields ON public.students;
CREATE TRIGGER trg_protect_student_fields
  BEFORE UPDATE ON public.students
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_protect_student_fields();

-- Helper to check if current user is staff (admin or teacher)
CREATE OR REPLACE FUNCTION public.is_staff()
RETURNS BOOLEAN AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.users
    WHERE id = auth.uid() AND role IN ('admin', 'teacher')
  ) OR EXISTS (
    SELECT 1 FROM public.teachers
    WHERE uid = auth.uid() AND status = 'Active'
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

GRANT EXECUTE ON FUNCTION public.is_staff() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_admin() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_teacher() TO anon, authenticated;

-- RLS Policies for Students
DROP POLICY IF EXISTS "Admins full access to students" ON public.students;
DROP POLICY IF EXISTS "Students read own record" ON public.students;
DROP POLICY IF EXISTS "Staff read students" ON public.students;
DROP POLICY IF EXISTS "Teachers and staff read students" ON public.students;
DROP POLICY IF EXISTS "Admins manage students" ON public.students;
DROP POLICY IF EXISTS "Students update own contact details" ON public.students;

-- 1. Staff (admins & teachers) can read all students; students can read their own record
CREATE POLICY "Staff read students" ON public.students
  FOR SELECT
  TO authenticated
  USING (
    is_staff() OR auth.uid() = uid
  );

-- 2. Admins have full management access (insert, update, delete)
CREATE POLICY "Admins manage students" ON public.students
  FOR ALL
  TO authenticated
  USING (is_admin())
  WITH CHECK (is_admin());

-- 3. Students can update their own record (field changes restricted by trg_protect_student_fields trigger)
CREATE POLICY "Students update own contact details" ON public.students
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = uid)
  WITH CHECK (auth.uid() = uid);

-- RLS Policies for Study Logs
DROP POLICY IF EXISTS "Admins full access to study_logs" ON public.study_logs;
CREATE POLICY "Admins full access to study_logs" ON public.study_logs FOR ALL USING (is_admin());

DROP POLICY IF EXISTS "Students read own study_logs" ON public.study_logs;
CREATE POLICY "Students read own study_logs" ON public.study_logs FOR SELECT USING (
  EXISTS (SELECT 1 FROM public.students WHERE id = public.study_logs.student_id AND uid = auth.uid())
);

DROP POLICY IF EXISTS "Students insert pending study_logs" ON public.study_logs;
DROP POLICY IF EXISTS "Students insert own study_logs" ON public.study_logs;
CREATE POLICY "Students insert own study_logs" ON public.study_logs FOR INSERT WITH CHECK (
  EXISTS (SELECT 1 FROM public.students WHERE id = public.study_logs.student_id AND uid = auth.uid())
);

-- Fix #1: Explicit DELETE policy for students (defense-in-depth).
-- Without this, the implicit Supabase deny applies, which is safe but fragile.
-- Granting students delete on their own rows lets them correct mistakes without admin.
DROP POLICY IF EXISTS "Students delete own study_logs" ON public.study_logs;
CREATE POLICY "Students delete own study_logs" ON public.study_logs FOR DELETE USING (
  EXISTS (SELECT 1 FROM public.students WHERE id = public.study_logs.student_id AND uid = auth.uid())
);


-- Fix #12: Split exams policy — admins & teachers can INSERT/UPDATE/DELETE;
-- all authenticated users (including students) can read exams.
DROP POLICY IF EXISTS "Authenticated users read exams" ON public.exams;
DROP POLICY IF EXISTS "Admins manage exams" ON public.exams;
DROP POLICY IF EXISTS "Staff manage exams" ON public.exams;
DROP POLICY IF EXISTS "Authenticated users manage exams" ON public.exams;

CREATE POLICY "Staff manage exams" ON public.exams
  FOR ALL USING (is_admin() OR is_teacher()) WITH CHECK (is_admin() OR is_teacher());

CREATE POLICY "Authenticated users read exams" ON public.exams
  FOR SELECT USING (auth.role() = 'authenticated');

-- Fix #13: Restrict exam_marks access by row ownership.
-- Admins have full access. Students can only read/write their OWN marks.
-- Previously any authenticated user could read or modify any student's marks.
DROP POLICY IF EXISTS "Admins full access to exam_marks" ON public.exam_marks;
DROP POLICY IF EXISTS "Students read own exam_marks" ON public.exam_marks;
DROP POLICY IF EXISTS "Students insert own exam_marks" ON public.exam_marks;
DROP POLICY IF EXISTS "Students update own exam_marks" ON public.exam_marks;
DROP POLICY IF EXISTS "Authenticated users manage exam_marks" ON public.exam_marks;
DROP POLICY IF EXISTS "Users manage own exam_marks" ON public.exam_marks;

CREATE POLICY "Users manage own exam_marks" ON public.exam_marks
  FOR ALL
  USING (
    is_admin() OR
    is_teacher() OR
    (
      EXISTS (
        SELECT 1 FROM public.students
        WHERE id = public.exam_marks.student_id
          AND uid = auth.uid()
      )
      AND EXISTS (
        SELECT 1 FROM public.exams
        WHERE id = public.exam_marks.exam_id
          AND is_published = TRUE
      )
    )
  )
  WITH CHECK (
    is_admin() OR is_teacher()
  );

-- RLS Policies for Reference Tables
DROP POLICY IF EXISTS "Authenticated users read branches" ON public.branches;
CREATE POLICY "Authenticated users read branches" ON public.branches FOR SELECT USING (auth.role() = 'authenticated');

DROP POLICY IF EXISTS "Admins manage branches" ON public.branches;
CREATE POLICY "Admins manage branches" ON public.branches FOR ALL USING (is_admin());

DROP POLICY IF EXISTS "Authenticated users read classes" ON public.classes;
CREATE POLICY "Authenticated users read classes" ON public.classes FOR SELECT USING (auth.role() = 'authenticated');

DROP POLICY IF EXISTS "Admins manage classes" ON public.classes;
CREATE POLICY "Admins manage classes" ON public.classes FOR ALL USING (is_admin());

DROP POLICY IF EXISTS "Authenticated users read subjects" ON public.subjects;
CREATE POLICY "Authenticated users read subjects" ON public.subjects FOR SELECT USING (auth.role() = 'authenticated');

DROP POLICY IF EXISTS "Admins manage subjects" ON public.subjects;
CREATE POLICY "Admins manage subjects" ON public.subjects FOR ALL USING (is_admin());

DROP POLICY IF EXISTS "Authenticated users read academic_years" ON public.academic_years;
CREATE POLICY "Authenticated users read academic_years" ON public.academic_years FOR SELECT USING (auth.role() = 'authenticated');

DROP POLICY IF EXISTS "Admins manage academic_years" ON public.academic_years;
CREATE POLICY "Admins manage academic_years" ON public.academic_years FOR ALL USING (is_admin());

-- ==========================================================================
-- 9. Attendance Management System: Sessions & Records
-- ==========================================================================

-- Attendance Sessions Table
CREATE TABLE IF NOT EXISTS public.attendance_sessions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  branch TEXT NOT NULL,
  class TEXT NOT NULL,
  date DATE NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT DEFAULT '',
  title TEXT DEFAULT '',
  academic_year TEXT DEFAULT '2026-2027',
  created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Ensure session_type column is removed if previously created
ALTER TABLE public.attendance_sessions DROP COLUMN IF EXISTS session_type;

-- Attendance Records Table
CREATE TABLE IF NOT EXISTS public.attendance_records (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  session_id UUID NOT NULL REFERENCES public.attendance_sessions(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('Present', 'Late', 'Absent')),
  remarks TEXT DEFAULT '',
  marked_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  marked_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(session_id, student_id)
);

-- Indexes for Attendance
CREATE INDEX IF NOT EXISTS idx_attendance_sessions_branch ON public.attendance_sessions(branch);
CREATE INDEX IF NOT EXISTS idx_attendance_sessions_class ON public.attendance_sessions(class);
CREATE INDEX IF NOT EXISTS idx_attendance_sessions_date ON public.attendance_sessions(date);
CREATE INDEX IF NOT EXISTS idx_attendance_sessions_composite ON public.attendance_sessions(branch, class, date);
CREATE INDEX IF NOT EXISTS idx_attendance_records_session_id ON public.attendance_records(session_id);
CREATE INDEX IF NOT EXISTS idx_attendance_records_student_id ON public.attendance_records(student_id);
CREATE INDEX IF NOT EXISTS idx_attendance_records_status ON public.attendance_records(status);

-- Ensure unique constraint on (branch, class, date, start_time)
ALTER TABLE public.attendance_sessions
  DROP CONSTRAINT IF EXISTS uq_attendance_sessions_branch_class_date_time;
ALTER TABLE public.attendance_sessions
  ADD CONSTRAINT uq_attendance_sessions_branch_class_date_time
  UNIQUE (branch, class, date, start_time);

-- Validation Trigger: Ensure end_time is after start_time when provided
CREATE OR REPLACE FUNCTION public.trg_validate_attendance_session_times()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.end_time IS NOT NULL AND NEW.end_time <> '' THEN
    IF NEW.end_time <= NEW.start_time THEN
      RAISE EXCEPTION 'End time must be after start time.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_attendance_session_times ON public.attendance_sessions;
CREATE TRIGGER trg_validate_attendance_session_times
  BEFORE INSERT OR UPDATE ON public.attendance_sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_validate_attendance_session_times();

-- Immutability Trigger: Block changing class or branch when session already has records
CREATE OR REPLACE FUNCTION public.trg_protect_attendance_session_immutability()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF (NEW.class IS DISTINCT FROM OLD.class) OR (NEW.branch IS DISTINCT FROM OLD.branch) THEN
    IF EXISTS (SELECT 1 FROM public.attendance_records WHERE session_id = OLD.id) THEN
      RAISE EXCEPTION 'Cannot modify class or branch of an attendance session that already has attendance records.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_attendance_session_immutability ON public.attendance_sessions;
CREATE TRIGGER trg_protect_attendance_session_immutability
  BEFORE UPDATE ON public.attendance_sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_protect_attendance_session_immutability();

-- Updated At Triggers for Attendance
DROP TRIGGER IF EXISTS trg_attendance_sessions_updated_at ON public.attendance_sessions;
CREATE TRIGGER trg_attendance_sessions_updated_at
  BEFORE UPDATE ON public.attendance_sessions
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_attendance_records_updated_at ON public.attendance_records;
CREATE TRIGGER trg_attendance_records_updated_at
  BEFORE UPDATE ON public.attendance_records
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Enable RLS
ALTER TABLE public.attendance_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_records ENABLE ROW LEVEL SECURITY;

-- Helper function to check branch admin access
-- If admin has a specific branch ('MAN', 'ALP', etc.), they can access only that branch.
-- If admin branch is NULL or 'ALL', they can access all branches.
CREATE OR REPLACE FUNCTION is_admin_for_branch(target_branch TEXT)
RETURNS BOOLEAN AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.users
    WHERE id = auth.uid()
      AND role = 'admin'
      AND (branch = target_branch OR branch IS NULL OR branch = 'ALL' OR branch = '')
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- RLS Policies for attendance_sessions
DROP POLICY IF EXISTS "Admins manage attendance sessions for permitted branch" ON public.attendance_sessions;
CREATE POLICY "Admins manage attendance sessions for permitted branch"
  ON public.attendance_sessions
  FOR ALL
  USING (is_admin_for_branch(branch))
  WITH CHECK (is_admin_for_branch(branch));

-- Students can read sessions for their own class & branch.
-- NOTE: We do NOT join back to attendance_records here, to avoid
-- the RLS recursion cycle (sessions <-> records cross-reference).
DROP POLICY IF EXISTS "Students read attendance sessions for their class & branch" ON public.attendance_sessions;
CREATE POLICY "Students read attendance sessions for their class & branch"
  ON public.attendance_sessions
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.students s
      WHERE s.uid = auth.uid()
        AND s.branch = public.attendance_sessions.branch
        AND (
          s.class = public.attendance_sessions.class
          OR s.class = ('Class ' || public.attendance_sessions.class)
          OR public.attendance_sessions.class = ('Class ' || s.class)
          OR regexp_replace(s.class, '^Class\s*', '', 'i') = regexp_replace(public.attendance_sessions.class, '^Class\s*', '', 'i')
        )
    )
  );

-- ==========================================================================
-- FIX: Infinite RLS recursion — attendance_records admin policy
-- Root cause: querying attendance_sessions (RLS-enabled) from inside the
-- attendance_records policy caused Postgres to detect a policy cycle:
--   attendance_records policy → attendance_sessions RLS →
--   attendance_sessions student policy → attendance_records → loop!
--
-- Fix: a SECURITY DEFINER function reads attendance_sessions bypassing RLS,
-- so no RLS policy is re-entered during evaluation.
-- ==========================================================================

-- Helper: reads session branch bypassing RLS (SECURITY DEFINER)
CREATE OR REPLACE FUNCTION get_session_branch(p_session_id UUID)
RETURNS TEXT AS $$
DECLARE
  v_branch TEXT;
BEGIN
  SELECT branch INTO v_branch
  FROM public.attendance_sessions
  WHERE id = p_session_id;
  RETURN v_branch;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

GRANT EXECUTE ON FUNCTION public.get_session_branch(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_admin_for_branch(TEXT) TO authenticated;

-- RLS Policies for attendance_records
DROP POLICY IF EXISTS "Admins manage attendance records for permitted branch" ON public.attendance_records;
CREATE POLICY "Admins manage attendance records for permitted branch"
  ON public.attendance_records
  FOR ALL
  USING (is_admin_for_branch(get_session_branch(session_id)))
  WITH CHECK (is_admin_for_branch(get_session_branch(session_id)));

DROP POLICY IF EXISTS "Students read own attendance records" ON public.attendance_records;
CREATE POLICY "Students read own attendance records"
  ON public.attendance_records
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.students s
      WHERE s.id = public.attendance_records.student_id
        AND s.uid = auth.uid()
    )
  );

-- Teachers manage attendance sessions & records
DROP POLICY IF EXISTS "Teachers manage attendance sessions" ON public.attendance_sessions;
CREATE POLICY "Teachers manage attendance sessions"
  ON public.attendance_sessions FOR ALL
  TO authenticated
  USING (is_admin() OR is_teacher())
  WITH CHECK (is_admin() OR is_teacher());

DROP POLICY IF EXISTS "Teachers manage attendance records" ON public.attendance_records;
CREATE POLICY "Teachers manage attendance records"
  ON public.attendance_records FOR ALL
  TO authenticated
  USING (is_admin() OR is_teacher())
  WITH CHECK (is_admin() OR is_teacher());

-- 10. Server-side RPC for admin attendance summary aggregation
CREATE OR REPLACE FUNCTION public.get_attendance_summary(
  p_branch text DEFAULT NULL,
  p_class text DEFAULT NULL,
  p_start_date date DEFAULT NULL,
  p_end_date date DEFAULT NULL
)
RETURNS TABLE (
  sessions_count bigint,
  total_records bigint,
  present_count bigint,
  late_count bigint,
  absent_count bigint,
  unmarked_count bigint,
  attended_count bigint,
  attendance_rate numeric
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_branch text;
  v_class text;
  v_user_branch text;
  v_sessions_count bigint;
  v_total_records bigint;
  v_present bigint;
  v_late bigint;
  v_absent bigint;
  v_attended bigint;
  v_rate numeric;
BEGIN
  -- Strict admin authorization check
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Access denied. Only administrators can query attendance summaries.';
  END IF;

  -- Enforce branch isolation for branch admins
  IF NOT is_all_branch_admin() THEN
    SELECT u.branch INTO v_user_branch FROM public.users u WHERE u.id = auth.uid();
    v_branch := v_user_branch;
  ELSE
    IF p_branch IS NULL OR p_branch = '' OR p_branch = 'ALL' THEN
      v_branch := NULL;
    ELSE
      v_branch := p_branch;
    END IF;
  END IF;

  v_class := NULLIF(trim(regexp_replace(COALESCE(p_class, ''), '^class\s*', '', 'i')), '');

  -- Count total sessions in scope
  SELECT COUNT(*)
  INTO v_sessions_count
  FROM public.attendance_sessions s
  WHERE (v_branch IS NULL OR s.branch = v_branch)
    AND (v_class IS NULL OR regexp_replace(s.class, '^class\s*', '', 'i') = v_class)
    AND (p_start_date IS NULL OR s.date >= p_start_date)
    AND (p_end_date IS NULL OR s.date <= p_end_date);

  -- Aggregate attendance records in scope
  SELECT
    COALESCE(COUNT(*), 0),
    COALESCE(COUNT(*) FILTER (WHERE r.status = 'Present'), 0),
    COALESCE(COUNT(*) FILTER (WHERE r.status = 'Late'), 0),
    COALESCE(COUNT(*) FILTER (WHERE r.status = 'Absent'), 0)
  INTO
    v_total_records,
    v_present,
    v_late,
    v_absent
  FROM public.attendance_records r
  JOIN public.attendance_sessions s ON s.id = r.session_id
  WHERE (v_branch IS NULL OR s.branch = v_branch)
    AND (v_class IS NULL OR regexp_replace(s.class, '^class\s*', '', 'i') = v_class)
    AND (p_start_date IS NULL OR s.date >= p_start_date)
    AND (p_end_date IS NULL OR s.date <= p_end_date);

  v_attended := v_present + v_late;
  IF (v_present + v_late + v_absent) > 0 THEN
    v_rate := ROUND(((v_present + v_late)::numeric / (v_present + v_late + v_absent)) * 100, 1);
  ELSE
    v_rate := 0;
  END IF;

  RETURN QUERY SELECT
    v_sessions_count,
    v_total_records,
    v_present,
    v_late,
    v_absent,
    0::bigint,
    v_attended,
    v_rate;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_attendance_summary(text, text, date, date) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_attendance_summary(text, text, date, date) TO authenticated;

-- ==========================================================================
-- 11. Fees Management System: Schedule & Payments
-- ==========================================================================

CREATE TABLE IF NOT EXISTS public.fee_schedule (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  class TEXT NOT NULL UNIQUE,
  monthly_fee NUMERIC(8,2) NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

INSERT INTO public.fee_schedule (class, monthly_fee) VALUES
  ('5', 700),
  ('6', 750),
  ('7', 800),
  ('8', 850),
  ('9', 900),
  ('10', 1000),
  ('11', 1400),
  ('11 Science', 1400),
  ('11 Commerce', 1400),
  ('12', 1400),
  ('12 Science', 1400),
  ('12 Commerce', 1400)
ON CONFLICT (class) DO UPDATE SET monthly_fee = EXCLUDED.monthly_fee;

CREATE TABLE IF NOT EXISTS public.fee_payments (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  student_id UUID NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  fee_type TEXT NOT NULL CHECK (fee_type IN ('admission', 'monthly')),
  amount NUMERIC(8,2) NOT NULL,
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash', 'upi')),
  payment_date DATE NOT NULL DEFAULT CURRENT_DATE,
  month_year TEXT DEFAULT NULL,
  academic_year TEXT DEFAULT '2026-2027',
  branch TEXT NOT NULL,
  remarks TEXT DEFAULT '',
  recorded_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_fee_payments_student ON public.fee_payments(student_id);
CREATE INDEX IF NOT EXISTS idx_fee_payments_type ON public.fee_payments(fee_type);
CREATE INDEX IF NOT EXISTS idx_fee_payments_date ON public.fee_payments(payment_date);
CREATE INDEX IF NOT EXISTS idx_fee_payments_month ON public.fee_payments(month_year);
CREATE INDEX IF NOT EXISTS idx_fee_payments_branch ON public.fee_payments(branch);

CREATE UNIQUE INDEX IF NOT EXISTS uq_fee_payments_admission 
  ON public.fee_payments(student_id) 
  WHERE fee_type = 'admission';

CREATE UNIQUE INDEX IF NOT EXISTS uq_fee_payments_monthly 
  ON public.fee_payments(student_id, month_year) 
  WHERE fee_type = 'monthly';

DROP TRIGGER IF EXISTS trg_fee_schedule_updated_at ON public.fee_schedule;
CREATE TRIGGER trg_fee_schedule_updated_at 
  BEFORE UPDATE ON public.fee_schedule 
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_fee_payments_updated_at ON public.fee_payments;
CREATE TRIGGER trg_fee_payments_updated_at 
  BEFORE UPDATE ON public.fee_payments 
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE public.fee_schedule ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fee_payments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authenticated users read fee schedule" ON public.fee_schedule;
CREATE POLICY "Authenticated users read fee schedule"
  ON public.fee_schedule FOR SELECT
  USING (auth.role() = 'authenticated');

DROP POLICY IF EXISTS "Admins manage fee schedule" ON public.fee_schedule;
CREATE POLICY "Admins manage fee schedule"
  ON public.fee_schedule FOR ALL
  USING (is_admin()) WITH CHECK (is_admin());

DROP POLICY IF EXISTS "Admins manage fee payments" ON public.fee_payments;
CREATE POLICY "Admins manage fee payments"
  ON public.fee_payments FOR ALL
  USING (is_admin_for_branch(branch))
  WITH CHECK (is_admin_for_branch(branch));

DROP POLICY IF EXISTS "Students read own fee payments" ON public.fee_payments;
CREATE POLICY "Students read own fee payments"
  ON public.fee_payments FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.students s
      WHERE s.id = public.fee_payments.student_id AND s.uid = auth.uid()
    )
  );

-- ==========================================================================
-- 8. Teachers & Class Diary Logs Module
-- ==========================================================================

CREATE TABLE IF NOT EXISTS public.teachers (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  uid UUID UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  phone TEXT DEFAULT '',
  email TEXT DEFAULT '',
  password TEXT DEFAULT '',
  branch TEXT NOT NULL DEFAULT 'MAN',
  subjects JSONB DEFAULT '[]'::jsonb,
  classes JSONB DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Inactive')),
  notes TEXT DEFAULT '',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.class_logs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  teacher_id UUID REFERENCES public.teachers(id) ON DELETE SET NULL,
  teacher_name TEXT NOT NULL,
  date DATE NOT NULL DEFAULT CURRENT_DATE,
  start_time TEXT NOT NULL DEFAULT '',
  end_time TEXT DEFAULT '',
  duration_minutes INTEGER DEFAULT 0,
  class TEXT NOT NULL,
  subject TEXT NOT NULL,
  branch TEXT NOT NULL DEFAULT 'MAN',
  topic TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  academic_year TEXT DEFAULT '2026-2027',
  created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_teachers_branch ON public.teachers(branch);
CREATE INDEX IF NOT EXISTS idx_teachers_status ON public.teachers(status);
CREATE INDEX IF NOT EXISTS idx_teachers_name ON public.teachers(name);

CREATE INDEX IF NOT EXISTS idx_class_logs_teacher_id ON public.class_logs(teacher_id);
CREATE INDEX IF NOT EXISTS idx_class_logs_date ON public.class_logs(date);
CREATE INDEX IF NOT EXISTS idx_class_logs_class ON public.class_logs(class);
CREATE INDEX IF NOT EXISTS idx_class_logs_subject ON public.class_logs(subject);
CREATE INDEX IF NOT EXISTS idx_class_logs_branch ON public.class_logs(branch);

DROP TRIGGER IF EXISTS trg_teachers_updated_at ON public.teachers;
CREATE TRIGGER trg_teachers_updated_at 
  BEFORE UPDATE ON public.teachers 
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_class_logs_updated_at ON public.class_logs;
CREATE TRIGGER trg_class_logs_updated_at 
  BEFORE UPDATE ON public.class_logs 
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE public.teachers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.class_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins manage teachers" ON public.teachers;
CREATE POLICY "Admins manage teachers"
  ON public.teachers FOR ALL
  USING (is_admin()) WITH CHECK (is_admin());

DROP POLICY IF EXISTS "Teachers read own teacher profile" ON public.teachers;
CREATE POLICY "Teachers read own teacher profile"
  ON public.teachers FOR SELECT
  TO authenticated
  USING (uid = auth.uid() OR is_admin());

DROP POLICY IF EXISTS "Teachers update own profile" ON public.teachers;
CREATE POLICY "Teachers update own profile"
  ON public.teachers FOR UPDATE
  TO authenticated
  USING (uid = auth.uid() OR is_admin())
  WITH CHECK (uid = auth.uid() OR is_admin());

DROP POLICY IF EXISTS "Admins manage class logs" ON public.class_logs;
CREATE POLICY "Admins manage class logs"
  ON public.class_logs FOR ALL
  USING (is_admin()) WITH CHECK (is_admin());

DROP POLICY IF EXISTS "Teachers manage own class logs" ON public.class_logs;
CREATE POLICY "Teachers manage own class logs"
  ON public.class_logs FOR ALL
  TO authenticated
  USING (
    is_admin() OR
    teacher_id = get_current_teacher_id() OR
    created_by = auth.uid()
  )
  WITH CHECK (
    is_admin() OR
    teacher_id = get_current_teacher_id() OR
    created_by = auth.uid()
  );

-- ==========================================================================
-- 9. Timetable Module
-- ==========================================================================

CREATE TABLE IF NOT EXISTS public.timetable_entries (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  branch          TEXT NOT NULL DEFAULT 'MAN',
  class           TEXT NOT NULL,
  date            DATE NOT NULL,
  start_time      TEXT NOT NULL DEFAULT '',    -- "HH:MM" 24h format
  end_time        TEXT DEFAULT '',             -- optional "HH:MM" 24h format
  session_type    TEXT NOT NULL DEFAULT 'Class'
                  CHECK (session_type IN ('Class', 'Exam', 'Event', 'Other')),
  subject         TEXT DEFAULT '',             -- Curriculum subject name (or comma-separated)
  subjects        JSONB DEFAULT '[]'::jsonb,   -- Array of up to 3 subjects
  title           TEXT DEFAULT '',             -- e.g. "Chemistry Unit Test" / "Special Revision"
  description     TEXT DEFAULT '',             -- Additional notes or instructions
  location        TEXT DEFAULT '',             -- Room/hall (optional)
  academic_year   TEXT DEFAULT '2026-2027',
  created_by      UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_timetable_entries_branch
  ON public.timetable_entries(branch);
CREATE INDEX IF NOT EXISTS idx_timetable_entries_class
  ON public.timetable_entries(class);
CREATE INDEX IF NOT EXISTS idx_timetable_entries_date
  ON public.timetable_entries(date);
CREATE INDEX IF NOT EXISTS idx_timetable_entries_session_type
  ON public.timetable_entries(session_type);
CREATE INDEX IF NOT EXISTS idx_timetable_entries_class_branch_date
  ON public.timetable_entries(class, branch, date);

-- Ensure subjects column exists on existing databases
ALTER TABLE public.timetable_entries ADD COLUMN IF NOT EXISTS subjects JSONB DEFAULT '[]'::jsonb;
ALTER TABLE public.timetable_entries ADD COLUMN IF NOT EXISTS teacher_id UUID REFERENCES public.teachers(id) ON DELETE SET NULL;
ALTER TABLE public.timetable_entries ADD COLUMN IF NOT EXISTS teacher_name TEXT DEFAULT '';

DROP TRIGGER IF EXISTS trg_timetable_entries_updated_at ON public.timetable_entries;
CREATE TRIGGER trg_timetable_entries_updated_at
  BEFORE UPDATE ON public.timetable_entries
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE public.timetable_entries ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins manage timetable entries" ON public.timetable_entries;
DROP POLICY IF EXISTS "Staff manage timetable entries" ON public.timetable_entries;
CREATE POLICY "Staff manage timetable entries"
  ON public.timetable_entries FOR ALL
  USING (is_admin_for_branch(branch) OR is_teacher())
  WITH CHECK (is_admin_for_branch(branch) OR is_teacher());

DROP POLICY IF EXISTS "Students read own timetable" ON public.timetable_entries;
CREATE POLICY "Students read own timetable"
  ON public.timetable_entries FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.students s
      WHERE s.uid = auth.uid()
        AND (
          s.class = public.timetable_entries.class 
          OR s.class = ('Class ' || public.timetable_entries.class) 
          OR ('Class ' || s.class) = public.timetable_entries.class
          OR LOWER(TRIM(regexp_replace(s.class, '^Class\s*', '', 'i'))) = LOWER(TRIM(regexp_replace(public.timetable_entries.class, '^Class\s*', '', 'i')))
        )
        AND (public.timetable_entries.branch = 'ALL' OR LOWER(TRIM(s.branch)) = LOWER(TRIM(public.timetable_entries.branch)))
    )
  );

DROP POLICY IF EXISTS "Teachers read assigned timetable" ON public.timetable_entries;
CREATE POLICY "Teachers read assigned timetable"
  ON public.timetable_entries FOR SELECT
  TO authenticated
  USING (
    is_admin() OR
    teacher_id = get_current_teacher_id() OR
    is_teacher()
  );

-- ==========================================================================
-- 10. NEXTGEN Online Sessions & Attendance Check-In Module
-- ==========================================================================

CREATE TABLE IF NOT EXISTS public.nextgen_sessions (
  id                UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  title             TEXT NOT NULL,
  facilitator_name  TEXT NOT NULL,
  scheduled_at      TIMESTAMPTZ NOT NULL,
  meet_url          TEXT NOT NULL CHECK (meet_url ~* '^https:\/\/meet\.google\.com\/[a-zA-Z0-9_\-]+'),
  status            TEXT NOT NULL DEFAULT 'scheduled'
                    CHECK (status IN ('scheduled', 'live', 'finished')),
  created_by        UUID,
  live_at           TIMESTAMPTZ,
  finished_at       TIMESTAMPTZ,
  created_at        TIMESTAMPTZ DEFAULT NOW(),
  updated_at        TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.nextgen_sessions DROP CONSTRAINT IF EXISTS nextgen_sessions_created_by_fkey;

CREATE UNIQUE INDEX IF NOT EXISTS idx_nextgen_single_live 
  ON public.nextgen_sessions (status) 
  WHERE status = 'live';

CREATE INDEX IF NOT EXISTS idx_nextgen_sessions_status ON public.nextgen_sessions(status);
CREATE INDEX IF NOT EXISTS idx_nextgen_sessions_scheduled_at ON public.nextgen_sessions(scheduled_at);
CREATE INDEX IF NOT EXISTS idx_nextgen_sessions_created_at ON public.nextgen_sessions(created_at);

DROP TRIGGER IF EXISTS trg_nextgen_sessions_updated_at ON public.nextgen_sessions;
CREATE TRIGGER trg_nextgen_sessions_updated_at
  BEFORE UPDATE ON public.nextgen_sessions
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS public.nextgen_attendees (
  id                UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  session_id        UUID NOT NULL REFERENCES public.nextgen_sessions(id) ON DELETE RESTRICT,
  student_name      TEXT NOT NULL,
  class_level       INTEGER NOT NULL CHECK (class_level IN (8, 9, 10, 11, 12)),
  school_name       TEXT NOT NULL,
  phone             TEXT NOT NULL,
  phone_normalized  TEXT NOT NULL,
  submitted_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at        TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_nextgen_attendees_session_id ON public.nextgen_attendees(session_id);
CREATE INDEX IF NOT EXISTS idx_nextgen_attendees_submitted_at ON public.nextgen_attendees(submitted_at);
CREATE INDEX IF NOT EXISTS idx_nextgen_attendees_class_level ON public.nextgen_attendees(class_level);
CREATE INDEX IF NOT EXISTS idx_nextgen_attendees_phone_norm ON public.nextgen_attendees(phone_normalized);

CREATE UNIQUE INDEX IF NOT EXISTS idx_nextgen_attendee_dedup 
  ON public.nextgen_attendees(session_id, phone_normalized, LOWER(TRIM(student_name)));

ALTER TABLE public.nextgen_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nextgen_attendees ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins manage nextgen sessions" ON public.nextgen_sessions;
CREATE POLICY "Admins manage nextgen sessions"
  ON public.nextgen_sessions FOR ALL
  USING (is_admin() OR auth.role() = 'authenticated')
  WITH CHECK (is_admin() OR auth.role() = 'authenticated');

DROP POLICY IF EXISTS "Admins read nextgen attendees" ON public.nextgen_attendees;
CREATE POLICY "Admins read nextgen attendees"
  ON public.nextgen_attendees FOR SELECT
  USING (is_admin() OR auth.role() = 'authenticated');

DROP POLICY IF EXISTS "Admins delete nextgen attendees" ON public.nextgen_attendees;
CREATE POLICY "Admins delete nextgen attendees"
  ON public.nextgen_attendees FOR DELETE
  USING (is_admin() OR auth.role() = 'authenticated');

-- Public check-in insert and update policies
DROP POLICY IF EXISTS "Public check-in insert nextgen attendees" ON public.nextgen_attendees;
CREATE POLICY "Public check-in insert nextgen attendees"
  ON public.nextgen_attendees FOR INSERT
  TO anon, authenticated
  WITH CHECK (true);

DROP POLICY IF EXISTS "Public check-in update nextgen attendees" ON public.nextgen_attendees;
CREATE POLICY "Public check-in update nextgen attendees"
  ON public.nextgen_attendees FOR UPDATE
  TO anon, authenticated
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "Public check-in select nextgen attendees" ON public.nextgen_attendees;
CREATE POLICY "Public check-in select nextgen attendees"
  ON public.nextgen_attendees FOR SELECT
  TO anon, authenticated
  USING (true);

-- Function to create nextgen session
CREATE OR REPLACE FUNCTION public.create_nextgen_session(
  p_title TEXT,
  p_facilitator_name TEXT,
  p_scheduled_at TIMESTAMPTZ,
  p_meet_url TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_new_session RECORD;
  v_clean_url TEXT;
BEGIN
  v_clean_url := TRIM(p_meet_url);
  IF v_clean_url !~* '^https?://' THEN
    v_clean_url := 'https://' || v_clean_url;
  ELSIF v_clean_url ~* '^http://' THEN
    v_clean_url := regexp_replace(v_clean_url, '^http://', 'https://', 'i');
  END IF;

  INSERT INTO public.nextgen_sessions (
    title,
    facilitator_name,
    scheduled_at,
    meet_url,
    status,
    created_at,
    updated_at
  ) VALUES (
    TRIM(p_title),
    TRIM(p_facilitator_name),
    p_scheduled_at,
    v_clean_url,
    'scheduled',
    NOW(),
    NOW()
  )
  RETURNING * INTO v_new_session;

  RETURN to_jsonb(v_new_session);
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_nextgen_session(TEXT, TEXT, TIMESTAMPTZ, TEXT) TO authenticated, anon;

-- Get safe live session info (no meet_url)
CREATE OR REPLACE FUNCTION public.get_live_nextgen_session()
RETURNS TABLE (
  id UUID,
  title TEXT,
  facilitator_name TEXT,
  scheduled_at TIMESTAMPTZ,
  status TEXT
) 
LANGUAGE sql
SECURITY DEFINER
STABLE
AS $$
  SELECT s.id, s.title, s.facilitator_name, s.scheduled_at, s.status
  FROM public.nextgen_sessions s
  WHERE s.status = 'live'
  LIMIT 1;
$$;

GRANT EXECUTE ON FUNCTION public.get_live_nextgen_session() TO anon, authenticated;

-- Safe RPC: Get nearest upcoming scheduled session (WITHOUT exposing meet_url!)
CREATE OR REPLACE FUNCTION public.get_upcoming_nextgen_session()
RETURNS TABLE (
  id UUID,
  title TEXT,
  facilitator_name TEXT,
  scheduled_at TIMESTAMPTZ,
  status TEXT
)
LANGUAGE sql
SECURITY DEFINER
STABLE
AS $$
  SELECT s.id, s.title, s.facilitator_name, s.scheduled_at, s.status
  FROM public.nextgen_sessions s
  WHERE s.status = 'scheduled'
  ORDER BY s.scheduled_at ASC
  LIMIT 1;
$$;

GRANT EXECUTE ON FUNCTION public.get_upcoming_nextgen_session() TO anon, authenticated;

-- Atomic NEXTGEN Session Activation (Prevents concurrent/double live sessions)
CREATE OR REPLACE FUNCTION public.activate_nextgen_session(p_session_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_live_session RECORD;
  v_target_session RECORD;
BEGIN
  -- Lock sessions table to serialize activation attempts
  PERFORM pg_advisory_xact_lock(hashtext('nextgen_session_activation'));

  -- Check if target exists
  SELECT * INTO v_target_session FROM public.nextgen_sessions WHERE id = p_session_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Session not found.';
  END IF;

  IF v_target_session.status = 'finished' THEN
    RAISE EXCEPTION 'Finished sessions cannot be reactivated.';
  END IF;

  IF v_target_session.status = 'live' THEN
    RETURN jsonb_build_object('success', true, 'message', 'Session is already live.', 'session_id', p_session_id, 'session', to_jsonb(v_target_session));
  END IF;

  -- Check if another session is already live
  SELECT * INTO v_live_session FROM public.nextgen_sessions WHERE status = 'live' AND id <> p_session_id LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Another session is already live ("%"). Please finish it before activating this session.', v_live_session.title;
  END IF;

  -- Set target live
  UPDATE public.nextgen_sessions
  SET status = 'live', live_at = NOW(), updated_at = NOW()
  WHERE id = p_session_id
  RETURNING * INTO v_target_session;

  RETURN jsonb_build_object('success', true, 'message', 'Session activated successfully.', 'session_id', p_session_id, 'session', to_jsonb(v_target_session));
END;
$$;

GRANT EXECUTE ON FUNCTION public.activate_nextgen_session(UUID) TO anon, authenticated;

-- Finish Live Session
CREATE OR REPLACE FUNCTION public.finish_nextgen_session(p_session_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_finished_session RECORD;
BEGIN
  UPDATE public.nextgen_sessions
  SET status = 'finished', finished_at = NOW(), updated_at = NOW()
  WHERE id = p_session_id
  RETURNING * INTO v_finished_session;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Session not found.';
  END IF;

  RETURN jsonb_build_object('success', true, 'message', 'Session finished successfully.', 'session_id', p_session_id, 'session', to_jsonb(v_finished_session));
END;
$$;

GRANT EXECUTE ON FUNCTION public.finish_nextgen_session(UUID) TO anon, authenticated;

-- Update NEXTGEN Session
CREATE OR REPLACE FUNCTION public.update_nextgen_session(
  p_session_id UUID,
  p_title TEXT,
  p_facilitator_name TEXT,
  p_scheduled_at TIMESTAMPTZ,
  p_meet_url TEXT,
  p_status TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_updated RECORD;
  v_clean_url TEXT;
  v_live_session RECORD;
BEGIN
  v_clean_url := TRIM(p_meet_url);
  IF v_clean_url !~* '^https?://' THEN
    v_clean_url := 'https://' || v_clean_url;
  ELSIF v_clean_url ~* '^http://' THEN
    v_clean_url := regexp_replace(v_clean_url, '^http://', 'https://', 'i');
  END IF;

  IF p_status = 'live' THEN
    SELECT * INTO v_live_session FROM public.nextgen_sessions WHERE status = 'live' AND id <> p_session_id LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'Another session is already live ("%"). Please finish it first.', v_live_session.title;
    END IF;
  END IF;

  UPDATE public.nextgen_sessions
  SET
    title = COALESCE(NULLIF(TRIM(p_title), ''), title),
    facilitator_name = COALESCE(NULLIF(TRIM(p_facilitator_name), ''), facilitator_name),
    scheduled_at = COALESCE(p_scheduled_at, scheduled_at),
    meet_url = COALESCE(NULLIF(v_clean_url, ''), meet_url),
    status = COALESCE(NULLIF(p_status, ''), status),
    live_at = CASE WHEN p_status = 'live' THEN COALESCE(live_at, NOW()) ELSE live_at END,
    finished_at = CASE WHEN p_status = 'finished' THEN COALESCE(finished_at, NOW()) ELSE finished_at END,
    updated_at = NOW()
  WHERE id = p_session_id
  RETURNING * INTO v_updated;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Session not found.';
  END IF;

  RETURN to_jsonb(v_updated);
END;
$$;

GRANT EXECUTE ON FUNCTION public.update_nextgen_session(UUID, TEXT, TEXT, TIMESTAMPTZ, TEXT, TEXT) TO authenticated, anon;

-- Delete NEXTGEN Session
CREATE OR REPLACE FUNCTION public.delete_nextgen_session(
  p_session_id UUID,
  p_force BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_attendee_count INTEGER;
BEGIN
  SELECT COUNT(*) INTO v_attendee_count FROM public.nextgen_attendees WHERE session_id = p_session_id;

  IF v_attendee_count > 0 AND NOT p_force THEN
    RAISE EXCEPTION 'Cannot delete session with % attendee record(s). Use force=true if you want to delete both.', v_attendee_count;
  END IF;

  IF v_attendee_count > 0 AND p_force THEN
    DELETE FROM public.nextgen_attendees WHERE session_id = p_session_id;
  END IF;

  DELETE FROM public.nextgen_sessions WHERE id = p_session_id;

  RETURN jsonb_build_object('success', true, 'message', 'Session deleted successfully.', 'session_id', p_session_id);
END;
$$;

GRANT EXECUTE ON FUNCTION public.delete_nextgen_session(UUID, BOOLEAN) TO authenticated, anon;

-- ==========================================================================
-- INSTRUCTIONS TO BOOTSTRAP FIRST ADMIN:
-- 1. In Supabase Dashboard → Authentication → Users → Add User:
--    Email: admin@yourinstitution.com
--    Password: <your_secure_password>
--    (Copy the generated User UID)
--
-- 2. Run the following SQL replacing '<ADMIN_USER_UID>' with the copied UID:
-- INSERT INTO public.users (id, email, name, role, branch)
-- VALUES ('<ADMIN_USER_UID>', 'admin@yourinstitution.com', 'System Administrator', 'admin', 'ALL')
-- ON CONFLICT (id) DO NOTHING;
-- ==========================================================================

