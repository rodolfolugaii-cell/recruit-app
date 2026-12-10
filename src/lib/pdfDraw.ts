/**
 * pdfDraw.ts — stamping mapped values onto a scanned form.
 *
 * Both the biodata and the ID 407 contract work the same way: a page image from
 * Storage as the background, and a table of (x, y, w, h) boxes that a recruiter
 * positioned in PDF Mapper. Only the field names and the page size differ, so
 * everything that actually draws lives here and each form supplies its own
 * values.
 *
 * Coordinates arrive with a TOP-LEFT origin (the pdfplumber convention that
 * PDF Mapper stores), and pdf-lib works from the bottom left. toLibY() is the
 * single place that flip happens.
 */

import {
  PDFDocument, PDFFont, PDFImage, PDFPage, rgb, LineCapStyle,
  pushGraphicsState, popGraphicsState, rectangle, clip, endPath,
} from "pdf-lib";

/* ── Checkbox geometry ────────────────────────────────────────────────────── */
// PDF Mapper draws every checkbox marker as a fixed CHECKBOX_SIZE square anchored
// at (x, y), whatever w/h the row happens to store. These constants are shared
// with the mapper so its preview and the print agree exactly.
export const CHECKBOX_SIZE = 12;   // pt — the marker square in PDF Mapper
export const TICK_SIZE     = 9;    // pt — overall span of the drawn ✓
export const TICK_WEIGHT   = 1.4;  // pt — stroke thickness
// Arm proportions, relative to TICK_SIZE, measured from the vertex
export const TICK_LEFT_DX  = 0.35;
export const TICK_LEFT_DY  = 0.50;
export const TICK_RIGHT_DX = 0.65;
export const TICK_RIGHT_DY = 0.80;

/** Fallback text size when a field and the global default both say nothing. */
export const DEFAULT_TEXT_SIZE = 8;

/**
 * How small type may go before losing characters becomes the lesser evil. 5pt is
 * about the floor for something a person has to read off a printed form.
 */
export const MIN_TEXT_SIZE  = 5;
export const TEXT_SIZE_STEP = 0.5;

const BLACK = rgb(0, 0, 0);

export interface FieldMapping {
  field_id:   string;
  field_type: string;  // 'text' | 'checkbox' | 'date' | 'image' | 'signature'
  page:       number;
  x:          number;
  y:          number;  // from the TOP of the page
  w:          number;
  h:          number;
  font_size?: number | null;
  /**
   * "left" | "center", or absent to follow the form's own rule.
   * Set per box in PDF Mapper — see the 0600 migration.
   */
  align?: string | null;
}

/** Value per field: a string prints as text, `true` draws a tick, anything else is skipped. */
export type FieldValues = Record<string, string | boolean | undefined>;

/** The y of the BOTTOM edge of a field zone, in pdf-lib's coordinate space. */
export function toLibY(m: FieldMapping, pageHeight: number): number {
  return pageHeight - m.y - m.h;
}

/** A field's own size, else the form's global default. */
export function sizeFor(m: FieldMapping, defaultSize: number): number {
  return m.font_size && m.font_size > 0 ? m.font_size : defaultSize;
}

/**
 * Drop anything the font cannot draw.
 *
 * The standard PDF fonts are WinAnsi-only and pdf-lib THROWS on the first
 * character outside it, which would fail the whole download rather than one
 * field — a location typed as "Kowloon Tong 九龍塘", a name with a curly
 * apostrophe, an address pasted from a web page. The Latin part is what these
 * forms are read in, so unsupported characters are dropped and the rest kept.
 *
 * The fast path is the common one: try the whole string, and only fall back to
 * filtering character by character when something in it fails. A value that is
 * entirely non-Latin comes out empty — drawing it would need an embedded CJK
 * font, which these forms do not carry.
 */
export function encodable(text: string, font: PDFFont): string {
  if (!text) return "";
  try {
    font.widthOfTextAtSize(text, 12);
    return text;
  } catch {
    // fall through and salvage what we can
  }
  let out = "";
  for (const ch of text) {
    try { font.widthOfTextAtSize(ch, 12); out += ch; } catch { /* not drawable */ }
  }
  return out.replace(/\s{2,}/g, " ").trim();
}

