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

-- Ensure subjects & parent_phone columns exist on existing databases
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS subjects JSONB DEFAULT '[]'::jsonb;
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS parent_phone TEXT DEFAULT '';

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
-- 11. Fees Management System: Comprehensive Double-Entry Ledger
-- ==========================================================================

-- Fee Settings
CREATE TABLE IF NOT EXISTS public.fee_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  academic_year TEXT NOT NULL,
  branch TEXT DEFAULT NULL,
  fee_months JSONB NOT NULL DEFAULT '["06","07","08","09","10","11","12","01","02","03"]'::jsonb,
  due_day INTEGER NOT NULL DEFAULT 5 CHECK (due_day BETWEEN 1 AND 28),
  grace_days INTEGER NOT NULL DEFAULT 0 CHECK (grace_days >= 0),
  admission_fee_default NUMERIC(10,2) NOT NULL DEFAULT 1000.00 CHECK (admission_fee_default >= 0),
  late_fee_enabled BOOLEAN NOT NULL DEFAULT false,
  late_fee_amount NUMERIC(10,2) NOT NULL DEFAULT 0.00 CHECK (late_fee_amount >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_fee_settings_year_branch 
  ON public.fee_settings(academic_year, COALESCE(branch, 'GLOBAL'));

-- Fee Schedule (Multi-year support)
CREATE TABLE IF NOT EXISTS public.fee_schedule (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  class TEXT NOT NULL,
  monthly_fee NUMERIC(10,2) NOT NULL,
  academic_year TEXT NOT NULL DEFAULT '2026-2027',
  effective_from DATE DEFAULT '2026-06-01',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_fee_schedule_class_year 
  ON public.fee_schedule(class, academic_year);

INSERT INTO public.fee_schedule (class, monthly_fee, academic_year) VALUES
  ('5', 700, '2026-2027'),
  ('6', 750, '2026-2027'),
  ('7', 800, '2026-2027'),
  ('8', 850, '2026-2027'),
  ('9', 900, '2026-2027'),
  ('10', 1000, '2026-2027'),
  ('11', 1400, '2026-2027'),
  ('11 Science', 1400, '2026-2027'),
  ('11 Commerce', 1400, '2026-2027'),
  ('12', 1400, '2026-2027'),
  ('12 Science', 1400, '2026-2027'),
  ('12 Commerce', 1400, '2026-2027')
ON CONFLICT (class, academic_year) DO UPDATE SET monthly_fee = EXCLUDED.monthly_fee;

-- Receipt Sequences
CREATE TABLE IF NOT EXISTS public.fee_receipt_sequences (
  branch TEXT NOT NULL,
  academic_year TEXT NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (branch, academic_year)
);

-- Student Fee Plans
CREATE TABLE IF NOT EXISTS public.student_fee_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  academic_year TEXT NOT NULL DEFAULT '2026-2027',
  branch TEXT NOT NULL,
  class_snapshot TEXT NOT NULL,
  monthly_fee_override NUMERIC(10,2) DEFAULT NULL CHECK (monthly_fee_override IS NULL OR monthly_fee_override >= 0),
  admission_fee_amount NUMERIC(10,2) DEFAULT 1000.00 CHECK (admission_fee_amount IS NULL OR admission_fee_amount >= 0),
  first_month TEXT NOT NULL DEFAULT '2026-06' CHECK (first_month ~ '^[0-9]{4}-[0-9]{2}$'),
  last_month TEXT DEFAULT NULL CHECK (last_month IS NULL OR last_month ~ '^[0-9]{4}-[0-9]{2}$'),
  discount_type TEXT NOT NULL DEFAULT 'none' CHECK (discount_type IN ('none', 'percent', 'flat')),
  discount_value NUMERIC(10,2) NOT NULL DEFAULT 0.00 CHECK (discount_value >= 0),
  discount_reason TEXT DEFAULT NULL,
  plan_status TEXT NOT NULL DEFAULT 'active' CHECK (plan_status IN ('active', 'paused', 'left')),
  highlight BOOLEAN NOT NULL DEFAULT false,
  tag TEXT DEFAULT NULL,
  remark TEXT DEFAULT '',
  created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_student_fee_plan_year UNIQUE (student_id, academic_year)
);

CREATE INDEX IF NOT EXISTS idx_student_fee_plans_student ON public.student_fee_plans(student_id);
CREATE INDEX IF NOT EXISTS idx_student_fee_plans_branch ON public.student_fee_plans(branch);
CREATE INDEX IF NOT EXISTS idx_student_fee_plans_year ON public.student_fee_plans(academic_year);
CREATE INDEX IF NOT EXISTS idx_student_fee_plans_status ON public.student_fee_plans(plan_status);

-- Fee Charges
CREATE TABLE IF NOT EXISTS public.fee_charges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  academic_year TEXT NOT NULL DEFAULT '2026-2027',
  branch TEXT NOT NULL,
  fee_type TEXT NOT NULL CHECK (fee_type IN ('admission', 'monthly', 'other')),
  month_year TEXT DEFAULT NULL CHECK (month_year IS NULL OR month_year ~ '^[0-9]{4}-[0-9]{2}$'),
  label TEXT NOT NULL,
  amount NUMERIC(10,2) NOT NULL CHECK (amount >= 0),
  waived_amount NUMERIC(10,2) NOT NULL DEFAULT 0.00 CHECK (waived_amount >= 0),
  due_date DATE NOT NULL,
  state TEXT NOT NULL DEFAULT 'due' CHECK (state IN ('due', 'not_applicable', 'cancelled')),
  created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_fee_charges_month 
  ON public.fee_charges(student_id, academic_year, fee_type, COALESCE(month_year, ''))
  WHERE fee_type <> 'other';

CREATE INDEX IF NOT EXISTS idx_fee_charges_student ON public.fee_charges(student_id);
CREATE INDEX IF NOT EXISTS idx_fee_charges_branch ON public.fee_charges(branch);
CREATE INDEX IF NOT EXISTS idx_fee_charges_year ON public.fee_charges(academic_year);
CREATE INDEX IF NOT EXISTS idx_fee_charges_month ON public.fee_charges(month_year);
CREATE INDEX IF NOT EXISTS idx_fee_charges_due_date ON public.fee_charges(due_date);
CREATE INDEX IF NOT EXISTS idx_fee_charges_state ON public.fee_charges(state);

-- Fee Payments (Receipts)
CREATE TABLE IF NOT EXISTS public.fee_payments (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  student_id UUID NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  fee_type TEXT NOT NULL DEFAULT 'monthly',
  amount NUMERIC(10,2) NOT NULL CHECK (amount > 0),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash', 'upi', 'bank', 'cheque')),
  payment_date DATE NOT NULL DEFAULT CURRENT_DATE,
  month_year TEXT DEFAULT NULL,
  academic_year TEXT DEFAULT '2026-2027',
  branch TEXT NOT NULL,
  remarks TEXT DEFAULT '',
  recorded_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  receipt_no TEXT,
  reference_no TEXT DEFAULT NULL,
  payer_name TEXT DEFAULT NULL,
  idempotency_key UUID DEFAULT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'void')),
  voided_at TIMESTAMPTZ DEFAULT NULL,
  voided_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  void_reason TEXT DEFAULT NULL,
  receipt_group TEXT DEFAULT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_fee_payments_student ON public.fee_payments(student_id);
