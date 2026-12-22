import { describe, it, expect } from "vitest";
import { STATION_FRAMES_PCAP } from "./fixtures/station-frames-pcap";
import {
  calculateCRC,
  buildCommand,
  buildReadCommand,
  buildOff,
  parseStationInfo,
  lookupModelName,
  deriveCapabilities,
  combineModeByte,
  isBeaconMode,
  resolveProgrammingMode,
  AUTOSEND_MODE,
  STATION_MODE,
  SYSVAL,
  extractFrame,
  parseCardDetection,
  parsePunchRecord,
  parsePunchSlot,
  parsePunchTime,
  parseDayOfWeek,
  parseSI5CardData,
  resolveSI5Times,
  parseSI8CardData,
  SI_CARD_LAYOUT,
  parseSI10CardData,
  parseSI10PersonalData,
  decodeCp850,
  parseTransmitRecord,
  getCardType,
  isDetectionCommand,
  isReadoutResponse,
  readPlanOf,
  CMD,
  STX,
  ETX,
  WAKEUP,
} from "../si-protocol";

// ─── Card Type Detection ───────────────────────────────────

describe("getCardType", () => {
  it("returns Unknown for invalid card numbers", () => {
    expect(getCardType(0)).toBe("Unknown");
    expect(getCardType(-1)).toBe("Unknown");
  });

  it("detects SI5 cards (1–499999)", () => {
    expect(getCardType(1)).toBe("SI5");
    expect(getCardType(250000)).toBe("SI5");
    expect(getCardType(499999)).toBe("SI5");
  });

  it("detects SI6 cards (500000–999999)", () => {
    expect(getCardType(500000)).toBe("SI6");
    expect(getCardType(750000)).toBe("SI6");
    expect(getCardType(999999)).toBe("SI6");
  });

  it("detects SI6 special range (2003001–2003400)", () => {
    expect(getCardType(2003001)).toBe("SI6");
    expect(getCardType(2003200)).toBe("SI6");
    expect(getCardType(2003400)).toBe("SI6");
  });

  it("detects SI9 cards (1000000–1999999)", () => {
    expect(getCardType(1000000)).toBe("SI9");
    expect(getCardType(1500000)).toBe("SI9");
    expect(getCardType(1999999)).toBe("SI9");
  });

  it("detects SI8 cards (2000001–2999999)", () => {
    expect(getCardType(2000001)).toBe("SI8");
    expect(getCardType(2220164)).toBe("SI8");
    expect(getCardType(2799999)).toBe("SI8");
  });

  it("detects pCard (4000000–4999999)", () => {
    expect(getCardType(4000000)).toBe("pCard");
    expect(getCardType(4500000)).toBe("pCard");
  });

  it("detects tCard (6000001–6999999)", () => {
    expect(getCardType(6000001)).toBe("tCard");
    expect(getCardType(6500000)).toBe("tCard");
  });

  it("detects SI10 cards (7000001–7999999)", () => {
    expect(getCardType(7000001)).toBe("SI10");
    expect(getCardType(7500000)).toBe("SI10");
  });

  it("detects SIAC cards (8M) and SI11 cards (9M)", () => {
    expect(getCardType(8000001)).toBe("SIAC");
    expect(getCardType(8506707)).toBe("SIAC");
    expect(getCardType(8999999)).toBe("SIAC");
    expect(getCardType(9000001)).toBe("SI11");
    expect(getCardType(9999999)).toBe("SI11");
  });

  it("detects ComCard (2.8–2.99M), fCard (14M) and the SI6* range", () => {
    expect(getCardType(2800000)).toBe("ComCard");
    expect(getCardType(2999999)).toBe("ComCard");
    expect(getCardType(14000001)).toBe("fCard");
    expect(getCardType(14999999)).toBe("fCard");
    expect(getCardType(16711680)).toBe("SI6");
    expect(getCardType(16777215)).toBe("SI6");
  });

  it("knows nothing about the gaps between the ranges", () => {
    for (const cn of [3000000, 5000000, 10000000, 15000000, 16711679, 16777216]) {
      expect(getCardType(cn)).toBe("Unknown");
    }
  });
});

describe("readPlanOf", () => {
  it("lists the blocks each card family is read in", () => {
    expect(readPlanOf("si5")).toEqual([0]);
    expect(readPlanOf("si6")).toEqual([0, 6, 7, 2, 3, 4, 5]);
    expect(readPlanOf("small")).toEqual([0, 1]);
    expect(readPlanOf("large")).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(readPlanOf("unsupported")).toEqual([]);
  });
});

// ─── CRC Calculation ───────────────────────────────────────

describe("calculateCRC", () => {
  it("returns 0 for empty/short data", () => {
    expect(calculateCRC(new Uint8Array([]))).toBe(0);
    expect(calculateCRC(new Uint8Array([0x42]))).toBe(0);
  });

  it("returns the two-byte value for 2-byte input", () => {
    const data = new Uint8Array([0xEF, 0x01]);
    expect(calculateCRC(data)).toBe(0xef01);
  });

  it("calculates CRC for a known command (0xEF read block 0)", () => {
    // CMD=0xEF, LEN=0x01, DATA=0x00
    const data = new Uint8Array([0xef, 0x01, 0x00]);
    const crc = calculateCRC(data);
    // This CRC must be consistent (deterministic)
    expect(crc).toBeGreaterThan(0);
    expect(crc).toBeLessThanOrEqual(0xffff);

    // Verify the frame we build has the same CRC
    const frame = buildCommand(CMD.SI8_READ, [0]);
    const crcHigh = frame[frame.length - 3];
    const crcLow = frame[frame.length - 2];
    expect((crcHigh << 8) | crcLow).toBe(crc);
  });

  it("calculates different CRC for different data", () => {
    const crc1 = calculateCRC(new Uint8Array([0xef, 0x01, 0x00]));
    const crc2 = calculateCRC(new Uint8Array([0xef, 0x01, 0x01]));
    expect(crc1).not.toBe(crc2);
  });
});

// ─── Frame Building ────────────────────────────────────────

describe("buildCommand", () => {
  it("builds a frame with WAKEUP + STX + CMD + LEN + CRC + ETX", () => {
    const frame = buildCommand(CMD.SI8_READ, [0]);
    // WAKEUP(1) + STX(1) + CMD(1) + LEN(1) + DATA(1) + CRC(2) + ETX(1) = 8
    expect(frame.length).toBe(8);
    expect(frame[0]).toBe(WAKEUP);
    expect(frame[1]).toBe(STX);
    expect(frame[2]).toBe(CMD.SI8_READ);
    expect(frame[3]).toBe(1); // length
    expect(frame[4]).toBe(0); // block 0
    expect(frame[frame.length - 1]).toBe(ETX);
  });

  it("builds a frame with no params", () => {
    const frame = buildCommand(0x83, []);
    expect(frame.length).toBe(7);
    expect(frame[3]).toBe(0); // length = 0
    expect(frame[frame.length - 1]).toBe(ETX);
  });

  it("builds frames that pass CRC validation", () => {
    const frame = buildCommand(CMD.SI8_READ, [0]);
    // Extract and verify CRC — the CRC data is CMD + LEN + PARAMS
    const fullCrcData = frame.slice(2, 5); // 0xEF, 0x01, 0x00
    const calcCrc = calculateCRC(fullCrcData);
    const frameCrc = (frame[5] << 8) | frame[6];
    expect(calcCrc).toBe(frameCrc);
  });
});

describe("buildReadCommand", () => {
  it("uses 0xEF for SI8 cards", () => {
    const frame = buildReadCommand("SI8", 0);
    expect(frame[2]).toBe(CMD.SI8_READ);
  });

  it("uses 0xB1 for SI5 cards", () => {
    const frame = buildReadCommand("SI5", 0);
    expect(frame[2]).toBe(CMD.SI5_READ);
  });

  it("uses 0xE1 for SI6 cards", () => {
    const frame = buildReadCommand("SI6", 0);
    expect(frame[2]).toBe(CMD.SI6_READ);
  });

  it("uses 0xEF for SIAC cards", () => {
    const frame = buildReadCommand("SIAC", 0);
    expect(frame[2]).toBe(CMD.SI8_READ);
  });
});

// ─── Station SYS_VAL Parsing ───────────────────────────────

describe("parseStationInfo", () => {
  function makeSysValResponse(): Uint8Array {
    const data = new Uint8Array(3 + 0x80);
    // 3-byte prefix: [0x00, station_id, echoed_offset]
    data[0] = 0x00;
    data[1] = 0x7d;
    data[2] = 0x00;
    const P = 3;

    // Serial: 123456 (0x0001E240)
    data[P + SYSVAL.SERIAL_NO] = 0x00;
    data[P + SYSVAL.SERIAL_NO + 1] = 0x01;
    data[P + SYSVAL.SERIAL_NO + 2] = 0xe2;
    data[P + SYSVAL.SERIAL_NO + 3] = 0x40;

    // SRR bit enabled
    data[P + SYSVAL.SRR_CFG] = 0x01;

    // Firmware "657"
    data[P + SYSVAL.FIRMWARE] = "6".charCodeAt(0);
    data[P + SYSVAL.FIRMWARE + 1] = "5".charCodeAt(0);
    data[P + SYSVAL.FIRMWARE + 2] = "7".charCodeAt(0);

    // MODEL_ID: BSF8
    data[P + SYSVAL.MODEL_ID] = 0x81;
    data[P + SYSVAL.MODEL_ID + 1] = 0x98;

    // Mem size
    data[P + SYSVAL.MEM_SIZE] = 128;

    // Battery voltage raw 0xAFC0 ≈ 3.43V
    data[P + SYSVAL.BAT_VOLT] = 0xaf;
    data[P + SYSVAL.BAT_VOLT + 1] = 0xc0;

    // Battery cap 1600 mAh
    data[P + SYSVAL.BAT_CAP] = 0x06;
    data[P + SYSVAL.BAT_CAP + 1] = 0x40;

    // Backup pointer = 0x000120 => 4 records
    data[P + SYSVAL.BACKUP_PTR_HI] = 0x00;
    data[P + SYSVAL.BACKUP_PTR_HI + 1] = 0x00;
    data[P + SYSVAL.BACKUP_PTR_LO] = 0x01;
    data[P + SYSVAL.BACKUP_PTR_LO + 1] = 0x20;

    // Mode + code
    data[P + SYSVAL.MODE] = 0x02;
    data[P + SYSVAL.STATION_CODE] = 0x1f; // 31
    data[P + SYSVAL.FEEDBACK] = 0x00;

    return data;
  }

  it("parses known model id and derived capabilities", () => {
    const data = makeSysValResponse();
    const info = parseStationInfo(data);
    expect(info).not.toBeNull();
    expect(info!.serialNo).toBe(123456);
    expect(info!.firmwareVersion).toBe("657");
    expect(info!.modelId).toBe(0x8198);
    expect(info!.modelName).toBe("BSF8");
    expect(info!.capabilities).toEqual({
      airPlus: false,
      srrHardware: false,
      printer: false,
    });
    expect(info!.batteryVoltage).toBeCloseTo(3.43, 2);
    expect(info!.backupCount).toBe(4);
  });

  it("maps BSF9 model id 0x819E", () => {
    const data = makeSysValResponse();
    const P = 3;
    data[P + SYSVAL.MODEL_ID] = 0x81;
    data[P + SYSVAL.MODEL_ID + 1] = 0x9e;
    const info = parseStationInfo(data);
    expect(info).not.toBeNull();
    expect(info!.modelId).toBe(0x819e);
    expect(info!.modelName).toBe("BSF9");
  });

  it("keeps unknown model ids as hex strings", () => {
    const data = makeSysValResponse();
    const P = 3;
    data[P + SYSVAL.MODEL_ID] = 0xab;
    data[P + SYSVAL.MODEL_ID + 1] = 0xcd;
    const info = parseStationInfo(data);
    expect(info).not.toBeNull();
    expect(info!.modelId).toBe(0xabcd);
    expect(info!.modelName).toBe("0xabcd");
  });

  it("parses the observed stale voltage sentinel 0x9999 as ~3.00V", () => {
    const data = makeSysValResponse();
    const P = 3;
    data[P + SYSVAL.BAT_VOLT] = 0x99;
    data[P + SYSVAL.BAT_VOLT + 1] = 0x99;
    const info = parseStationInfo(data);
    expect(info).not.toBeNull();
    expect(info!.batteryVoltage).toBeCloseTo(3.0, 2);
  });
});

