-- applied from 20260812210000_sub_admin.sql
-- Sub-admin role: limited ops desk (Accounts + Payments panels only)

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS is_sub_admin boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.profiles.is_sub_admin IS 'Limited ops desk — accounts + UPI payments only (not full admin)';

CREATE OR REPLACE FUNCTION public.is_ops_staff()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = auth.uid()
      AND (COALESCE(p.is_admin, false) OR COALESCE(p.is_sub_admin, false))
  )
  OR EXISTS (
    SELECT 1 FROM auth.users u
    WHERE u.id = auth.uid()
      AND lower(coalesce(u.email, '')) IN ('jaidcrack3@gmail.com', 'jaidulrk4rapper@gmail.com')
  );
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.is_ops_staff();
$$;

GRANT EXECUTE ON FUNCTION public.is_ops_staff() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;