CREATE INDEX IF NOT EXISTS idx_fee_payments_type ON public.fee_payments(fee_type);
CREATE INDEX IF NOT EXISTS idx_fee_payments_date ON public.fee_payments(payment_date);
CREATE INDEX IF NOT EXISTS idx_fee_payments_month ON public.fee_payments(month_year);
CREATE INDEX IF NOT EXISTS idx_fee_payments_branch ON public.fee_payments(branch);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fee_payments_receipt_no ON public.fee_payments(receipt_no) WHERE receipt_no IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_fee_payments_idempotency_key ON public.fee_payments(idempotency_key) WHERE idempotency_key IS NOT NULL;

-- Fee Allocations
CREATE TABLE IF NOT EXISTS public.fee_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id UUID NOT NULL REFERENCES public.fee_payments(id) ON DELETE CASCADE,
  charge_id UUID NOT NULL REFERENCES public.fee_charges(id) ON DELETE RESTRICT,
  amount NUMERIC(10,2) NOT NULL CHECK (amount > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_fee_allocations_payment_charge ON public.fee_allocations(payment_id, charge_id);
CREATE INDEX IF NOT EXISTS idx_fee_allocations_payment ON public.fee_allocations(payment_id);
CREATE INDEX IF NOT EXISTS idx_fee_allocations_charge ON public.fee_allocations(charge_id);

-- Fee Adjustments
CREATE TABLE IF NOT EXISTS public.fee_adjustments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  charge_id UUID REFERENCES public.fee_charges(id) ON DELETE SET NULL,
  type TEXT NOT NULL CHECK (type IN ('waiver', 'discount', 'refund', 'write_off', 'late_fee', 'correction')),
  amount NUMERIC(10,2) NOT NULL CHECK (amount > 0),
  reason TEXT NOT NULL,
  created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_fee_adjustments_student ON public.fee_adjustments(student_id);
CREATE INDEX IF NOT EXISTS idx_fee_adjustments_charge ON public.fee_adjustments(charge_id);
CREATE INDEX IF NOT EXISTS idx_fee_adjustments_type ON public.fee_adjustments(type);

-- Fee Reminder Log
CREATE TABLE IF NOT EXISTS public.fee_reminder_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  charge_ids JSONB DEFAULT '[]'::jsonb,
  channel TEXT NOT NULL CHECK (channel IN ('whatsapp', 'call', 'sms')),
  sent_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  note TEXT DEFAULT NULL
);

CREATE INDEX IF NOT EXISTS idx_fee_reminder_log_student ON public.fee_reminder_log(student_id);
CREATE INDEX IF NOT EXISTS idx_fee_reminder_log_sent_at ON public.fee_reminder_log(sent_at);

-- Fee Audit Log
CREATE TABLE IF NOT EXISTS public.fee_audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  target_table TEXT NOT NULL,
  target_id TEXT NOT NULL,
  before_state JSONB DEFAULT NULL,
  after_state JSONB DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_fee_audit_log_target ON public.fee_audit_log(target_table, target_id);
CREATE INDEX IF NOT EXISTS idx_fee_audit_log_created_at ON public.fee_audit_log(created_at);

-- Views
CREATE OR REPLACE VIEW public.v_fee_charge_status AS
SELECT 
  c.id AS charge_id,
  c.student_id,
  c.academic_year,
  c.branch,
  c.fee_type,
  c.month_year,
  c.label,
  c.amount,
  c.waived_amount,
  GREATEST(0, c.amount - c.waived_amount) AS payable_amount,
  COALESCE(SUM(a.amount) FILTER (WHERE p.status = 'active'), 0)::numeric(10,2) AS paid_amount,
  GREATEST(0, GREATEST(0, c.amount - c.waived_amount) - COALESCE(SUM(a.amount) FILTER (WHERE p.status = 'active'), 0))::numeric(10,2) AS outstanding,
  c.due_date,
  COALESCE(s.grace_days, 0) AS grace_days,
  c.state AS charge_state,
  CASE 
    WHEN c.state = 'not_applicable' THEN 'not_applicable'
    WHEN c.state = 'cancelled' THEN 'cancelled'
    WHEN GREATEST(0, c.amount - c.waived_amount) = 0 AND c.waived_amount > 0 THEN 'waived'
    WHEN GREATEST(0, GREATEST(0, c.amount - c.waived_amount) - COALESCE(SUM(a.amount) FILTER (WHERE p.status = 'active'), 0)) = 0 
         AND GREATEST(0, c.amount - c.waived_amount) > 0 THEN 'paid'
    WHEN COALESCE(SUM(a.amount) FILTER (WHERE p.status = 'active'), 0) > 0 
         AND GREATEST(0, GREATEST(0, c.amount - c.waived_amount) - COALESCE(SUM(a.amount) FILTER (WHERE p.status = 'active'), 0)) > 0 THEN 'partial'
    WHEN GREATEST(0, GREATEST(0, c.amount - c.waived_amount) - COALESCE(SUM(a.amount) FILTER (WHERE p.status = 'active'), 0)) > 0 THEN
      CASE 
        WHEN CURRENT_DATE > (c.due_date + (COALESCE(s.grace_days, 0) || ' days')::interval)::date THEN 'overdue'
        WHEN c.month_year IS NOT NULL AND CURRENT_DATE >= (c.month_year || '-01')::date THEN 'due'
        WHEN c.month_year IS NULL AND CURRENT_DATE >= c.due_date THEN 'due'
        ELSE 'upcoming'
      END
    ELSE 'due'
  END AS status,
  CASE
    WHEN c.state = 'due' 
         AND GREATEST(0, GREATEST(0, c.amount - c.waived_amount) - COALESCE(SUM(a.amount) FILTER (WHERE p.status = 'active'), 0)) > 0
         AND (
           CURRENT_DATE > (c.due_date + (COALESCE(s.grace_days, 0) || ' days')::interval)::date
           OR (c.month_year IS NOT NULL AND CURRENT_DATE >= (c.month_year || '-01')::date)
           OR (c.month_year IS NULL AND CURRENT_DATE >= c.due_date)
         )
    THEN true
    ELSE false
  END AS is_unpaid
FROM public.fee_charges c
LEFT JOIN public.fee_allocations a ON a.charge_id = c.id
LEFT JOIN public.fee_payments p ON p.id = a.payment_id
LEFT JOIN public.fee_settings s ON s.academic_year = c.academic_year AND (s.branch = c.branch OR s.branch IS NULL)
GROUP BY c.id, c.student_id, c.academic_year, c.branch, c.fee_type, c.month_year, c.label, c.amount, c.waived_amount, c.due_date, c.state, s.grace_days;