describe("lookupModelName / deriveCapabilities", () => {
  it("returns lookup names and fallback hex", () => {
    expect(lookupModelName(0x9d9a)).toBe("BS11-BL");
    expect(lookupModelName(0x9198)).toBe("BSM8-SRR");
    expect(lookupModelName(0x1234)).toBe("0x1234");
  });

  it("derives AIR+/SRR/printer capabilities from model names", () => {
    expect(deriveCapabilities("BS11-BL")).toEqual({
      airPlus: true,
      srrHardware: false,
      printer: false,
    });
    expect(deriveCapabilities("BSM8-SRR")).toEqual({
      airPlus: false,
      srrHardware: true,
      printer: false,
    });
    expect(deriveCapabilities("BS8-P")).toEqual({
      airPlus: false,
      srrHardware: false,
      printer: true,
    });
  });
});

// ─── Frame Parsing ─────────────────────────────────────────

describe("extractFrame", () => {
  it("returns null for empty buffer", () => {
    expect(extractFrame(new Uint8Array([]))).toBeNull();
  });

  it("returns null for buffer without STX", () => {
    expect(extractFrame(new Uint8Array([0x00, 0x01, 0x02]))).toBeNull();
    // Actually 0x02 IS STX, but not enough data after it
  });

  it("returns null for incomplete frame", () => {
    // STX + CMD + LEN but not enough data
    expect(extractFrame(new Uint8Array([STX, 0xe8, 0x06]))).toBeNull();
  });

  it("parses a valid BSF8 frame", () => {
    // Build a known frame and parse it
    const cmd = buildCommand(CMD.SI8_READ, [0]);
    // Strip the WAKEUP prefix (extractFrame looks for STX)
    const frameBytes = cmd.slice(1); // Remove WAKEUP
    const result = extractFrame(frameBytes);
    expect(result).not.toBeNull();
    expect(result!.frame.cmd).toBe(CMD.SI8_READ);
    expect(result!.frame.data.length).toBe(1);
    expect(result!.frame.data[0]).toBe(0);
    expect(result!.frame.crcValid).toBe(true);
  });

  it("skips garbage bytes before STX", () => {
    const cmd = buildCommand(CMD.SI8_READ, [0]);
    const withGarbage = new Uint8Array([0xff, 0x00, 0x42, ...cmd.slice(1)]);
    const result = extractFrame(withGarbage);
    expect(result).not.toBeNull();
    expect(result!.frame.cmd).toBe(CMD.SI8_READ);
  });

  it("returns remaining bytes after the frame", () => {
    const cmd = buildCommand(CMD.SI8_READ, [0]);
    const trailing = new Uint8Array([0xAA, 0xBB]);
    const combined = new Uint8Array([...cmd.slice(1), ...trailing]);
    const result = extractFrame(combined);
    expect(result).not.toBeNull();
    expect(result!.remaining.length).toBe(2);
    expect(result!.remaining[0]).toBe(0xaa);
  });

  it("extracts multiple frames sequentially", () => {
    const cmd1 = buildCommand(CMD.SI8_READ, [0]);
    const cmd2 = buildCommand(CMD.SI8_READ, [1]);
    const combined = new Uint8Array([...cmd1.slice(1), ...cmd2.slice(1)]);

    const r1 = extractFrame(combined);
    expect(r1).not.toBeNull();
    expect(r1!.frame.data[0]).toBe(0);

    const r2 = extractFrame(r1!.remaining);
    expect(r2).not.toBeNull();
    expect(r2!.frame.data[0]).toBe(1);
  });

  it("handles extended protocol frames (with FF marker)", () => {
    // STX + FF + CMD + LEN + DATA + CRC(2)
    const cmd = 0xe8;
    const data = new Uint8Array([0x00, 0x7d, 0x02, 0x21, 0xe0, 0x84]);
    const crcInput = new Uint8Array([cmd, data.length, ...data]);
    const crc = calculateCRC(crcInput);

    const frame = new Uint8Array([
      STX, 0xff, cmd, data.length, ...data,
      (crc >> 8) & 0xff, crc & 0xff, ETX,
    ]);

    const result = extractFrame(frame);
    expect(result).not.toBeNull();
    expect(result!.frame.cmd).toBe(cmd);
    expect(result!.frame.isExtended).toBe(true);
    expect(result!.frame.crcValid).toBe(true);
    expect(result!.frame.data.length).toBe(6);
  });
});

// ─── Card Detection Parsing ────────────────────────────────

describe("parseCardDetection", () => {
  it("parses SI8 detection (0xE8) with 6-byte data", () => {
    // Station 125, SI8 card 2,220,164
    // 0x21E084 = 2,220,164
    const data = new Uint8Array([0x00, 0x7d, 0x02, 0x21, 0xe0, 0x84]);
    const result = parseCardDetection(CMD.SI8_DETECTED, data);
    expect(result).not.toBeNull();
    expect(result!.cardNumber).toBe(2220164);
    expect(result!.cardType).toBe("SI8");
  });

  it("parses SIAC detection via SI8 command", () => {
    // Station 125, SIAC card 8,506,707
    // 0x81CD53 = 8,506,707
    const data = new Uint8Array([0x00, 0x7d, 0x0f, 0x81, 0xcd, 0x53]);
    const result = parseCardDetection(CMD.SI8_DETECTED, data);
    expect(result).not.toBeNull();
    expect(result!.cardNumber).toBe(8506707);
    expect(result!.cardType).toBe("SIAC");
  });

  it("parses SI5 detection with series byte (legacy)", () => {
    // Card number 12345 with series 2 → 212345
    const data = new Uint8Array([0x30, 0x39, 0x02]); // 12345 = 0x3039
    const result = parseCardDetection(CMD.SI5_DETECTED, data);
    expect(result).not.toBeNull();
    expect(result!.cardNumber).toBe(212345);
    expect(result!.cardType).toBe("SI5");
  });

  it("parses SI5 detection in extended protocol (real card 209604)", () => {
    // Real data: station 125, card 209604 = series(2) * 100000 + 9604(0x2584)
    const data = new Uint8Array([0x00, 0x7d, 0x00, 0x02, 0x25, 0x84]);
    const result = parseCardDetection(CMD.SI5_DETECTED, data);
    expect(result).not.toBeNull();
    expect(result!.cardNumber).toBe(209604);
    expect(result!.cardType).toBe("SI5");
  });

  it("parses SI5 detection in extended protocol (real card 452242)", () => {
    // Real data: station 125, card 452242 = series(4) * 100000 + 52242(0xCC12)
    const data = new Uint8Array([0x00, 0x7d, 0x00, 0x04, 0xcc, 0x12]);
    const result = parseCardDetection(CMD.SI5_DETECTED, data);
    expect(result).not.toBeNull();
    expect(result!.cardNumber).toBe(452242);
    expect(result!.cardType).toBe("SI5");
  });

  it("parses SI5 detection in extended protocol with series 1 (low card)", () => {
    // Station 125, series=1, card 50000 (0xC350) → just 50000 (no multiply)
    const data = new Uint8Array([0x00, 0x7d, 0x00, 0x01, 0xc3, 0x50]);
    const result = parseCardDetection(CMD.SI5_DETECTED, data);
    expect(result).not.toBeNull();
    expect(result!.cardNumber).toBe(50000);
    expect(result!.cardType).toBe("SI5");
  });

  const e8 = (series: number, cn: number) =>
    parseCardDetection(
      CMD.SI8_DETECTED,
      new Uint8Array([0x00, 0x7d, series, (cn >> 16) & 0xff, (cn >> 8) & 0xff, cn & 0xff]),
    );

  it.each([
    [1, 1234567, "SI9", "small"],
    [2, 2220164, "SI8", "small"],
    [2, 2850000, "ComCard", "small"],
    [2, 5000000, "SI8", "small"], // number outside every range: the series decides
    [4, 4123456, "pCard", "small"],
    [6, 6123456, "tCard", "small"],
    [14, 14000123, "fCard", "unsupported"],
    [15, 7123456, "SI10", "large"],
    [15, 8506707, "SIAC", "large"],
    [15, 9000123, "SI11", "large"],
    [15, 3000000, "SIAC", "large"],
    [0x32, 2220164, "SI8", "small"], // high nibble ignored
    [0, 2220164, "SI8", "small"], // unknown series: by number
    [9, 8506707, "SIAC", "large"],
    [9, 3000000, "Unknown", "unsupported"],
  ])("0xE8 with series %i and number %i is %s (%s)", (series, cn, cardType, family) => {
    expect(e8(series, cn)).toEqual({ cardNumber: cn, cardType, family, series });
  });

  it.each([500671, 2003100, 16711700, 1234567])("0xE6 with number %i is an SI6", (cn) => {
    const data = new Uint8Array([0x00, 0x7d, 0x00, (cn >> 16) & 0xff, (cn >> 8) & 0xff, cn & 0xff]);
    expect(parseCardDetection(CMD.SI6_DETECTED, data)).toEqual({ cardNumber: cn, cardType: "SI6", family: "si6" });
  });

  it("0xE5 is an SI5 whatever its number", () => {
    const data = new Uint8Array([0x00, 0x7d, 0x00, 0x05, 0x30, 0x39]);
    expect(parseCardDetection(CMD.SI5_DETECTED, data)).toEqual({ cardNumber: 512345, cardType: "SI5", family: "si5" });
  });

  it("returns null for unknown command", () => {
    const data = new Uint8Array([0x00, 0x00, 0x00, 0x00]);
    expect(parseCardDetection(0x99, data)).toBeNull();
  });

  it("returns null for too-short data", () => {
    expect(parseCardDetection(CMD.SI8_DETECTED, new Uint8Array([0x00]))).toBeNull();
  });
});

