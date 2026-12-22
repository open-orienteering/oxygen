import { DAY_DS } from "@oxygen/shared";
/**
 * SportIdent Protocol Library
 *
 * Pure TypeScript implementation of the SI protocol for WebSerial communication.
 * Ported from start-helper/js/si-protocol.js and sportident-python/sireader2.py.
 *
 * Reads in full: SI5, SI6, SI8, SI9, SI10, SI11, SIAC, pCard, tCard, ComCard.
 */

// ─── Debug logging ─────────────────────────────────────────
const SI_DEBUG = (() => { try { return localStorage.getItem("oxygen-si-debug") === "1"; } catch { return false; } })();
function siLog(...args: unknown[]) { if (SI_DEBUG) console.log("[SI]", ...args); }

// ─── Constants ─────────────────────────────────────────────

export const STX = 0x02;
export const ETX = 0x03;
export const ACK = 0x06;
export const NAK = 0x15;
export const WAKEUP = 0xff;

/** SI command bytes */
export const CMD = {
  GET_SYSTEM_VALUE: 0x83,
  SET_SYSTEM_VALUE: 0x82,
  GET_BACKUP: 0x81,
  SET_MS_MODE: 0x70,
  SET_MS: 0xf0,
  GET_MS: 0xf1,
  SET_TIME: 0xf6,
  GET_TIME: 0xf7,
  ERASE_BACKUP: 0xf5,
  OFF: 0xf8,
  BEEP: 0xf9,

  // Card detection (station → host)
  SI5_DETECTED: 0xe5,
  SI6_DETECTED: 0xe6,
  CARD_REMOVED: 0xe7,
  SI8_DETECTED: 0xe8, // also SI9/10/11/SIAC/pCard/tCard

  // Card readout
  SI5_READ: 0xb1,
  SI6_READ: 0xe1,
  SI8_READ: 0xef, // also SI9/10/11/SIAC/pCard/tCard

  // Card write (used for triggering SIAC battery measurement)
  SI9_WRITE: 0xea,

  // Punch transmission (online control / SRR)
  TRANSMIT_RECORD: 0xd3,
  SRR_PUNCH: 0x53,
} as const;

/** Special control codes in MeOS punch data */
export const SPECIAL_CN = {
  CHECK: 1,
  START: 2,
  FINISH: 3,
  CLEAR: 4,
} as const;

/** Time sentinel for "no time" */
const NO_TIME = 0xeeee;

// ─── Card types ────────────────────────────────────────────

export type SICardType =
  | "SI5"
  | "SI6"
  | "SI8"
  | "SI9"
  | "SI10"
  | "SI11"
  | "SIAC"
  | "pCard"
  | "tCard"
  | "fCard"
  | "ComCard"
  | "Unknown";

/**
 * How a card is read, decided by the station's detection message (not by the
 * number): the command, the blocks and the parser follow from it.
 */
export type SICardFamily = "si5" | "si6" | "small" | "large" | "unsupported";

/** SI6 punch blocks in punch order, 32 punches each: 1-64 in 6 and 7, 65-192 in 2 to 5. */
const SI6_PUNCH_BLOCKS = [6, 7, 2, 3, 4, 5];
const SI6_MAX_PUNCHES = 192;

/** The blocks to read of an SI6 with this many punches. Block 1 (owner text) is never needed. */
export function si6ReadPlan(punchCount: number): number[] {
  const slots = Math.min(punchCount, SI6_MAX_PUNCHES);
  return [0, ...SI6_PUNCH_BLOCKS.slice(0, Math.ceil(slots / 32))];
}

/**
 * The 128-byte blocks a card family is read in, in order. SI6 and large cards need
 * fewer once block 0 has told how many punches there are.
 */
export function readPlanOf(family: SICardFamily): number[] {
  switch (family) {
    case "si5": return [0];
    case "si6": return [0, ...SI6_PUNCH_BLOCKS];
    case "small": return [0, 1];
    case "large": return [0, 1, 2, 3, 4, 5, 6, 7];
    default: return [];
  }
}

/**
 * Memory layout of the punch area per card series, keyed by the low nibble of
 * block 0 byte 24. Offsets are into the concatenated card image (block 0 at 0).
 * Evidence per row: docs/si-protocol/card-layouts.md.
 */
export interface SICardLayout {
  firstPunch: number;
  recordSize: number;
  maxPunches: number;
}

export const SI_CARD_LAYOUT: Record<number, SICardLayout> = {
  1: { firstPunch: 56, recordSize: 4, maxPunches: 50 }, // SI9
  2: { firstPunch: 136, recordSize: 4, maxPunches: 30 }, // SI8
  4: { firstPunch: 176, recordSize: 4, maxPunches: 20 }, // pCard
  6: { firstPunch: 56, recordSize: 8, maxPunches: 25 }, // tCard
  15: { firstPunch: 512, recordSize: 4, maxPunches: 128 }, // SI10 / SI11 / SIAC
};

/** Series nibbles Oxygen knows (block 0 byte 24, and the third byte of an 0xE8 detection). */
const KNOWN_SERIES = new Set([1, 2, 4, 6, 14, 15]);

/** Series nibble implied by the card-number range, for cards with an unknown series byte. */
const SERIES_BY_TYPE: Partial<Record<SICardType, number>> = {
  SI9: 1,
  SI8: 2,
  ComCard: 2,
  pCard: 4,
  tCard: 6,
  fCard: 14,
  SI10: 15,
  SI11: 15,
  SIAC: 15,
};

/** The known series of a card from SI8 up: its own nibble, else the one its number implies, else null. */
function resolveSeries(seriesByte: number, cardNumber: number): number | null {
  const series = seriesByte & 0x0f;
  if (KNOWN_SERIES.has(series)) return series;
  return SERIES_BY_TYPE[getCardType(cardNumber)] ?? null;
}

/** True when both bytes name a known series and the two differ (block of another card). */
export function seriesConflict(a: number, b: number): boolean {
  return KNOWN_SERIES.has(a & 0x0f) && KNOWN_SERIES.has(b & 0x0f) && (a & 0x0f) !== (b & 0x0f);
}

/** How a card from SI8 up is read, from its series byte (and number, for an unknown series). */
export function familyOfSeries(seriesByte: number, cardNumber: number): SICardFamily {
  const series = resolveSeries(seriesByte, cardNumber);
  if (series === 15) return "large";
  return series !== null && SI_CARD_LAYOUT[series] ? "small" : "unsupported";
}

/**
 * Name of a card from SI8 up. The series decides; the number only separates
 * the cards that share one (SI10 / SI11 / SIAC, SI8 / ComCard).
 */
export function cardTypeOfSeries(seriesByte: number, cardNumber: number): SICardType {
  const byNumber = getCardType(cardNumber);
  switch (resolveSeries(seriesByte, cardNumber)) {
    case 1: return "SI9";
    case 2: return byNumber === "ComCard" ? "ComCard" : "SI8";
    case 4: return "pCard";
    case 6: return "tCard";
    case 14: return "fCard";
    case 15: return byNumber === "SI10" || byNumber === "SI11" ? byNumber : "SIAC";
    default: return "Unknown";
  }
}

/**
 * Card type from the number alone, for lists that have nothing else. A live
 * read is typed by the station's detection message (`parseCardDetection`).
 */
export function getCardType(cardNumber: number): SICardType {
  if (cardNumber < 1) return "Unknown";
  if (cardNumber <= 499999) return "SI5";
  if (cardNumber <= 999999) return "SI6";
  if (cardNumber <= 1999999) return "SI9";
  // SI6 special range must be checked before SI8
  if (cardNumber >= 2003001 && cardNumber <= 2003400) return "SI6";
  if (cardNumber >= 2800000 && cardNumber <= 2999999) return "ComCard";
  if (cardNumber >= 2000001 && cardNumber <= 2799999) return "SI8";
  if (cardNumber >= 4000000 && cardNumber <= 4999999) return "pCard";
  if (cardNumber >= 6000001 && cardNumber <= 6999999) return "tCard";
  if (cardNumber >= 7000001 && cardNumber <= 7999999) return "SI10";
  if (cardNumber >= 8000001 && cardNumber <= 8999999) return "SIAC";
  if (cardNumber >= 9000001 && cardNumber <= 9999999) return "SI11";
  if (cardNumber >= 14000001 && cardNumber <= 14999999) return "fCard";
  // SI-Card6* (the 192-punch card) is numbered from 0xFF0000 up
  if (cardNumber >= 16711680 && cardNumber <= 16777215) return "SI6";
  return "Unknown";
}

// ─── CRC ───────────────────────────────────────────────────

/**
 * CRC-16 with polynomial 0x8005, as used by the SI protocol.
 * Input: the bytes to checksum (CMD + LEN + DATA).
 */
export function calculateCRC(data: Uint8Array): number {
  if (!data || data.length < 2) return 0;

  let idx = 0;
  let crc = (data[idx] << 8) + data[idx + 1];
  idx += 2;

  if (data.length === 2) return crc;

  const count = data.length;
  for (let k = Math.floor(count / 2); k > 0; k--) {
    let value: number;
    if (k > 1) {
      value = (data[idx] << 8) + data[idx + 1];
      idx += 2;
    } else {
      // Odd length: pad last byte with 0
      value = count & 1 ? data[idx] << 8 : 0;
    }

    for (let j = 0; j < 16; j++) {
      if (crc & 0x8000) {
        crc = (crc << 1) & 0xffff;
        if (value & 0x8000) crc++;
        crc ^= 0x8005;
      } else {
        crc = (crc << 1) & 0xffff;
        if (value & 0x8000) crc++;
      }
      value = (value << 1) & 0xffff;
    }
  }

  return crc & 0xffff;
}

// ─── Frame building ────────────────────────────────────────

/**
 * Build a command frame to send to the SI station.
 * Format: WAKEUP + STX + CMD + LEN + PARAMS + CRC(2) + ETX
 *
 * @param skipWakeup — omit the 0xFF wakeup prefix. Required when the BSM8
 *   is in remote mode — the wakeup byte gets misinterpreted and causes NAK.
 */
export function buildCommand(cmd: number, params: number[] = [], skipWakeup = false): Uint8Array {
  const len = params.length;
  const prefixLen = skipWakeup ? 0 : 1;
  const frame = new Uint8Array(6 + prefixLen + len);
  let idx = 0;
  if (!skipWakeup) frame[idx++] = WAKEUP;
  frame[idx++] = STX;
  frame[idx] = cmd;
  frame[idx + 1] = len;
  for (let i = 0; i < len; i++) frame[idx + 2 + i] = params[i];

  // CRC over CMD + LEN + PARAMS
  const crcData = frame.slice(idx, idx + 2 + len);
  const crc = calculateCRC(crcData);
  frame[idx + 2 + len] = (crc >> 8) & 0xff;
  frame[idx + 3 + len] = crc & 0xff;
  frame[idx + 4 + len] = ETX;
  return frame;
}

/**
 * Build the read-card command(s) for a given card type and block number.
 */
export function buildReadCommand(
  cardType: SICardType,
  blockNumber: number,
): Uint8Array {
  let cmd: number;
  switch (cardType) {
    case "SI5":
      cmd = CMD.SI5_READ;
      break;
    case "SI6":
      cmd = CMD.SI6_READ;
      break;
    default:
      cmd = CMD.SI8_READ;
      break;
  }
  return buildCommand(cmd, [blockNumber]);
}

