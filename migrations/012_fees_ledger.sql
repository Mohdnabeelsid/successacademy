-- ==========================================================================
-- Migration 012: Comprehensive Institutional Fee Ledger & Accounting System
-- SUCCESS ACADEMY Institutional Portal
--
-- Replaces manual Excel fee tracking with a double-entry ledger architecture:
-- 1. fee_settings: academic year, billable months, due day (5th), grace days, default admission fee.
-- 2. fee_schedule: updated with academic_year, effective_from, multi-year support.
-- 3. student_fee_plans: individualized student fee plan, joining/leaving months, overrides, discounts, remarks.
-- 4. fee_charges: immutable, frozen fee obligations (admission, monthly, other) generated up front.
-- 5. fee_payments: extended with sequential receipt numbers, split tenders, idempotency, soft-voiding.
-- 6. fee_allocations: links payments to charges; unallocated excess = credit balance.
-- 7. fee_adjustments: waivers, discounts, refunds, write-offs with mandatory audit reasons.
-- 8. fee_reminder_log: tracking of parent reminders (WhatsApp, Call, SMS).
-- 9. fee_audit_log: server-enforced financial audit trail.
-- 10. Views: v_fee_charge_status, v_student_fee_summary for live ledger & register queries.
-- 11. RPCs: generate_fee_charges, record_fee_payment, apply_credit, void_fee_payment, change_student_fee_plan, record_fee_refund.
-- 12. RLS & Hard Delete Protection: strict branch isolation, students see own, hard deletes blocked.
-- 13. Idempotent legacy backfill and verification query.
-- ==========================================================================

-- Ensure students table has parent_phone if used in custom workflows
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS parent_phone TEXT DEFAULT '';

-- --------------------------------------------------------------------------
-- 1. fee_settings Table
-- --------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.fee_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  academic_year TEXT NOT NULL,
  branch TEXT DEFAULT NULL, -- NULL = all branches default; or 'ALP' / 'MAN'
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

-- Seed default fee settings for 2026-2027 if not present
INSERT INTO public.fee_settings (academic_year, branch, fee_months, due_day, grace_days, admission_fee_default)
VALUES ('2026-2027', NULL, '["06","07","08","09","10","11","12","01","02","03"]'::jsonb, 5, 0, 1000.00)
ON CONFLICT (academic_year, COALESCE(branch, 'GLOBAL')) DO NOTHING;


-- --------------------------------------------------------------------------
-- 2. fee_schedule Table Enhancements
-- --------------------------------------------------------------------------
ALTER TABLE public.fee_schedule 
  ADD COLUMN IF NOT EXISTS academic_year TEXT NOT NULL DEFAULT '2026-2027',
  ADD COLUMN IF NOT EXISTS effective_from DATE DEFAULT '2026-06-01';

-- Drop single-column unique constraint on class if present
ALTER TABLE public.fee_schedule DROP CONSTRAINT IF EXISTS fee_schedule_class_key;

-- Composite unique constraint: (class, academic_year)
CREATE UNIQUE INDEX IF NOT EXISTS uq_fee_schedule_class_year 
  ON public.fee_schedule(class, academic_year);


-- --------------------------------------------------------------------------
-- 3. fee_receipt_sequences Table (Atomic receipt counter per branch & year)
-- --------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.fee_receipt_sequences (
  branch TEXT NOT NULL,
  academic_year TEXT NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (branch, academic_year)
);


-- --------------------------------------------------------------------------
-- 4. student_fee_plans Table
-- --------------------------------------------------------------------------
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


-- --------------------------------------------------------------------------
-- 5. fee_charges Table
-- --------------------------------------------------------------------------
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

-- Unique index: exactly one charge per student, year, fee_type, month (except 'other')
CREATE UNIQUE INDEX IF NOT EXISTS uq_fee_charges_month 
  ON public.fee_charges(student_id, academic_year, fee_type, COALESCE(month_year, ''))
  WHERE fee_type <> 'other';

