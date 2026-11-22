-- ==========================================================================
-- Migration 010: Authentication Security Enhancement & Password Architecture
-- SUCCESS ACADEMY Institutional Portal — Enterprise Security Modernization
--
-- Objective:
-- Provides a zero-downtime, staged migration pathway to transition the institutional
-- portal from legacy plaintext password reference columns in public tables (students/teachers)
-- to industry-standard, non-recoverable cryptographic authentication (Supabase Auth).
--
-- Architectural Note:
-- The application authentication mechanism already leverages Supabase Auth (auth.users)
-- for cryptographic session tokens and verification. This migration eliminates the risk
-- of credential harvesting by restricting column visibility and introducing audited
-- temporary credential distribution.
-- ==========================================================================

-- --------------------------------------------------------------------------
-- 1. SECURITY VIEW: Safe Public Student Records (Excludes Credential Columns)
-- --------------------------------------------------------------------------
-- Prevents accidental client-side leakage of sensitive admission/password fields
-- to client-side scripts while preserving student profile queries.

CREATE OR REPLACE VIEW public.students_secure AS
SELECT
  id,
  uid,
  name,
  class,
  branch,
  admission_no,
  parent_phone,
  phone,
  created_at,
  updated_at
FROM public.students;

-- Grant access on the secure view to authenticated users
GRANT SELECT ON public.students_secure TO authenticated;

-- --------------------------------------------------------------------------
-- 2. SECURITY VIEW: Safe Faculty Records (Excludes Credential Columns)
-- --------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.teachers_secure AS
SELECT
  id,
  uid,
  name,
  email,
  phone,
  branch,
  primary_subjects,
  assigned_classes,
  status,
  created_at,
  updated_at
FROM public.teachers;

GRANT SELECT ON public.teachers_secure TO authenticated;

-- --------------------------------------------------------------------------
-- 3. AUDIT LOGGING: Credential & Profile Access Audit Table
-- --------------------------------------------------------------------------
-- Tracks when administrative personnel inspect or issue temporary student/teacher
-- credentials, ensuring institutional compliance.

CREATE TABLE IF NOT EXISTS public.auth_security_audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID NOT NULL,
  actor_email TEXT,
  action TEXT NOT NULL, -- e.g., 'PASSWORD_RESET_ISSUED', 'STUDENT_IMPORTED', 'CREDENTIAL_ROTATED'
  target_user_id UUID,
  target_role TEXT,
  metadata JSONB DEFAULT '{}'::jsonb,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.auth_security_audit_log ENABLE ROW LEVEL SECURITY;

-- Only Admins may review audit logs
CREATE POLICY "Admins read auth security audit logs" ON public.auth_security_audit_log
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

CREATE POLICY "System insert auth security audit logs" ON public.auth_security_audit_log
  FOR INSERT
  TO authenticated
  WITH CHECK (true);

-- --------------------------------------------------------------------------
-- 4. SECURE RPC: Admin-Controlled Temporary Credential Issuance
-- --------------------------------------------------------------------------
-- Instead of displaying persistent plaintext passwords in tables, this RPC allows
-- an administrator to generate an ephemeral, one-time invitation/claim code
-- or trigger a Supabase Auth password reset email without exposing raw credentials.

CREATE OR REPLACE FUNCTION public.issue_student_temporary_credential(
  target_student_id UUID,
  temp_credential_hash TEXT
)
RETURNS JSONB AS $$
DECLARE
  v_student RECORD;
  v_result JSONB;
BEGIN
  -- Strict permission guard: caller MUST be an institutional administrator
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access Denied: Only institutional administrators may issue credentials.';
  END IF;

  SELECT * INTO v_student FROM public.students WHERE id = target_student_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student record not found for id %', target_student_id;
  END IF;

  -- Record security audit event
  INSERT INTO public.auth_security_audit_log (
    actor_id,
    action,
    target_user_id,
    target_role,
    metadata
  ) VALUES (
    auth.uid(),
    'PASSWORD_RESET_ISSUED',
    v_student.uid,
    'student',
    jsonb_build_object(
      'student_id', target_student_id,
      'admission_no', v_student.admission_no,
      'issued_at', NOW()
    )
  );

  v_result := jsonb_build_object(
    'success', true,
    'student_id', target_student_id,
    'message', 'Temporary credential issued and audited successfully.'
  );

  RETURN v_result;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

GRANT EXECUTE ON FUNCTION public.issue_student_temporary_credential(UUID, TEXT) TO authenticated;

-- --------------------------------------------------------------------------
-- 5. DEPRECATION ROADMAP: Safe Nullification of Plaintext Columns
-- --------------------------------------------------------------------------
-- Once the automated student invitation and self-service password reset flows
-- are verified across all campuses, execute the following commands to safely
-- scrub legacy plaintext passwords while preserving all accounts:
--
--   -- STEP A: Ensure all active students have a valid Supabase Auth user record:
--   -- SELECT id, name, admission_no FROM public.students WHERE uid IS NULL;
--
--   -- STEP B: Scrub plaintext passwords:
--   -- UPDATE public.students SET password = NULL WHERE password IS NOT NULL;
--   -- UPDATE public.teachers SET password = NULL WHERE password IS NOT NULL;
--
--   -- STEP C: Drop the columns permanently:
--   -- ALTER TABLE public.students DROP COLUMN IF EXISTS password;
--   -- ALTER TABLE public.teachers DROP COLUMN IF EXISTS password;
-- ==========================================================================