// ─── Frame parsing ─────────────────────────────────────────

export interface SIParsedFrame {
  cmd: number;
  data: Uint8Array;
  isExtended: boolean;
  crcValid: boolean;
}

/**
 * Try to extract one complete frame from a byte buffer.
 * Returns the parsed frame + remaining bytes, or null if no complete frame found.
 */
export function extractFrame(
  buffer: Uint8Array,
): { frame: SIParsedFrame; remaining: Uint8Array } | null {
  // Find STX
  let stxIdx = -1;
  for (let i = 0; i < buffer.length; i++) {
    if (buffer[i] === STX) {
      stxIdx = i;
      break;
    }
  }
  if (stxIdx === -1) return null;
  const buf = buffer.subarray(stxIdx);

  // Need at least STX + CMD + LEN = 3 bytes
  if (buf.length < 3) return null;

  const isExtended = buf[1] === 0xff;

  if (isExtended) {
    // Extended: STX + FF + CMD + LEN + DATA(LEN) + CRC(2) [+ ETX]
    if (buf.length < 4) return null;
    const cmd = buf[2];
    const len = buf[3];
    const frameLen = 4 + len + 2; // STX+FF+CMD+LEN + DATA + CRC
    if (buf.length < frameLen) return null;

    const data = buf.slice(4, 4 + len);
    const crcData = buf.slice(2, 4 + len); // CMD+LEN+DATA
    const calcCrc = calculateCRC(crcData);
    const recvCrc = (buf[4 + len] << 8) | buf[5 + len];

    // The extended form has no ETX to prove the length byte was sane, so a
    // CRC mismatch means the STX was noise or the length was damaged. Do not
    // swallow `len` bytes of whatever follows (a real frame may start inside
    // them): skip this STX and look for the next one.
    if (calcCrc !== recvCrc) {
      return extractFrame(buffer.subarray(stxIdx + 1));
    }

    // Consume optional ETX
    const consumed = buf.length > frameLen && buf[frameLen] === ETX ? frameLen + 1 : frameLen;
    return {
      frame: { cmd, data, isExtended: true, crcValid: true },
      remaining: buffer.subarray(stxIdx + consumed),
    };
  }

  // BSF8: STX + CMD + LEN + DATA(LEN) + CRC(2) + ETX
  const cmd = buf[1];
  const len = buf[2];
  const frameLen = 3 + len + 2 + 1; // STX+CMD+LEN + DATA + CRC + ETX
  if (buf.length < frameLen) return null;

  // Verify ETX
  if (buf[frameLen - 1] !== ETX) {
    // Corrupted — skip this STX and try again
    const rest = buffer.subarray(stxIdx + 1);
    return extractFrame(rest);
  }

  const data = buf.slice(3, 3 + len);
  const crcData = buf.slice(1, 3 + len); // CMD+LEN+DATA
  const calcCrc = calculateCRC(crcData);
  const recvCrc = (buf[3 + len] << 8) | buf[4 + len];

  return {
    frame: { cmd, data, isExtended: false, crcValid: calcCrc === recvCrc },
    remaining: buffer.subarray(stxIdx + frameLen),
  };
}

// ─── Card detection parsing ────────────────────────────────

export interface SICardDetection {
  cardNumber: number;
  cardType: SICardType;
  /** How the card is read; from the message, so a number outside the known ranges still reads. */
  family: SICardFamily;
  /** Series byte of an 0xE8 message (cards from SI8 up). */
  series?: number;
}

/**
 * An SI5 number from its 16-bit part and series byte: series 0 and 1 mean the
 * plain number, any other is the hundred-thousands.
 */
function si5CardNumber(series: number, raw: number): number {
  return series <= 1 ? raw : series * 100000 + raw;
}

/**
 * Parse a card detection event from its command + data. The command says which
 * kind of card it is (0xE5 SI5, 0xE6 SI6, 0xE8 all later ones).
 */
export function parseCardDetection(
  cmd: number,
  data: Uint8Array,
): SICardDetection | null {
  if (cmd === CMD.SI5_DETECTED) return parseSI5Detection(data);
  if (cmd === CMD.SI6_DETECTED) return parseSI6Detection(data);
  if (cmd === CMD.SI8_DETECTED) return parseSI8Detection(data);
  return null;
}

function parseSI5Detection(data: Uint8Array): SICardDetection | null {
  if (data.length < 2) return null;
  let cardNumber: number;
  let series: number;
  if (data.length >= 6) {
    // Extended protocol: stationCode(2) + CN2(1) + series(1) + CN1(1) + CN0(1)
    series = data[3];
    cardNumber = (data[4] << 8) | data[5];
  } else if (data.length >= 3) {
    // Legacy with series: CN1(1) + CN0(1) + series(1)
    cardNumber = (data[0] << 8) | data[1];
    series = data[2];
  } else {
    // Legacy minimal: CN1(1) + CN0(1)
    cardNumber = (data[0] << 8) | data[1];
    series = 0;
  }
  return { cardNumber: si5CardNumber(series, cardNumber), cardType: "SI5", family: "si5" };
}

function parseSI6Detection(data: Uint8Array): SICardDetection | null {
  if (data.length < 4) return null;
  let cardNumber: number;
  if (data.length >= 6) {
    cardNumber =
      ((data[2] << 24) | (data[3] << 16) | (data[4] << 8) | data[5]) &
      0xffffff;
  } else {
    cardNumber = (data[1] << 16) | (data[2] << 8) | data[3];
  }
  return { cardNumber, cardType: "SI6", family: "si6" };
}

function parseSI8Detection(data: Uint8Array): SICardDetection | null {
  if (data.length < 4) return null;
  // stationCode(2, extended protocol only) + seriesByte(1) + cardNumber(3)
  const at = data.length >= 6 ? 2 : 0;
  const series = data[at];
  const cardNumber = (data[at + 1] << 16) | (data[at + 2] << 8) | data[at + 3];
  return {
    cardNumber,
    cardType: cardTypeOfSeries(series, cardNumber),
    family: familyOfSeries(series, cardNumber),
    series,
  };
}

// ─── Punch parsing ─────────────────────────────────────────

export interface SIPunch {
  controlCode: number;
  /** Seconds since midnight */
  time: number;
  /** Fraction of the second in 1/256 s, when known (Reader BT, tCard) */
  subSecond?: number;
  /** Serial number of the unit that made the punch, when the card stores it (tCard) */
  unit?: number;
}

/**
 * Extract day-of-week from a PTD byte (bits 1-3).
 * Returns 1=Mon..7=Sun. Stations write Sunday as 0. A 7 is Sunday as well:
 * Oxygen has set station clocks with it. Only meaningful for a record that
 * has a time; the callers ask for nothing else.
 */
export function parseDayOfWeek(ptdByte: number): number {
  return ((ptdByte >> 1) & 0x07) || 7;
}

/**
 * Card seconds since midnight to absolute deciseconds, wrapped into one day.
 * A corrupt or 12/24-hour-confused card time (the 16-bit field plus the PM
 * flag reaches 108735 s) would otherwise become a time past midnight that the
 * server refuses, holding the station queue (RES-24).
 */
export function cardSecondsToDs(seconds: number): number {
  return (((Math.round(seconds * 10)) % DAY_DS) + DAY_DS) % DAY_DS;
}

/**
 * Parse a 2-byte time from SI card memory.
 *
 * The raw 16-bit value (PTH << 8 | PTL) represents seconds since midnight/noon
 * (within a 12-hour window, 0–43199). The AM/PM flag lives in the PTD byte,
 * which is always 2 bytes before the time bytes in the 4-byte record format:
 *   PTD(1) + CN(1) + PTH(1) + PTL(1)
 *
 * This applies to both special times (check/start/finish/clear) and punch records.
 */
export function parsePunchTime(
  data: Uint8Array,
  offset: number,
): number | null {
  if (offset + 2 > data.length) return null;
  const raw = (data[offset] << 8) | data[offset + 1];
  if (raw === NO_TIME) return null;
  // PM flag is in the PTD byte, 2 positions before the time bytes
  const isPM = offset >= 2 ? (data[offset - 2] & 0x01) !== 0 : false;
  return isPM ? raw + 43200 : raw;
}

/**
 * Parse a 4-byte SI8+ punch record at the given offset.
 * Format: PTD(1) + CN(1) + TimeH(1) + TimeL(1)
 * Station code = ((PTD & 0xC0) << 2) | CN
 */
export function parsePunchRecord(
  data: Uint8Array,
  offset: number,
): SIPunch | null {
  if (offset + 4 > data.length) return null;
  const ptd = data[offset];
  const cn = data[offset + 1];
  const controlCode = ((ptd & 0xc0) << 2) | cn;
  if (controlCode === 0) return null;

  const time = parsePunchTime(data, offset + 2);
  if (time === null) return null;

  return { controlCode, time };
}

/**
 * Decode one 4-byte punch slot of an SI8+ card image.
 *
 * Slots are consumed by position, never skipped: the card stores records at
 * fixed offsets and the counter byte can include blank slots (a real SI8 had
 * counter 27 with records 1-5 blank). The caller advances one slot per call
 * whatever this returns.
 *
 *   - EEEEEEEE or 00000000 -> blank, null
 *   - control code 0       -> null (not a punch)
 *   - code with time EEEE  -> kept as { controlCode, time: 0 }
 *   - otherwise            -> the punch
 */
export function parsePunchSlot(data: Uint8Array, offset: number): SIPunch | null {
  if (offset + 4 > data.length) return null;
  const b0 = data[offset];
  const b1 = data[offset + 1];
  const b2 = data[offset + 2];
  const b3 = data[offset + 3];
  if (b0 === 0xee && b1 === 0xee && b2 === 0xee && b3 === 0xee) return null;
  if (b0 === 0 && b1 === 0 && b2 === 0 && b3 === 0) return null;
  const controlCode = ((b0 & 0xc0) << 2) | b1;
  if (controlCode === 0) return null;
  const time = parsePunchTime(data, offset + 2);
  return { controlCode, time: time ?? 0 };
}

/**
 * Decode one 8-byte punch slot of a tCard: code, the unit's serial number (18
 * bits), date, PM flag, 12-hour seconds and 1/256 s (docs/si-protocol/card-layouts.md).
 * Blank slots, code 0 and a time that cannot be (12 hours or more) give null;
 * a code without a time is kept at time 0, as on the other cards. `day` is the
 * date as a day count, null when it is no date.
 */
export function parseTCardPunch(
  data: Uint8Array,
  offset: number,
): { punch: SIPunch; day: number | null } | null {
  if (offset + 8 > data.length) return null;
  const rec = data.subarray(offset, offset + 8);
  if (rec.every((b) => b === 0xee) || rec[0] === 0) return null;
  const unit = ((rec[1] << 16) | (rec[2] << 8) | rec[3]) >> 6;
  const raw = (rec[5] << 8) | rec[6];
  const date = (rec[3] << 8) | rec[4];
  const year = (date >> 10) & 0x0f; // modulo 16
  const month = (date >> 6) & 0x0f;
  const dayOfMonth = (date >> 1) & 0x1f;
  const day =
    month >= 1 && month <= 12 && dayOfMonth >= 1
      ? Date.UTC(2016 + year, month - 1, dayOfMonth) / 86_400_000
      : null;
  if (raw === NO_TIME) return { punch: { controlCode: rec[0], time: 0, unit }, day };
  if (raw >= 43200) return null;
  const time = rec[4] & 0x01 ? raw + 43200 : raw;
  const subSecond = rec[7] > 0 ? { subSecond: rec[7] } : {};
  return { punch: { controlCode: rec[0], time, ...subSecond, unit }, day };
}