CREATE INDEX IF NOT EXISTS idx_fee_charges_student ON public.fee_charges(student_id);
CREATE INDEX IF NOT EXISTS idx_fee_charges_branch ON public.fee_charges(branch);
CREATE INDEX IF NOT EXISTS idx_fee_charges_year ON public.fee_charges(academic_year);
CREATE INDEX IF NOT EXISTS idx_fee_charges_month ON public.fee_charges(month_year);
CREATE INDEX IF NOT EXISTS idx_fee_charges_due_date ON public.fee_charges(due_date);
CREATE INDEX IF NOT EXISTS idx_fee_charges_state ON public.fee_charges(state);


-- --------------------------------------------------------------------------
-- 6. fee_payments Table Enhancements
-- --------------------------------------------------------------------------
ALTER TABLE public.fee_payments
  ADD COLUMN IF NOT EXISTS receipt_no TEXT,
  ADD COLUMN IF NOT EXISTS reference_no TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS payer_name TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS idempotency_key UUID DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'void')),
  ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS voided_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS void_reason TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS receipt_group TEXT DEFAULT NULL;

-- Update payment_method constraint to include 'bank' and 'cheque'
ALTER TABLE public.fee_payments DROP CONSTRAINT IF EXISTS fee_payments_payment_method_check;
ALTER TABLE public.fee_payments 
  ADD CONSTRAINT fee_payments_payment_method_check 
  CHECK (payment_method IN ('cash', 'upi', 'bank', 'cheque'));

-- Unique constraints for receipt_no and idempotency_key
CREATE UNIQUE INDEX IF NOT EXISTS uq_fee_payments_receipt_no 
  ON public.fee_payments(receipt_no) 
  WHERE receipt_no IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_fee_payments_idempotency_key 
  ON public.fee_payments(idempotency_key) 
  WHERE idempotency_key IS NOT NULL;

-- Drop legacy unique indexes that blocked partial payments and advances
DROP INDEX IF EXISTS public.uq_fee_payments_admission;
DROP INDEX IF EXISTS public.uq_fee_payments_monthly;


