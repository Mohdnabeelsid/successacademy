-- ==========================================================================
-- Migration 009: Fix Students and Users RLS Policies
-- Resolves:
-- 1. Eliminates PostgreSQL 42P17 infinite recursion between users and students
-- 2. Grants Staff (Admins and Teachers) full SELECT access to public.students
-- 3. Grants Admins full management access (INSERT/UPDATE/DELETE) to public.students
-- 4. Allows authenticated users to read public.users without recursion
-- ==========================================================================

-- 1. Helper function: is_staff (admin or teacher)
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

-- 2. Fix public.users RLS Policies (non-recursive)
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins full access to users" ON public.users;
DROP POLICY IF EXISTS "Users read own profile" ON public.users;
DROP POLICY IF EXISTS "Authenticated users read users" ON public.users;
DROP POLICY IF EXISTS "Admins manage users" ON public.users;

CREATE POLICY "Authenticated users read users" ON public.users
  FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY "Admins manage users" ON public.users
  FOR ALL
  TO authenticated
  USING (is_admin())
  WITH CHECK (is_admin());

-- 3. Fix public.students RLS Policies (clean, non-recursive)
ALTER TABLE public.students ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins full access to students" ON public.students;
DROP POLICY IF EXISTS "Students read own record" ON public.students;
DROP POLICY IF EXISTS "Staff read students" ON public.students;
DROP POLICY IF EXISTS "Teachers and staff read students" ON public.students;
DROP POLICY IF EXISTS "Admins manage students" ON public.students;
DROP POLICY IF EXISTS "Students update own contact details" ON public.students;

-- Staff (admins & teachers) can read all students; students can read their own row
CREATE POLICY "Staff read students" ON public.students
  FOR SELECT
  TO authenticated
  USING (
    is_staff() OR auth.uid() = uid
  );

-- Admins can insert, update, and delete student records
CREATE POLICY "Admins manage students" ON public.students
  FOR ALL
  TO authenticated
  USING (is_admin())
  WITH CHECK (is_admin());

-- Students can update their own record
CREATE POLICY "Students update own contact details" ON public.students
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = uid)
  WITH CHECK (auth.uid() = uid);

-- 4. Fix public.teachers read access for authenticated users
ALTER TABLE public.teachers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Authenticated users read teachers" ON public.teachers;
CREATE POLICY "Authenticated users read teachers" ON public.teachers
  FOR SELECT
  TO authenticated
  USING (true);