// ─── Punch Time Parsing ────────────────────────────────────

describe("parsePunchTime", () => {
  it("parses AM time (no PM flag)", () => {
    // 60 seconds = 0x003C, PTD byte has bit 0 = 0 (AM)
    // Format: PTD(1) + CN(1) + PTH(1) + PTL(1), parsePunchTime reads at offset 2
    const data = new Uint8Array([0x00, 0x00, 0x00, 0x3c]);
    expect(parsePunchTime(data, 2)).toBe(60);
  });

  it("parses large AM time (10:00:00 = 36000 seconds)", () => {
    // 36000 = 0x8CA0, PTD byte has bit 0 = 0 (AM)
    const data = new Uint8Array([0x00, 0x00, 0x8c, 0xa0]);
    expect(parsePunchTime(data, 2)).toBe(36000);
  });

  it("parses PM time (adds 12 hours)", () => {
    // PM flag is bit 0 of the PTD byte (2 positions before time bytes)
    // PTD = 0x01 (PM), CN = 0x00, Time = 3600 (1:00:00 PM → 46800 seconds)
    const data = new Uint8Array([0x01, 0x00, 0x0e, 0x10]);
    expect(parsePunchTime(data, 2)).toBe(3600 + 43200);
  });

  it("returns null for NO_TIME (0xEEEE)", () => {
    const data = new Uint8Array([0xee, 0xee]);
    expect(parsePunchTime(data, 0)).toBeNull();
  });

  it("returns null when offset is out of bounds", () => {
    const data = new Uint8Array([0x00]);
    expect(parsePunchTime(data, 0)).toBeNull();
  });
});

// ─── Punch Record Parsing ──────────────────────────────────

describe("parsePunchRecord", () => {
  it("parses a 4-byte punch record", () => {
    // PTD=0x00, CN=0x1F (control 31), time 0x00 0x3C = 60 sec
    const data = new Uint8Array([0x00, 0x1f, 0x00, 0x3c]);
    const result = parsePunchRecord(data, 0);
    expect(result).not.toBeNull();
    expect(result!.controlCode).toBe(31);
    expect(result!.time).toBe(60);
  });

  it("handles PTD high bits for station codes > 255", () => {
    // PTD=0x40 (bit 6 set), CN=0x1F → station = (0x40 & 0xC0) << 2 | 0x1F = 0x100 | 0x1F = 287
    const data = new Uint8Array([0x40, 0x1f, 0x00, 0x3c]);
    const result = parsePunchRecord(data, 0);
    expect(result).not.toBeNull();
    expect(result!.controlCode).toBe(287);
  });

  it("returns null for zero control code", () => {
    const data = new Uint8Array([0x00, 0x00, 0x00, 0x3c]);
    expect(parsePunchRecord(data, 0)).toBeNull();
  });

  it("returns null for too-short data", () => {
    expect(parsePunchRecord(new Uint8Array([0x00, 0x1f]), 0)).toBeNull();
  });
});

// ─── SI8 Card Data Parsing ─────────────────────────────────

// ─── SI5 Card Readout Parsing ──────────────────────────────

describe("parseSI5CardData", () => {
  function makeSI5Block(options: {
    cardNumber?: number;
    series?: number;
    punchCount?: number;
    startTime?: [number, number];
    finishTime?: [number, number];
    checkTime?: [number, number];
    punches?: Array<{ code: number; timeH: number; timeL: number }>;
  }): Uint8Array {
    const d = new Uint8Array(128);
    d.fill(0xee); // Fill with 0xEE (empty marker)

    // Card number at bytes 4-5 (big-endian)
    const cn = options.cardNumber ?? 12345;
    d[4] = (cn >> 8) & 0xff;
    d[5] = cn & 0xff;
    // Series at byte 6
    d[6] = options.series ?? 0;

    // Start time at 19-20
    if (options.startTime) {
      d[19] = options.startTime[0];
      d[20] = options.startTime[1];
    }
    // Finish time at 21-22
    if (options.finishTime) {
      d[21] = options.finishTime[0];
      d[22] = options.finishTime[1];
    }
    // Punch counter at 23 (actual count + 1)
    const pc = options.punchCount ?? options.punches?.length ?? 0;
    d[23] = pc > 0 ? pc + 1 : 0;

    // Check time at 25-26
    if (options.checkTime) {
      d[25] = options.checkTime[0];
      d[26] = options.checkTime[1];
    }

    // Punch records: 6 blocks of 16 bytes starting at offset 32
    // Each block: byte 0 = overflow code, then 5 × 3-byte punches
    if (options.punches) {
      for (let k = 0; k < Math.min(options.punches.length, 30); k++) {
        const p = options.punches[k];
        const block = Math.floor(k / 5);
        const slot = k % 5;
        const base = 32 + block * 16 + 1 + slot * 3;
        d[base] = p.code;
        d[base + 1] = p.timeH;
        d[base + 2] = p.timeL;
      }
    }

    return d;
  }

  it("returns null for empty blocks", () => {
    expect(parseSI5CardData([])).toBeNull();
  });

  it("returns null for too-short data", () => {
    expect(parseSI5CardData([new Uint8Array(64)])).toBeNull();
  });

  it("parses card number (low range, no series)", () => {
    const block = makeSI5Block({ cardNumber: 31337, series: 0 });
    const result = parseSI5CardData([block]);
    expect(result).not.toBeNull();
    expect(result!.cardNumber).toBe(31337);
    expect(result!.cardType).toBe("SI5");
  });

  it("parses card number with series byte", () => {
    // Card 212345: series=2, raw=12345
    const block = makeSI5Block({ cardNumber: 12345, series: 2 });
    const result = parseSI5CardData([block]);
    expect(result).not.toBeNull();
    expect(result!.cardNumber).toBe(212345);
  });

  it("parses card number with series=1 as raw number", () => {
    const block = makeSI5Block({ cardNumber: 50000, series: 1 });
    const result = parseSI5CardData([block]);
    expect(result).not.toBeNull();
    expect(result!.cardNumber).toBe(50000);
  });

  // Use a morning clock for raw-value tests so 12h resolution doesn't shift them
  const morning = new Date(2026, 2, 10, 2, 0, 0);

  it("parses check, start, and finish times", () => {
    // Check: 3600s = 0x0E10, Start: 3660s = 0x0E4C, Finish: 5400s = 0x1518
    const block = makeSI5Block({
      checkTime: [0x0e, 0x10],
      startTime: [0x0e, 0x4c],
      finishTime: [0x15, 0x18],
    });
    const result = parseSI5CardData([block], morning);
    expect(result).not.toBeNull();
    expect(result!.checkTime).toBe(3600);
    expect(result!.startTime).toBe(3660);
    expect(result!.finishTime).toBe(5400);
    expect(result!.clearTime).toBeNull();
  });

  it("returns null times for 0xEEEE", () => {
    const block = makeSI5Block({});
    // Default fill is 0xEE, so all times should be null
    const result = parseSI5CardData([block], morning);
    expect(result).not.toBeNull();
    expect(result!.checkTime).toBeNull();
    expect(result!.startTime).toBeNull();
    expect(result!.finishTime).toBeNull();
  });

  it("parses punch records", () => {
    const punches = [
      { code: 31, timeH: 0x0e, timeL: 0x60 }, // control 31, 3680s
      { code: 32, timeH: 0x0f, timeL: 0x00 }, // control 32, 3840s
      { code: 33, timeH: 0x0f, timeL: 0xa0 }, // control 33, 4000s
    ];
    const block = makeSI5Block({ punches });
    const result = parseSI5CardData([block], morning);
    expect(result).not.toBeNull();
    expect(result!.punchCount).toBe(3);
    expect(result!.punches).toHaveLength(3);
    expect(result!.punches[0]).toEqual({ controlCode: 31, time: 3680 });
    expect(result!.punches[1]).toEqual({ controlCode: 32, time: 3840 });
    expect(result!.punches[2]).toEqual({ controlCode: 33, time: 4000 });
  });

  it("parses punches across multiple SI5 blocks", () => {
    // 7 punches should span 2 internal blocks (5 in first, 2 in second)
    const punches = [];
    for (let i = 0; i < 7; i++) {
      punches.push({ code: 31 + i, timeH: 0x0e, timeL: 0x10 + i });
    }
    const block = makeSI5Block({ punches });
    const result = parseSI5CardData([block], morning);
    expect(result).not.toBeNull();
    expect(result!.punchCount).toBe(7);
    expect(result!.punches).toHaveLength(7);
    expect(result!.punches[5].controlCode).toBe(36);
    expect(result!.punches[6].controlCode).toBe(37);
  });

  it.each([
    [0x00, 0, "pointer-erased"],
    [0x01, 0, undefined],
    [0x25, 36, undefined],
    [0x26, 36, "pointer-out-of-range"],
    [0xee, 0, "pointer-erased"],
    [0xff, 0, "pointer-erased"],
  ])("punch pointer 0x%s gives %i punches, warning %s", (pointer, count, warning) => {
    const punches = Array.from({ length: 30 }, (_, i) => ({ code: 31 + i, timeH: 0x10, timeL: i }));
    const d = makeSI5Block({ cardNumber: 12345, punches });
    for (let k = 0; k < 6; k++) d[32 + k * 16] = 70 + k; // code-only punches 31-36
    d[23] = pointer;
    const result = parseSI5CardData([d])!;
    expect(result.punchCount).toBe(count);
    expect(result.punches).toHaveLength(count);
    expect(result.warnings).toEqual(warning ? [warning] : undefined);
  });

  it("handles maximum 30 timed punches", () => {
    const punches = [];
    for (let i = 0; i < 30; i++) {
      punches.push({ code: 31 + (i % 200), timeH: 0x0e, timeL: i });
    }
    const block = makeSI5Block({ punches });
    const result = parseSI5CardData([block], morning);
    expect(result).not.toBeNull();
    expect(result!.punchCount).toBe(30);
    expect(result!.punches).toHaveLength(30);
  });

  it("handles zero punches", () => {
    const block = makeSI5Block({ punchCount: 0 });
    // punchCount 0 → rc = 0
    block[23] = 0;
    const result = parseSI5CardData([block]);
    expect(result).not.toBeNull();
    expect(result!.punchCount).toBe(0);
    expect(result!.punches).toHaveLength(0);
  });
});