CREATE OR REPLACE VIEW public.v_student_fee_summary AS
WITH charge_aggs AS (
  SELECT 
    student_id,
    academic_year,
    COUNT(*) AS total_charges_count,
    COALESCE(SUM(amount) FILTER (WHERE charge_state = 'due'), 0)::numeric(10,2) AS total_charged,
    COALESCE(SUM(waived_amount), 0)::numeric(10,2) AS total_waived,
    COALESCE(SUM(payable_amount) FILTER (WHERE charge_state = 'due'), 0)::numeric(10,2) AS total_payable,
    COALESCE(SUM(paid_amount), 0)::numeric(10,2) AS total_paid,
    COALESCE(SUM(outstanding) FILTER (WHERE charge_state = 'due'), 0)::numeric(10,2) AS outstanding,
    COALESCE(SUM(outstanding) FILTER (WHERE status = 'overdue'), 0)::numeric(10,2) AS overdue,
    COALESCE(SUM(outstanding) FILTER (WHERE is_unpaid = true), 0)::numeric(10,2) AS unpaid_due,
    COUNT(*) FILTER (WHERE is_unpaid = true) AS unpaid_months_count,
    MIN(due_date) FILTER (WHERE outstanding > 0 AND charge_state = 'due') AS next_due_date
  FROM public.v_fee_charge_status
  GROUP BY student_id, academic_year
),
payment_aggs AS (
  SELECT 
    p.student_id,
    p.academic_year,
    COALESCE(SUM(p.amount) FILTER (WHERE p.status = 'active'), 0)::numeric(10,2) AS total_payments_received,
    COALESCE(SUM(a.amount) FILTER (WHERE p.status = 'active'), 0)::numeric(10,2) AS total_allocated
  FROM public.fee_payments p
  LEFT JOIN public.fee_allocations a ON a.payment_id = p.id
  GROUP BY p.student_id, p.academic_year
)
SELECT 
  st.id AS student_id,
  st.name AS student_name,
  st.admission_number,
  st.class,
  st.branch,
  st.phone,
  st.parent_name,
  COALESCE(ca.academic_year, '2026-2027') AS academic_year,
  COALESCE(ca.total_charged, 0.00)::numeric(10,2) AS total_charged,
  COALESCE(ca.total_waived, 0.00)::numeric(10,2) AS total_waived,
  COALESCE(ca.total_payable, 0.00)::numeric(10,2) AS total_payable,
  COALESCE(ca.total_paid, 0.00)::numeric(10,2) AS total_paid,
  COALESCE(ca.outstanding, 0.00)::numeric(10,2) AS outstanding,
  COALESCE(ca.overdue, 0.00)::numeric(10,2) AS overdue,
  COALESCE(ca.unpaid_due, 0.00)::numeric(10,2) AS unpaid_due,
  COALESCE(ca.unpaid_months_count, 0) AS unpaid_months_count,
  COALESCE(pa.total_payments_received, 0.00)::numeric(10,2) AS total_payments_received,
  GREATEST(0, COALESCE(pa.total_payments_received, 0.00) - COALESCE(pa.total_allocated, 0.00))::numeric(10,2) AS credit_balance,
  ca.next_due_date,
  COALESCE(fp.plan_status, 'active') AS plan_status,
  COALESCE(fp.highlight, false) AS highlight,
  fp.tag,
  COALESCE(fp.remark, '') AS remark
FROM public.students st
LEFT JOIN public.student_fee_plans fp ON fp.student_id = st.id AND fp.academic_year = '2026-2027'
LEFT JOIN charge_aggs ca ON ca.student_id = st.id
LEFT JOIN payment_aggs pa ON pa.student_id = st.id AND pa.academic_year = ca.academic_year
WHERE COALESCE(st.login_disabled, false) = false;

-- Triggers
DROP TRIGGER IF EXISTS trg_fee_schedule_updated_at ON public.fee_schedule;
CREATE TRIGGER trg_fee_schedule_updated_at 
  BEFORE UPDATE ON public.fee_schedule 
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_fee_payments_updated_at ON public.fee_payments;
CREATE TRIGGER trg_fee_payments_updated_at 
  BEFORE UPDATE ON public.fee_payments 
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- RLS
ALTER TABLE public.fee_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fee_schedule ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_fee_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fee_charges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fee_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fee_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fee_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fee_reminder_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fee_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fee_receipt_sequences ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins manage fee settings" ON public.fee_settings;
CREATE POLICY "Admins manage fee settings" ON public.fee_settings
  FOR ALL USING (is_admin()) WITH CHECK (is_admin());

DROP POLICY IF EXISTS "Authenticated read fee settings" ON public.fee_settings;
CREATE POLICY "Authenticated read fee settings" ON public.fee_settings
  FOR SELECT USING (auth.role() = 'authenticated');

DROP POLICY IF EXISTS "Authenticated users read fee schedule" ON public.fee_schedule;
CREATE POLICY "Authenticated users read fee schedule"
  ON public.fee_schedule FOR SELECT
  USING (auth.role() = 'authenticated');

DROP POLICY IF EXISTS "Admins manage fee schedule" ON public.fee_schedule;
CREATE POLICY "Admins manage fee schedule"
  ON public.fee_schedule FOR ALL
  USING (is_admin()) WITH CHECK (is_admin());

DROP POLICY IF EXISTS "Admins manage student fee plans" ON public.student_fee_plans;
CREATE POLICY "Admins manage student fee plans" ON public.student_fee_plans
  FOR ALL USING (is_admin_for_branch(branch)) WITH CHECK (is_admin_for_branch(branch));

DROP POLICY IF EXISTS "Students read own fee plan" ON public.student_fee_plans;
CREATE POLICY "Students read own fee plan" ON public.student_fee_plans
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM public.students s WHERE s.id = public.student_fee_plans.student_id AND s.uid = auth.uid())
  );

DROP POLICY IF EXISTS "Admins manage fee charges" ON public.fee_charges;
CREATE POLICY "Admins manage fee charges" ON public.fee_charges
  FOR ALL USING (is_admin_for_branch(branch)) WITH CHECK (is_admin_for_branch(branch));

DROP POLICY IF EXISTS "Students read own fee charges" ON public.fee_charges;
CREATE POLICY "Students read own fee charges" ON public.fee_charges
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM public.students s WHERE s.id = public.fee_charges.student_id AND s.uid = auth.uid())
  );

DROP POLICY IF EXISTS "Admins manage fee payments" ON public.fee_payments;
CREATE POLICY "Admins manage fee payments" ON public.fee_payments
  FOR ALL 
  USING (is_admin_for_branch(branch))
  WITH CHECK (is_admin_for_branch(branch));

DROP POLICY IF EXISTS "No hard delete on fee payments" ON public.fee_payments;
CREATE POLICY "No hard delete on fee payments" ON public.fee_payments
  FOR DELETE USING (false);