/**
 * Shrink `text` with a trailing ellipsis until it fits `maxW` at `size`.
 * Uses real glyph widths rather than a character-count estimate, so truncation
 * stays correct at any font size.
 *
 * The loop stops at one character, which on a very narrow box still overflows —
 * an ellipsis costs about an em on its own. Rather than let ink run past the
 * ruled line and into the neighbouring answer, the ellipsis is dropped and the
 * text simply clipped, down to nothing if the box is that small.
 */
export function fitText(raw: string, font: PDFFont, size: number, maxW: number): string {
  if (maxW <= 0) return "";
  const text = encodable(raw, font);
  if (!text) return "";
  if (font.widthOfTextAtSize(text, size) <= maxW) return text;
  let t = text;
  while (t.length > 1 && font.widthOfTextAtSize(`${t}…`, size) > maxW) {
    t = t.slice(0, -1);
  }
  const marked = `${t}…`;
  return font.widthOfTextAtSize(marked, size) <= maxW
    ? marked
    : clipToWidth(text, font, size, maxW);
}

/**
 * Greedy word-wrap into as many lines as it takes, for a generated page where
 * the column has a width but no fixed number of lines.
 *
 * wrapAcross() is the counterpart for a scanned form, where the ruled lines are
 * already printed and there is a hard limit on how many exist.
 */
export function wrapLines(
  text: string,
  font: PDFFont,
  size: number,
  maxW: number,
): string[] {
  const words = encodable(text, font).split(/\s+/).filter(Boolean);
  if (!words.length || maxW <= 0) return [];

  const out: string[] = [];
  let line = "";
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) <= maxW) { line = next; continue; }
    if (line) out.push(line);
    // A single word wider than the column has nowhere to break, so clip it
    // rather than let it run into the neighbouring column.
    line = font.widthOfTextAtSize(word, size) > maxW
      ? clipToWidth(word, font, size, maxW)
      : word;
  }
  if (line) out.push(line);
  return out;
}

/**
 * Greedy word-wrap of `text` across a run of boxes, one line each.
 *
 * Boxes are filled in order and may differ in width and font size — line 1 of a
 * duties field is short because the printed label eats into it, line 2 spans the
 * page. Only the LAST box ellipsises: everything still unplaced has nowhere left
 * to go. Returns one string per box, "" for any that end up unused.
 */
export function wrapAcross(
  text: string,
  font: PDFFont,
  boxes: { size: number; maxW: number }[],
): { lines: string[]; overflow: boolean } {
  const words = text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let overflow = false;
  let w = 0;

  boxes.forEach((box, i) => {
    if (w >= words.length) { out.push(""); return; }

    // Last box takes whatever is left, ellipsised if it overflows
    if (i === boxes.length - 1) {
      const rest   = words.slice(w).join(" ");
      const fitted = fitText(rest, font, box.size, box.maxW);
      if (fitted !== rest) overflow = true;
      out.push(fitted);
      w = words.length;
      return;
    }

    let line = "";
    while (w < words.length) {
      const next = line ? `${line} ${words[w]}` : words[w];
      if (font.widthOfTextAtSize(next, box.size) > box.maxW) {
        // A single word wider than an empty box would spin here forever. Take
        // it (trimmed to fit) rather than dropping it, and start the next line.
        if (!line) { line = fitText(words[w], font, box.size, box.maxW); w++; overflow = true; }
        break;
      }
      line = next;
      w++;
    }
    out.push(line);
  });

  return { lines: out, overflow };
}

/**
 * Spread each paragraph group's answer across the line boxes that were mapped,
 * shrinking the type only as far as it takes to get all of it onto the page.
 *
 * A group is an ordered list of field ids — the first holds the whole answer,
 * the rest are the ruled lines beneath it. Two lines at 8pt hold roughly seventy
 * characters and a real answer runs longer, so flowing alone still ends in an
 * ellipsis. Losing the tail of what someone wrote is worse than a smaller point
 * size, so the paragraph steps down to MIN_TEXT_SIZE before it truncates.
 *
 * The whole group shares one size — a paragraph whose second line is visibly
 * smaller than its first reads as a mistake. Any size chosen is recorded in
 * `sizeOverrides`; fields that fit as configured are left out of it entirely.
 */