// ─── SI5 12-hour Time Resolution ───────────────────────────

describe("resolveSI5Times", () => {
  function makeReadout(opts: {
    checkTime?: number | null;
    startTime?: number | null;
    finishTime?: number | null;
    punches?: Array<{ controlCode: number; time: number }>;
  }) {
    return {
      cardNumber: 12345,
      cardType: "SI5" as const,
      checkTime: opts.checkTime ?? null,
      startTime: opts.startTime ?? null,
      finishTime: opts.finishTime ?? null,
      clearTime: null,
      punches: opts.punches ?? [],
      punchCount: opts.punches?.length ?? 0,
    };
  }

  // Helper: create a Date at a specific hour:minute
  function clockAt(hour: number, minute = 0): Date {
    const d = new Date(2026, 2, 10, hour, minute, 0);
    return d;
  }

  it("keeps AM times when current time is AM", () => {
    // It's 10:30, check at 09:00 (32400s), start at 09:15 (33300s)
    const r = makeReadout({ checkTime: 32400, startTime: 33300 });
    resolveSI5Times(r, clockAt(10, 30));
    expect(r.checkTime).toBe(32400);  // 09:00
    expect(r.startTime).toBe(33300);  // 09:15
  });

  it("shifts to PM when current time is PM", () => {
    // It's 14:30 (52200s). Card has check=32400 (09:00 or 21:00), start=33300 (09:15 or 21:15)
    // 09:00 is closer to 14:30 than 21:00 → stays AM? No:
    // |52200-32400|=19800 vs |52200-75600|=23400 → AM wins for check
    // But for a real PM event: check at 12:05 = 43500 → stored as 43500-43200 = 300
    // |52200-300|=51900 vs |52200-43500|=8700 → PM wins ✓
    const r = makeReadout({ checkTime: 300, startTime: 900 });
    resolveSI5Times(r, clockAt(14, 30));
    expect(r.checkTime).toBe(43500);   // 12:05
    expect(r.startTime).toBe(44100);   // 12:15
  });

  it("cascades across noon boundary", () => {
    // Event starts at 11:00 AM, runner punches through noon
    // It's 13:00. Check at 10:50 (39000), start at 11:00 (39600)
    // Punch at 11:30 (41400), punch at 12:15 (stored as 900, i.e. 12:15-12:00=900)
    // Finish at 12:45 (stored as 2700)
    const r = makeReadout({
      checkTime: 39000,
      startTime: 39600,
      finishTime: 2700,
      punches: [
        { controlCode: 31, time: 41400 },
        { controlCode: 32, time: 900 },
      ],
    });
    resolveSI5Times(r, clockAt(13, 0));
    expect(r.checkTime).toBe(39000);   // 10:50 AM
    expect(r.startTime).toBe(39600);   // 11:00 AM
    expect(r.punches[0].time).toBe(41400);  // 11:30 AM
    expect(r.punches[1].time).toBe(44100);  // 12:15 PM (900 + 43200)
    expect(r.finishTime).toBe(45900);       // 12:45 PM (2700 + 43200)
  });

  it("handles all-PM times", () => {
    // It's 15:00. Check at 12:30 (stored 1800), start at 12:45 (stored 2700)
    // Finish at 14:30 (stored 4800+43200=... no, stored as 14:30-12:00=9000... wait)
    // 14:30 = 52200s since midnight. 52200 % 43200 = 9000.
    // So card stores 9000 for 14:30.
    const r = makeReadout({
      checkTime: 1800,   // 12:30 stored as 1800
      startTime: 2700,   // 12:45
      finishTime: 9000,  // 14:30
      punches: [
        { controlCode: 31, time: 5400 },  // 13:30
        { controlCode: 32, time: 7200 },  // 14:00
      ],
    });
    resolveSI5Times(r, clockAt(15, 0));
    expect(r.checkTime).toBe(45000);   // 12:30 PM
    expect(r.startTime).toBe(45900);   // 12:45 PM
    expect(r.punches[0].time).toBe(48600);  // 13:30
    expect(r.punches[1].time).toBe(50400);  // 14:00
    expect(r.finishTime).toBe(52200);       // 14:30
  });

  it("handles null times gracefully", () => {
    const r = makeReadout({
      checkTime: null,
      startTime: 39600,  // 11:00
      finishTime: 41400, // 11:30
    });
    resolveSI5Times(r, clockAt(11, 45));
    expect(r.checkTime).toBeNull();
    expect(r.startTime).toBe(39600);
    expect(r.finishTime).toBe(41400);
  });
});

/**
 * Build the 256-byte (2 x 128) memory image of an SI8/SI9/pCard/tCard and
 * return it as two readout blocks. Layout per docs/si-protocol/card-layouts.md:
 * header in block 0, owner area up to the first punch slot, 4-byte punch slots.
 * SI8 is captured (readout-backup fixture); SI9 and pCard are "built per MeOS
 * layout, not captured".
 */
const SMALL_LAYOUT: Record<string, { series: number; first: number; max: number; cn: number }> = {
  SI9: { series: 1, first: 56, max: 50, cn: 1234567 },
  SI8: { series: 2, first: 136, max: 30, cn: 2220164 },
  pCard: { series: 4, first: 176, max: 20, cn: 4123456 },
};

type SlotSpec = { ptd?: number; cn: number; time: number | null } | "blank" | "zero";

function makeCardImage(options: {
  kind?: "SI9" | "SI8" | "pCard";
  cardNumber?: number;
  counter?: number;
  /** Slots written from the first punch position, in card order. */
  slots?: SlotSpec[];
  header?: { check?: number; start?: number; finish?: number; finishPtd?: number; checkPtd?: number };
  /** Fill the owner area (byte 32 .. first punch) with ASCII text. */
  fillOwner?: boolean;
  /** Raw writes at absolute image offsets (for stale data tests). */
  raw?: Array<[number, number[]]>;
}): Uint8Array[] {
  const kind = options.kind ?? "SI8";
  const L = SMALL_LAYOUT[kind];
  const img = new Uint8Array(256);
  img.fill(0xee, 4, 8); // clear station unreadable in backup, as in the capture
  const cn = options.cardNumber ?? L.cn;
  img[22] = options.counter ?? options.slots?.length ?? 0;
  img[24] = L.series;
  img[25] = (cn >> 16) & 0xff;
  img[26] = (cn >> 8) & 0xff;
  img[27] = cn & 0xff;
  const putTime = (off: number, secs: number | undefined, ptd = 0) => {
    if (secs === undefined) {
      img[off] = 0;
      img[off + 2] = 0xee;
      img[off + 3] = 0xee;
      return;
    }
    img[off] = ptd | (secs >= 43200 ? 1 : 0);
    const s = secs % 43200;
    img[off + 2] = s >> 8;
    img[off + 3] = s & 0xff;
  };
  putTime(8, options.header?.check, options.header?.checkPtd);
  putTime(12, options.header?.start);
  putTime(16, options.header?.finish, options.header?.finishPtd);
  if (options.fillOwner) {
    for (let i = 32; i < L.first; i++) img[i] = 0x41 + (i % 26); // ASCII letters
  }
  (options.slots ?? []).forEach((slot, k) => {
    const off = L.first + k * 4;
    if (off + 4 > 256) throw new Error("slot beyond image");
    if (slot === "blank") img.fill(0xee, off, off + 4);
    else if (slot === "zero") img.fill(0x00, off, off + 4);
    else {
      const secs = slot.time;
      img[off] = (slot.ptd ?? 0) | (secs !== null && secs >= 43200 ? 1 : 0);
      img[off + 1] = slot.cn;
      if (secs === null) {
        img[off + 2] = 0xee;
        img[off + 3] = 0xee;
      } else {
        const s = secs % 43200;
        img[off + 2] = s >> 8;
        img[off + 3] = s & 0xff;
      }
    }
  });
  for (const [off, bytes] of options.raw ?? []) bytes.forEach((v, i) => (img[off + i] = v));
  return [img.slice(0, 128), img.slice(128, 256)];
}

describe("SI_CARD_LAYOUT", () => {
  it("pins the first punch offset, record size and capacity per series", () => {
    expect(SI_CARD_LAYOUT[1]).toEqual({ firstPunch: 56, recordSize: 4, maxPunches: 50 });
    expect(SI_CARD_LAYOUT[2]).toEqual({ firstPunch: 136, recordSize: 4, maxPunches: 30 });
    expect(SI_CARD_LAYOUT[4]).toEqual({ firstPunch: 176, recordSize: 4, maxPunches: 20 });
    expect(SI_CARD_LAYOUT[15]).toEqual({ firstPunch: 512, recordSize: 4, maxPunches: 128 });
    expect(SI_CARD_LAYOUT[6]).toEqual({ firstPunch: 56, recordSize: 8, maxPunches: 25 });
    // Each small layout ends exactly at the 256-byte image.
    for (const s of [1, 2, 4, 6]) {
      const l = SI_CARD_LAYOUT[s];
      expect(l.firstPunch + l.maxPunches * l.recordSize).toBeLessThanOrEqual(256);
    }
  });
});

