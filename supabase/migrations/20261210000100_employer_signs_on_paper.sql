-- ============================================================================
-- 20261210000100 — the employer signs on paper; only the helper signs online
--
-- The agency posts the employer the printed forms. The employer writes their
-- name, signs and posts them back, and the agency prints the rest of the
-- details onto those same sheets with Print Overlay. So employers no longer
-- sign through a link, and the app no longer shows or prints an employer
-- e-signature anywhere.
--
-- This file:
--
--   sign_contract   refuses an employer link outright, and marks a contract
--                   'Signed' as soon as the helper signs — before, it waited
--                   for the employer's online signature too, which would now
--                   never come.
--
--   statuses        brings existing contracts in line with that:
--                     'Partly Signed' + helper signed     → 'Signed'
--                     'Partly Signed' + only the employer → 'Sent'
--                   Contracts already 'Signed', 'Sent' or 'Draft' are left alone.
--
-- Employer signatures already recorded stay in the table untouched; the app
-- simply never reads them. contract_by_token is unchanged — an employer link
-- still resolves, and the signing page shows the employer a notice instead of
-- a signature pad.
--
-- Safe to re-run.
-- ============================================================================

CREATE OR REPLACE FUNCTION sign_contract(p_token UUID, p_name TEXT, p_signature TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r contracts%ROWTYPE;
BEGIN
  IF COALESCE(TRIM(p_name), '') = '' OR COALESCE(TRIM(p_signature), '') = '' THEN
    RAISE EXCEPTION 'A name and a signature are both required.';
  END IF;

  SELECT * INTO r FROM contracts
   WHERE employer_token = p_token OR helper_token = p_token
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This signing link is not valid.';
  END IF;

  IF r.employer_token = p_token THEN
    RAISE EXCEPTION 'Employers sign the printed contract. There is nothing to sign online.';
  END IF;

  IF r.helper_signed_at IS NOT NULL THEN
    RAISE EXCEPTION 'This contract has already been signed by the helper.';
  END IF;
  UPDATE contracts SET
    helper_name      = p_name,
    helper_signature = p_signature,
    helper_signed_at = NOW(),
    updated_at       = NOW(),
    status           = 'Signed'
   WHERE id = r.id;

  RETURN jsonb_build_object('ok', true);
END;
$$;

-- Same exposure as 20260818000400: the public page may call it, nothing more
REVOKE ALL ON FUNCTION sign_contract(UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sign_contract(UUID, TEXT, TEXT) TO anon, authenticated;

-- ── Existing contracts ──────────────────────────────────────────────────────
UPDATE contracts SET status = 'Signed', updated_at = NOW()
 WHERE status = 'Partly Signed' AND helper_signed_at IS NOT NULL;

UPDATE contracts SET status = 'Sent', updated_at = NOW()
 WHERE status = 'Partly Signed' AND helper_signed_at IS NULL;