// ─── CP850 decoding ────────────────────────────────────────

/**
 * CP850 (IBM850) high-byte-to-Unicode lookup for bytes 0x80–0xFF.
 * Essential for Scandinavian names (å,ä,ö,ø,æ etc.) stored on SI cards.
 */
const CP850_HIGH: string =
  "ÇüéâäàåçêëèïîìÄÅ" + // 0x80-0x8F
  "ÉæÆôöòûùÿÖÜø£Ø×ƒ" + // 0x90-0x9F
  "áíóúñÑªº¿®¬½¼¡«»" + // 0xA0-0xAF
  "░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐" + // 0xB0-0xBF
  "└┴┬├─┼ãÃ╚╔╩╦╠═╬¤" + // 0xC0-0xCF
  "ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀" + // 0xD0-0xDF
  "ÓßÔÒõÕµþÞÚÛÙýÝ¯´" + // 0xE0-0xEF
  "\u00AD±‗¾¶§÷¸°¨·¹³²■\u00A0"; // 0xF0-0xFF

/**
 * Decode a CP850-encoded byte array to a Unicode string.
 * Stops at 0x00 or 0xEE (SI "no data" sentinel).
 */
export function decodeCp850(data: Uint8Array, start = 0, end?: number): string {
  const limit = end ?? data.length;
  let out = "";
  for (let i = start; i < limit; i++) {
    const b = data[i];
    if (b === 0x00 || b === 0xee) break;
    if (b < 0x80) {
      out += String.fromCharCode(b);
    } else {
      out += CP850_HIGH[b - 0x80];
    }
  }
  return out;
}

// ─── Personal data parsing ─────────────────────────────────

/**
 * Owner data stored on SI10/SIAC/SI11 cards.
 * Fields are semicolon-separated CP850 text starting at block 0 offset 32,
 * continuing through blocks 1-3.
 */
export interface SICardOwnerData {
  firstName?: string;
  lastName?: string;
  sex?: string;
  dateOfBirth?: string;
  club?: string;
  email?: string;
  phone?: string;
  city?: string;
  street?: string;
  postcode?: string;
  country?: string;
}

/** Field order in the semicolon-separated personal data area (also the Reader BT owner-data order) */
export const PERSONAL_FIELDS = [
  "firstName",
  "lastName",
  "sex",
  "dateOfBirth",
  "club",
  "email",
  "phone",
  "city",
  "street",
  "postcode",
  "country",
] as const;

/**
 * Parse personal data from SI10/SIAC/SI11 card blocks.
 *
 * Memory layout: personal data starts at block 0 offset 32 and continues
 * through blocks 1-3 as semicolon-separated CP850 text, terminated by 0xEE.
 *
 * @param blocks Array of 128-byte blocks (must include blocks 0-3 for full data)
 */
export function parseSI10PersonalData(
  blocks: Uint8Array[],
): SICardOwnerData | null {
  if (blocks.length === 0 || blocks[0].length < 128) return null;

  // Concatenate the personal data area: block0[32..127] + block1[0..127] + ...
  // Maximum personal data area = 96 + 128*3 = 480 bytes
  const parts: number[] = [];
  for (let bi = 0; bi < Math.min(blocks.length, 4); bi++) {
    const block = blocks[bi];
    const start = bi === 0 ? 32 : 0;
    for (let i = start; i < block.length; i++) {
      if (block[i] === 0xee) {
        // End of personal data
        break;
      }
      parts.push(block[i]);
    }
    // If we hit 0xEE in the inner loop, stop outer loop too
    if (block.length > 0) {
      const lastStart = bi === 0 ? 32 : 0;
      let hitTerminator = false;
      for (let i = lastStart; i < block.length; i++) {
        if (block[i] === 0xee) {
          hitTerminator = true;
          break;
        }
      }
      if (hitTerminator) break;
    }
  }

  if (parts.length === 0) return null;

  // Decode the concatenated bytes as CP850
  const raw = new Uint8Array(parts);
  const text = decodeCp850(raw);
  if (!text.trim()) return null;

  const segments = text.split(";");
  const result: Record<string, string> = {};

  for (let i = 0; i < PERSONAL_FIELDS.length && i < segments.length; i++) {
    const val = segments[i].trim();
    if (val) {
      result[PERSONAL_FIELDS[i]] = val;
    }
  }

  return Object.keys(result).length > 0 ? (result as SICardOwnerData) : null;
}

// ─── SIAC / SI10 card metadata ──────────────────────────────

/** Metadata from SIAC/SI10/SI11 block 3 (battery, production, HW/SW) */
export interface SICardMetadata {
  /** Battery date (when battery was inserted) */
  batteryDate?: string; // ISO date YYYY-MM-DD
  /** Production month YYYY-MM (a Reader BT may report the full date) */
  productionDate?: string;
  /** Hardware version (e.g. "3.12") */
  hardwareVersion?: string;
  /** Software version (e.g. "6.22") */
  softwareVersion?: string;
  /** Total number of card clears */
  clearCount?: number;
  /** SIAC: the voltage at which the card itself calls its battery low */
  batteryThreshold?: number;
  /** SIAC: the card's own battery flag; false when it reports a bad battery */
  batteryFlagOk?: boolean;
  /** SIAC over USB: true when the voltage was measured at this read, false when it is the stored one */
  voltageMeasured?: boolean;
}

/** Block 3 of a card with a battery carries this mark ("siac") at offset 112. */
const SIAC_MARK_OFFSET = 112;
const SIAC_MARK = [0x73, 0x69, 0x61, 0x63];

function hasSiacMark(block3: Uint8Array | undefined): boolean {
  return !!block3 && SIAC_MARK.every((b, i) => block3[SIAC_MARK_OFFSET + i] === b);
}

/** Voltage of a raw SIAC byte: 0-15 are values, anything else means none. */
function siacVolts(raw: number): number | null {
  return raw <= 15 ? 1.9 + raw * 0.09 : null;
}

/** Word address and data that make a SIAC measure its battery and store the voltage in block 3. */
const SIAC_MEASURE_WORD = 0x7e;

/**
 * The write that makes a SIAC in the station measure its battery. It changes
 * nothing else on the card. The answer is `isSiacMeasureReply`.
 */
export function buildSiacMeasure(): Uint8Array {
  return buildCommand(CMD.SI9_WRITE, [SIAC_MEASURE_WORD, 0x05, 0x05, 0x05, 0x05]);
}

/** True for the station's answer to `buildSiacMeasure`: station code (2), then the word address. */
export function isSiacMeasureReply(frame: SIParsedFrame): boolean {
  return frame.cmd === CMD.SI9_WRITE && frame.data[2] === SIAC_MEASURE_WORD;
}

/** Production month of a SIAC: block 0 byte 28 month, byte 29 year. */
function parseProductionMonth(b0: Uint8Array): string | undefined {
  const month = b0[28];
  const year = b0[29];
  if (month < 1 || month > 12 || year > 99) return undefined;
  return `${2000 + year}-${String(month).padStart(2, "0")}`;
}

/**
 * Parse SIAC/SI10 metadata from block 3. The production date is not here but in
 * block 0 (`parseProductionMonth`).
 * Layout (from sportident-python si_read_card.py):
 *   - Offset 48:     sentinel (0xEE = no data)
 *   - Offset 60-62:  Battery date (YY, MM, DD)
 *   - Offset 64-65:  Hardware version (major.minor)
 *   - Offset 66-67:  Software version (major.minor)
 *   - Offset 71:     Battery voltage raw byte
 *   - Offset 72-73:  Clear count (16-bit big-endian)
 */
export function parseSI10Metadata(block3: Uint8Array): SICardMetadata | null {
  if (block3.length < 74) return null;

  // Check sentinel at offset 48 — 0xEE means no metadata
  if (block3[48] === 0xee) return null;

  const meta: SICardMetadata = {};

  // Battery date (offset 60-62)
  const batYear = 2000 + block3[60];
  const batMonth = block3[61];
  const batDay = block3[62];
  if (batMonth >= 1 && batMonth <= 12 && batDay >= 1 && batDay <= 31) {
    meta.batteryDate = `${batYear}-${String(batMonth).padStart(2, "0")}-${String(batDay).padStart(2, "0")}`;
  }

  // Hardware version (offset 64-65)
  const hwMajor = block3[64];
  const hwMinor = block3[65];
  if (hwMajor < 20) {
    meta.hardwareVersion = `${hwMajor}.${hwMinor}`;
  }

  // Software version (offset 66-67)
  const swMajor = block3[66];
  const swMinor = block3[67];
  if (swMajor < 20) {
    meta.softwareVersion = `${swMajor}.${swMinor}`;
  }

  // Clear count (offset 72-73, big-endian)
  meta.clearCount = (block3[72] << 8) | block3[73];

  return meta;
}

// ─── SI8+ card data parsing ────────────────────────────────

/**
 * Something odd in the card's memory. The card is still used; the warning is
 * stored with the readout and shown on the Cards page.
 */
export type SICardReadWarning =
  /** SI5, SI6: the punch pointer is erased (EE or FF, on an SI5 also 00); no punches are read. */
  | "pointer-erased"
  /** SI5, SI6: the punch pointer is above its maximum; all slots are read. */
  | "pointer-out-of-range"
  /** The reserve punch pointer does not match the pointer. */
  | "reserve-pointer"
  /** Unknown series byte; the layout was taken from the card number. */
  | "series-unknown"
  /** A punch has bit 7 set in its flags: read as a control code above 511. */
  | "code-above-511"
  /** tCard: punches more than a day apart. All are kept; some may be from an earlier race. */
  | "mixed-dates";

export interface SICardReadout {
  cardNumber: number;
  cardType: SICardType;
  checkTime: number | null;
  startTime: number | null;
  finishTime: number | null;
  clearTime: number | null;
  /** Fraction of the start second in 1/256 s, when the station stored one. The time itself stays whole. */
  startSubSecond?: number;
  /** Fraction of the finish second in 1/256 s, as for the start. */
  finishSubSecond?: number;
  /** Day-of-week of finish punch (1=Mon..7=Sun), null if no finish */
  finishDayOfWeek?: number | null;
  /** Day-of-week of check punch (1=Mon..7=Sun), null if no check */
  checkDayOfWeek?: number | null;
  punches: SIPunch[];
  punchCount: number;
  /** Owner data from the card (SI10/SIAC/SI11 only) */
  ownerData?: SICardOwnerData | null;
  /** Battery voltage in volts (SIAC only) */
  batteryVoltage?: number | null;
  /** Card metadata: battery date, production date, HW/SW version, etc. */
  metadata?: SICardMetadata | null;
  /** Oddities found in the card's memory; absent when there are none. */
  warnings?: SICardReadWarning[];
}

