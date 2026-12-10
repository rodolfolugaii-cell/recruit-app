-- ============================================================================
-- 20261104000300 — new employee IDs are numbers only
--
-- 20261104000100 first gave helpers five-character IDs of letters and digits
-- (e.g. 4K7Q2). From now on every NEW helper gets five DIGITS, e.g. 43400:
--
--   Range   10000–99999. Never starting with 0, so the ID survives being typed
--           into a spreadsheet or a phone keypad without losing a digit.
--   Space   90,000 IDs. A clash simply draws again, and the unique index from
--           0100 remains the final guarantee.
--
-- IDs already given out are left exactly as they are, letters included
-- (e.g. 49SD3). They are written on folders and passed around, so changing
-- them would break every one of those references. Only the generator is
-- replaced; a recruiter can still retype a single ID from the biodata header.
--
-- (An earlier version of this file also gave every lettered ID a new number.
-- That step was taken out so existing IDs are never changed.)
--
-- Safe to re-run: it only replaces the function.
-- ============================================================================

CREATE OR REPLACE FUNCTION new_employee_code()
RETURNS TEXT
LANGUAGE plpgsql
VOLATILE
SET search_path = public
AS $$
DECLARE
  code TEXT;
BEGIN
  LOOP
    code := (10000 + floor(random() * 90000))::INT::TEXT;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM applicants WHERE employee_code = code);
  END LOOP;
  RETURN code;
END;
$$;
REVOKE ALL ON FUNCTION new_employee_code() FROM PUBLIC;