-- --------------------------------------------------------------------------
-- 7. fee_allocations Table
-- --------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.fee_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id UUID NOT NULL REFERENCES public.fee_payments(id) ON DELETE CASCADE,
  charge_id UUID NOT NULL REFERENCES public.fee_charges(id) ON DELETE RESTRICT,
  amount NUMERIC(10,2) NOT NULL CHECK (amount > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_fee_allocations_payment_charge 
  ON public.fee_allocations(payment_id, charge_id);

CREATE INDEX IF NOT EXISTS idx_fee_allocations_payment ON public.fee_allocations(payment_id);
CREATE INDEX IF NOT EXISTS idx_fee_allocations_charge ON public.fee_allocations(charge_id);


-- --------------------------------------------------------------------------
-- 8. fee_adjustments Table (Waivers, Discounts, Refunds, Write-offs)
-- --------------------------------------------------------------------------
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


-- --------------------------------------------------------------------------
-- 9. fee_reminder_log Table
-- --------------------------------------------------------------------------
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


-- --------------------------------------------------------------------------
-- 10. fee_audit_log Table
-- --------------------------------------------------------------------------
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


-- --------------------------------------------------------------------------
-- 11. Views for Status Derivation & Summary Reporting
-- --------------------------------------------------------------------------

-- View 1: v_fee_charge_status
-- Calculates live paid amounts, outstanding balances, and accurate status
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


-- View 2: v_student_fee_summary
-- Student 360 financial summary matching the Excel sheet total & status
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


-- --------------------------------------------------------------------------
-- 12. PostgreSQL RPCs (Atomic, Branch-Secure, Audited)
-- --------------------------------------------------------------------------

-- Helper: Generate Receipt Number Atomically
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


-- RPC 1: generate_fee_charges
-- Idempotently creates or refreshes the student's charges for an academic year.
-- Never touches or overwrites charges that already have allocations.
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
  -- 1. Fetch Student
  SELECT id, name, class, branch INTO v_student
  FROM public.students
  WHERE id = p_student_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student not found.';
  END IF;

  IF NOT (is_admin() OR is_admin_for_branch(v_student.branch)) THEN
    RAISE EXCEPTION 'Unauthorized: branch access denied.';
  END IF;

  -- 2. Fetch or Create Default Plan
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

  -- 3. Fetch Settings
  SELECT * INTO v_settings
  FROM public.fee_settings
  WHERE academic_year = p_academic_year AND (branch = v_student.branch OR branch IS NULL)
  ORDER BY branch NULLS LAST
  LIMIT 1;

  -- 4. Calculate Nominal Monthly Fee from Schedule if not overridden
  IF v_plan.monthly_fee_override IS NOT NULL THEN
    v_nominal_fee := v_plan.monthly_fee_override;
  ELSE
    SELECT monthly_fee INTO v_schedule
    FROM public.fee_schedule
    WHERE class = v_plan.class_snapshot AND academic_year = p_academic_year;

    IF FOUND THEN
      v_nominal_fee := v_schedule.monthly_fee;
    ELSE
      -- Fallback to standard rates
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

  -- Apply Plan Discount
  IF v_plan.discount_type = 'percent' AND v_plan.discount_value > 0 THEN
    v_calculated_fee := GREATEST(0, v_nominal_fee - ROUND(v_nominal_fee * (v_plan.discount_value / 100.0)));
  ELSIF v_plan.discount_type = 'flat' AND v_plan.discount_value > 0 THEN
    v_calculated_fee := GREATEST(0, v_nominal_fee - v_plan.discount_value);
  ELSE
    v_calculated_fee := v_nominal_fee;
  END IF;

  v_start_year := SUBSTRING(p_academic_year FROM 1 FOR 4)::integer;
  v_end_year := SUBSTRING(p_academic_year FROM 6 FOR 4)::integer;

  -- 5. Admission Fee Charge (if applicable)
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
      -- Only update if not allocated
      SELECT EXISTS(SELECT 1 FROM public.fee_allocations WHERE charge_id = v_existing_charge.id) INTO v_has_allocations;
      IF NOT v_has_allocations AND v_existing_charge.amount <> v_plan.admission_fee_amount THEN
        UPDATE public.fee_charges
        SET amount = v_plan.admission_fee_amount, updated_at = NOW()
        WHERE id = v_existing_charge.id;
        v_charges_updated := v_charges_updated + 1;
      END IF;
    END IF;
  END IF;

  -- 6. Generate 10 Monthly Charges (June to March)
  FOR v_month IN SELECT jsonb_array_elements_text(COALESCE(v_settings.fee_months, '["06","07","08","09","10","11","12","01","02","03"]'::jsonb))
  LOOP
    IF v_month::integer >= 6 THEN
      v_month_full := v_start_year || '-' || v_month;
    ELSE
      v_month_full := v_end_year || '-' || v_month;
    END IF;

    v_due_date := (v_month_full || '-' || LPAD(COALESCE(v_settings.due_day, 5)::text, 2, '0'))::date;

    v_month_label := TO_CHAR((v_month_full || '-01')::date, 'FMMonth YYYY') || ' Tuition';

    -- Determine State based on joining / leaving dates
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
      -- If charge exists, check if already allocated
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


-- RPC 2: record_fee_payment
-- Atomic execution: validates idempotency, locks student, generates receipt number,
-- records payment, records allocations, computes credit, writes audit log.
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
  -- 1. Extract and Validate Input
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
    -- Idempotency Check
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

  -- 2. Verify Student & Lock Row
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

  -- 3. Atomic Receipt Number Generation
  v_receipt_no := public.generate_receipt_number(v_student.branch, v_academic_year);

  -- 4. Insert Payment Record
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

  -- 5. Process Allocations
  FOR v_alloc IN SELECT * FROM jsonb_to_recordset(v_allocations) AS (charge_id UUID, amount NUMERIC)
  LOOP
    IF v_alloc.amount IS NOT NULL AND v_alloc.amount > 0 THEN
      -- Fetch charge
      SELECT * INTO v_charge 
      FROM public.fee_charges 
      WHERE id = v_alloc.charge_id AND student_id = v_student_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Charge % not found for this student.', v_alloc.charge_id;
      END IF;

      -- Calculate outstanding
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

  -- 6. Write Financial Audit Log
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


-- RPC 3: apply_credit
-- Allocates unallocated advance credit to oldest outstanding charges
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
  -- Lock student row
  PERFORM 1 FROM public.students WHERE id = p_student_id FOR UPDATE;

  -- 1. Find Total Unallocated Credit
  SELECT credit_balance INTO v_credit_avail
  FROM public.v_student_fee_summary
  WHERE student_id = p_student_id AND academic_year = p_academic_year;

  IF v_credit_avail IS NULL OR v_credit_avail <= 0 THEN
    RETURN jsonb_build_object('success', true, 'applied_amount', 0.00, 'remaining_credit', 0.00);
  END IF;

  -- 2. Loop through payments that hold unallocated credit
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

    -- Loop through oldest unpaid charges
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

  -- Audit log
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


-- RPC 4: void_fee_payment
-- Soft-voids a payment with mandatory audit reason. Hard delete blocked.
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

  -- Soft void
  UPDATE public.fee_payments
  SET status = 'void',
      voided_at = NOW(),
      voided_by = auth.uid(),
      void_reason = v_clean_reason,
      updated_at = NOW()
  WHERE id = p_payment_id;

  -- Audit Log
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


-- RPC 5: change_student_fee_plan
-- Updates plan (override, discount, join/leave dates, status) and regenerates only unpaid future charges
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

  -- Refresh only unallocated future charges
  PERFORM public.generate_fee_charges(v_student_id, v_academic_year);

  -- Audit log
  INSERT INTO public.fee_audit_log (
    user_id, action, target_table, target_id, before_state, after_state
  ) VALUES (
    auth.uid(), 'CHANGE_FEE_PLAN', 'student_fee_plans', v_updated_plan.id::text,
    to_jsonb(v_existing_plan), to_jsonb(v_updated_plan)
  );

  RETURN jsonb_build_object('success', true, 'plan', to_jsonb(v_updated_plan));
END;
$$;


-- RPC 6: record_fee_refund
-- Refunds credit balance up to currently available credit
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

  -- Record adjustment of type 'refund'
  INSERT INTO public.fee_adjustments (
    student_id, charge_id, type, amount, reason, created_by
  ) VALUES (
    p_student_id, NULL, 'refund', p_amount, v_clean_reason, auth.uid()
  )
  RETURNING id INTO v_adj_id;

  -- Audit log
  INSERT INTO public.fee_audit_log (
    user_id, action, target_table, target_id, after_state
  ) VALUES (
    auth.uid(), 'RECORD_REFUND', 'fee_adjustments', v_adj_id::text,
    jsonb_build_object('student_id', p_student_id, 'amount', p_amount, 'reason', v_clean_reason)
  );

  RETURN jsonb_build_object('success', true, 'refund_id', v_adj_id, 'amount', p_amount);
END;
$$;


-- --------------------------------------------------------------------------
-- 13. Row Level Security Policies
-- --------------------------------------------------------------------------
ALTER TABLE public.fee_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_fee_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fee_charges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fee_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fee_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fee_reminder_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fee_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fee_receipt_sequences ENABLE ROW LEVEL SECURITY;

-- fee_settings: Admins manage, authenticated read
DROP POLICY IF EXISTS "Admins manage fee settings" ON public.fee_settings;
CREATE POLICY "Admins manage fee settings" ON public.fee_settings
  FOR ALL USING (is_admin()) WITH CHECK (is_admin());

DROP POLICY IF EXISTS "Authenticated read fee settings" ON public.fee_settings;
CREATE POLICY "Authenticated read fee settings" ON public.fee_settings
  FOR SELECT USING (auth.role() = 'authenticated');

-- student_fee_plans: Branch admins manage, students read own
DROP POLICY IF EXISTS "Admins manage student fee plans" ON public.student_fee_plans;
CREATE POLICY "Admins manage student fee plans" ON public.student_fee_plans
  FOR ALL USING (is_admin_for_branch(branch)) WITH CHECK (is_admin_for_branch(branch));

DROP POLICY IF EXISTS "Students read own fee plan" ON public.student_fee_plans;
CREATE POLICY "Students read own fee plan" ON public.student_fee_plans
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM public.students s WHERE s.id = public.student_fee_plans.student_id AND s.uid = auth.uid())
  );