describe("parseSI8CardData", () => {
  const T = (h: number, m: number, s: number) => h * 3600 + m * 60 + s;

  it("returns null for empty blocks", () => {
    expect(parseSI8CardData([])).toBeNull();
  });

  it("returns null for too-short block", () => {
    expect(parseSI8CardData([new Uint8Array(64), new Uint8Array(128)])).toBeNull();
  });

  it("returns null when only block 0 was read", () => {
    const [b0] = makeCardImage({ slots: [{ cn: 31, time: 60 }] });
    expect(parseSI8CardData([b0])).toBeNull();
  });

  it("parses card number and type from block 0", () => {
    const result = parseSI8CardData(makeCardImage({}));
    expect(result).not.toBeNull();
    expect(result!.cardNumber).toBe(2220164);
    expect(result!.cardType).toBe("SI8");
  });

  it("parses check/start/finish times to exact values", () => {
    const result = parseSI8CardData(
      makeCardImage({ header: { check: T(10, 0, 0), start: T(10, 30, 0), finish: T(11, 15, 0) } }),
    )!;
    expect(result.checkTime).toBe(36000);
    expect(result.startTime).toBe(37800);
    expect(result.finishTime).toBe(40500);
  });

  it("handles NO_TIME (0xEEEE) for missing finish", () => {
    expect(parseSI8CardData(makeCardImage({}))!.finishTime).toBeNull();
  });

  it("reads SI8 punches from image byte 136, not from the owner area at 32", () => {
    const blocks = makeCardImage({
      fillOwner: true,
      slots: [
        { cn: 31, time: 60 },
        { cn: 32, time: 120 },
        { cn: 33, time: 180 },
      ],
    });
    const result = parseSI8CardData(blocks)!;
    expect(result.punches).toEqual([
      { controlCode: 31, time: 60 },
      { controlCode: 32, time: 120 },
      { controlCode: 33, time: 180 },
    ]);
    expect(result.punchCount).toBe(3);
  });

  it.each(["SI9", "SI8", "pCard"] as const)(
    "%s: ASCII in the owner area never becomes a punch",
    (kind) => {
      // Counter 0 with a full owner area: an offset-32 parser would find "punches".
      const result = parseSI8CardData(makeCardImage({ kind, fillOwner: true, counter: 0 }))!;
      expect(result.punches).toEqual([]);
    },
  );

  it.each([
    ["SI9", 50],
    ["SI8", 30],
    ["pCard", 20],
  ] as const)("%s: capacity %i, last slot ends at byte 255 or earlier", (kind, max) => {
    const slots = Array.from({ length: max }, (_, i) => ({ cn: 31 + (i % 60), time: 100 + i }));
    const result = parseSI8CardData(makeCardImage({ kind, slots, fillOwner: true }))!;
    expect(result.punches).toHaveLength(max);
    expect(result.punches[0]).toEqual({ controlCode: 31, time: 100 });
    expect(result.punches[max - 1]).toEqual({ controlCode: 31 + ((max - 1) % 60), time: 100 + max - 1 });
  });

  it("SI8: last slot (30th) ends at byte 255 and is read from block 1", () => {
    const blocks = makeCardImage({
      slots: Array.from({ length: 30 }, (_, i) => ({ cn: 40 + i, time: 600 + i })),
    });
    const last = parseSI8CardData(blocks)!.punches[29];
    expect(last).toEqual({ controlCode: 69, time: 629 });
    // 136 + 29*4 = 252 -> block 1 offset 124..127
    expect(blocks[1][124]).toBe(0);
    expect(blocks[1][125]).toBe(69);
  });

  it.each([
    ["SI9", 50],
    ["SI8", 30],
    ["pCard", 20],
  ] as const)("%s: counter above capacity is clamped to %i", (kind, max) => {
    const slots = Array.from({ length: max }, (_, i) => ({ cn: 31 + i, time: 100 + i }));
    // Counter max+1, plus bytes past the image slots that would be wrong to read.
    const blocks = makeCardImage({ kind, slots, counter: max + 1 });
    const result = parseSI8CardData(blocks)!;
    expect(result.punches).toHaveLength(max);
    expect(result.punchCount).toBe(max + 1);
  });

  it("SI8: blank slots inside the counter are consumed and emit nothing (capture shape)", () => {
    // Counter 4: two blank slots then two punches -> 2 punches, nothing after.
    const result = parseSI8CardData(
      makeCardImage({
        counter: 4,
        slots: ["blank", "blank", { cn: 72, time: T(11, 27, 37) }, { cn: 62, time: T(11, 27, 6) }, { cn: 99, time: 5 }],
      }),
    )!;
    expect(result.punches).toEqual([
      { controlCode: 72, time: T(11, 27, 37) },
      { controlCode: 62, time: T(11, 27, 6) },
    ]);
  });

  it("SI-24: a stale record beyond the counter is not read after blank slots", () => {
    const result = parseSI8CardData(
      makeCardImage({
        counter: 3,
        slots: [{ cn: 31, time: 60 }, "blank", { cn: 32, time: 120 }, { cn: 77, time: 999 }],
      }),
    )!;
    expect(result.punches.map((p) => p.controlCode)).toEqual([31, 32]);
  });

  it("SI-24: all-zero slot is blank", () => {
    const result = parseSI8CardData(
      makeCardImage({ counter: 3, slots: [{ cn: 31, time: 60 }, "zero", { cn: 32, time: 120 }] }),
    )!;
    expect(result.punches.map((p) => p.controlCode)).toEqual([31, 32]);
  });

  it("SI-24: a code with no time (0xEEEE) is kept with time 0", () => {
    const result = parseSI8CardData(
      makeCardImage({ counter: 2, slots: [{ cn: 45, time: null }, { cn: 46, time: 300 }] }),
    )!;
    expect(result.punches).toEqual([
      { controlCode: 45, time: 0 },
      { controlCode: 46, time: 300 },
    ]);
  });

  it("SI-24: code 0 with a time is dropped", () => {
    const result = parseSI8CardData(
      makeCardImage({ counter: 2, slots: [{ cn: 0, time: 300 }, { cn: 46, time: 400 }] }),
    )!;
    expect(result.punches).toEqual([{ controlCode: 46, time: 400 }]);
  });

  it("uses the PTD high bits for 3-digit control codes and PM for the time", () => {
    const result = parseSI8CardData(
      makeCardImage({ counter: 1, slots: [{ ptd: 0x40, cn: 0x2c, time: T(15, 0, 0) }] }),
    )!;
    expect(result.punches).toEqual([{ controlCode: 0x12c, time: T(15, 0, 0) }]);
  });

  it("unknown series falls back to the card-number range", () => {
    const blocks = makeCardImage({ counter: 1, slots: [{ cn: 31, time: 60 }] });
    blocks[0][24] = 0x00;
    const card = parseSI8CardData(blocks)!;
    expect(card.punches).toEqual([{ controlCode: 31, time: 60 }]);
    expect(card.warnings).toEqual(["series-unknown"]);
  });

  it("a punch with flag bit 7 keeps its code above 511, with a warning", () => {
    const blocks = makeCardImage({ counter: 1, slots: [{ ptd: 0x80, cn: 31, time: 60 }] });
    const card = parseSI8CardData(blocks)!;
    expect(card.punches).toEqual([{ controlCode: 543, time: 60 }]);
    expect(card.warnings).toEqual(["code-above-511"]);
  });

  it("series byte high nibble is ignored", () => {
    const blocks = makeCardImage({ counter: 1, slots: [{ cn: 31, time: 60 }] });
    blocks[0][24] = 0xf2;
    expect(parseSI8CardData(blocks)!.punches).toEqual([{ controlCode: 31, time: 60 }]);
  });
});

// ─── Transmit Record Parsing ───────────────────────────────

describe("tCard", () => {
  // Built from the documented layout; no tCard has been captured.
  const record = (code: number, unit: number, at: Date, sub: number) => {
    const seconds = at.getHours() * 3600 + at.getMinutes() * 60 + at.getSeconds();
    const date =
      ((at.getFullYear() % 16) << 10) | ((at.getMonth() + 1) << 6) | (at.getDate() << 1) | (seconds >= 43200 ? 1 : 0);
    const t = seconds % 43200;
    return [
      code,
      (unit >> 10) & 0xff,
      (unit >> 2) & 0xff,
      ((unit & 0x03) << 6) | (date >> 8),
      date & 0xff,
      t >> 8,
      t & 0xff,
      sub,
    ];
  };
  const cn = 6123456;
  const makeTCard = (slots: Array<number[] | null>) => {
    const img = new Uint8Array(256).fill(0xee);
    img.set([0x06, 0x02, 0x8c, 0xa0], 12); // start Wed 10:00:00
    img.set([0x07, 0x03, 0x00, 0x3c], 16); // finish Wed 12:01:00
    img.set([0x06, (cn >> 16) & 0xff, (cn >> 8) & 0xff, cn & 0xff], 24);
    slots.forEach((s, k) => s && img.set(s, 56 + k * 8));
    return [img.slice(0, 128), img.slice(128)];
  };

  it("reads code, time, fraction and unit; the counter byte is not used", () => {
    const blocks = makeTCard([
      record(31, 262143, new Date(2026, 11, 23, 10, 5, 7), 128),
      record(100, 1, new Date(2026, 11, 23, 12, 0, 30), 0),
    ]);
    expect(parseSI8CardData(blocks)).toMatchObject({
      cardNumber: cn,
      cardType: "tCard",
      startTime: 36000,
      finishTime: 43260,
      finishDayOfWeek: 3,
      punchCount: 2,
      punches: [
        { controlCode: 31, time: 36307, subSecond: 128, unit: 262143 },
        { controlCode: 100, time: 43230, unit: 1 },
      ],
    });
  });

  it("reads all 25 slots, over the block boundary, and leaves blank ones out", () => {
    const day = (k: number) => new Date(2026, 11, 23, 11, k, 0);
    const slots = Array.from({ length: 25 }, (_, k) => (k === 3 ? null : record(31 + k, 145678, day(k), 0)));
    const card = parseSI8CardData(makeTCard(slots))!;
    expect(card.punchCount).toBe(24);
    expect(card.punches.map((p) => p.controlCode)).toEqual(
      Array.from({ length: 25 }, (_, k) => 31 + k).filter((c) => c !== 34),
    );
    expect(card.punches.at(-1)).toEqual({ controlCode: 55, time: 11 * 3600 + 24 * 60, unit: 145678 });
  });

  it("warns about punches more than a day apart, and keeps them", () => {
    const on = (day: number, code: number) => record(code, 7, new Date(2026, 11, day, 10, 0, 0), 0);
    const night = parseSI8CardData(makeTCard([on(22, 31), on(23, 32)]))!;
    expect(night.warnings).toBeUndefined();
    const stale = parseSI8CardData(makeTCard([on(23, 31), on(16, 32)]))!;
    expect(stale.warnings).toEqual(["mixed-dates"]);
    expect(stale.punches).toHaveLength(2);
  });

  it("a slot of FF is not a punch", () => {
    expect(parseSI8CardData(makeTCard([new Array(8).fill(0xff)]))!.punches).toEqual([]);
  });

  it("keeps a code without a time at time 0; zeroed slots are blank", () => {
    const noTime = record(31, 7, new Date(2026, 11, 23, 10, 0, 0), 0);
    noTime[5] = noTime[6] = 0xee;
    const card = parseSI8CardData(makeTCard([noTime, new Array(8).fill(0)]))!;
    expect(card.punches).toEqual([{ controlCode: 31, time: 0, unit: 7 }]);
  });
});

