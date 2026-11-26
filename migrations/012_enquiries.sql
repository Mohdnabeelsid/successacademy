-- ==========================================================================
-- Migration 012: Enquiries Table & Row Level Security Policies
-- SUCCESS ACADEMY Institutional Portal
--
-- Enables public prospective parents to submit admission enquiries on the
-- landing page, and grants authorized branch administrators read/update access.
-- ==========================================================================

CREATE TABLE IF NOT EXISTS public.enquiries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  student_name TEXT NOT NULL CHECK (char_length(student_name) BETWEEN 2 AND 100),
  parent_name TEXT NOT NULL CHECK (char_length(parent_name) BETWEEN 2 AND 100),
  phone TEXT NOT NULL CHECK (phone ~ '^[6-9][0-9]{9}$'),
  student_class TEXT NOT NULL CHECK (student_class IN ('5', '6', '7', '8', '9', '10', '11', '12')),
  branch TEXT NOT NULL CHECK (branch IN ('alappuzha', 'mannancherry', 'either')),
  message TEXT CHECK (message IS NULL OR char_length(message) <= 1000),
  source TEXT NOT NULL DEFAULT 'landing',
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'enrolled', 'closed')),
  page_url TEXT,
  utm JSONB
);

-- Index for staff triage and pipeline management
CREATE INDEX IF NOT EXISTS idx_enquiries_status_created_at
  ON public.enquiries (status, created_at DESC);

-- Enable Row Level Security
ALTER TABLE public.enquiries ENABLE ROW LEVEL SECURITY;

-- Policy 1: Role anon (and authenticated) may INSERT new enquiries only
DROP POLICY IF EXISTS "Anon may insert new enquiries" ON public.enquiries;
CREATE POLICY "Anon may insert new enquiries" ON public.enquiries
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (status = 'new');

-- Policy 2: Admins read enquiries (mirrors migrations 001 and 009)
DROP POLICY IF EXISTS "Admins read enquiries" ON public.enquiries;
CREATE POLICY "Admins read enquiries" ON public.enquiries
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

-- Policy 3: Admins update enquiries (mirrors migrations 001 and 009)
DROP POLICY IF EXISTS "Admins update enquiries" ON public.enquiries;
CREATE POLICY "Admins update enquiries" ON public.enquiries
  FOR UPDATE
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- Permissions
GRANT INSERT ON public.enquiries TO anon, authenticated;
GRANT SELECT, UPDATE ON public.enquiries TO authenticated;

-- PostgREST schema cache reload notification
NOTIFY pgrst, 'reload schema';