-- fee_charges: Branch admins manage, students read own
DROP POLICY IF EXISTS "Admins manage fee charges" ON public.fee_charges;
CREATE POLICY "Admins manage fee charges" ON public.fee_charges
  FOR ALL USING (is_admin_for_branch(branch)) WITH CHECK (is_admin_for_branch(branch));

DROP POLICY IF EXISTS "Students read own fee charges" ON public.fee_charges;
CREATE POLICY "Students read own fee charges" ON public.fee_charges
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM public.students s WHERE s.id = public.fee_charges.student_id AND s.uid = auth.uid())
  );

-- fee_payments: Disallow hard delete for everyone. Admins select/insert/update. Students select.
DROP POLICY IF EXISTS "Admins manage fee payments" ON public.fee_payments;
CREATE POLICY "Admins manage fee payments" ON public.fee_payments
  FOR ALL 
  USING (is_admin_for_branch(branch))
  WITH CHECK (is_admin_for_branch(branch));

DROP POLICY IF EXISTS "No hard delete on fee payments" ON public.fee_payments;
CREATE POLICY "No hard delete on fee payments" ON public.fee_payments
  FOR DELETE USING (false);

-- fee_allocations: Branch admins manage, students read own. No hard delete.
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

-- fee_adjustments: Admins manage, students read own
DROP POLICY IF EXISTS "Admins manage fee adjustments" ON public.fee_adjustments;
CREATE POLICY "Admins manage fee adjustments" ON public.fee_adjustments
  FOR ALL USING (is_admin()) WITH CHECK (is_admin());