DROP POLICY IF EXISTS "Students read own fee payments" ON public.fee_payments;
CREATE POLICY "Students read own fee payments"
  ON public.fee_payments FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.students s
      WHERE s.id = public.fee_payments.student_id AND s.uid = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Admins manage fee allocations" ON public.fee_allocations;
CREATE POLICY "Admins manage fee allocations" ON public.fee_allocations
  FOR ALL USING (
    EXISTS (
      SELECT 1 FROM public.fee_payments p 
      WHERE p.id = public.fee_allocations.payment_id AND is_admin_for_branch(p.branch)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.fee_payments p 
      WHERE p.id = public.fee_allocations.payment_id AND is_admin_for_branch(p.branch)
    )
  );

DROP POLICY IF EXISTS "Students read own fee allocations" ON public.fee_allocations;
CREATE POLICY "Students read own fee allocations" ON public.fee_allocations
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.fee_payments p 
      JOIN public.students s ON s.id = p.student_id
      WHERE p.id = public.fee_allocations.payment_id AND s.uid = auth.uid()
    )
  );

DROP POLICY IF EXISTS "No hard delete on fee allocations" ON public.fee_allocations;
CREATE POLICY "No hard delete on fee allocations" ON public.fee_allocations
  FOR DELETE USING (false);

DROP POLICY IF EXISTS "Admins manage fee adjustments" ON public.fee_adjustments;
CREATE POLICY "Admins manage fee adjustments" ON public.fee_adjustments
  FOR ALL USING (is_admin()) WITH CHECK (is_admin());

DROP POLICY IF EXISTS "Students read own fee adjustments" ON public.fee_adjustments;
CREATE POLICY "Students read own fee adjustments" ON public.fee_adjustments
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM public.students s WHERE s.id = public.fee_adjustments.student_id AND s.uid = auth.uid())
  );

DROP POLICY IF EXISTS "Admins manage fee reminders" ON public.fee_reminder_log;
CREATE POLICY "Admins manage fee reminders" ON public.fee_reminder_log
  FOR ALL USING (is_admin()) WITH CHECK (is_admin());

DROP POLICY IF EXISTS "Admins read fee audit log" ON public.fee_audit_log;
CREATE POLICY "Admins read fee audit log" ON public.fee_audit_log
  FOR SELECT USING (is_admin());

DROP POLICY IF EXISTS "Admins manage receipt sequences" ON public.fee_receipt_sequences;
CREATE POLICY "Admins manage receipt sequences" ON public.fee_receipt_sequences
  FOR ALL USING (is_admin()) WITH CHECK (is_admin());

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
  class_level       INTEGER NOT NULL CHECK (class_level IN (5, 6, 7, 8, 9, 10, 11, 12)),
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
-- NEXTGEN ATTENDANCE ENHANCEMENTS: UNIQUE PHONE & STUDENT ADMISSION LOOKUP
-- ==========================================================================

ALTER TABLE public.nextgen_attendees
  ADD COLUMN IF NOT EXISTS admission_number TEXT,
  ADD COLUMN IF NOT EXISTS is_success_student BOOLEAN DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_nextgen_attendees_admission_no
  ON public.nextgen_attendees(admission_number);

DROP INDEX IF EXISTS idx_nextgen_attendee_phone_unique;
CREATE UNIQUE INDEX IF NOT EXISTS idx_nextgen_attendee_phone_unique 
  ON public.nextgen_attendees(session_id, phone_normalized);