/**
 * One 4-byte header record (check, start, finish, clear): flags, code, time.
 * Flag bit 7 means that the code byte holds the fraction of the second, in
 * 1/256 s.
 */
function parseHeaderRecord(b0: Uint8Array, at: number) {
  const time = parsePunchTime(b0, at + 2);
  if (time === null) return { time, weekday: null };
  return {
    time,
    subSecond: b0[at] & 0x80 ? b0[at + 1] : undefined,
    // A record of four zero bytes was never written: it names no day, not Sunday.
    weekday: b0.subarray(at, at + 4).some((b) => b !== 0) ? parseDayOfWeek(b0[at]) : null,
  };
}

/** The four header records of block 0, given where the card keeps each. */
function parseCardHeader(
  b0: Uint8Array,
  at: { clear: number; check: number; start: number; finish: number },
) {
  const check = parseHeaderRecord(b0, at.check);
  const start = parseHeaderRecord(b0, at.start);
  const finish = parseHeaderRecord(b0, at.finish);
  // The readout backup writes EA over the clear record of an SI8 or later: no time there.
  const clearOverwritten = b0.subarray(at.clear, at.clear + 4).every((b) => b === 0xea);
  return {
    clearOverwritten,
    clearTime: clearOverwritten ? null : parsePunchTime(b0, at.clear + 2),
    checkTime: check.time,
    startTime: start.time,
    finishTime: finish.time,
    ...(start.subSecond !== undefined ? { startSubSecond: start.subSecond } : {}),
    ...(finish.subSecond !== undefined ? { finishSubSecond: finish.subSecond } : {}),
    checkDayOfWeek: check.weekday,
    finishDayOfWeek: finish.weekday,
  };
}

/** Header record offsets in block 0. */
const SI8_HEADER = { clear: 4, check: 8, start: 12, finish: 16 };
const SI6_HEADER = { clear: 32, check: 28, start: 24, finish: 20 };

/** Warnings common to all cards from SI8 up. */
function cardWarnings(b0: Uint8Array, punches: SIPunch[]): SICardReadWarning[] {
  const warnings = punchWarnings(punches);
  if (!KNOWN_SERIES.has(b0[24] & 0x0f)) warnings.unshift("series-unknown");
  return warnings;
}

function punchWarnings(punches: SIPunch[]): SICardReadWarning[] {
  const warnings: SICardReadWarning[] = [];
  if (punches.some((p) => p.controlCode > 511)) warnings.push("code-above-511");
  return warnings;
}

/**
 * Parse a 2-byte SI5 time (seconds since midnight/noon, 12-hour range).
 * Returns seconds since midnight, or null if the field is empty (0xEEEE).
 * SI5 has no AM/PM flag — 12-hour ambiguity must be resolved by the caller.
 */
function parseSI5Time(data: Uint8Array, offset: number): number | null {
  if (offset + 2 > data.length) return null;
  const raw = (data[offset] << 8) | data[offset + 1];
  if (raw === NO_TIME) return null;
  return raw;
}

/** 30 punches with time and 6 with only a code. */
const SI5_MAX_PUNCHES = 36;

/**
 * Parse SI5 card data from a single 128-byte readout block.
 *
 * SI5 memory layout (128 bytes):
 *   [4-5]   Card number (CN1 high, CN0 low)
 *   [6]     Card series (CN2): if 1 → use raw number, else cardNo = CN2*100000 + raw
 *   [19-20] Start time (2 bytes, 12h seconds)
 *   [21-22] Finish time (2 bytes, 12h seconds)
 *   [23]    Punch counter (actual count = value - 1)
 *   [25-26] Check time (2 bytes, 12h seconds)
 *   [32+]   Punch area: 6 blocks × 16 bytes
 *           Each block: byte 0 = overflow code (punches 30-35),
 *           bytes 1-15 = 5 punches × 3 bytes (code + time)
 *
 * Max 30 punches with time, 6 more with code only.
 * No clear time. No day-of-week. 12-hour time ambiguity.
 */
export function parseSI5CardData(
  blocks: Uint8Array[],
  now?: Date,
): SICardReadout | null {
  if (blocks.length === 0 || blocks[0].length < 128) return null;

  const d = blocks[0];

  // Card number
  const rawCn = (d[4] << 8) | d[5];
  const cardNumber = si5CardNumber(d[6], rawCn);
  if (cardNumber === 0) return null;

  // Timing
  const startTime = parseSI5Time(d, 19);
  const finishTime = parseSI5Time(d, 21);
  const checkTime = parseSI5Time(d, 25);

  // Punch count: stored as next-index, so actual = value - 1. An erased
  // pointer says nothing about the slots: no punches, never the maximum.
  const rc = d[23];
  const warnings: SICardReadWarning[] = [];
  let punchCount = rc - 1;
  if (rc === 0x00 || rc === 0xee || rc === 0xff) {
    punchCount = 0;
    warnings.push("pointer-erased");
  } else if (punchCount > SI5_MAX_PUNCHES) {
    punchCount = SI5_MAX_PUNCHES;
    warnings.push("pointer-out-of-range");
  }

  // Parse punches (max 30 with time)
  const punches: SIPunch[] = [];
  const maxTimed = Math.min(punchCount, 30);

  for (let k = 0; k < maxTimed; k++) {
    const block = Math.floor(k / 5);
    const slot = k % 5;
    // Each 16-byte punch block starts at offset 32 + block*16
    // Byte 0 is overflow code; punches at bytes 1, 4, 7, 10, 13
    const base = 32 + block * 16 + 1 + slot * 3;
    const controlCode = d[base];
    if (controlCode === 0) continue;
    const time = parseSI5Time(d, base + 1);
    if (time === null) continue;
    punches.push({ controlCode, time });
  }

  // Overflow punches 30-35: code only (byte 0 of each block), no time
  if (punchCount > 30) {
    const overflowCount = Math.min(punchCount - 30, 6);
    for (let k = 0; k < overflowCount; k++) {
      const controlCode = d[32 + k * 16];
      if (controlCode === 0) continue;
      punches.push({ controlCode, time: 0 });
    }
  }

  const readout: SICardReadout = {
    cardNumber,
    cardType: "SI5",
    checkTime,
    startTime,
    finishTime,
    clearTime: null,
    punches,
    punchCount,
    ...(warnings.length > 0 ? { warnings } : {}),
  };

  resolveSI5Times(readout, now);
  return readout;
}

const TWELVE_HOURS = 43200;

/**
 * Resolve 12-hour SI5 times to 24-hour times.
 *
 * SI5 cards store times as seconds since midnight/noon (0–43199) with no AM/PM flag.
 * Strategy: resolve the first available time (check → start → first punch) against
 * the current wall clock, then cascade the remaining times monotonically — each
 * subsequent time must be ≥ the previous one.
 *
 * Exported for testing; called automatically by parseSI5CardData.
 */
export function resolveSI5Times(
  readout: SICardReadout,
  now?: Date,
): void {
  const clock = now ?? new Date();
  const nowSec =
    clock.getHours() * 3600 + clock.getMinutes() * 60 + clock.getSeconds();

  // Resolve first time against wall clock: pick interpretation closest to now
  function resolveFirst(t: number): number {
    const pm = t + TWELVE_HOURS;
    return Math.abs(nowSec - pm) < Math.abs(nowSec - t) ? pm : t;
  }

  // Resolve subsequent times monotonically: pick smallest interpretation >= floor
  function resolveAfter(t: number, floor: number): number {
    if (t >= floor) return t;
    return t + TWELVE_HOURS;
  }

  let floor = -1;

  if (readout.checkTime !== null) {
    readout.checkTime =
      floor < 0 ? resolveFirst(readout.checkTime) : resolveAfter(readout.checkTime, floor);
    floor = readout.checkTime;
  }

  if (readout.startTime !== null) {
    readout.startTime =
      floor < 0 ? resolveFirst(readout.startTime) : resolveAfter(readout.startTime, floor);
    floor = readout.startTime;
  }

  for (const p of readout.punches) {
    p.time = floor < 0 ? resolveFirst(p.time) : resolveAfter(p.time, floor);
    floor = p.time;
  }

  if (readout.finishTime !== null) {
    readout.finishTime =
      floor < 0 ? resolveFirst(readout.finishTime) : resolveAfter(readout.finishTime, floor);
  }
}

/** Card number in block 0 of an SI6. */
export function si6CardNumber(b0: Uint8Array): number {
  return (b0[11] << 16) | (b0[12] << 8) | b0[13];
}

/** Punch pointer (= number of punch slots in use) in block 0 of an SI6. */
export function si6PunchPointer(b0: Uint8Array): number {
  // Erased or wiped memory says nothing about the slots.
  return b0[18] === 0xee || b0[18] === 0xff ? 0 : Math.min(b0[18], SI6_MAX_PUNCHES);
}

/**
 * Parse SI6 card data. Layout in docs/si-protocol/card-layouts.md: block 0 has
 * the number, the pointer (18), its reserve (19) and the header records; the
 * punches are 4-byte records as on an SI8. Unlike an SI5 its times carry the
 * PM flag and the weekday. The owner text is not decoded.
 *
 * @param blocks Blocks by number; null is returned when one with a needed slot is missing.
 */