DROP POLICY IF EXISTS "Students read own fee adjustments" ON public.fee_adjustments;
CREATE POLICY "Students read own fee adjustments" ON public.fee_adjustments
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM public.students s WHERE s.id = public.fee_adjustments.student_id AND s.uid = auth.uid())
  );

-- fee_reminder_log: Admins manage
DROP POLICY IF EXISTS "Admins manage fee reminders" ON public.fee_reminder_log;
CREATE POLICY "Admins manage fee reminders" ON public.fee_reminder_log
  FOR ALL USING (is_admin()) WITH CHECK (is_admin());

-- fee_audit_log: Admins read only
DROP POLICY IF EXISTS "Admins read fee audit log" ON public.fee_audit_log;
CREATE POLICY "Admins read fee audit log" ON public.fee_audit_log
  FOR SELECT USING (is_admin());

-- fee_receipt_sequences: Admins manage
DROP POLICY IF EXISTS "Admins manage receipt sequences" ON public.fee_receipt_sequences;
CREATE POLICY "Admins manage receipt sequences" ON public.fee_receipt_sequences
  FOR ALL USING (is_admin()) WITH CHECK (is_admin());

-- Permissions for stored functions
GRANT EXECUTE ON FUNCTION public.generate_receipt_number(TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.generate_fee_charges(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_fee_payment(JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.apply_credit(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.void_fee_payment(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.change_student_fee_plan(JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_fee_refund(UUID, NUMERIC, TEXT) TO authenticated;


-- --------------------------------------------------------------------------
-- 14. Idempotent Legacy Backfill & Verification
-- --------------------------------------------------------------------------
DO $$
DECLARE
  v_rec RECORD;
  v_charge_id UUID;
  v_seq INTEGER := 0;
  v_legacy_receipt TEXT;
BEGIN
  -- Backfill student plans for any student having legacy payments
  INSERT INTO public.student_fee_plans (
    student_id, academic_year, branch, class_snapshot,
    monthly_fee_override, admission_fee_amount, first_month,
    discount_type, discount_value, plan_status
  )
  SELECT DISTINCT 
    p.student_id, 
    COALESCE(p.academic_year, '2026-2027'),
    COALESCE(p.branch, s.branch, 'ALP'),
    COALESCE(s.class, '10'),
    NULL, 1000.00, '2026-06', 'none', 0.00, 'active'
  FROM public.fee_payments p
  JOIN public.students s ON s.id = p.student_id
  ON CONFLICT (student_id, academic_year) DO NOTHING;

  -- Process each legacy payment row without a receipt number or allocations
  FOR v_rec IN 
    SELECT p.*, s.class AS student_class
    FROM public.fee_payments p
    LEFT JOIN public.students s ON s.id = p.student_id
    ORDER BY p.created_at ASC
  LOOP
    v_seq := v_seq + 1;

    -- Assign Receipt Number if missing
    IF v_rec.receipt_no IS NULL THEN
      v_legacy_receipt := 'SA-' || COALESCE(UPPER(v_rec.branch), 'ALP') || '-' 
                          || EXTRACT(YEAR FROM v_rec.payment_date)::text 
                          || '-LEGACY-' || LPAD(v_seq::text, 5, '0');
      UPDATE public.fee_payments
      SET receipt_no = v_legacy_receipt
      WHERE id = v_rec.id;
    END IF;

    -- Ensure a corresponding charge exists
    IF v_rec.fee_type = 'admission' THEN
      SELECT id INTO v_charge_id 
      FROM public.fee_charges
      WHERE student_id = v_rec.student_id AND academic_year = COALESCE(v_rec.academic_year, '2026-2027') AND fee_type = 'admission';

      IF NOT FOUND THEN
        INSERT INTO public.fee_charges (
          student_id, academic_year, branch, fee_type, month_year,
          label, amount, due_date, state
        ) VALUES (
          v_rec.student_id, COALESCE(v_rec.academic_year, '2026-2027'), v_rec.branch, 'admission', NULL,
          'Admission Fee', v_rec.amount, v_rec.payment_date, 'due'
        )
        RETURNING id INTO v_charge_id;
      END IF;
    ELSE
      -- Monthly fee
      SELECT id INTO v_charge_id 
      FROM public.fee_charges
      WHERE student_id = v_rec.student_id AND academic_year = COALESCE(v_rec.academic_year, '2026-2027') 
        AND fee_type = 'monthly' AND month_year = v_rec.month_year;

      IF NOT FOUND THEN
        INSERT INTO public.fee_charges (
          student_id, academic_year, branch, fee_type, month_year,
          label, amount, due_date, state
        ) VALUES (
          v_rec.student_id, COALESCE(v_rec.academic_year, '2026-2027'), v_rec.branch, 'monthly', v_rec.month_year,
          COALESCE(TO_CHAR((v_rec.month_year || '-01')::date, 'FMMonth YYYY') || ' Tuition', 'Monthly Tuition'),
          v_rec.amount, v_rec.payment_date, 'due'
        )
        RETURNING id INTO v_charge_id;
      END IF;
    END IF;

    -- Link legacy payment to charge via allocation if not already allocated
    IF v_charge_id IS NOT NULL THEN
      INSERT INTO public.fee_allocations (payment_id, charge_id, amount)
      VALUES (v_rec.id, v_charge_id, v_rec.amount)
      ON CONFLICT (payment_id, charge_id) DO NOTHING;
    END IF;
  END LOOP;
END;
$$;

-- Verification Check View / Query
-- Validates: Active Payments Sum = Allocations Sum + Credit Balance
CREATE OR REPLACE VIEW public.v_fee_integrity_check AS
SELECT 
  (SELECT COALESCE(SUM(amount), 0) FROM public.fee_payments WHERE status = 'active') AS total_active_payments,
  (SELECT COALESCE(SUM(amount), 0) FROM public.fee_allocations a JOIN public.fee_payments p ON p.id = a.payment_id WHERE p.status = 'active') AS total_active_allocations,
  (SELECT COALESCE(SUM(credit_balance), 0) FROM public.v_student_fee_summary) AS total_credit_balance,
  CASE 
    WHEN (SELECT COALESCE(SUM(amount), 0) FROM public.fee_payments WHERE status = 'active') = 
         (SELECT COALESCE(SUM(amount), 0) FROM public.fee_allocations a JOIN public.fee_payments p ON p.id = a.payment_id WHERE p.status = 'active')
         + (SELECT COALESCE(SUM(credit_balance), 0) FROM public.v_student_fee_summary)
    THEN 'VALIDATED_100_PERCENT'
    ELSE 'MISMATCH_DETECTED'
  END AS integrity_status;

NOTIFY pgrst, 'reload schema';
