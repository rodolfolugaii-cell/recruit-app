-- ============================================================================
-- 20261215000100 — new employee IDs are letters AND digits
--
-- The client has gone back to IDs made of capital letters and digits, e.g.
-- 4K7Q2, after 20261104000300 switched new IDs to five digits. This file puts
-- the generator back to letters and digits, and makes sure every new ID holds
-- at least one of each:
--
--   Alphabet  23456789ABCDEFGHJKLMNPQRSTUVWXYZ — the original 32 characters.
--             0/O and 1/I are left out because they are mistaken for each
--             other when read aloud or handwritten.
--   Mix       24 of the 32 are letters, so a plain random draw comes out with
--             no digit about 1 time in 4 (ZEPQK). A draw without both a
--             letter and a digit is simply drawn again.
--   Space     about 25.6 million five-character IDs with both; a clash draws
--             again, and the unique index from 0100 is the final guarantee.
--
-- IDs already given out are left exactly as they are — letters only, digits
-- only, or mixed. Only the generator changes, so only new helpers are affected.
--
-- Run it whether or not 20261104000300 was ever run: either way the generator
-- ends up as below. Safe to re-run: it only replaces the function.
-- ============================================================================

CREATE OR REPLACE FUNCTION new_employee_code()
RETURNS TEXT
LANGUAGE plpgsql
VOLATILE
SET search_path = public
AS $$
DECLARE
  alphabet CONSTANT TEXT := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  code TEXT;
BEGIN
  LOOP
    code := '';
    FOR i IN 1..5 LOOP
      code := code || substr(alphabet, 1 + floor(random() * length(alphabet))::INT, 1);
    END LOOP;
    EXIT WHEN code ~ '[A-Z]'
          AND code ~ '[0-9]'
          AND NOT EXISTS (SELECT 1 FROM applicants WHERE employee_code = code);
  END LOOP;
  RETURN code;
END;
$$;
REVOKE ALL ON FUNCTION new_employee_code() FROM PUBLIC;