describe("parseTransmitRecord", () => {
  it("parses a transmit record", () => {
    // Station 42 (0x002A), card 2220164 (0x21E084), time bytes
    const data = new Uint8Array([
      0x00, 0x2a, // station/control
      0x21, 0xe0, 0x84, // card number
      0x00, // TD byte
      0x00, 0x3c, // time = 60s
    ]);
    const result = parseTransmitRecord(data);
    expect(result).not.toBeNull();
    expect(result!.cardNumber).toBe(2220164);
    expect(result!.controlCode).toBe(42);
    expect(result!.time).toBe(60);
  });

  it("returns null for too-short data", () => {
    expect(parseTransmitRecord(new Uint8Array([0x00, 0x2a]))).toBeNull();
  });
});

// ─── Helper function tests ─────────────────────────────────

describe("isDetectionCommand", () => {
  it("returns true for detection commands", () => {
    expect(isDetectionCommand(CMD.SI5_DETECTED)).toBe(true);
    expect(isDetectionCommand(CMD.SI6_DETECTED)).toBe(true);
    expect(isDetectionCommand(CMD.SI8_DETECTED)).toBe(true);
  });

  it("returns false for non-detection commands", () => {
    expect(isDetectionCommand(CMD.CARD_REMOVED)).toBe(false);
    expect(isDetectionCommand(CMD.SI8_READ)).toBe(false);
    expect(isDetectionCommand(CMD.TRANSMIT_RECORD)).toBe(false);
  });
});

describe("isReadoutResponse", () => {
  it("returns true for readout commands", () => {
    expect(isReadoutResponse(CMD.SI5_READ)).toBe(true);
    expect(isReadoutResponse(CMD.SI6_READ)).toBe(true);
    expect(isReadoutResponse(CMD.SI8_READ)).toBe(true);
  });

  it("returns false for non-readout commands", () => {
    expect(isReadoutResponse(CMD.SI8_DETECTED)).toBe(false);
    expect(isReadoutResponse(CMD.CARD_REMOVED)).toBe(false);
  });
});

// ─── CP850 decoding ─────────────────────────────────────────

describe("decodeCp850", () => {
  it("decodes pure ASCII text", () => {
    const data = new Uint8Array([0x48, 0x65, 0x6c, 0x6c, 0x6f]); // "Hello"
    expect(decodeCp850(data)).toBe("Hello");
  });

  it("decodes Swedish characters (å ä ö)", () => {
    // CP850: å=0x86, ä=0x84, ö=0x94
    const data = new Uint8Array([0x86, 0x84, 0x94]);
    expect(decodeCp850(data)).toBe("åäö");
  });

  it("decodes uppercase Swedish (Å Ä Ö)", () => {
    // CP850: Å=0x8F, Ä=0x8E, Ö=0x99
    const data = new Uint8Array([0x8f, 0x8e, 0x99]);
    expect(decodeCp850(data)).toBe("ÅÄÖ");
  });

  it("decodes Norwegian/Danish (æ ø Æ Ø)", () => {
    // CP850: æ=0x91, ø=0x9B, Æ=0x92, Ø=0x9D
    const data = new Uint8Array([0x91, 0x9b, 0x92, 0x9d]);
    expect(decodeCp850(data)).toBe("æøÆØ");
  });

  it("stops at 0xEE sentinel", () => {
    const data = new Uint8Array([0x48, 0x69, 0xee, 0x41, 0x42]);
    expect(decodeCp850(data)).toBe("Hi");
  });

  it("stops at null byte", () => {
    const data = new Uint8Array([0x48, 0x69, 0x00, 0x41, 0x42]);
    expect(decodeCp850(data)).toBe("Hi");
  });

  it("supports start offset", () => {
    const data = new Uint8Array([0x00, 0x00, 0x48, 0x69]);
    expect(decodeCp850(data, 2)).toBe("Hi");
  });

  it("returns empty string for empty data", () => {
    expect(decodeCp850(new Uint8Array(0))).toBe("");
  });
});

// ─── SI10/SIAC personal data parsing ────────────────────────

describe("parseSI10PersonalData", () => {
  /** Build blocks with personal data starting at block0[32] */
  function makePersonalBlocks(text: string): Uint8Array[] {
    const block0 = new Uint8Array(128);
    block0.fill(0xee);

    // Encode text as ASCII (good enough for test data)
    const bytes = Array.from(text).map((c) => c.charCodeAt(0));

    // Write to block0 starting at offset 32
    const block0Limit = Math.min(bytes.length, 96); // 128 - 32
    for (let i = 0; i < block0Limit; i++) {
      block0[32 + i] = bytes[i];
    }

    // Overflow into blocks 1-3
    const blocks = [block0];
    let remaining = bytes.slice(96);
    for (let b = 1; b <= 3 && remaining.length > 0; b++) {
      const block = new Uint8Array(128);
      block.fill(0xee);
      const limit = Math.min(remaining.length, 128);
      for (let i = 0; i < limit; i++) {
        block[i] = remaining[i];
      }
      blocks.push(block);
      remaining = remaining.slice(128);
    }

    return blocks;
  }

  it("returns null for empty blocks", () => {
    expect(parseSI10PersonalData([])).toBeNull();
  });

  it("returns null when no personal data (all 0xEE)", () => {
    const block = new Uint8Array(128);
    block.fill(0xee);
    expect(parseSI10PersonalData([block])).toBeNull();
  });

  it("parses all fields from semicolon-separated data", () => {
    const text = "Marcus;Andersson;M;19850315;Skogsluffarna;marcus@test.se;+46701234567;Stockholm;Storgatan 1;11122;SWE";
    const blocks = makePersonalBlocks(text);
    const result = parseSI10PersonalData(blocks);

    expect(result).not.toBeNull();
    expect(result!.firstName).toBe("Marcus");
    expect(result!.lastName).toBe("Andersson");
    expect(result!.sex).toBe("M");
    expect(result!.dateOfBirth).toBe("19850315");
    expect(result!.club).toBe("Skogsluffarna");
    expect(result!.email).toBe("marcus@test.se");
    expect(result!.phone).toBe("+46701234567");
    expect(result!.city).toBe("Stockholm");
    expect(result!.street).toBe("Storgatan 1");
    expect(result!.postcode).toBe("11122");
    expect(result!.country).toBe("SWE");
  });

  it("handles partial fields (only name and club)", () => {
    const text = "Anna;Svensson;;; IF Skansen";
    const blocks = makePersonalBlocks(text);
    const result = parseSI10PersonalData(blocks);

    expect(result).not.toBeNull();
    expect(result!.firstName).toBe("Anna");
    expect(result!.lastName).toBe("Svensson");
    expect(result!.sex).toBeUndefined();
    expect(result!.dateOfBirth).toBeUndefined();
    expect(result!.club).toBe("IF Skansen");
  });

  it("handles just first name", () => {
    const blocks = makePersonalBlocks("Per");
    const result = parseSI10PersonalData(blocks);
    expect(result).not.toBeNull();
    expect(result!.firstName).toBe("Per");
    expect(result!.lastName).toBeUndefined();
  });
});

// ─── SI10/SIAC card data parsing ────────────────────────────

