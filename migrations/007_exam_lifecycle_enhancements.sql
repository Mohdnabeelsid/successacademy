-- ==========================================================================
-- Migration 007: Examination Lifecycle Enhancements & Marks Finalization
-- ==========================================================================
-- Adds duration, status lifecycle, publication gating, and marks locking/audit.

-- 1. Enhance exams table
ALTER TABLE public.exams
  ADD COLUMN IF NOT EXISTS duration_minutes INTEGER DEFAULT 60,
  ADD COLUMN IF NOT EXISTS end_time TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'scheduled',
  ADD COLUMN IF NOT EXISTS is_published BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS finalized_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS finalized_by UUID;

-- Status check constraint for exams
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'check_exams_status'
  ) THEN
    ALTER TABLE public.exams
      ADD CONSTRAINT check_exams_status
      CHECK (status IN ('scheduled', 'ongoing', 'completed', 'cancelled'));
  END IF;
END $$;

-- 2. Enhance exam_marks table
ALTER TABLE public.exam_marks
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'draft',
  ADD COLUMN IF NOT EXISTS verified_by UUID,
  ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS change_history JSONB DEFAULT '[]'::jsonb;

-- Status check constraint for exam_marks
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'check_exam_marks_status'
  ) THEN
    ALTER TABLE public.exam_marks
      ADD CONSTRAINT check_exam_marks_status
      CHECK (status IN ('draft', 'locked'));
  END IF;
END $$;

-- 3. Indexes for performance
CREATE INDEX IF NOT EXISTS idx_exams_class_status ON public.exams (class, status);
CREATE INDEX IF NOT EXISTS idx_exams_is_published ON public.exams (is_published);
CREATE INDEX IF NOT EXISTS idx_exams_academic_year ON public.exams (academic_year);
CREATE INDEX IF NOT EXISTS idx_exam_marks_status ON public.exam_marks (exam_id, status);

-- 4. Update RLS: Students only read published exam marks and cannot modify official marks
DROP POLICY IF EXISTS "Users manage own exam_marks" ON public.exam_marks;
CREATE POLICY "Users manage own exam_marks" ON public.exam_marks
  FOR ALL
  USING (
    is_admin() OR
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
    is_admin()
  );