export function flowParagraphs(
  values: FieldValues,
  mappings: FieldMapping[],
  font: PDFFont,
  groups: string[][],
  defaultSize: number,
  sizeOverrides: Map<string, number>,
): void {
  for (const ids of groups) {
    const text = values[ids[0]];
    if (typeof text !== "string" || text.trim() === "") continue;

    const placed = ids
      .map(id => ({ id, m: mappings.find(f => f.field_id === id) }))
      .filter((e): e is { id: string; m: FieldMapping } => !!e.m);
    if (!placed.length) continue;

    // Uppercased here because the stamp loop uppercases too — measuring the
    // original would under-read the width and let capitals overflow.
    const upper = encodable(text.toUpperCase(), font);
    const start = Math.min(...placed.map(({ m }) => sizeFor(m, defaultSize)));

    let size   = start;
    let result = wrapAcross(upper, font, placed.map(({ m }) => ({ size, maxW: m.w - 2 })));
    while (result.overflow && size > MIN_TEXT_SIZE) {
      size   = Math.max(MIN_TEXT_SIZE, size - TEXT_SIZE_STEP);
      result = wrapAcross(upper, font, placed.map(({ m }) => ({ size, maxW: m.w - 2 })));
    }

    placed.forEach(({ id }, i) => {
      values[id] = result.lines[i] ?? "";
      if (size !== start) sizeOverrides.set(id, size);
    });
  }
}

/**
 * Lay a contract's typed corrections over the computed values, then flow every
 * paragraph — the same for every form printed from a contract.
 *
 * A paragraph is corrected as one answer, stored on its first line, and that
 * answer is wrapped across the lines exactly like a computed one. Corrections
 * from before, typed into a paragraph's lines one at a time, still print
 * exactly as typed: a group with any later line corrected is not re-flowed,
 * and its uncorrected lines stay blank.
 */
export function applyOverridesAndFlow(
  values: FieldValues,
  overrides: Record<string, string | boolean>,
  mappings: FieldMapping[],
  font: PDFFont,
  groups: string[][],
  defaultSize: number,
  sizeOverrides: Map<string, number>,
): void {
  for (const [id, value] of Object.entries(overrides)) values[id] = value;

  const flowing: string[][] = [];
  for (const ids of groups) {
    if (ids.slice(1).some(id => id in overrides)) {
      for (const id of ids) values[id] = overrides[id] ?? "";
    } else {
      flowing.push(ids);
    }
  }
  flowParagraphs(values, mappings, font, flowing, defaultSize, sizeOverrides);
}

/**
 * The longest leading run of `text` that fits `maxW`, with no ellipsis added.
 *
 * fitText always spends about an em on its "…", and always returns at least one
 * character even when that overflows. Where a unit has to be kept beside the
 * number there may be no room for either luxury.
 */
function clipToWidth(text: string, font: PDFFont, size: number, maxW: number): string {
  if (maxW <= 0) return "";
  let t = text;
  while (t.length > 0 && font.widthOfTextAtSize(t, size) > maxW) {
    t = t.slice(0, -1);
  }
  return t;
}

/**
 * Make one value fit its box, shrinking the type before ever truncating it.
 *
 * Truncation was losing the part that carried the meaning. "5.1 cm" in a narrow
 * Height box came out as "5.1 …" — the ellipsis ate the unit, leaving a number
 * that could be anything. So:
 *
 *   1. step the size down to MIN_TEXT_SIZE while it still does not fit;
 *   2. if it fits at any point, print the whole value;
 *   3. only at the floor, truncate — and for a measurement, trim the DIGITS and
 *      keep the unit, because "5.… cm" is readable where "5.1 …" is not.
 *
 * `keepSuffix` marks a value whose last space-separated token must survive.
 */
