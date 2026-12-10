/**
 * biodataView.ts — how large the biodata reads in the applicant pop-ups.
 *
 * The biodata replica is built from the printed form's tiny type (9–13px), which
 * is faithful but hard to read on screen. Both pop-ups that show it — the
 * profile pop-up (For Review, Employers) and the Candidates board's — scale the
 * biodata, the zodiac panel and the edit form by this much with CSS zoom, so
 * every size inside grows together and the layout stays exactly as designed.
 *
 * The ID 407 / 988A / 988B sheets are left out: they have their own zoom, and
 * their box dragging measures the page in screen pixels.
 */
export const BIODATA_TEXT_ZOOM = 1.2;