-- Secure RPC: Lookup student by Admission Number for quick NEXTGEN Check-In
CREATE OR REPLACE FUNCTION public.lookup_student_for_nextgen(p_admission_no TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_student RECORD;
  v_raw TEXT;
  v_alphanumeric TEXT;
  v_core TEXT;
BEGIN
  v_raw := TRIM(COALESCE(p_admission_no, ''));
  IF LENGTH(v_raw) < 1 THEN
    RETURN jsonb_build_object('found', false, 'message', 'Please enter an admission number.');
  END IF;

  v_alphanumeric := regexp_replace(UPPER(v_raw), '[^A-Z0-9]', '', 'g');
  v_core := regexp_replace(v_alphanumeric, '^SA', '');

  SELECT id, name, class, branch, phone, admission_number
  INTO v_student
  FROM public.students
  WHERE (
      LOWER(TRIM(admission_number)) = LOWER(v_raw)
      OR regexp_replace(UPPER(admission_number), '[^A-Z0-9]', '', 'g') = v_alphanumeric
      OR (
        LENGTH(v_core) > 0 
        AND regexp_replace(regexp_replace(UPPER(admission_number), '[^A-Z0-9]', '', 'g'), '^SA', '') = v_core
      )
      OR (LENGTH(v_core) > 0 AND LOWER(TRIM(admission_number)) = LOWER('SA-' || v_core))
      OR (LENGTH(v_core) > 0 AND LOWER(TRIM(admission_number)) = LOWER('SA' || v_core))
    )
  ORDER BY created_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'found', false, 
      'message', 'Student with admission number "' || v_raw || '" not found. Please verify your admission number or fill in your details below.'
    );
  END IF;

  RETURN jsonb_build_object(
    'found', true,
    'id', v_student.id,
    'name', v_student.name,
    'class', v_student.class,
    'branch', v_student.branch,
    'phone', COALESCE(v_student.phone, ''),
    'admission_number', v_student.admission_number
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.lookup_student_for_nextgen(TEXT) TO anon, authenticated;

-- check_in_nextgen_attendee RPC enforcing single entry per phone number
DROP FUNCTION IF EXISTS public.check_in_nextgen_attendee(TEXT, INTEGER, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.check_in_nextgen_attendee(TEXT, INTEGER, TEXT, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.check_in_nextgen_attendee(
  p_student_name TEXT,
  p_class_level INTEGER,
  p_school_name TEXT,
  p_phone TEXT,
  p_admission_number TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session RECORD;
  v_clean_name TEXT;
  v_clean_school TEXT;
  v_clean_phone TEXT;
  v_norm_phone TEXT;
  v_clean_adm TEXT;
  v_is_success BOOLEAN := false;
  v_attendee_id UUID;
BEGIN
  v_clean_name := TRIM(COALESCE(p_student_name, ''));
  IF LENGTH(v_clean_name) < 2 THEN
    RAISE EXCEPTION 'Student name must be at least 2 characters long.';
  END IF;

  IF p_class_level NOT IN (5, 6, 7, 8, 9, 10, 11, 12) THEN
    RAISE EXCEPTION 'Class must be between 5 and 12.';
  END IF;

  v_clean_school := TRIM(COALESCE(p_school_name, ''));
  IF LENGTH(v_clean_school) < 2 THEN
    RAISE EXCEPTION 'School name must be at least 2 characters long.';
  END IF;

  v_clean_phone := regexp_replace(COALESCE(p_phone, ''), '\D', '', 'g');
  IF LENGTH(v_clean_phone) = 12 AND v_clean_phone LIKE '91%' THEN
    v_clean_phone := SUBSTRING(v_clean_phone FROM 3);
  ELSIF LENGTH(v_clean_phone) = 11 AND v_clean_phone LIKE '0%' THEN
    v_clean_phone := SUBSTRING(v_clean_phone FROM 2);
  END IF;

  IF LENGTH(v_clean_phone) <> 10 OR v_clean_phone !~ '^[6-9]\d{9}$' THEN
    RAISE EXCEPTION 'Please enter a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9.';
  END IF;

  v_norm_phone := '+91' || v_clean_phone;

  v_clean_adm := NULLIF(TRIM(COALESCE(p_admission_number, '')), '');
  IF v_clean_adm IS NOT NULL THEN
    v_is_success := true;
  END IF;

  SELECT id, title, meet_url, status
  INTO v_session
  FROM public.nextgen_sessions
  WHERE status = 'live'
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'There is currently no live NEXTGEN session. Check-in is closed.';
  END IF;

  INSERT INTO public.nextgen_attendees (
    session_id,
    student_name,
    class_level,
    school_name,
    phone,
    phone_normalized,
    admission_number,
    is_success_student,
    submitted_at
  ) VALUES (
    v_session.id,
    v_clean_name,
    p_class_level,
    v_clean_school,
    p_phone,
    v_norm_phone,
    v_clean_adm,
    v_is_success,
    NOW()
  )
  ON CONFLICT (session_id, phone_normalized)
  DO UPDATE SET
    student_name = EXCLUDED.student_name,
    class_level = EXCLUDED.class_level,
    school_name = EXCLUDED.school_name,
    admission_number = COALESCE(EXCLUDED.admission_number, nextgen_attendees.admission_number),
    is_success_student = COALESCE(EXCLUDED.is_success_student, nextgen_attendees.is_success_student),
    submitted_at = NOW()
  RETURNING id INTO v_attendee_id;

  RETURN jsonb_build_object(
    'success', true,
    'session_id', v_session.id,
    'session_title', v_session.title,
    'meet_url', v_session.meet_url,
    'attendee_id', v_attendee_id,
    'is_duplicate', (v_attendee_id IS NOT NULL),
    'message', 'Check-in successful! Redirecting to Google Meet...'
  );
END;
$$;

-- 4-arg overload for backwards compatibility
CREATE OR REPLACE FUNCTION public.check_in_nextgen_attendee(
  p_student_name TEXT,
  p_class_level INTEGER,
  p_school_name TEXT,
  p_phone TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN public.check_in_nextgen_attendee(p_student_name, p_class_level, p_school_name, p_phone, NULL);
END;
$$;

GRANT EXECUTE ON FUNCTION public.check_in_nextgen_attendee(TEXT, INTEGER, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_in_nextgen_attendee(TEXT, INTEGER, TEXT, TEXT, TEXT) TO anon, authenticated;

-- ==========================================================================
-- 15. Fee Ledger Stored Procedures (Atomic, Branch-Secure, Financial Integrity)
-- ==========================================================================

CREATE OR REPLACE FUNCTION public.generate_receipt_number(p_branch TEXT, p_academic_year TEXT)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_branch_code TEXT;
  v_year_short TEXT;
  v_next_val INTEGER;
BEGIN
  v_branch_code := CASE 
    WHEN UPPER(TRIM(COALESCE(p_branch, ''))) IN ('MAN', 'MANNANCHERRY') THEN 'MAN'
    ELSE 'ALP'
  END;
  v_year_short := SUBSTRING(p_academic_year FROM 1 FOR 4);
  IF v_year_short IS NULL OR LENGTH(v_year_short) < 4 THEN
    v_year_short := EXTRACT(YEAR FROM CURRENT_DATE)::text;
  END IF;

  INSERT INTO public.fee_receipt_sequences (branch, academic_year, last_seq, updated_at)
  VALUES (v_branch_code, p_academic_year, 1, NOW())
  ON CONFLICT (branch, academic_year)
  DO UPDATE SET last_seq = public.fee_receipt_sequences.last_seq + 1, updated_at = NOW()
  RETURNING last_seq INTO v_next_val;

  RETURN 'SA-' || v_branch_code || '-' || v_year_short || '-' || LPAD(v_next_val::text, 5, '0');
END;
$$;

CREATE OR REPLACE FUNCTION public.generate_fee_charges(
  p_student_id UUID,
  p_academic_year TEXT DEFAULT '2026-2027'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_student RECORD;
  v_plan RECORD;
  v_settings RECORD;
  v_schedule RECORD;
  v_month TEXT;
  v_month_full TEXT;
  v_start_year INTEGER;
  v_end_year INTEGER;
  v_due_date DATE;
  v_nominal_fee NUMERIC(10,2);
  v_calculated_fee NUMERIC(10,2);
  v_state TEXT;
  v_charges_created INTEGER := 0;
  v_charges_updated INTEGER := 0;
  v_has_allocations BOOLEAN;
  v_existing_charge RECORD;
  v_month_label TEXT;
BEGIN
  SELECT id, name, class, branch INTO v_student
  FROM public.students
  WHERE id = p_student_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student not found.';
  END IF;

  IF NOT (is_admin() OR is_admin_for_branch(v_student.branch)) THEN
    RAISE EXCEPTION 'Unauthorized: branch access denied.';
  END IF;

  SELECT * INTO v_plan
  FROM public.student_fee_plans
  WHERE student_id = p_student_id AND academic_year = p_academic_year;

  IF NOT FOUND THEN
    INSERT INTO public.student_fee_plans (
      student_id, academic_year, branch, class_snapshot,
      monthly_fee_override, admission_fee_amount, first_month,
      discount_type, discount_value, plan_status
    ) VALUES (
      v_student.id, p_academic_year, v_student.branch, v_student.class,
      NULL, 1000.00, SUBSTRING(p_academic_year FROM 1 FOR 4) || '-06',
      'none', 0.00, 'active'
    )
    RETURNING * INTO v_plan;
  END IF;

  SELECT * INTO v_settings
  FROM public.fee_settings
  WHERE academic_year = p_academic_year AND (branch = v_student.branch OR branch IS NULL)
  ORDER BY branch NULLS LAST
  LIMIT 1;

  IF v_plan.monthly_fee_override IS NOT NULL THEN
    v_nominal_fee := v_plan.monthly_fee_override;
  ELSE
    SELECT monthly_fee INTO v_schedule
    FROM public.fee_schedule
    WHERE class = v_plan.class_snapshot AND academic_year = p_academic_year;

    IF FOUND THEN
      v_nominal_fee := v_schedule.monthly_fee;
    ELSE
      v_nominal_fee := CASE 
        WHEN v_plan.class_snapshot IN ('5', 'Class 5') THEN 700.00
        WHEN v_plan.class_snapshot IN ('6', 'Class 6') THEN 750.00
        WHEN v_plan.class_snapshot IN ('7', 'Class 7') THEN 800.00
        WHEN v_plan.class_snapshot IN ('8', 'Class 8') THEN 850.00
        WHEN v_plan.class_snapshot IN ('9', 'Class 9') THEN 900.00
        WHEN v_plan.class_snapshot IN ('10', 'Class 10') THEN 1000.00
        ELSE 1400.00
      END;
    END IF;
  END IF;

  IF v_plan.discount_type = 'percent' AND v_plan.discount_value > 0 THEN
    v_calculated_fee := GREATEST(0, v_nominal_fee - ROUND(v_nominal_fee * (v_plan.discount_value / 100.0)));
  ELSIF v_plan.discount_type = 'flat' AND v_plan.discount_value > 0 THEN
    v_calculated_fee := GREATEST(0, v_nominal_fee - v_plan.discount_value);
  ELSE
    v_calculated_fee := v_nominal_fee;
  END IF;

  v_start_year := SUBSTRING(p_academic_year FROM 1 FOR 4)::integer;
  v_end_year := SUBSTRING(p_academic_year FROM 6 FOR 4)::integer;

  IF v_plan.admission_fee_amount IS NOT NULL AND v_plan.admission_fee_amount > 0 THEN
    SELECT * INTO v_existing_charge
    FROM public.fee_charges
    WHERE student_id = p_student_id AND academic_year = p_academic_year AND fee_type = 'admission';

    IF NOT FOUND THEN
      INSERT INTO public.fee_charges (
        student_id, academic_year, branch, fee_type, month_year,
        label, amount, due_date, state, created_by
      ) VALUES (
        p_student_id, p_academic_year, v_student.branch, 'admission', NULL,
        'Admission Fee', v_plan.admission_fee_amount,
        (v_start_year || '-06-05')::date, 'due', auth.uid()
      );
      v_charges_created := v_charges_created + 1;
    ELSE
      SELECT EXISTS(SELECT 1 FROM public.fee_allocations WHERE charge_id = v_existing_charge.id) INTO v_has_allocations;
      IF NOT v_has_allocations AND v_existing_charge.amount <> v_plan.admission_fee_amount THEN
        UPDATE public.fee_charges
        SET amount = v_plan.admission_fee_amount, updated_at = NOW()
        WHERE id = v_existing_charge.id;
        v_charges_updated := v_charges_updated + 1;
      END IF;
    END IF;
  END IF;

  FOR v_month IN SELECT jsonb_array_elements_text(COALESCE(v_settings.fee_months, '["06","07","08","09","10","11","12","01","02","03"]'::jsonb))
  LOOP
    IF v_month::integer >= 6 THEN
      v_month_full := v_start_year || '-' || v_month;
    ELSE
      v_month_full := v_end_year || '-' || v_month;
    END IF;

    v_due_date := (v_month_full || '-' || LPAD(COALESCE(v_settings.due_day, 5)::text, 2, '0'))::date;
    v_month_label := TO_CHAR((v_month_full || '-01')::date, 'FMMonth YYYY') || ' Tuition';

    IF v_month_full < v_plan.first_month OR (v_plan.last_month IS NOT NULL AND v_month_full > v_plan.last_month) OR v_plan.plan_status = 'left' THEN
      v_state := 'not_applicable';
    ELSIF v_plan.plan_status = 'paused' THEN
      v_state := 'not_applicable';
    ELSE
      v_state := 'due';
    END IF;

    SELECT * INTO v_existing_charge
    FROM public.fee_charges
    WHERE student_id = p_student_id AND academic_year = p_academic_year AND fee_type = 'monthly' AND month_year = v_month_full;

    IF NOT FOUND THEN
      INSERT INTO public.fee_charges (
        student_id, academic_year, branch, fee_type, month_year,
        label, amount, due_date, state, created_by
      ) VALUES (
        p_student_id, p_academic_year, v_student.branch, 'monthly', v_month_full,
        v_month_label, CASE WHEN v_state = 'not_applicable' THEN 0.00 ELSE v_calculated_fee END,
        v_due_date, v_state, auth.uid()
      );
      v_charges_created := v_charges_created + 1;
    ELSE
      SELECT EXISTS(SELECT 1 FROM public.fee_allocations WHERE charge_id = v_existing_charge.id) INTO v_has_allocations;
      IF NOT v_has_allocations THEN
        UPDATE public.fee_charges
        SET amount = CASE WHEN v_state = 'not_applicable' THEN 0.00 ELSE v_calculated_fee END,
            state = v_state,
            label = v_month_label,
            due_date = v_due_date,
            updated_at = NOW()
        WHERE id = v_existing_charge.id;
        v_charges_updated := v_charges_updated + 1;
      END IF;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'student_id', p_student_id,
    'academic_year', p_academic_year,
    'charges_created', v_charges_created,
    'charges_updated', v_charges_updated
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.record_fee_payment(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_student_id UUID;
  v_student RECORD;
  v_amount NUMERIC(10,2);
  v_payment_method TEXT;
  v_payment_date DATE;
  v_academic_year TEXT;
  v_reference_no TEXT;
  v_payer_name TEXT;
  v_idempotency_key UUID;
  v_receipt_group TEXT;
  v_remarks TEXT;
  v_allocations JSONB;
  v_alloc RECORD;
  v_charge RECORD;
  v_receipt_no TEXT;
  v_payment_id UUID;
  v_total_allocated NUMERIC(10,2) := 0.00;
  v_unallocated_credit NUMERIC(10,2) := 0.00;
  v_charge_payable NUMERIC(10,2);
  v_charge_paid NUMERIC(10,2);
  v_charge_outstanding NUMERIC(10,2);
  v_existing_payment RECORD;
BEGIN
  v_student_id := (p_payload->>'student_id')::uuid;
  v_amount := (p_payload->>'amount')::numeric;
  v_payment_method := LOWER(TRIM(COALESCE(p_payload->>'payment_method', 'cash')));
  v_payment_date := COALESCE((p_payload->>'payment_date')::date, CURRENT_DATE);
  v_academic_year := COALESCE(p_payload->>'academic_year', '2026-2027');
  v_reference_no := p_payload->>'reference_no';
  v_payer_name := p_payload->>'payer_name';
  v_receipt_group := p_payload->>'receipt_group';
  v_remarks := COALESCE(p_payload->>'remarks', '');
  v_allocations := COALESCE(p_payload->'allocations', '[]'::jsonb);

  IF p_payload->>'idempotency_key' IS NOT NULL AND TRIM(p_payload->>'idempotency_key') <> '' THEN
    v_idempotency_key := (p_payload->>'idempotency_key')::uuid;
    SELECT * INTO v_existing_payment 
    FROM public.fee_payments 
    WHERE idempotency_key = v_idempotency_key;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'success', true,
        'idempotent_replay', true,
        'payment_id', v_existing_payment.id,
        'receipt_no', v_existing_payment.receipt_no,
        'amount', v_existing_payment.amount,
        'status', v_existing_payment.status
      );
    END IF;
  END IF;

  IF v_amount IS NULL OR v_amount <= 0 THEN
    RAISE EXCEPTION 'Payment amount must be greater than zero.';
  END IF;

  IF v_payment_method NOT IN ('cash', 'upi', 'bank', 'cheque') THEN
    RAISE EXCEPTION 'Invalid payment method: %', v_payment_method;
  END IF;

  SELECT * INTO v_student
  FROM public.students
  WHERE id = v_student_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student not found.';
  END IF;

  IF NOT (is_admin() OR is_admin_for_branch(v_student.branch)) THEN
    RAISE EXCEPTION 'Unauthorized: branch access denied for %', v_student.branch;
  END IF;

  v_receipt_no := public.generate_receipt_number(v_student.branch, v_academic_year);

  INSERT INTO public.fee_payments (
    student_id, fee_type, amount, payment_method, payment_date,
    academic_year, branch, remarks, recorded_by, receipt_no,
    reference_no, payer_name, idempotency_key, status, receipt_group
  ) VALUES (
    v_student_id, 'monthly', v_amount, v_payment_method, v_payment_date,
    v_academic_year, v_student.branch, v_remarks, auth.uid(), v_receipt_no,
    v_reference_no, v_payer_name, v_idempotency_key, 'active', v_receipt_group
  )
  RETURNING id INTO v_payment_id;

  FOR v_alloc IN SELECT * FROM jsonb_to_recordset(v_allocations) AS (charge_id UUID, amount NUMERIC)
  LOOP
    IF v_alloc.amount IS NOT NULL AND v_alloc.amount > 0 THEN
      SELECT * INTO v_charge 
      FROM public.fee_charges 
      WHERE id = v_alloc.charge_id AND student_id = v_student_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Charge % not found for this student.', v_alloc.charge_id;
      END IF;

      v_charge_payable := GREATEST(0, v_charge.amount - v_charge.waived_amount);
      SELECT COALESCE(SUM(a.amount), 0) INTO v_charge_paid
      FROM public.fee_allocations a
      JOIN public.fee_payments p ON p.id = a.payment_id
      WHERE a.charge_id = v_charge.id AND p.status = 'active';

      v_charge_outstanding := GREATEST(0, v_charge_payable - v_charge_paid);

      IF v_alloc.amount > (v_charge_outstanding + 0.01) THEN
        RAISE EXCEPTION 'Allocation amount (% ) exceeds outstanding charge balance (% ) for %',
          v_alloc.amount, v_charge_outstanding, v_charge.label;
      END IF;

      INSERT INTO public.fee_allocations (payment_id, charge_id, amount)
      VALUES (v_payment_id, v_charge.id, v_alloc.amount);

      v_total_allocated := v_total_allocated + v_alloc.amount;
    END IF;
  END LOOP;

  IF v_total_allocated > (v_amount + 0.01) THEN
    RAISE EXCEPTION 'Sum of allocations (% ) exceeds total payment amount (% ).', v_total_allocated, v_amount;
  END IF;

  v_unallocated_credit := GREATEST(0, v_amount - v_total_allocated);

  INSERT INTO public.fee_audit_log (
    user_id, action, target_table, target_id, after_state
  ) VALUES (
    auth.uid(), 'RECORD_PAYMENT', 'fee_payments', v_payment_id::text,
    jsonb_build_object(
      'receipt_no', v_receipt_no,
      'student_id', v_student_id,
      'amount', v_amount,
      'allocated', v_total_allocated,
      'credit', v_unallocated_credit,
      'payment_method', v_payment_method
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'payment_id', v_payment_id,
    'receipt_no', v_receipt_no,
    'student_id', v_student_id,
    'amount', v_amount,
    'allocated_amount', v_total_allocated,
    'credit_added', v_unallocated_credit,
    'payment_date', v_payment_date
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.apply_credit(
  p_student_id UUID,
  p_academic_year TEXT DEFAULT '2026-2027'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_credit_avail NUMERIC(10,2);
  v_payment RECORD;
  v_charge RECORD;
  v_unallocated_on_payment NUMERIC(10,2);
  v_charge_outstanding NUMERIC(10,2);
  v_alloc_amount NUMERIC(10,2);
  v_total_applied NUMERIC(10,2) := 0.00;
BEGIN
  PERFORM 1 FROM public.students WHERE id = p_student_id FOR UPDATE;

  SELECT credit_balance INTO v_credit_avail
  FROM public.v_student_fee_summary
  WHERE student_id = p_student_id AND academic_year = p_academic_year;

  IF v_credit_avail IS NULL OR v_credit_avail <= 0 THEN
    RETURN jsonb_build_object('success', true, 'applied_amount', 0.00, 'remaining_credit', 0.00);
  END IF;

  FOR v_payment IN 
    SELECT p.id, p.amount - COALESCE(SUM(a.amount), 0) AS credit_on_p
    FROM public.fee_payments p
    LEFT JOIN public.fee_allocations a ON a.payment_id = p.id
    WHERE p.student_id = p_student_id AND p.status = 'active'
    GROUP BY p.id, p.amount
    HAVING p.amount > COALESCE(SUM(a.amount), 0)
    ORDER BY p.payment_date ASC, p.created_at ASC
  LOOP
    v_unallocated_on_payment := v_payment.credit_on_p;

    FOR v_charge IN 
      SELECT charge_id, outstanding, label
      FROM public.v_fee_charge_status
      WHERE student_id = p_student_id AND academic_year = p_academic_year
        AND charge_state = 'due' AND outstanding > 0
      ORDER BY CASE WHEN fee_type = 'admission' THEN 0 ELSE 1 END, month_year ASC NULLS LAST, due_date ASC
    LOOP
      EXIT WHEN v_unallocated_on_payment <= 0;

      v_charge_outstanding := v_charge.outstanding;
      IF v_charge_outstanding > 0 THEN
        v_alloc_amount := LEAST(v_unallocated_on_payment, v_charge_outstanding);

        INSERT INTO public.fee_allocations (payment_id, charge_id, amount)
        VALUES (v_payment.id, v_charge.charge_id, v_alloc_amount)
        ON CONFLICT (payment_id, charge_id)
        DO UPDATE SET amount = public.fee_allocations.amount + EXCLUDED.amount;

        v_unallocated_on_payment := v_unallocated_on_payment - v_alloc_amount;
        v_total_applied := v_total_applied + v_alloc_amount;
      END IF;
    END LOOP;
  END LOOP;

  IF v_total_applied > 0 THEN
    INSERT INTO public.fee_audit_log (
      user_id, action, target_table, target_id, after_state
    ) VALUES (
      auth.uid(), 'APPLY_CREDIT', 'students', p_student_id::text,
      jsonb_build_object('applied_amount', v_total_applied, 'academic_year', p_academic_year)
    );
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'applied_amount', v_total_applied,
    'remaining_credit', GREATEST(0, v_credit_avail - v_total_applied)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.void_fee_payment(
  p_payment_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_payment RECORD;
  v_clean_reason TEXT;
BEGIN
  v_clean_reason := TRIM(COALESCE(p_reason, ''));
  IF LENGTH(v_clean_reason) < 3 THEN
    RAISE EXCEPTION 'A mandatory reason of at least 3 characters is required to void a payment.';
  END IF;

  SELECT * INTO v_payment 
  FROM public.fee_payments 
  WHERE id = p_payment_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment record not found.';
  END IF;

  IF NOT (is_admin() OR is_admin_for_branch(v_payment.branch)) THEN
    RAISE EXCEPTION 'Unauthorized: branch access denied.';
  END IF;

  IF v_payment.status = 'void' THEN
    RAISE EXCEPTION 'Payment % is already voided.', v_payment.receipt_no;
  END IF;

  UPDATE public.fee_payments
  SET status = 'void',
      voided_at = NOW(),
      voided_by = auth.uid(),
      void_reason = v_clean_reason,
      updated_at = NOW()
  WHERE id = p_payment_id;

  INSERT INTO public.fee_audit_log (
    user_id, action, target_table, target_id, before_state, after_state
  ) VALUES (
    auth.uid(), 'VOID_PAYMENT', 'fee_payments', p_payment_id::text,
    jsonb_build_object('status', 'active', 'amount', v_payment.amount, 'receipt_no', v_payment.receipt_no),
    jsonb_build_object('status', 'void', 'void_reason', v_clean_reason)
  );

  RETURN jsonb_build_object(
    'success', true,
    'payment_id', p_payment_id,
    'receipt_no', v_payment.receipt_no,
    'status', 'void'
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.change_student_fee_plan(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_student_id UUID;
  v_academic_year TEXT;
  v_student RECORD;
  v_existing_plan RECORD;
  v_updated_plan RECORD;
BEGIN
  v_student_id := (p_payload->>'student_id')::uuid;
  v_academic_year := COALESCE(p_payload->>'academic_year', '2026-2027');

  SELECT * INTO v_student FROM public.students WHERE id = v_student_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student not found.';
  END IF;

  IF NOT (is_admin() OR is_admin_for_branch(v_student.branch)) THEN
    RAISE EXCEPTION 'Unauthorized: branch access denied.';
  END IF;

  SELECT * INTO v_existing_plan 
  FROM public.student_fee_plans 
  WHERE student_id = v_student_id AND academic_year = v_academic_year;

  INSERT INTO public.student_fee_plans (
    student_id, academic_year, branch, class_snapshot,
    monthly_fee_override, admission_fee_amount, first_month, last_month,
    discount_type, discount_value, discount_reason, plan_status,
    highlight, tag, remark, created_by
  ) VALUES (
    v_student_id, v_academic_year, v_student.branch, v_student.class,
    (p_payload->>'monthly_fee_override')::numeric,
    (p_payload->>'admission_fee_amount')::numeric,
    COALESCE(p_payload->>'first_month', '2026-06'),
    p_payload->>'last_month',
    COALESCE(p_payload->>'discount_type', 'none'),
    COALESCE((p_payload->>'discount_value')::numeric, 0.00),
    p_payload->>'discount_reason',
    COALESCE(p_payload->>'plan_status', 'active'),
    COALESCE((p_payload->>'highlight')::boolean, false),
    p_payload->>'tag',
    COALESCE(p_payload->>'remark', ''),
    auth.uid()
  )
  ON CONFLICT (student_id, academic_year)
  DO UPDATE SET
    monthly_fee_override = EXCLUDED.monthly_fee_override,
    admission_fee_amount = EXCLUDED.admission_fee_amount,
    first_month = EXCLUDED.first_month,
    last_month = EXCLUDED.last_month,
    discount_type = EXCLUDED.discount_type,
    discount_value = EXCLUDED.discount_value,
    discount_reason = EXCLUDED.discount_reason,
    plan_status = EXCLUDED.plan_status,
    highlight = EXCLUDED.highlight,
    tag = EXCLUDED.tag,
    remark = EXCLUDED.remark,
    updated_at = NOW()
  RETURNING * INTO v_updated_plan;

  PERFORM public.generate_fee_charges(v_student_id, v_academic_year);

  INSERT INTO public.fee_audit_log (
    user_id, action, target_table, target_id, before_state, after_state
  ) VALUES (
    auth.uid(), 'CHANGE_FEE_PLAN', 'student_fee_plans', v_updated_plan.id::text,
    to_jsonb(v_existing_plan), to_jsonb(v_updated_plan)
  );

  RETURN jsonb_build_object('success', true, 'plan', to_jsonb(v_updated_plan));
END;
$$;

CREATE OR REPLACE FUNCTION public.record_fee_refund(
  p_student_id UUID,
  p_amount NUMERIC,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_student RECORD;
  v_credit_avail NUMERIC(10,2);
  v_clean_reason TEXT;
  v_adj_id UUID;
BEGIN
  v_clean_reason := TRIM(COALESCE(p_reason, ''));
  IF LENGTH(v_clean_reason) < 3 THEN
    RAISE EXCEPTION 'A mandatory reason is required to process a fee refund.';
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Refund amount must be greater than zero.';
  END IF;

  SELECT * INTO v_student FROM public.students WHERE id = p_student_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student not found.';
  END IF;

  IF NOT (is_admin() OR is_admin_for_branch(v_student.branch)) THEN
    RAISE EXCEPTION 'Unauthorized: branch access denied.';
  END IF;

  SELECT credit_balance INTO v_credit_avail
  FROM public.v_student_fee_summary
  WHERE student_id = p_student_id
  LIMIT 1;

  IF v_credit_avail IS NULL OR p_amount > v_credit_avail THEN
    RAISE EXCEPTION 'Refund amount (% ) exceeds available credit balance (% ).', p_amount, COALESCE(v_credit_avail, 0.00);
  END IF;

  INSERT INTO public.fee_adjustments (
    student_id, charge_id, type, amount, reason, created_by
  ) VALUES (
    p_student_id, NULL, 'refund', p_amount, v_clean_reason, auth.uid()
  )
  RETURNING id INTO v_adj_id;

  INSERT INTO public.fee_audit_log (
    user_id, action, target_table, target_id, after_state
  ) VALUES (
    auth.uid(), 'RECORD_REFUND', 'fee_adjustments', v_adj_id::text,
    jsonb_build_object('student_id', p_student_id, 'amount', p_amount, 'reason', v_clean_reason)
  );

  RETURN jsonb_build_object('success', true, 'refund_id', v_adj_id, 'amount', p_amount);
END;
$$;

GRANT EXECUTE ON FUNCTION public.generate_receipt_number(TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.generate_fee_charges(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_fee_payment(JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.apply_credit(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.void_fee_payment(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.change_student_fee_plan(JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_fee_refund(UUID, NUMERIC, TEXT) TO authenticated;

-- ==========================================================================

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