export function parseSI6CardData(blocks: ReadonlyMap<number, Uint8Array>): SICardReadout | null {
  const b0 = blocks.get(0);
  if (!b0 || b0.length < 128) return null;
  const cardNumber = si6CardNumber(b0);
  if (cardNumber === 0) return null;

  const punchCount = si6PunchPointer(b0);
  const punches: SIPunch[] = [];
  for (let k = 0; k < punchCount; k++) {
    const block = blocks.get(SI6_PUNCH_BLOCKS[k >> 5]);
    if (!block || block.length < 128) return null;
    const punch = parsePunchSlot(block, (k & 31) * 4);
    if (punch) punches.push(punch);
  }

  const warnings = punchWarnings(punches);
  if (b0[18] === 0xee || b0[18] === 0xff) warnings.push("pointer-erased");
  else if (b0[18] > SI6_MAX_PUNCHES) warnings.push("pointer-out-of-range");
  // The reserve pointer is one ahead of the pointer.
  else if (punchCount > 0 && b0[19] !== punchCount + 1) warnings.push("reserve-pointer");

  const { clearOverwritten: _, ...header } = parseCardHeader(b0, SI6_HEADER);
  return {
    cardNumber,
    cardType: "SI6",
    ...header,
    punches,
    punchCount,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

/**
 * Parse SI8/SI9/pCard/tCard card data from two readout blocks (256 bytes).
 *
 * Block 0 header (all card series from SI8 up):
 *   [4-7]   Clear station + time
 *   [8-11]  Check station + time
 *   [12-15] Start station + time
 *   [16-19] Finish station + time
 *   [22]    Punch counter (can include blank slots)
 *   [24]    Series, low nibble (1=SI9, 2=SI8, 4=pCard, 6=tCard, 15=SI10/11/SIAC)
 *   [25-27] Card number (3 bytes, big-endian)
 *   [32..]  Owner data area, NOT punches
 *
 * Punch slots are 4 bytes each, starting at a series-specific offset into the
 * concatenated image (SI_CARD_LAYOUT): SI9 56, SI8 136, pCard 176. The reader
 * transfers the card in 128-byte blocks, so blocks 0 and 1 are joined first.
 * A tCard has 8-byte slots from 56 and no known punch counter: all 25 slots
 * are read and the blank ones left out.
 */
export function parseSI8CardData(blocks: Uint8Array[]): SICardReadout | null {
  if (blocks.length < 2 || blocks[0].length < 128 || blocks[1].length < 128) return null;

  const b0 = blocks[0];

  // Card number: 3 bytes at offset 25-27 (offset 24 is the series byte)
  let cn = (b0[25] << 16) | (b0[26] << 8) | b0[27];
  if (cn === 0) {
    cn = (b0[24] << 16) | (b0[25] << 8) | b0[26];
    if (cn === 0) return null;
  }

  // Large cards need eight blocks and go through parseSI10CardData.
  if (familyOfSeries(b0[24], cn) !== "small") return null;
  const layout = SI_CARD_LAYOUT[resolveSeries(b0[24], cn)!];

  const isTCard = layout.recordSize === 8;
  const { clearOverwritten: _, ...header } = parseCardHeader(b0, SI8_HEADER);

  const image = new Uint8Array(256);
  image.set(b0.subarray(0, 128), 0);
  image.set(blocks[1].subarray(0, 128), 128);
  const slots = isTCard ? layout.maxPunches : Math.min(b0[22], layout.maxPunches);
  const punches: SIPunch[] = [];
  const days: number[] = [];
  for (let k = 0; k < slots; k++) {
    const at = layout.firstPunch + k * layout.recordSize;
    if (isTCard) {
      const slot = parseTCardPunch(image, at);
      if (!slot) continue;
      punches.push(slot.punch);
      if (slot.day !== null) days.push(slot.day);
    } else {
      const punch = parsePunchSlot(image, at);
      if (punch) punches.push(punch);
    }
  }
  const warnings = cardWarnings(b0, punches);
  // A run can cross midnight, but not two.
  if (days.length > 0 && Math.max(...days) - Math.min(...days) > 1) warnings.push("mixed-dates");

  return {
    cardNumber: cn,
    cardType: cardTypeOfSeries(b0[24], cn),
    ...header,
    punches,
    punchCount: isTCard ? punches.length : b0[22],
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

/**
 * Parse SI10/SI11/SIAC card data from readout blocks.
 * These "large" cards have a different memory layout:
 *
 *   Block 0:   Header (same offsets as SI8 for CN/times) + personal data starts at offset 32
 *   Blocks 1-3: Personal data continuation + card metadata
 *   Blocks 4-7: Punch records (4 bytes each, 32 punches per block, up to 128 total)
 *
 * @param allBlocks Array of blocks in order [block0, block1, block2, block3, block4, ...]
 */
export function parseSI10CardData(
  allBlocks: Uint8Array[],
): SICardReadout | null {
  if (allBlocks.length === 0 || allBlocks[0].length < 128) return null;

  const b0 = allBlocks[0];

  // Card number: same layout as SI8
  let cn = (b0[25] << 16) | (b0[26] << 8) | b0[27];
  if (cn === 0) {
    cn = (b0[24] << 16) | (b0[25] << 8) | b0[26];
    if (cn === 0) return null;
  }

  const punchCount = b0[22];
  const { clearOverwritten, ...header } = parseCardHeader(b0, SI8_HEADER);

  // Parse personal data from blocks 0-3
  const personalBlocks = allBlocks.slice(0, Math.min(allBlocks.length, 4));
  const ownerData = parseSI10PersonalData(personalBlocks);

  // Punch slot k lives in block 4 + floor(k/32) at offset (k%32)*4. The
  // counter can include blank slots and records beyond it are stale, so read
  // exactly min(counter, 128) slots and consume blanks by position.
  const slots = Math.min(punchCount, SI_CARD_LAYOUT[15].maxPunches);
  const neededBlocks = slots === 0 ? 0 : 4 + Math.floor((slots - 1) / 32) + 1;
  if (allBlocks.length < neededBlocks) return null;
  const punches: SIPunch[] = [];
  for (let k = 0; k < slots; k++) {
    const block = allBlocks[4 + (k >> 5)];
    if (!block || block.length < 128) return null;
    const punch = parsePunchSlot(block, (k % 32) * 4);
    if (punch) punches.push(punch);
  }

  const warnings = cardWarnings(b0, punches);
  // The reserve pointer (byte 20) trails the pointer by one.
  if (punchCount > 0 && b0[20] !== punchCount - 1) warnings.push("reserve-pointer");

  // Battery values from block 3, on cards with the battery mark: voltage (71),
  // the card's own low threshold (84) and flag (85). The voltage is from the
  // card's latest measurement, which may be an earlier one (buildSiacMeasure).
  let batteryVoltage: number | null = null;
  let metadata: SICardMetadata | null = null;
  const b3 = allBlocks[3];
  if (b3) {
    metadata = parseSI10Metadata(b3);
    if (hasSiacMark(b3)) {
      batteryVoltage = siacVolts(b3[71]);
      const threshold = siacVolts(b3[84]);
      metadata = {
        ...metadata,
        ...(threshold !== null ? { batteryThreshold: threshold } : {}),
        batteryFlagOk: b3[85] === 0xaa,
      };
      const productionDate = parseProductionMonth(b0);
      if (productionDate) metadata = { ...metadata, productionDate };
      // Its clear record is kept in block 3 as well (bytes 56-59).
      if (clearOverwritten) header.clearTime = parsePunchTime(b3, 58);
    }
  }

  return {
    cardNumber: cn,
    cardType: cardTypeOfSeries(b0[24], cn),
    ...header,
    punches,
    punchCount,
    ownerData,
    batteryVoltage,
    metadata,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

// ─── Transmit record parsing (online controls) ─────────────

export interface SITransmitPunch {
  cardNumber: number;
  controlCode: number;
  time: number; // seconds since midnight
}

/**
 * Parse a transmit record (CMD 0xD3) from an online control.
 */
export function parseTransmitRecord(
  data: Uint8Array,
): SITransmitPunch | null {
  if (data.length < 8) return null;
  // Typical format: StationCode(2) + CardNumber(3) + TD(1) + TimeH(1) + TimeL(1)
  const controlCode = (data[0] << 8) | data[1];
  const cardNumber = (data[2] << 16) | (data[3] << 8) | data[4];
  const time = parsePunchTime(data, 6);
  if (cardNumber === 0 || time === null) return null;
  return { cardNumber, controlCode, time };
}

// ─── Utility ───────────────────────────────────────────────

/** Check if a command byte is a card detection event */
export function isDetectionCommand(cmd: number): boolean {
  return (
    cmd === CMD.SI5_DETECTED ||
    cmd === CMD.SI6_DETECTED ||
    cmd === CMD.SI8_DETECTED
  );
}

/** Check if a command byte is a readout response */
export function isReadoutResponse(cmd: number): boolean {
  return (
    cmd === CMD.SI5_READ || cmd === CMD.SI6_READ || cmd === CMD.SI8_READ
  );
}

/** Valid SI commands for frame detection in the buffer scanner */
export const VALID_COMMANDS = new Set([
  CMD.SI5_READ,
  CMD.SI6_READ,
  CMD.SI8_READ,
  CMD.SI9_WRITE,
  CMD.SI5_DETECTED,
  CMD.SI6_DETECTED,
  CMD.CARD_REMOVED,
  CMD.SI8_DETECTED,
  CMD.TRANSMIT_RECORD,
  CMD.SRR_PUNCH,
  CMD.SET_MS,
  CMD.GET_TIME,
  CMD.GET_SYSTEM_VALUE,
  CMD.SET_SYSTEM_VALUE,
  CMD.SET_TIME,
  CMD.ERASE_BACKUP,
  CMD.GET_BACKUP,
  CMD.OFF,
  CMD.BEEP,
]);

// ─── Station Configuration ────────────────────────────────

/** SYS_VAL memory offsets for station configuration */
export const SYSVAL = {
  SERIAL_NO: 0x00, // 4 bytes — station serial number
  SRR_CFG: 0x04, // 1 byte — bit0: SRR enabled
  FIRMWARE: 0x05, // 3 bytes — ASCII firmware version
  BUILD_DATE: 0x08, // 3 bytes — YYMMDD
  MODEL_ID: 0x0b, // 2 bytes — hardware model
  MEM_SIZE: 0x0d, // 1 byte — backup memory size in KB
  BAT_DATE: 0x15, // 3 bytes — battery installation date YYMMDD
  BAT_CAP: 0x19, // 2 bytes — initial battery capacity in mAh
  BACKUP_PTR_HI: 0x1c, // 2 bytes — backup pointer high
  BACKUP_PTR_LO: 0x21, // 2 bytes — backup pointer low
  BAT_VOLT: 0x50, // 2 bytes — V = raw * 5 / 65536
  PROGRAM: 0x70, // 1 byte — competition(0) or training(1)
  MODE: 0x71, // 1 byte — operating mode
  STATION_CODE: 0x72, // 1 byte — station code lower 8 bits
  FEEDBACK: 0x73, // 1 byte — bits 6-7: station code high, bit0: optical, bit1: acoustic, bit2: flash
  PROTO: 0x74, // 1 byte — bit0: extended, bit1: autosend, bit2: handshake, bit3: legacy, bit4: sprint4ms, bit5: card6_192
  AUTO_OFF: 0x7e, // 2 bytes (big-endian) — auto power-off time in minutes
} as const;

/** Station operating modes */
export const STATION_MODE = {
  SIAC_SPECIAL: 0x01,
  CONTROL: 0x02,
  START: 0x03,
  FINISH: 0x04,
  READOUT: 0x05,
  CLEAR_OLD: 0x06,
  CLEAR: 0x07,
  CHECK: 0x0a,
  PRINTOUT: 0x0b,
  START_TRIG: 0x0c,
  FINISH_TRIG: 0x0d,
  BC_CONTROL: 0x12,
  BC_START: 0x13,
  BC_FINISH: 0x14,
  BC_READOUT: 0x15,
} as const;

/** Direct/Remote (master/slave) mode constants */
export const MS_MODE = {
  DIRECT: 0x4d, // 'M' — master/direct
  REMOTE: 0x53, // 'S' — slave/remote
} as const;

/**
 * Autosend variant for BC (radio) station modes, encoded in MODE byte
 * (offset 0x71) bits 5-7. Bit 5 is always set when the station is in
 * BC/radio mode; bits 6 and 7 select which records to autosend over
 * the SRR radio. PROTO byte (offset 0x74) bit 1 must also be set for
 * any non-OFF variant to actually transmit.
 *
 * Observed in Config+ 2.11.0 captures:
 *   0x20 | BC_CONTROL(0x12) = 0x32  → BC, no autosend ("no radio")
 *   0x60 | BC_CONTROL(0x12) = 0x72  → send last record (Config+ default)
 *   0xA0 | BC_CONTROL(0x12) = 0xB2  → send all records
 *   0xE0 | BC_FINISH(0x14) = 0xF4   → send unsent records
 *
 * Only meaningful for BC modes (BC_CONTROL, BC_START, BC_FINISH,
 * BC_READOUT). Non-BC modes simply leave these bits as zero.
 */
export const AUTOSEND_MODE = {
  /** BC mode but no autosend over radio ("no radio" in Config+). MODE bit 5. */
  OFF: 0x20,
  /** Default in Config+. MODE bits 5,6. */
  SEND_LAST: 0x60,
  /** MODE bits 5,7. */
  SEND_ALL: 0xa0,
  /** MODE bits 5,6,7. */
  SEND_UNSENT: 0xe0,
} as const;
export type AutosendMode = (typeof AUTOSEND_MODE)[keyof typeof AUTOSEND_MODE];

/** Combine a base STATION_MODE with autosend high bits. */
export function combineModeByte(
  baseMode: number,
  autosend: number = 0,
): number {
  // Operating mode lives in the low 5 bits (0x1F mask). Autosend lives
  // in bits 5-7 (0xE0 mask).
  return (baseMode & 0x1f) | (autosend & 0xe0);
}

/** True if the mode byte is one of SI's beacon (AIR+) station modes. */
export function isBeaconMode(baseMode: number): boolean {
  return (
    baseMode === STATION_MODE.BC_CONTROL ||
    baseMode === STATION_MODE.BC_START ||
    baseMode === STATION_MODE.BC_FINISH ||
    baseMode === STATION_MODE.BC_READOUT
  );
}

/** PROTO byte (offset 0x74) bit 1 — the protocol-level autosend gate. */
const PROTO_AUTOSEND = 0x02;

/**
 * Resolve the MODE (0x71) and PROTO (0x74) bytes for a programming write.
 *
 * Two independent mechanisms decide whether a station transmits, which is
 * why they are resolved together:
 *
 *  - MODE bits 5-7 carry the autosend *variant* — which records to send.
 *    Config+ only ever emits them for beacon modes, so they stay clear for
 *    every other operating mode. There is no BC_CHECK in SI's mode table,
 *    so a check station can never carry a variant.
 *  - PROTO bit 1 is the *gate*, and it is mode independent. Without it no
 *    mode transmits; with it a non-beacon mode does. M_READOUT depends on
 *    exactly that (see docs/si-protocol/readout-backup-format.md), and so
 *    does an SRR-equipped check or plain control station.
 *
 * `autosendMode` is what the operator asked for. Beacon modes keep their
 * historical default of SEND_LAST when it is omitted; every other mode
 * defaults to no autosend. M_READOUT always gets the gate — a readout
 * station that never pushes readouts to the host is useless.
 */
export function resolveProgrammingMode(args: {
  baseMode: number;
  autosendMode?: number;
  currentProto: number;
}): { modeByte: number; protoByte: number } {
  const { baseMode, currentProto } = args;
  const beacon = isBeaconMode(baseMode);
  const requested =
    args.autosendMode ?? (beacon ? AUTOSEND_MODE.SEND_LAST : AUTOSEND_MODE.OFF);
  const variant = beacon ? requested : 0;
  const gated =
    requested !== AUTOSEND_MODE.OFF || baseMode === STATION_MODE.READOUT;
  return {
    modeByte: combineModeByte(baseMode, variant),
    protoByte: gated
      ? currentProto | PROTO_AUTOSEND
      : currentProto & ~PROTO_AUTOSEND,
  };
}

/**
 * SPORTident hardware MODEL_ID → product name lookup.
 *
 * Most entries are verbatim from per-magnusson sireader2.py `MODEL2NAME`:
 *   https://github.com/per-magnusson/sportident-python/blob/master/sireader2.py
 *
 * Entries marked "(field-observed)" were added based on actual hardware
 * readings during Oxygen testing — not present in upstream. When the
 * upstream table grows, pull the latest entries here too.
 *
 * Read from SYS_VAL offset 0x0B (2 bytes, big-endian).
 */
export const MODEL_ID_NAMES: Record<number, string> = {
  0x6f21: "SIMSRR1-AP", // ShortRangeRadio AccessPoint = SRR-dongle
  0x8003: "BSF3", // serial numbers > 1.000
  0x8004: "BSF4", // serial numbers > 10.000
  0x8084: "BSM4-RS232",
  0x8086: "BSM6-RS232/USB",
  0x8115: "BSF5", // serial numbers > 50.000
  0x8117: "BSF7", // serial no. 70.000…70.521, 72.002…72.009
  0x8118: "BSF8", // serial no. 70.000…70.521, 72.002…72.009
  0x8146: "BSF6", // serial numbers > 30.000
  0x8187: "BS7-SI-Master",
  0x8188: "BS8-SI-Master",
  0x8197: "BSF7", // serial numbers > 71.000, apart from 72.002…72.009
  0x8198: "BSF8", // serial numbers > 80.000 (includes BSF8-SRR variants)
  0x819e: "BSF9", // (field-observed) — pattern suggests BSF9 follows BSF7/8
  0x9197: "BSM7-RS232/USB",
  0x9198: "BSM8-SRR",
  0x9597: "BS7-S", // Sprinter
  0x9d9a: "BS11-BL", // SIAC / Air+
  0xb197: "BS7-P", // Printer
  0xb198: "BS8-P", // Printer
  0xb897: "BS7-GSM",
  0xcd9b: "BS11-BS", // -red / -blue (SIAC / Air+)
};

/** Resolve a raw MODEL_ID (16-bit) to a product name, or "0xNNNN" fallback. */
export function lookupModelName(modelId: number): string {
  return MODEL_ID_NAMES[modelId] ?? `0x${modelId.toString(16).padStart(4, "0")}`;
}

/** Derived hardware capabilities, computed from `modelName`. */
export interface StationCapabilities {
  /** SIAC / AIR+ capable (BS11 family). */
  airPlus: boolean;
  /** Has SRR radio hardware (BSM8-USB/SRR, SIMSRR1-AP). For BSF8-SRR field
   *  variants the MODEL_ID is identical to a non-SRR BSF8 — for them the
   *  enabled bit (`srrEnabled`) is the more reliable signal. */
  srrHardware: boolean;
  /** Receipt printer station (BS7-P / BS8-P). */
  printer: boolean;
}

export function deriveCapabilities(modelName: string): StationCapabilities {
  return {
    airPlus: modelName.startsWith("BS11"),
    srrHardware: modelName.includes("SRR"),
    printer: modelName.startsWith("BS7-P") || modelName.startsWith("BS8-P"),
  };
}

/** Parsed station configuration from GET_SYSTEM_VALUE response */
export interface StationInfo {
  serialNo: number;
  stationCode: number; // 1–1023
  mode: number;
  srrEnabled: boolean;
  batteryVoltage: number; // volts
  batteryCapMah: number; // initial battery capacity in mAh
  firmwareVersion: string;
  memSizeKB: number;
  backupPointer: number; // raw backup memory write pointer (address)
  backupCount: number; // approximate number of backup records
  /** Raw 16-bit hardware model identifier from SYS_VAL offset 0x0B. */
  modelId: number;
  /** Product name (e.g. "BSF8", "BS11-BL") looked up from MODEL_ID_NAMES;
   *  falls back to "0xNNNN" hex for unknown IDs. */
  modelName: string;
  /** Derived hardware capabilities from `modelName`. */
  capabilities: StationCapabilities;
}

/** A punch record from station backup memory (extended protocol BUX format) */
export interface BackupRecord {
  cardNo: number;
  /** Full punch datetime as ISO string (from backup record's date + time fields) */
  punchDatetime: string;
  /** Seconds since midnight (for MeOS oPunch compatibility, deciseconds = this * 10) */
  punchTimeSecs: number;
  /** Sub-second fraction (0-255, divide by 256 for seconds) */
  subSecond: number;
}

// ─── Station command builders ─────────────────────────────

/** Build SET_SYSTEM_VALUE command: write bytes starting at offset */
export function buildSetSysVal(
  offset: number,
  ...values: number[]
): Uint8Array {
  return buildCommand(CMD.SET_SYSTEM_VALUE, [offset, ...values]);
}

/** Build command to set station to direct (master) mode */
export function buildSetDirectMode(): Uint8Array {
  return buildCommand(CMD.SET_MS, [MS_MODE.DIRECT]);
}

/** Build command to set station to remote (slave/indirect) mode —
 *  commands are forwarded to the coupled field control via the coupling stick */
export function buildSetRemoteMode(): Uint8Array {
  return buildCommand(CMD.SET_MS, [MS_MODE.REMOTE]);
}

/**
 * Build command to read full SYS_VAL (128 bytes from offset 0).
 * @param remote — skip wakeup byte (required when BSM8 is in remote mode)
 */
export function buildGetSysVal(remote = false): Uint8Array {
  return buildCommand(CMD.GET_SYSTEM_VALUE, [0x00, 0x80], remote);
}

/**
 * Build SET_SYSTEM_VALUE command for remote mode (no wakeup byte).
 */
export function buildSetSysValRemote(
  offset: number,
  ...values: number[]
): Uint8Array {
  return buildCommand(CMD.SET_SYSTEM_VALUE, [offset, ...values], true);
}

/**
 * Build SET_TIME command from a Date.
 * @param remote — skip wakeup byte for remote mode
 */
export function buildSetTime(date: Date, remote = false): Uint8Array {
  const yy = date.getFullYear() % 100;
  const mm = date.getMonth() + 1;
  const dd = date.getDate();
  const hours = date.getHours();
  const mins = date.getMinutes();
  const secs = date.getSeconds();

  // dayAMPM: bits 3-1 = ISO weekday (Mon=1..Sun=7), bit 0 = PM flag
  const isoWeekday = date.getDay() === 0 ? 7 : date.getDay(); // JS: 0=Sun→7
  const pm = hours >= 12 ? 1 : 0;
  const dayAMPM = (isoWeekday << 1) | pm;

  // Seconds in 12h window
  const totalSeconds = (hours % 12) * 3600 + mins * 60 + secs;
  const secHi = (totalSeconds >> 8) & 0xff;
  const secLo = totalSeconds & 0xff;

  // Sub-second fraction: 1/256s units
  const frac = Math.round((date.getMilliseconds() / 1000) * 256) & 0xff;

  return buildCommand(CMD.SET_TIME, [yy, mm, dd, dayAMPM, secHi, secLo, frac], remote);
}

/**
 * Build ERASE_BACKUP command.
 * @param remote — skip wakeup byte for remote mode
 */
export function buildEraseBackup(remote = false): Uint8Array {
  return buildCommand(CMD.ERASE_BACKUP, [], remote);
}

/**
 * Build GET_BACKUP command for a specific page.
 * @param remote — skip wakeup byte for remote mode
 */
/**
 * Build GET_BACKUP command to read station backup memory.
 * Parameters: 3-byte address (ADR2, ADR1, ADR0) + 1-byte count (max 0x80).
 * Backup data starts at address 0x000100. End address comes from SYS_VAL
 * backup pointer fields (O_BACKUP_PTR_HI at 0x1C + O_BACKUP_PTR_LO at 0x21).
 */
export function buildGetBackup(
  adr2: number, adr1: number, adr0: number, count = 0x80, remote = false,
): Uint8Array {
  return buildCommand(CMD.GET_BACKUP, [adr2, adr1, adr0, count], remote);
}

/**
 * Build OFF command — power off station.
 *
 * Config+ on the wire: `FF 02 F8 01 00 90 09 03` (LEN=1, param=0x00,
 * response in ~60 ms). The single parameter byte appears to be a reason
 * code; Config+ always sends 0x00 and we follow suit.
 *
 * @param reason — reason byte (default 0x00, matching Config+)
 * @param remote — skip wakeup byte for remote mode
 */
export function buildOff(reason: number = 0x00, remote = false): Uint8Array {
  return buildCommand(CMD.OFF, [reason & 0xff], remote);
}

/**
 * Build BEEP command.
 * @param remote — skip wakeup byte for remote mode
 */
export function buildBeep(count: number = 1, remote = false): Uint8Array {
  return buildCommand(CMD.BEEP, [count], remote);
}

/** Encode a station code (1–1023) into STATION_CODE + FEEDBACK bytes */
export function encodeStationCode(
  code: number,
  currentFeedback: number = 0x37,
): { codeByte: number; feedbackByte: number } {
  const codeByte = code & 0xff;
  const codeHigh = (code >> 2) & 0xc0; // bits 8-9 of code → bits 6-7 of feedback
  const feedbackByte = (currentFeedback & 0x3f) | codeHigh;
  return { codeByte, feedbackByte };
}

/** Decode station code from STATION_CODE + FEEDBACK bytes */
export function decodeStationCode(
  codeByte: number,
  feedbackByte: number,
): number {
  return codeByte | ((feedbackByte & 0xc0) << 2);
}

// ─── Station response parsers ─────────────────────────────

/**
 * Parse a GET_SYSTEM_VALUE response into station configuration.
 *
 * Response format (verified via dump-sysval.py against Config+):
 *   [0x00] [station_id] [echoed_offset] [SYS_VAL data...]
 * 3-byte header + 128 bytes SYS_VAL = 131 bytes total for a full read.
 *
 * Confirmed field mappings (BSF8-SRR, firmware 657):
 *   0x00-0x03: Serial number (big-endian uint32)
 *   0x04:      SRR config (bit 0 = SRR enabled; other bits are factory config, don't overwrite)
 *   0x05-0x07: Firmware version as 3 ASCII chars (e.g. "657")
 *   0x08-0x0a: Production date YY MM DD
 *   0x50-0x51: Battery voltage — V = raw * 5 / 65536 (verified: 0xAFC0 → 3.43V ≈ Config+ 3.42V)
 *   0x70:      PROGRAM config bank — ASCII '0' (competition) or '1' (training)
 *   0x71:      Operating mode (see STATION_MODE)
 *   0x72:      Station code lower 8 bits
 *   0x73:      Feedback — bit0: optical, bit1: acoustic, bit2: flash, bits 6-7: code high
 *   0x74:      Protocol — bit0: extended, bit1: autosend, bit2: handshake, bit3: legacy, bit4: sprint4ms
 *   0x7e-0x7f: Auto power-off in minutes (big-endian uint16)
 */
export function parseStationInfo(data: Uint8Array): StationInfo | null {
  // 3-byte header: [0x00, station_id, echoed_offset]
  const P = 3;
  if (data.length < P + 0x75) return null;

  const serialNo =
    (data[P + SYSVAL.SERIAL_NO] << 24) |
    (data[P + SYSVAL.SERIAL_NO + 1] << 16) |
    (data[P + SYSVAL.SERIAL_NO + 2] << 8) |
    data[P + SYSVAL.SERIAL_NO + 3];

  const srrEnabled = (data[P + SYSVAL.SRR_CFG] & 0x01) !== 0;

  const fw0 = data[P + SYSVAL.FIRMWARE];
  const fw1 = data[P + SYSVAL.FIRMWARE + 1];
  const fw2 = data[P + SYSVAL.FIRMWARE + 2];
  const firmwareVersion = String.fromCharCode(fw0, fw1, fw2);

  const memSizeKB = data[P + SYSVAL.MEM_SIZE];

  // Battery voltage: 2 bytes at offset 0x50, V = raw * 5 / 65536
  const batRaw = (data[P + SYSVAL.BAT_VOLT] << 8) | data[P + SYSVAL.BAT_VOLT + 1];
  const batteryVoltage = (batRaw * 5) / 65536;

  // Battery capacity: 2 bytes at offset 0x19, initial capacity in mAh
  const batteryCapMah = (data[P + SYSVAL.BAT_CAP] << 8) | data[P + SYSVAL.BAT_CAP + 1];

  // Backup pointer (approximate record count)
  const bpHi =
    (data[P + SYSVAL.BACKUP_PTR_HI] << 8) | data[P + SYSVAL.BACKUP_PTR_HI + 1];
  const bpLo =
    (data[P + SYSVAL.BACKUP_PTR_LO] << 8) | data[P + SYSVAL.BACKUP_PTR_LO + 1];
  const backupPointer = (bpHi << 16) | bpLo;
  // Data starts at 0x100, each record is 8 bytes
  const backupCount = backupPointer > 0x100 ? Math.floor((backupPointer - 0x100) / 8) : 0;

  const mode = data[P + SYSVAL.MODE];
  const stationCode = decodeStationCode(
    data[P + SYSVAL.STATION_CODE],
    data[P + SYSVAL.FEEDBACK],
  );

  const modelId =
    (data[P + SYSVAL.MODEL_ID] << 8) | data[P + SYSVAL.MODEL_ID + 1];
  const modelName = lookupModelName(modelId);
  const capabilities = deriveCapabilities(modelName);

  return {
    serialNo,
    stationCode,
    mode,
    srrEnabled,
    batteryVoltage,
    batteryCapMah,
    firmwareVersion,
    memSizeKB,
    backupPointer,
    backupCount,
    modelId,
    modelName,
    capabilities,
  };
}

/**
 * Parse a GET_TIME response and compute drift from the computer clock.
 * Response format: StationNumber(2) + YY + MM + DD + dayAMPM + secHi + secLo + fraction(1/256s)
 * Returns drift in milliseconds (positive = station ahead, negative = station behind).
 */
export function parseTimeDrift(
  data: Uint8Array,
  sendTimeMs: number,
  recvTimeMs: number,
): number | null {
  // 2-byte station prefix + 7 bytes of time data
  if (data.length < 9) return null;

  const yy = data[2];
  const mm = data[3];
  const dd = data[4];
  const dayAMPM = data[5];
  const secHi = data[6];
  const secLo = data[7];
  const frac = data[8]; // 1/256 second

  const pm = dayAMPM & 0x01;
  const totalSeconds = (secHi << 8) | secLo;
  const hours = Math.floor(totalSeconds / 3600) + (pm ? 12 : 0);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  const ms = Math.round((frac / 256) * 1000);

  const stationDate = new Date(2000 + yy, mm - 1, dd, hours, mins, secs, ms);
  // Best estimate of "when the station sampled the time" is midpoint of send/recv
  const computerTimeMs = (sendTimeMs + recvTimeMs) / 2;

  return stationDate.getTime() - computerTimeMs;
}

/**
 * Parse a GET_BACKUP response into punch records.
 *
 * Response format (verified via dump-sysval.py):
 *   4-byte header: [0x00, station_code, addr_hi, addr_lo]
 *   followed by 8-byte records until empty (all 0x00 or 0xFF).
 *
 * Record format (8 bytes per punch):
 *   SN3(1) SN2(1) SN1(1) SN0(1) TD(1) TH(1) TL(1) TMS(1)
 *   - SN3 high nibble may contain control number extension
 *   - TD bit 0 = PM flag (add 12h if set), bits 1-3 = day of week
 *   - TH:TL = seconds since midnight (or since noon if PM)
 *   - TMS = sub-second (1/256 sec, currently ignored)
 */
/**
 * Parse a GET_BACKUP response page into punch records.
 *
 * Response format: [cmd_echo, station_id, addr2, addr1, addr0, ...data]
 * The first byte after framing is the echoed address prefix (5 bytes total header).
 * After the header, records are 8 bytes each (extended protocol BUX format):
 *
 *   Byte 0-2: Card number (3 bytes, MSB first) — decode with SI card numbering
 *   Byte 3:   Year/Month high (bits 7..2 = year since 2000, bits 1..0 = month high)
 *   Byte 4:   Month low/Day/AM-PM (bits 7..6 = month low, bits 5..1 = day, bit 0 = AM/PM)
 *   Byte 5-6: Seconds since midnight (AM) or midday (PM), 2 bytes big-endian
 *   Byte 7:   Sub-second fraction (÷256 for seconds)
 */
export function parseBackupPage(data: Uint8Array): BackupRecord[] {
  const records: BackupRecord[] = [];
  const RECORD_SIZE = 8;

  // Response header: the frame parser gives us the payload after cmd+len.
  // For GET_BACKUP that's: [0x00, station_id, adr2, adr1, adr0, ...records]
  // But sireader2.py uses BUX_FIRST=2 (skip 2 bytes) + 1 = offset 3 into payload.
  // Our frame parser strips cmd byte, so data starts at param data.
  // Header is 5 bytes: [0x00, station_code, adr2, adr1, adr0]
  const HEADER = 5;
  const start = data.length > HEADER ? HEADER : 0;

  for (let offset = start; offset + RECORD_SIZE <= data.length; offset += RECORD_SIZE) {
    const rec = data.slice(offset, offset + RECORD_SIZE);
    const recHex = Array.from(rec).map((b) => b.toString(16).padStart(2, "0")).join(" ");

    // Skip empty/erased records (but keep reading — don't break)
    const ffCount = rec.filter((b) => b === 0xff).length;
    if (ffCount >= 6) {
      siLog(`Backup skip @${offset}: ${recHex} reason=ff (${ffCount}/8 are 0xff)`);
      continue;
    }
    if (rec.every((b) => b === 0x00)) {
      siLog(`Backup skip @${offset}: ${recHex} reason=all-zeros`);
      continue;
    }

    // Card number: 3 bytes. For SI-5 (series 1-4) byte 0 is the series code
    // and the actual card number is series * 100000 + (byte1 << 8 | byte2).
    // For SI-6/8/9/10/11/SIAC byte 0 is just the high byte of a 24-bit number.
    const cn2 = rec[0], cn1 = rec[1], cn0 = rec[2];
    const cardNo = (cn2 >= 1 && cn2 <= 4)
      ? cn2 * 100000 + ((cn1 << 8) | cn0)
      : (cn2 << 16) | (cn1 << 8) | cn0;
    if (cardNo === 0 || cardNo === 0xffffff) {
      siLog(`Backup skip @${offset}: ${recHex} reason=cardNo-invalid (${cardNo})`);
      continue;
    }

    // Byte 3: year/month high — bits 7..2 = year since 2000, bits 1..0 = month upper
    const ym = rec[3];
    const year = 2000 + (ym >> 2);
    const monthHi = ym & 0x03;

    // Byte 4: month low/day/AM-PM — bits 7..6 = month lower, bits 5..1 = day, bit 0 = AM/PM
    const mdap = rec[4];
    const month = (monthHi << 2) | (mdap >> 6);
    const day = (mdap >> 1) & 0x1f;
    const pm = mdap & 0x01;

    // Bytes 5-6: seconds since midnight (AM=0) or midday (PM=1)
    const secsRaw = (rec[5] << 8) | rec[6];
    const punchTimeSecs = secsRaw + (pm ? 43200 : 0);

    if (secsRaw >= 43200) {
      siLog(`Backup skip @${offset}: ${recHex} reason=secsRaw-overflow (${secsRaw} >= 43200) card=${cardNo}`);
      continue;
    }
    if (month < 1 || month > 12) {
      siLog(`Backup skip @${offset}: ${recHex} reason=month-invalid (${month}) card=${cardNo}`);
      continue;
    }
    if (day < 1 || day > 31) {
      siLog(`Backup skip @${offset}: ${recHex} reason=day-invalid (${day}) card=${cardNo}`);
      continue;
    }
    if (year < 2020 || year > 2030) {
      siLog(`Backup skip @${offset}: ${recHex} reason=year-invalid (${year}) card=${cardNo}`);
      continue;
    }

    const subSecond = rec[7];

    // Build full datetime
    const hours = Math.floor(punchTimeSecs / 3600);
    const mins = Math.floor((punchTimeSecs % 3600) / 60);
    const secs = punchTimeSecs % 60;
    const ms = Math.round((subSecond / 256) * 1000);
    const dt = new Date(year, month - 1, day, hours, mins, secs, ms);
    const punchDatetime = dt.toISOString();

    siLog(
      `Backup record @${offset}: ${recHex} → card=${cardNo} ` +
      `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")} ` +
      `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${subSecond}`,
    );

    records.push({ cardNo, punchDatetime, punchTimeSecs, subSecond });
  }

  return records;
}

/** Check if a mode byte represents a control mode */
export function isControlMode(mode: number): boolean {
  return (
    mode === STATION_MODE.CONTROL ||
    mode === STATION_MODE.BC_CONTROL
  );
}

/** Check if a mode byte represents an SI readout-station mode (M_READOUT). */
export function isReadoutMode(mode: number): boolean {
  return (
    mode === STATION_MODE.READOUT ||
    mode === STATION_MODE.BC_READOUT
  );
}

// ─── Readout-station backup (M_READOUT) parsing ────────────────────

/**
 * A parsed card readout recovered from a readout-station's backup flash.
 *
 * Format reverse-engineered from a Config+ capture against a BSM-family
 * station in M_READOUT mode (see `docs/si-protocol/readout-backup/`).
 */
export interface ReadoutBackupRecord {
  /** Flash address of this slot — for forensics + dedup debugging. */
  slotAddress: number;
  /** Raw 4-byte slot header. Likely a read-time stamp or CRC; not yet decoded. */
  readAtRaw: Uint8Array;
  /** Full raw slot bytes — kept for forensics and future format work. */
  rawBytes: Uint8Array;
  /** Parsed card data, in the same shape as a live readout. */
  card: SICardReadout;
}

/** A non-empty backup slot that could not be decoded into a card readout. */
export interface SkippedBackupSlot {
  /** Flash address of the slot (or 128-byte chunk) that was skipped. */
  slotAddress: number;
  /** Why it was skipped. */
  reason: "parse-failed" | "not-si5" | "no-siid" | "overrun";
  /** The raw bytes of the slot, hex encoded, so nothing is lost. */
  rawBytesHex: string;
}

export interface ReadoutBackupParseResult {
  records: ReadoutBackupRecord[];
  /** Non-empty slots that were not decoded. Never erase the station while this is non-empty. */
  skipped: SkippedBackupSlot[];
}

function bytesToHex(b: Uint8Array): string {
  let out = "";
  for (let i = 0; i < b.length; i++) out += b[i].toString(16).padStart(2, "0");
  return out;
}

/**
 * Parse a readout-station backup-memory buffer into card readout records.
 *
 * Slot layout from the captured pcap (see `docs/si-protocol/readout-backup/`):
 *
 *   - SI5: 1 block (0x80 bytes). No marker. Card image at slot offset 0.
 *   - SI8 / SI9: 2 blocks (0x100 bytes). Marker `ea ea ea ea` at slot bytes 4-7
 *     overwrites the card's clear record, which the card parsers know: `clearTime`
 *     is null, or a SIAC's second copy of it from block 3.
 *   - SI10 / SI11 / SIAC: 8 blocks (0x400 bytes). Same marker.
 *
 * Walker steps 0x80 bytes at a time so we hit every possible slot start.
 * For each candidate offset:
 *   - All `ee` → empty slot, skip 0x80.
 *   - Marker `ea ea ea ea` at bytes 4-7 → SI8+ slot. Peek SIID at bytes 25-27,
 *     resolve the card family, slot size = `readPlanOf(family).length * 128`. Slice
 *     and dispatch to `parseSI10CardData` (SI10/SI11/SIAC) or `parseSI8CardData`.
 *     Advance by `slotSize`.
 *   - Otherwise → candidate SI5 slot. Try `parseSI5CardData()` on the 128-byte
 *     chunk; on success, emit a record. Advance 0x80.
 *
 * Never throws — unparseable chunks are logged and skipped.
 */
export function parseReadoutBackupBuffer(
  buf: Uint8Array,
  baseAddr: number = 0x100,
  now?: Date,
): ReadoutBackupRecord[] {
  return parseReadoutBackupBufferDetailed(buf, baseAddr, now).records;
}

/**
 * Same walk as `parseReadoutBackupBuffer`, but also reports every non-empty
 * slot that could not be decoded (address + raw bytes). The caller must not
 * erase the station's flash while any slot was skipped: the erase would
 * destroy the only copy of a card that was never imported.
 */
export function parseReadoutBackupBufferDetailed(
  buf: Uint8Array,
  baseAddr: number = 0x100,
  now?: Date,
): ReadoutBackupParseResult {
  const records: ReadoutBackupRecord[] = [];
  const skipped: SkippedBackupSlot[] = [];
  const skip = (off: number, len: number, reason: SkippedBackupSlot["reason"]) => {
    skipped.push({
      slotAddress: baseAddr + off,
      reason,
      rawBytesHex: bytesToHex(buf.subarray(off, Math.min(off + len, buf.length))),
    });
  };
  const STEP = 0x80;
  let off = 0;
  while (off + STEP <= buf.length) {
    const chunk = buf.subarray(off, off + STEP);
    if (isEmptyBackupChunk(chunk)) {
      off += STEP;
      continue;
    }
    const isSi8PlusMarker =
      chunk[4] === 0xea && chunk[5] === 0xea &&
      chunk[6] === 0xea && chunk[7] === 0xea;
    if (isSi8PlusMarker) {
      // Resolve card type from SIID at slot bytes 25-27 (with byte 24 as series).
      const cnPrimary = (chunk[25] << 16) | (chunk[26] << 8) | chunk[27];
      const cn = cnPrimary === 0
        ? ((chunk[24] << 16) | (chunk[25] << 8) | chunk[26])
        : cnPrimary;
      if (cn === 0) {
        siLog(`ReadoutBackup @0x${(baseAddr + off).toString(16)}: SI8+ marker but no SIID, skipping`);
        skip(off, STEP, "no-siid");
        off += STEP;
        continue;
      }
      const cardType = cardTypeOfSeries(chunk[24], cn);
      const family = familyOfSeries(chunk[24], cn);
      // A card without a known layout: assume the largest slot.
      const slotBlocks = readPlanOf(family).length || 8;
      const slotSize = slotBlocks * 128;
      if (off + slotSize > buf.length) {
        console.warn(`[SI] ReadoutBackup @0x${(baseAddr + off).toString(16)}: slot would overrun buffer (need ${slotSize}, have ${buf.length - off}), skipping`);
        skip(off, STEP, "overrun");
        off += STEP;
        continue;
      }
      const slot = buf.subarray(off, off + slotSize);
      const blocks: Uint8Array[] = [];
      for (let b = 0; b < slotBlocks; b++) {
        blocks.push(slot.subarray(b * 128, (b + 1) * 128));
      }
      const card = family === "large"
        ? parseSI10CardData(blocks)
        : parseSI8CardData(blocks);
      if (card) {
        records.push({
          slotAddress: baseAddr + off,
          readAtRaw: new Uint8Array(slot.subarray(0, 4)),
          rawBytes: new Uint8Array(slot),
          card,
        });
      } else {
        console.warn(`[SI] ReadoutBackup @0x${(baseAddr + off).toString(16)}: SI8+ slot parser returned null for cardNo=${cn} (${cardType})`);
        skip(off, slotSize, "parse-failed");
      }
      off += slotSize;
    } else {
      // Try SI5: parse the 128-byte chunk and accept iff cardNumber > 0.
      // Anything that is not an SI8+ slot lands here, including owner text and
      // leftovers of a damaged slot. Accept only what a real SI5 image looks
      // like: punch pointer (byte 23) at most 37, series (byte 6) 0-4, and a
      // number in the SI5 range. Everything else is skipped, not filed as a card.
      if (chunk[23] > 37 || chunk[6] > 4) {
        siLog(`ReadoutBackup @0x${(baseAddr + off).toString(16)}: not an SI5 image, skipping`);
        skip(off, STEP, "not-si5");
        off += STEP;
        continue;
      }
      const card = parseSI5CardData([chunk], now);
      if (card && getCardType(card.cardNumber) === "SI5") {
        records.push({
          slotAddress: baseAddr + off,
          readAtRaw: new Uint8Array(chunk.subarray(0, 4)),
          rawBytes: new Uint8Array(chunk),
          card,
        });
      } else {
        skip(off, STEP, "not-si5");
      }
      off += STEP;
    }
  }
  // A partial tail (buffer length not a multiple of the step) is never
  // walked above; anything but erased flash (0xEE) in it is an undecoded slot.
  if (off < buf.length && !isEmptyBackupChunk(buf.subarray(off))) {
    siLog(`ReadoutBackup @0x${(baseAddr + off).toString(16)}: non-empty partial tail, skipping`);
    skip(off, buf.length - off, "overrun");
  }
  return { records, skipped };
}

/** True if every byte in the chunk is 0xEE (the empty-flash sentinel). */
function isEmptyBackupChunk(chunk: Uint8Array): boolean {
  for (let i = 0; i < chunk.length; i++) {
    if (chunk[i] !== 0xee) return false;
  }
  return true;
}

/** Get a human-readable label for a station mode */
export function stationModeLabel(mode: number): string {
  switch (mode) {
    case STATION_MODE.SIAC_SPECIAL: return "SIAC Special";
    case STATION_MODE.CONTROL: return "Control";
    case STATION_MODE.START: return "Start";
    case STATION_MODE.FINISH: return "Finish";
    case STATION_MODE.READOUT: return "Readout";
    case STATION_MODE.CLEAR_OLD: return "Clear (old)";
    case STATION_MODE.CLEAR: return "Clear";
    case STATION_MODE.CHECK: return "Check";
    case STATION_MODE.PRINTOUT: return "Printout";
    case STATION_MODE.START_TRIG: return "Start (trigger)";
    case STATION_MODE.FINISH_TRIG: return "Finish (trigger)";
    case STATION_MODE.BC_CONTROL: return "Beacon Control";
    case STATION_MODE.BC_START: return "Beacon Start";
    case STATION_MODE.BC_FINISH: return "Beacon Finish";
    case STATION_MODE.BC_READOUT: return "Beacon Readout";
    default: return `Unknown (0x${mode.toString(16)})`;
  }
}
