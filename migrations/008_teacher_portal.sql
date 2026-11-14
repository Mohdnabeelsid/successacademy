-- ==========================================================================
-- Migration 008: Teacher Portal Authentication, Profiles & RLS
-- ==========================================================================

-- 1. Update public.users role check constraint to include 'teacher'
DO $$
BEGIN
  ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_role_check;
  ALTER TABLE public.users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'student', 'teacher'));
EXCEPTION
  WHEN OTHERS THEN NULL;
END $$;

-- 2. Add uid & password columns to public.teachers for Supabase Auth linking
ALTER TABLE public.teachers ADD COLUMN IF NOT EXISTS uid UUID UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.teachers ADD COLUMN IF NOT EXISTS password TEXT;
CREATE INDEX IF NOT EXISTS idx_teachers_uid ON public.teachers(uid);
CREATE INDEX IF NOT EXISTS idx_teachers_email ON public.teachers(email);
CREATE INDEX IF NOT EXISTS idx_teachers_phone ON public.teachers(phone);

-- 3. Ensure teacher_id column exists on timetable_entries
ALTER TABLE public.timetable_entries ADD COLUMN IF NOT EXISTS teacher_id UUID REFERENCES public.teachers(id) ON DELETE SET NULL;
ALTER TABLE public.timetable_entries ADD COLUMN IF NOT EXISTS teacher_name TEXT DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_timetable_entries_teacher_id ON public.timetable_entries(teacher_id);
CREATE INDEX IF NOT EXISTS idx_timetable_entries_teacher_name ON public.timetable_entries(teacher_name);

-- 4. Helper Function: Is Teacher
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

-- 5. Helper Function: Get Current Teacher ID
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

-- 6. Row Level Security Policies for Teachers

-- Teachers read their own teacher record
DROP POLICY IF EXISTS "Teachers read own teacher profile" ON public.teachers;
CREATE POLICY "Teachers read own teacher profile"
  ON public.teachers FOR SELECT
  TO authenticated
  USING (uid = auth.uid() OR is_admin());

-- Teachers update own contact info in teachers table
DROP POLICY IF EXISTS "Teachers update own profile" ON public.teachers;
CREATE POLICY "Teachers update own profile"
  ON public.teachers FOR UPDATE
  TO authenticated
  USING (uid = auth.uid() OR is_admin())
  WITH CHECK (uid = auth.uid() OR is_admin());

-- Teachers read and manage their own class logs / diary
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

-- Teachers read timetable entries for their branch or assigned classes/teacher_id
DROP POLICY IF EXISTS "Teachers read assigned timetable" ON public.timetable_entries;
CREATE POLICY "Teachers read assigned timetable"
  ON public.timetable_entries FOR SELECT
  TO authenticated
  USING (
    is_admin() OR
    teacher_id = get_current_teacher_id() OR
    is_teacher()
  );

-- Teachers manage attendance sessions & records for their classes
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

-- 7. Password Reset RPC for Teachers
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
  -- Strict admin check: Only authenticated admins can reset faculty passwords
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Access denied. Only administrators can reset faculty passwords.';
  END IF;

  SELECT uid, email, phone INTO v_uid, v_email, v_phone
  FROM public.teachers
  WHERE id = p_teacher_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Faculty record not found.';
  END IF;

  -- 1. Update public.teachers reference password
  UPDATE public.teachers
  SET password = p_new_password,
      updated_at = NOW()
  WHERE id = p_teacher_id;

  -- 2. Update Supabase Auth encrypted_password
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