export function fitValue(
  raw: string,
  font: PDFFont,
  size: number,
  maxW: number,
  keepSuffix = false,
): { text: string; size: number } {
  if (maxW <= 0) return { text: "", size };
  const text = encodable(raw, font);
  if (!text) return { text: "", size };

  let s = size;
  while (font.widthOfTextAtSize(text, s) > maxW && s > MIN_TEXT_SIZE) {
    s = Math.max(MIN_TEXT_SIZE, s - TEXT_SIZE_STEP);
  }
  if (font.widthOfTextAtSize(text, s) <= maxW) return { text, size: s };

  if (keepSuffix) {
    const cut = text.lastIndexOf(" ");
    if (cut > 0) {
      const unit = text.slice(cut);                  // keeps its leading space
      const head = text.slice(0, cut);
      const room = maxW - font.widthOfTextAtSize(unit, s);

      // Preferred: an ellipsis marks that the number was cut short. Both
      // attempts require at least one digit to survive — a bare " CM" is not a
      // measurement, so there is no point protecting the unit into meaninglessness.
      const markedHead = room > 0 ? fitText(head, font, s, room) : "";
      if (markedHead && font.widthOfTextAtSize(markedHead + unit, s) <= maxW) {
        return { text: markedHead + unit, size: s };
      }
      // Tighter: the ellipsis costs about an em that a digit could use instead.
      const clippedHead = clipToWidth(head, font, s, room);
      if (clippedHead && font.widthOfTextAtSize(clippedHead + unit, s) <= maxW) {
        return { text: clippedHead + unit, size: s };
      }
      // Narrower than one digit plus the unit. That is a box-width problem, and
      // a bare unit tells the reader nothing — print the number instead.
    }
  }
  return { text: fitText(text, font, s, maxW), size: s };
}

/**
 * A hand-drawn ✓ whose VERTEX lands on the centre of the square PDF Mapper drew.
 *
 * The centre comes from CHECKBOX_SIZE rather than m.w/m.h, because the mapper
 * renders checkboxes at that fixed size whatever the row stores — rows left with
 * text-shaped defaults (w = 100, h = 14) would otherwise put the tick tens of
 * points from where the recruiter clicked.
 */
export function drawTick(page: PDFPage, m: FieldMapping, pageHeight: number): void {
  const cx = m.x + CHECKBOX_SIZE / 2;
  const cy = pageHeight - (m.y + CHECKBOX_SIZE / 2);

  // Short arm: down from the upper left into the vertex
  page.drawLine({
    start:     { x: cx - TICK_SIZE * TICK_LEFT_DX, y: cy + TICK_SIZE * TICK_LEFT_DY },
    end:       { x: cx,                            y: cy },
    thickness: TICK_WEIGHT, color: BLACK, lineCap: LineCapStyle.Round,
  });
  // Long arm: up from the vertex to the upper right
  page.drawLine({
    start:     { x: cx,                             y: cy },
    end:       { x: cx + TICK_SIZE * TICK_RIGHT_DX, y: cy + TICK_SIZE * TICK_RIGHT_DY },
    thickness: TICK_WEIGHT, color: BLACK, lineCap: LineCapStyle.Round,
  });
}

/**
 * Draw an image into its box, scaled to FIT rather than stretched.
 *
 * `contain` preserves the aspect ratio and centres what is left over, which is
 * what keeps a signature from looking squashed — the pad exports a transparent
 * PNG cropped to the ink, so its shape carries meaning. Photos cover their box,
 * cropped rather than squashed.
 *
 * A failure here is swallowed on purpose: a missing photo should leave the box
 * blank, not abandon a contract the rest of which is correct.
 */
export async function drawImageField(
  pdfDoc: PDFDocument,
  page: PDFPage,
  m: FieldMapping,
  url: string,
  pageHeight: number,
  mode: "fill" | "contain",
): Promise<void> {
  try {
    const res   = await fetch(url);
    if (!res.ok) return;
    const bytes = new Uint8Array(await res.arrayBuffer());
    const ct    = res.headers.get("content-type") ?? "";
    const img   = ct.includes("png") || mode === "contain"
      ? await pdfDoc.embedPng(bytes)
      : await pdfDoc.embedJpg(bytes);

    const libY = toLibY(m, pageHeight);
    if (mode === "fill") {
      drawImageCover(page, img, m.x, libY, m.w, m.h);
      return;
    }
    const scale = Math.min(m.w / img.width, m.h / img.height);
    const w = img.width * scale;
    const h = img.height * scale;
    page.drawImage(img, {
      x: m.x + (m.w - w) / 2,
      y: libY + (m.h - h) / 2,
      width: w, height: h,
    });
  } catch {
    // Leave the box blank and keep going
  }
}