describe("parseSI10CardData", () => {
  /** Build SI10 blocks: block0=header+personal, blocks1-3=personal, blocks4+=punches */
  function makeSI10Blocks(options: {
    cardNumber?: number;
    punchCount?: number;
    checkTime?: [number, number];
    startTime?: [number, number];
    finishTime?: [number, number];
    personalText?: string;
    punches?: Array<{ ptd: number; cn: number; timeH: number; timeL: number }>;
  }): Uint8Array[] {
    const cn = options.cardNumber ?? 8007045;
    const punches = options.punches ?? [];
    const personalText = options.personalText ?? "";

    // Block 0: header + personal data start
    const block0 = new Uint8Array(128);
    block0.fill(0xee);

    // Header area (clear 0-31)
    for (let i = 0; i < 32; i++) block0[i] = 0;

    if (cn >= 8000001) block0[24] = 0x0f;
    else if (cn >= 7000001) block0[24] = 0x0f;
    block0[25] = (cn >> 16) & 0xff;
    block0[26] = (cn >> 8) & 0xff;
    block0[27] = cn & 0xff;
    block0[22] = options.punchCount ?? punches.length;

    if (options.checkTime) {
      block0[10] = options.checkTime[0];
      block0[11] = options.checkTime[1];
    }
    if (options.startTime) {
      block0[14] = options.startTime[0];
      block0[15] = options.startTime[1];
    }
    if (options.finishTime) {
      block0[18] = options.finishTime[0];
      block0[19] = options.finishTime[1];
    }

    // Personal data at offset 32
    const personalBytes = Array.from(personalText).map((c) => c.charCodeAt(0));
    for (let i = 0; i < Math.min(personalBytes.length, 96); i++) {
      block0[32 + i] = personalBytes[i];
    }

    // Blocks 1-3: personal data overflow + metadata
    const blocks: Uint8Array[] = [block0];
    const personalOverflow = personalBytes.slice(96);
    for (let b = 1; b <= 3; b++) {
      const block = new Uint8Array(128);
      block.fill(0xee);
      const start = (b - 1) * 128;
      for (let i = 0; i < 128 && start + i < personalOverflow.length; i++) {
        block[i] = personalOverflow[start + i];
      }
      blocks.push(block);
    }

    // Blocks 4-7: punches (32 per block)
    for (let pb = 0; pb < 4; pb++) {
      const block = new Uint8Array(128);
      block.fill(0xee);
      const punchStart = pb * 32;
      for (let i = 0; i < 32 && punchStart + i < punches.length; i++) {
        const p = punches[punchStart + i];
        const off = i * 4;
        block[off] = p.ptd;
        block[off + 1] = p.cn;
        block[off + 2] = p.timeH;
        block[off + 3] = p.timeL;
      }
      blocks.push(block);
    }

    return blocks;
  }

  it("returns null for empty blocks", () => {
    expect(parseSI10CardData([])).toBeNull();
  });

  it("parses SIAC card number", () => {
    const blocks = makeSI10Blocks({ cardNumber: 8007045 });
    const result = parseSI10CardData(blocks);
    expect(result).not.toBeNull();
    expect(result!.cardNumber).toBe(8007045);
    expect(result!.cardType).toBe("SIAC");
  });

  it("parses SI10 card number", () => {
    const blocks = makeSI10Blocks({ cardNumber: 7123456 });
    const result = parseSI10CardData(blocks);
    expect(result).not.toBeNull();
    expect(result!.cardNumber).toBe(7123456);
    expect(result!.cardType).toBe("SI10");
  });

  it("parses times from header", () => {
    const blocks = makeSI10Blocks({
      checkTime: [0x8c, 0xa0],   // 36000s = 10:00:00
      startTime: [0x93, 0xa8],   // 37800s = 10:30:00
      finishTime: [0xa8, 0xc0],  // 43200s = 12:00:00
    });
    const result = parseSI10CardData(blocks)!;
    expect(result.checkTime).toBe(36000);
    expect(result.startTime).toBe(37800);
    expect(result.finishTime).toBe(43200);
  });

  it("parses personal data from blocks 0-3", () => {
    const blocks = makeSI10Blocks({
      personalText: "Anna;Johansson;F;19900101;Skogsluffarna",
    });
    const result = parseSI10CardData(blocks)!;
    expect(result.ownerData).not.toBeNull();
    expect(result.ownerData!.firstName).toBe("Anna");
    expect(result.ownerData!.lastName).toBe("Johansson");
    expect(result.ownerData!.sex).toBe("F");
    expect(result.ownerData!.club).toBe("Skogsluffarna");
  });

  it("parses punches from blocks 4+ (not block 0)", () => {
    const blocks = makeSI10Blocks({
      punches: [
        { ptd: 0, cn: 31, timeH: 0x8e, timeL: 0x28 }, // 36392s
        { ptd: 0, cn: 32, timeH: 0x8e, timeL: 0x64 }, // 36452s
        { ptd: 0, cn: 33, timeH: 0x8e, timeL: 0xa0 }, // 36512s
      ],
    });
    const result = parseSI10CardData(blocks)!;
    expect(result.punchCount).toBe(3);
    expect(result.punches).toHaveLength(3);
    expect(result.punches[0].controlCode).toBe(31);
    expect(result.punches[1].controlCode).toBe(32);
    expect(result.punches[2].controlCode).toBe(33);
  });

  it("does not parse personal data area as punches", () => {
    // The personal data "Marcus;Andersson" would be misread as punches
    // if using SI8 parser. Verify SI10 parser correctly ignores block 0[32+]
    const blocks = makeSI10Blocks({
      personalText: "Marcus;Andersson;M;19850315;Skogsluffarna",
      punches: [
        { ptd: 0, cn: 31, timeH: 0x8e, timeL: 0x28 },
      ],
    });
    const result = parseSI10CardData(blocks)!;
    expect(result.punches).toHaveLength(1);
    expect(result.punches[0].controlCode).toBe(31);
    expect(result.ownerData!.firstName).toBe("Marcus");
  });

  it("slot k is read from block 4 + floor(k/32), offset (k%32)*4", () => {
    const punches = Array.from({ length: 70 }, (_, i) => ({
      ptd: 0,
      cn: 31 + (i % 100),
      timeH: 0x00,
      timeL: i + 1,
    }));
    const result = parseSI10CardData(makeSI10Blocks({ punches }))!;
    expect(result.punches).toHaveLength(70);
    expect(result.punches[31]).toEqual({ controlCode: 62, time: 32 });
    expect(result.punches[32]).toEqual({ controlCode: 63, time: 33 });
    expect(result.punches[69]).toEqual({ controlCode: 100, time: 70 });
  });

  it("clamps the counter to 128 slots", () => {
    const punches = Array.from({ length: 128 }, (_, i) => ({
      ptd: 0, cn: 31, timeH: 0, timeL: (i % 200) + 1,
    }));
    const blocks = makeSI10Blocks({ punches, punchCount: 255 });
    const result = parseSI10CardData(blocks)!;
    expect(result.punches).toHaveLength(128);
    expect(result.punchCount).toBe(255);
  });

  it("returns null when a block holding a needed slot is missing", () => {
    const punches = Array.from({ length: 40 }, (_, i) => ({
      ptd: 0, cn: 31, timeH: 0, timeL: i + 1,
    }));
    const blocks = makeSI10Blocks({ punches });
    // Slot 39 is in block 5; a read that stopped after block 4 is incomplete.
    expect(parseSI10CardData(blocks.slice(0, 5))).toBeNull();
    expect(parseSI10CardData(blocks.slice(0, 6))).not.toBeNull();
  });

  it("SI-24: blank slot inside the counter is consumed, stale record after it is not read", () => {
    const blocks = makeSI10Blocks({
      punches: [
        { ptd: 0, cn: 31, timeH: 0, timeL: 10 },
        { ptd: 0, cn: 32, timeH: 0, timeL: 20 },
        { ptd: 0, cn: 33, timeH: 0, timeL: 30 },
        { ptd: 0, cn: 99, timeH: 0, timeL: 40 }, // stale, beyond the counter
      ],
      punchCount: 3,
    });
    blocks[4].fill(0xee, 4, 8); // slot 1 blank
    const result = parseSI10CardData(blocks)!;
    expect(result.punches.map((p) => p.controlCode)).toEqual([31, 33]);
  });

  it("SI-24: all-zero slot is blank; code with 0xEEEE time is kept with time 0", () => {
    const blocks = makeSI10Blocks({
      punches: [
        { ptd: 0, cn: 31, timeH: 0, timeL: 10 },
        { ptd: 0, cn: 0, timeH: 0, timeL: 0 },
        { ptd: 0, cn: 45, timeH: 0xee, timeL: 0xee },
      ],
    });
    const result = parseSI10CardData(blocks)!;
    expect(result.punches).toEqual([
      { controlCode: 31, time: 10 },
      { controlCode: 45, time: 0 },
    ]);
  });

  it("returns null ownerData when no personal data stored", () => {
    const blocks = makeSI10Blocks({
      punches: [{ ptd: 0, cn: 31, timeH: 0x8e, timeL: 0x28 }],
    });
    const result = parseSI10CardData(blocks)!;
    expect(result.ownerData).toBeNull();
  });
});

// ─── parseDayOfWeek ─────────────────────────────────────────

describe("parseDayOfWeek", () => {
  it("extracts day-of-week from PTD byte bits 1-3", () => {
    // DOW 1 (Mon) = 0b0000_0010 (bit 1 set)
    expect(parseDayOfWeek(0x02)).toBe(1);
    // DOW 5 (Fri) = 0b0000_1010
    expect(parseDayOfWeek(0x0a)).toBe(5);
    // DOW 7 (Sun) = 0b0000_1110
    expect(parseDayOfWeek(0x0e)).toBe(7);
  });

  it("handles PM flag (bit 0) without affecting DOW", () => {
    // DOW 3 (Wed) + PM = 0b0000_0111
    expect(parseDayOfWeek(0x07)).toBe(3);
    // DOW 6 (Sat) + PM = 0b0000_1101
    expect(parseDayOfWeek(0x0d)).toBe(6);
  });

  it("ignores high bits (used for station code in punch records)", () => {
    // DOW 2 (Tue) = 0b0000_0100, with high bits set: 0b1100_0100
    expect(parseDayOfWeek(0xc4)).toBe(2);
  });

  it("reads 0 as Sunday, as stations write it", () => {
    expect(parseDayOfWeek(0x00)).toBe(7);
    expect(parseDayOfWeek(0x01)).toBe(7); // only PM set
  });
});

// ─── SI8 Day-of-Week extraction ─────────────────────────────

describe("parseSI8CardData DOW extraction", () => {
  // Reuse makeBlock0 from the parseSI8CardData describe block above
  function makeDowBlock(options: {
    finishDow?: number; // 1-7
    finishPm?: boolean;
    checkDow?: number;
    checkPm?: boolean;
  }): Uint8Array {
    const block = new Uint8Array(128);
    // Card number 2220164 (SI8)
    block[24] = 0x02;
    block[25] = (2220164 >> 16) & 0xff;
    block[26] = (2220164 >> 8) & 0xff;
    block[27] = 2220164 & 0xff;
    block[22] = 0; // no punches

    if (options.checkDow != null) {
      // Check PTD at offset 8: DOW in bits 1-3, PM in bit 0
      block[8] = ((options.checkDow & 0x07) << 1) | (options.checkPm ? 1 : 0);
      // Check time at offset 10-11: 10:00:00 = 36000s = 0x8CA0
      block[10] = 0x8c;
      block[11] = 0xa0;
    }

    if (options.finishDow != null) {
      // Finish PTD at offset 16: DOW in bits 1-3, PM in bit 0
      block[16] = ((options.finishDow & 0x07) << 1) | (options.finishPm ? 1 : 0);
      // Finish time at offset 18-19: 10:30:00 = 37800s = 0x93A8
      block[18] = 0x93;
      block[19] = 0xa8;
    }

    return block;
  }

  it("extracts finishDayOfWeek from PTD byte", () => {
    const block = makeDowBlock({ finishDow: 5 }); // Friday
    const result = parseSI8CardData([block, new Uint8Array(128).fill(0xee)])!;
    expect(result.finishDayOfWeek).toBe(5);
  });

  it("extracts checkDayOfWeek from PTD byte", () => {
    const block = makeDowBlock({ checkDow: 3 }); // Wednesday
    const result = parseSI8CardData([block, new Uint8Array(128).fill(0xee)])!;
    expect(result.checkDayOfWeek).toBe(3);
  });

  it("returns null DOW when no finish time", () => {
    const block = makeDowBlock({}); // no finish, no check
    const result = parseSI8CardData([block, new Uint8Array(128).fill(0xee)])!;
    expect(result.finishDayOfWeek).toBeNull();
    expect(result.checkDayOfWeek).toBeNull();
  });

  it("handles PM flag alongside DOW", () => {
    const block = makeDowBlock({ finishDow: 6, finishPm: true }); // Saturday PM
    const result = parseSI8CardData([block, new Uint8Array(128).fill(0xee)])!;
    expect(result.finishDayOfWeek).toBe(6);
    // Finish time should be PM-adjusted (37800 + 43200 = 81000)
    expect(result.finishTime).toBe(81000);
  });
});

// ─── OFF command (Config+ 2.11.0 wire format) ──────────────

describe("buildOff", () => {
  it("emits FF 02 F8 01 00 <CRC> <CRC> 03 (LEN=1, param=0x00)", () => {
    // Observed in Config+: FF 02 F8 01 00 90 09 03 (~60ms response)
    const frame = buildOff();
    expect(frame[0]).toBe(WAKEUP);
    expect(frame[1]).toBe(STX);
    expect(frame[2]).toBe(CMD.OFF);
    expect(frame[3]).toBe(1); // LEN
    expect(frame[4]).toBe(0x00); // reason byte
    expect(frame[frame.length - 1]).toBe(ETX);
    // 1 (wakeup) + 1 (STX) + 1 (CMD) + 1 (LEN) + 1 (param) + 2 (CRC) + 1 (ETX)
    expect(frame.length).toBe(8);
  });

  it("matches the exact Config+ byte sequence", () => {
    const frame = buildOff();
    expect(Array.from(frame))
      .toEqual([0xff, 0x02, 0xf8, 0x01, 0x00, 0x90, 0x09, 0x03]);
  });

  it("emits non-zero reason byte if specified", () => {
    const frame = buildOff(0x42);
    expect(frame[4]).toBe(0x42);
  });

  it("omits wakeup byte when remote=true", () => {
    const frame = buildOff(0x00, true);
    expect(frame[0]).toBe(STX);
    expect(frame.length).toBe(7);
  });
});

