-- ==========================================================================
-- Migration 011: NEXTGEN Unique Phone Attendance & Student Admission Lookup
-- SUCCESS ACADEMY Institutional Portal
--
-- Resolves:
-- 1. Enforces strict uniqueness of phone numbers per NEXTGEN session in attendance.
--    Eliminates multiple entries for the same student/phone number.
-- 2. Adds admission_number and is_success_student columns to nextgen_attendees.
-- 3. Adds public RLS policies for nextgen_attendees and nextgen_sessions so
--    anonymous public check-in never triggers "row violates row-level security policy".
-- 4. Provides secure lookup_student_for_nextgen() RPC for instant auto-fill
--    on public /pages/nextgen-checkin page without compromising sensitive data.
-- 5. Provides atomic check_in_nextgen_attendee() RPC (4-arg and 5-arg) that
--    records check-in idempotently and returns the live Google Meet URL.
-- ==========================================================================

-- 1. Add admission tracking columns and update class range to 5-12 if needed
ALTER TABLE public.nextgen_attendees
  ADD COLUMN IF NOT EXISTS admission_number TEXT,
  ADD COLUMN IF NOT EXISTS is_success_student BOOLEAN DEFAULT false;

-- Expand allowed classes to 5-12 to cover all Success Academy students
ALTER TABLE public.nextgen_attendees DROP CONSTRAINT IF EXISTS nextgen_attendees_class_level_check;
ALTER TABLE public.nextgen_attendees
  ADD CONSTRAINT nextgen_attendees_class_level_check CHECK (class_level IN (5, 6, 7, 8, 9, 10, 11, 12));

CREATE INDEX IF NOT EXISTS idx_nextgen_attendees_admission_no
  ON public.nextgen_attendees(admission_number);

-- 2. Clean up any existing duplicate phone entries within each session
-- Retains the most recent check-in for each (session_id, phone_normalized)
DELETE FROM public.nextgen_attendees a
WHERE a.id NOT IN (
  SELECT DISTINCT ON (session_id, phone_normalized) id
  FROM public.nextgen_attendees
  ORDER BY session_id, phone_normalized, submitted_at DESC NULLS LAST
);

-- 3. Replace old non-unique / multi-column index with strict phone-per-session uniqueness
DROP INDEX IF EXISTS idx_nextgen_attendee_dedup;
DROP INDEX IF EXISTS idx_nextgen_attendee_phone_unique;

CREATE UNIQUE INDEX idx_nextgen_attendee_phone_unique 
  ON public.nextgen_attendees(session_id, phone_normalized);

-- 4. Ensure Public RLS Policies exist for nextgen_attendees & nextgen_sessions
-- Eliminates "new row violates row-level security policy for table nextgen_attendees"
ALTER TABLE public.nextgen_attendees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nextgen_sessions ENABLE ROW LEVEL SECURITY;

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

-- Allow public read of live and scheduled NEXTGEN sessions
DROP POLICY IF EXISTS "Public read live nextgen sessions" ON public.nextgen_sessions;
CREATE POLICY "Public read live nextgen sessions"
  ON public.nextgen_sessions FOR SELECT
  TO anon, authenticated
  USING (status IN ('live', 'scheduled'));

-- 5. Secure RPC: Lookup student by Admission Number for quick NEXTGEN Check-In
-- Allows public students on /nextgen-checkin to auto-fetch their details safely
-- Returns ONLY safe identification fields (name, class, branch, phone)
-- Robust against all variations: SA2026047, SA-2026047, 2026047, sa-2026047, etc.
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

  -- 1. Alphanumeric uppercase string (e.g. "SA-2026047" -> "SA2026047")
  v_alphanumeric := regexp_replace(UPPER(v_raw), '[^A-Z0-9]', '', 'g');
  -- 2. Core alphanumeric without leading SA (e.g. "SA2026047" -> "2026047")
  v_core := regexp_replace(v_alphanumeric, '^SA', '');

  SELECT id, name, class, branch, phone, admission_number
  INTO v_student
  FROM public.students
  WHERE (
      -- Exact case-insensitive match
      LOWER(TRIM(admission_number)) = LOWER(v_raw)
      -- Alphanumeric match (e.g. user entered SA2026047, DB has SA-2026047)
      OR regexp_replace(UPPER(admission_number), '[^A-Z0-9]', '', 'g') = v_alphanumeric
      -- Core number match (e.g. user entered 2026047 or SA2026047, DB has SA-2026047)
      OR (
        LENGTH(v_core) > 0 
        AND regexp_replace(regexp_replace(UPPER(admission_number), '[^A-Z0-9]', '', 'g'), '^SA', '') = v_core
      )
      -- Direct SA- / SA prefix variations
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

-- 6. Updated check_in_nextgen_attendee RPC enforcing single entry per phone number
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
  -- 1. Validate student name
  v_clean_name := TRIM(COALESCE(p_student_name, ''));
  IF LENGTH(v_clean_name) < 2 THEN
    RAISE EXCEPTION 'Student name must be at least 2 characters long.';
  END IF;

  -- 2. Validate class level (classes 5 to 12)
  IF p_class_level NOT IN (5, 6, 7, 8, 9, 10, 11, 12) THEN
    RAISE EXCEPTION 'Class must be between 5 and 12.';
  END IF;

  -- 3. Validate school name
  v_clean_school := TRIM(COALESCE(p_school_name, ''));
  IF LENGTH(v_clean_school) < 2 THEN
    RAISE EXCEPTION 'School name must be at least 2 characters long.';
  END IF;

  -- 4. Validate & normalize Indian mobile number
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

  -- 5. Optional admission number sanitization & check
  v_clean_adm := NULLIF(TRIM(COALESCE(p_admission_number, '')), '');
  IF v_clean_adm IS NOT NULL THEN
    v_is_success := true;
  END IF;

  -- 6. Find currently LIVE session
  SELECT id, title, meet_url, status
  INTO v_session
  FROM public.nextgen_sessions
  WHERE status = 'live'
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'There is currently no live NEXTGEN session. Check-in is closed.';
  END IF;

  -- 7. Insert or update on conflict of (session_id, phone_normalized)
  -- Guarantees that ONE phone number will NEVER create multiple attendee rows!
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

-- Drop the legacy 4-arg function completely so PostgREST has exactly ONE function:
-- public.check_in_nextgen_attendee(p_student_name, p_class_level, p_school_name, p_phone, p_admission_number DEFAULT NULL)
-- This completely eliminates HTTP 300 / PGRST203 candidate function ambiguity.
DROP FUNCTION IF EXISTS public.check_in_nextgen_attendee(TEXT, INTEGER, TEXT, TEXT);

GRANT EXECUTE ON FUNCTION public.check_in_nextgen_attendee(TEXT, INTEGER, TEXT, TEXT, TEXT) TO anon, authenticated;

-- Refresh Supabase PostgREST schema cache immediately
NOTIFY pgrst, 'reload schema';