/**
 * Draw an image so it COVERS the box: scaled up until neither side leaves a
 * gap, centred, with whatever overflows the box clipped away.
 *
 * An applicant photo is nearly always portrait while the frame it lands in is
 * not, so scaling each axis independently to the box — the obvious thing — is
 * exactly what squashes a face sideways. Here a single scale factor keeps the
 * aspect ratio and a clipping rectangle hides the overflow, which is how a
 * passport photo is cropped anyway.
 *
 * The clip is pushed as raw operators because pdf-lib has no API for it: save
 * the graphics state, install the rectangle as the clip path, draw, restore.
 * Without the restore every later drawing on the page would stay clipped to
 * this box.
 */
export function drawImageCover(
  page: PDFPage,
  img: PDFImage,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const scale = Math.max(w / img.width, h / img.height);
  const dw = img.width * scale;
  const dh = img.height * scale;

  page.pushOperators(
    pushGraphicsState(),
    rectangle(x, y, w, h),
    clip(),
    endPath(),
  );
  page.drawImage(img, {
    x: x + (w - dw) / 2,
    y: y + (h - dh) / 2,
    width: dw, height: dh,
  });
  page.pushOperators(popGraphicsState());
}

/**
 * Stamp every mapped field that has a value.
 *
 * Images and signatures are handled by the caller before this runs, so anything
 * of those types is skipped here.
 *
 * Text is CENTRED in its box: a mapped zone is positioned over a blank on the
 * scanned form, and an answer reads as belonging to that blank when it sits in
 * the middle of it and grows evenly both ways, rather than clinging to the left
 * edge and trailing off. `leftAlignFields` opts out the boxes that carry the
 * continuation lines of one flowed paragraph, where a shared left edge is what
 * makes the lines read as a single run of prose.
 */
export function stampFields(opts: {
  pages:    PDFPage[];
  mappings: FieldMapping[];
  values:   FieldValues;
  font:     PDFFont;
  pageHeight:  number;
  defaultSize: number;
  sizeOverrides: Map<string, number>;
  /** Fields whose trailing unit must never be truncated away. */
  keepUnitFields?: Set<string>;
  /** Fields flowed across several boxes, which stay left-aligned as one paragraph. */
  leftAlignFields?: Set<string>;
}): void {
  const { pages, mappings, values, font, pageHeight, defaultSize, sizeOverrides } = opts;
  const keepUnitFields  = opts.keepUnitFields  ?? new Set<string>();
  const leftAlignFields = opts.leftAlignFields ?? new Set<string>();

  for (const m of mappings) {
    if (m.field_type === "image" || m.field_type === "signature") continue;

    const value = values[m.field_id];
    if (value === undefined || value === null || value === "" || value === false) continue;

    const page = pages[m.page - 1];
    if (!page) continue;

    if (m.field_type === "checkbox" && value === true) {
      drawTick(page, m, pageHeight);
    } else if (typeof value === "string" && value.trim() !== "") {
      // These forms ask for CAPITAL letters, so every value is upper-cased
      // before measuring — capitals are wider, and measuring the original would
      // let text overflow its box.
      const configured = sizeOverrides.get(m.field_id) ?? sizeFor(m, defaultSize);
      const fitted = fitValue(
        value.toUpperCase(), font, configured, m.w - 2,
        keepUnitFields.has(m.field_id),
      );
      if (!fitted.text) continue;
      // fitValue already shrank the text to m.w - 2, so half the slack is at
      // worst 1pt a side and the value can never be centred out of its box.
      const textW = font.widthOfTextAtSize(fitted.text, fitted.size);
      page.drawText(fitted.text, {
        // The box's own choice wins; without one, a paragraph line goes left
        // and everything else is centred in its blank.
        x: (m.align ?? (leftAlignFields.has(m.field_id) ? "left" : "center")) === "left"
          ? m.x + 1
          : m.x + (m.w - textW) / 2,
        y: toLibY(m, pageHeight) + 2,   // 2pt padding from the bottom of the zone
        size: fitted.size, font, color: BLACK,
      });
    }
  }
}

/** Hand the finished document to the browser as a download. */
export function downloadPdf(bytes: Uint8Array, filename: string): void {
  // Cast the buffer — pdf-lib never returns a SharedArrayBuffer
  const blob = new Blob([bytes.buffer as ArrayBuffer], { type: "application/pdf" });
  const url  = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href     = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/** Strip anything a filesystem would object to. */
export function safeFilename(name: string, suffix: string): string {
  const safe = (name || "Document").replace(/[^a-zA-Z0-9 ]/g, "").trim();
  return `${safe} - ${suffix}.pdf`;
}