// ─── AUTOSEND_MODE encoding (Config+ MODE byte bits 5-7) ───

describe("combineModeByte", () => {
  it("matches Config+ capture: BC_CONTROL + SEND_LAST = 0x72", () => {
    expect(combineModeByte(STATION_MODE.BC_CONTROL, AUTOSEND_MODE.SEND_LAST))
      .toBe(0x72);
  });

  it("matches Config+ capture: BC_FINISH + SEND_UNSENT = 0xF4", () => {
    expect(combineModeByte(STATION_MODE.BC_FINISH, AUTOSEND_MODE.SEND_UNSENT))
      .toBe(0xf4);
  });

  it("matches Config+ capture: BC_CONTROL + SEND_ALL = 0xB2", () => {
    expect(combineModeByte(STATION_MODE.BC_CONTROL, AUTOSEND_MODE.SEND_ALL))
      .toBe(0xb2);
  });

  it("matches Config+ capture: BC_CONTROL + OFF (no radio) = 0x32", () => {
    expect(combineModeByte(STATION_MODE.BC_CONTROL, AUTOSEND_MODE.OFF))
      .toBe(0x32);
  });

  it("falls back to plain operating mode when autosend is omitted", () => {
    expect(combineModeByte(STATION_MODE.CONTROL)).toBe(STATION_MODE.CONTROL);
    expect(combineModeByte(STATION_MODE.FINISH)).toBe(STATION_MODE.FINISH);
  });

  it("masks autosend to bits 5-7 so callers can't bleed into the operating mode", () => {
    // Bit 4 (0x10) is part of the operating mode (BC_* family) and must not
    // be touched by the autosend mask, while bits 0-4 of an autosend value
    // are silently ignored.
    expect(combineModeByte(STATION_MODE.BC_CONTROL, 0xff))
      .toBe(STATION_MODE.BC_CONTROL | 0xe0);
  });
});

describe("isBeaconMode", () => {
  it("accepts the four BC modes", () => {
    expect(isBeaconMode(STATION_MODE.BC_CONTROL)).toBe(true);
    expect(isBeaconMode(STATION_MODE.BC_START)).toBe(true);
    expect(isBeaconMode(STATION_MODE.BC_FINISH)).toBe(true);
    expect(isBeaconMode(STATION_MODE.BC_READOUT)).toBe(true);
  });

  it("rejects every non-beacon mode, including check", () => {
    expect(isBeaconMode(STATION_MODE.CONTROL)).toBe(false);
    expect(isBeaconMode(STATION_MODE.CHECK)).toBe(false);
    expect(isBeaconMode(STATION_MODE.CLEAR)).toBe(false);
    expect(isBeaconMode(STATION_MODE.READOUT)).toBe(false);
  });
});

describe("resolveProgrammingMode", () => {
  const PROTO_AUTOSEND = 0x02;

  it("matches the Config+ capture for a radio control (0x72 + PROTO gate)", () => {
    const { modeByte, protoByte } = resolveProgrammingMode({
      baseMode: STATION_MODE.BC_CONTROL,
      autosendMode: AUTOSEND_MODE.SEND_LAST,
      currentProto: 0x01,
    });
    expect(modeByte).toBe(0x72);
    expect(protoByte).toBe(0x03);
  });

  it("defaults a beacon mode to SEND_LAST when no variant is given", () => {
    const { modeByte, protoByte } = resolveProgrammingMode({
      baseMode: STATION_MODE.BC_CONTROL,
      currentProto: 0x01,
    });
    expect(modeByte).toBe(0x72);
    expect(protoByte & PROTO_AUTOSEND).toBe(PROTO_AUTOSEND);
  });

  it("clears the PROTO gate for a beacon mode set to OFF (no radio)", () => {
    const { modeByte, protoByte } = resolveProgrammingMode({
      baseMode: STATION_MODE.BC_CONTROL,
      autosendMode: AUTOSEND_MODE.OFF,
      currentProto: 0x03,
    });
    expect(modeByte).toBe(0x32);
    expect(protoByte).toBe(0x01);
  });

  // SI's mode table has no BC_CHECK, so a radio-equipped check station gets
  // the plain CHECK mode byte plus the mode-independent PROTO gate.
  it("gates autosend on a check station without touching the mode byte", () => {
    const { modeByte, protoByte } = resolveProgrammingMode({
      baseMode: STATION_MODE.CHECK,
      autosendMode: AUTOSEND_MODE.SEND_LAST,
      currentProto: 0x01,
    });
    expect(modeByte).toBe(STATION_MODE.CHECK);
    expect(protoByte).toBe(0x03);
  });

  it("leaves a check station alone when autosend is OFF or unspecified", () => {
    expect(
      resolveProgrammingMode({
        baseMode: STATION_MODE.CHECK,
        autosendMode: AUTOSEND_MODE.OFF,
        currentProto: 0x03,
      }),
    ).toEqual({ modeByte: STATION_MODE.CHECK, protoByte: 0x01 });

    expect(
      resolveProgrammingMode({
        baseMode: STATION_MODE.CHECK,
        currentProto: 0x03,
      }),
    ).toEqual({ modeByte: STATION_MODE.CHECK, protoByte: 0x01 });
  });

  // SRR radio and AIR+ are separate features: a plain control station with
  // an SRR module transmits without ever entering beacon mode.
  it("gates autosend on a plain control station (SRR without AIR+)", () => {
    const { modeByte, protoByte } = resolveProgrammingMode({
      baseMode: STATION_MODE.CONTROL,
      autosendMode: AUTOSEND_MODE.SEND_ALL,
      currentProto: 0x01,
    });
    expect(modeByte).toBe(STATION_MODE.CONTROL);
    expect(protoByte).toBe(0x03);
  });

  it("always gates a direct readout station, even with no variant asked for", () => {
    const { modeByte, protoByte } = resolveProgrammingMode({
      baseMode: STATION_MODE.READOUT,
      currentProto: 0x01,
    });
    expect(modeByte).toBe(STATION_MODE.READOUT);
    expect(protoByte).toBe(0x03);
  });

  it("preserves the unrelated PROTO bits in both directions", () => {
    const busy = 0x3d; // extended, handshake, legacy, sprint4ms, card6_192
    expect(
      resolveProgrammingMode({
        baseMode: STATION_MODE.CHECK,
        autosendMode: AUTOSEND_MODE.SEND_UNSENT,
        currentProto: busy,
      }).protoByte,
    ).toBe(busy | PROTO_AUTOSEND);

    expect(
      resolveProgrammingMode({
        baseMode: STATION_MODE.CLEAR,
        autosendMode: AUTOSEND_MODE.OFF,
        currentProto: busy | PROTO_AUTOSEND,
      }).protoByte,
    ).toBe(busy);
  });
});

// ─── Frame CRC (SI-13) ─────────────────────────────────────

describe("extractFrame CRC on frames captured from a real station", () => {
  it.each([
    ["SET_MS reply (3 data bytes)", 0],
    ["GET_SYS_VAL reply (131 data bytes, odd)", 1],
    ["GET_BACKUP reply page 1 (133 data bytes, odd)", 2],
    ["GET_BACKUP reply page 2 (133 data bytes, odd)", 3],
  ])("%s has a valid CRC", (_name, idx) => {
    const raw = STATION_FRAMES_PCAP[idx];
    const result = extractFrame(raw);
    expect(result).not.toBeNull();
    expect(result!.frame.crcValid).toBe(true);
    expect(result!.frame.data.length).toBe(raw[2]);
    expect(result!.remaining.length).toBe(0);
  });

  it("a flipped data byte makes the CRC invalid", () => {
    const raw = Uint8Array.from(STATION_FRAMES_PCAP[2]);
    raw[40] ^= 0x01;
    const result = extractFrame(raw)!;
    expect(result.frame.crcValid).toBe(false);
  });

  it("extended frame with a bad CRC resyncs one byte on instead of eating its length", () => {
    // Noise "STX FF 81 05" claims a 5-byte extended frame; a good frame follows.
    const good = buildCommand(0xf0, [0x01], false);
    const noisy = Uint8Array.from([0x02, 0xff, 0x81, 0x05, 0x00, 0x00, ...good]);
    const result = extractFrame(noisy)!;
    expect(result.frame.cmd).toBe(0xf0);
    expect(result.frame.crcValid).toBe(true);
  });
});

describe("parsePunchSlot", () => {
  it("blank (all EE or all 00), code 0 and short input give null", () => {
    expect(parsePunchSlot(Uint8Array.of(0xee, 0xee, 0xee, 0xee), 0)).toBeNull();
    expect(parsePunchSlot(Uint8Array.of(0, 0, 0, 0), 0)).toBeNull();
    expect(parsePunchSlot(Uint8Array.of(0x01, 0x00, 0x00, 0x10), 0)).toBeNull();
    expect(parsePunchSlot(Uint8Array.of(0, 31, 0), 0)).toBeNull();
  });
  it("a code with an empty time is kept at time 0, a full record is decoded", () => {
    expect(parsePunchSlot(Uint8Array.of(0x00, 45, 0xee, 0xee), 0)).toEqual({ controlCode: 45, time: 0 });
    expect(parsePunchSlot(Uint8Array.of(0x1c, 0x48, 0xa1, 0x29), 0)).toEqual({ controlCode: 72, time: 41257 });
  });
});

describe("cardSecondsToDs (RES-24)", () => {
  it("converts seconds to deciseconds and keeps in-day values", async () => {
    const { cardSecondsToDs } = await import("../si-protocol");
    expect(cardSecondsToDs(0)).toBe(0);
    expect(cardSecondsToDs(36000)).toBe(360000);
  });
  it("wraps a corrupt card time into one day", async () => {
    const { cardSecondsToDs } = await import("../si-protocol");
    // 16-bit field + PM flag reaches 108735 s, past midnight.
    expect(cardSecondsToDs(108735)).toBe(1_087_350 % 864_000);
    expect(cardSecondsToDs(86400)).toBe(0);
    for (const t of [0, 1, 43199, 86399, 86400, 108735]) {
      const ds = cardSecondsToDs(t);
      expect(ds).toBeGreaterThanOrEqual(0);
      expect(ds).toBeLessThan(864_000);
    }
  });
});
