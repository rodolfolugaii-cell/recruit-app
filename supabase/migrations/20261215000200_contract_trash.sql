-- ============================================================================
-- 20261215000200 — contracts in the Trash
--
-- A contract can now be moved to the Trash from the Contracts page, like a
-- helper or an employer: deleted_at is set, and it leaves the Contracts page,
-- the employer's folder and the helper's profile. From the Trash it can be
-- restored, or deleted for good.
--
-- While a contract is in the Trash its signing link stops working: the two
-- public functions below treat it as not found, so the helper sees "This link
-- is not valid" and cannot sign it. Restoring it makes the link work again —
-- the tokens are never changed.
--
-- sign_contract is repeated from 20261210000100 (only the helper signs online;
-- employers sign on paper) with the Trash check added, so run that file first.
-- contract_by_token is repeated from 20260818000400 with the same check.
--
-- Safe to re-run.
-- ============================================================================

ALTER TABLE contracts
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS contracts_deleted_at_idx ON contracts (deleted_at);

-- ── What a signing link may see — nothing, for a contract in the Trash ──────
CREATE OR REPLACE FUNCTION contract_by_token(p_token UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r      contracts%ROWTYPE;
  ap     applicants%ROWTYPE;
  em     employers%ROWTYPE;
  party  TEXT;
BEGIN
  SELECT * INTO r FROM contracts
   WHERE (employer_token = p_token OR helper_token = p_token)
     AND deleted_at IS NULL;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  party := CASE WHEN r.employer_token = p_token THEN 'employer' ELSE 'helper' END;

  SELECT * INTO ap FROM applicants WHERE id = r.applicant_id;
  SELECT * INTO em FROM employers  WHERE id = r.employer_id;

  RETURN jsonb_build_object(
    'party',            party,
    'status',           r.status,
    'terms',            r.terms,
    'signed',           CASE WHEN party = 'employer'
                             THEN r.employer_signed_at IS NOT NULL
                             ELSE r.helper_signed_at   IS NOT NULL END,
    'helper_name',      ap.full_name,
    'helper_photo',     ap.photo_url,
    'helper_origin',    ap.nationality,
    'employer_name',    em.name,
    'employer_address', COALESCE(em.employer_data->>'residenceAddress', em.address)
  );
END;
$$;

-- ── Signing — refused for a contract in the Trash ───────────────────────────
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
   WHERE (employer_token = p_token OR helper_token = p_token)
     AND deleted_at IS NULL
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

-- Same exposure as before: the public page may call these two, nothing more
REVOKE ALL ON FUNCTION contract_by_token(UUID)         FROM PUBLIC;
REVOKE ALL ON FUNCTION sign_contract(UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION contract_by_token(UUID)         TO anon, authenticated;
GRANT EXECUTE ON FUNCTION sign_contract(UUID, TEXT, TEXT) TO anon, authenticated;
