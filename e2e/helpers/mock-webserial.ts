/**
 * Mock WebSerial API for Playwright E2E tests.
 *
 * This script is injected via page.addInitScript() before page code runs.
 * It replaces navigator.serial with a controllable fake implementation.
 *
 * Usage from tests:
 *   await page.evaluate(() => window.__siMock.insertCard(cardNumber, punches));
 *   await page.evaluate(() => window.__siMock.removeCard());
 *
 * insertCard options: { hasFinish, ownerData, silentBlocks: [1] } — blocks the
 * mock never answers, so the reader gives up on the card (card-read-failed).
 */

// This is executed in the browser context via addInitScript
export function getMockWebSerialScript(): string {
  return `
(function() {
  // ── SI Protocol helpers (minimal subset for building frames) ──

  function calculateCRC(data) {
    if (!data || data.length < 2) return 0;
    let idx = 0;
    let crc = (data[idx] << 8) + data[idx + 1];
    idx += 2;
    if (data.length === 2) return crc;
    const count = data.length;
    for (let k = Math.floor(count / 2); k > 0; k--) {
      let value;
      if (k > 1) { value = (data[idx] << 8) + data[idx + 1]; idx += 2; }
      else { value = (count & 1) ? data[idx] << 8 : 0; }
      for (let j = 0; j < 16; j++) {
        if (crc & 0x8000) { crc = (crc << 1) & 0xFFFF; if (value & 0x8000) crc++; crc ^= 0x8005; }
        else { crc = (crc << 1) & 0xFFFF; if (value & 0x8000) crc++; }
        value = (value << 1) & 0xFFFF;
      }
    }
    return crc & 0xFFFF;
  }

  function buildFrame(cmd, data) {
    const len = data.length;
    const crcInput = new Uint8Array([cmd, len, ...data]);
    const crc = calculateCRC(crcInput);
    return new Uint8Array([
      0x02, cmd, len, ...data,
      (crc >> 8) & 0xFF, crc & 0xFF, 0x03
    ]);
  }

  // Series byte (block 0 offset 24, low nibble) per card number range.
  // 1=SI9, 2=SI8, 4=pCard, 6=tCard, 14=fCard, 15=SI10/SI11/SIAC (docs/si-protocol/card-layouts.md).
  function seriesOf(cardNumber) {
    if (isLargeCard(cardNumber)) return 0x0F;
    if (cardNumber >= 14000000 && cardNumber <= 14999999) return 0x0E;
    if (cardNumber >= 6000000 && cardNumber <= 6999999) return 0x06;
    if (cardNumber >= 4000000 && cardNumber <= 4999999) return 0x04;
    if (cardNumber >= 1000000 && cardNumber <= 1999999) return 0x01;
    return 0x02;
  }

  // SI5 and SI6 announce themselves with their own command and no series.
  function isSI5(cn) { return cn <= 499999; }
  function isSI6(cn) { return cn >= 500000 && cn <= 999999; }
  // SI5 numbers from 200000 up: hundred-thousands in the series byte.
  function si5Number(cn) {
    const series = cn >= 200000 ? Math.floor(cn / 100000) : 1;
    const raw = series > 1 ? cn % 100000 : cn;
    return { series, high: (raw >> 8) & 0xFF, low: raw & 0xFF };
  }

  function buildDetectionFrame(cardNumber) {
    if (isSI5(cardNumber)) {
      const n = si5Number(cardNumber);
      return buildFrame(0xE5, [0x00, 0x7D, 0x00, n.series, n.high, n.low]);
    }
    if (isSI6(cardNumber)) {
      return buildFrame(0xE6, [0x00, 0x7D, 0x00, (cardNumber >> 16) & 0xFF, (cardNumber >> 8) & 0xFF, cardNumber & 0xFF]);
    }
    // SI8+ detection (0xE8): station(2) + series(1) + cardNumber(3)
    const cn3 = (cardNumber >> 16) & 0xFF;
    const cn2 = (cardNumber >> 8) & 0xFF;
    const cn1 = cardNumber & 0xFF;
    return buildFrame(0xE8, [0x00, 0x7D, seriesOf(cardNumber), cn3, cn2, cn1]);
  }

  function buildCardRemovedFrame() {
    return buildFrame(0xE7, [0x00, 0x7D, 0x00, 0x00, 0x00, 0x00]);
  }

  // First punch slot (byte offset in the concatenated 256-byte image) and
  // capacity of the small card layouts. SI8 is 136 / 30 (captured), SI9 56 / 50
  // and pCard 176 / 20 (MeOS layout).
  function smallLayout(cardNumber) {
    const series = seriesOf(cardNumber);
    if (series === 0x01) return { first: 56, max: 50 };
    if (series === 0x04) return { first: 176, max: 20 };
    if (series === 0x06) return { first: 56, max: 25, tCard: true };
    return { first: 136, max: 30 };
  }

  // Flags of a morning record made today: weekday in bits 1-3, Sunday is 0.
  function todayFlags() { return new Date().getDay() << 1; }

  function buildReadoutBlock(cardNumber, punches, blockNum, hasFinish) {
    const block = new Uint8Array(128);
    // Fill with 0xEE (no-data sentinel) to properly mark unused areas
    block.fill(0xEE);

    const large = isLargeCard(cardNumber);

    if (!large) {
      // === SI8 / SI9 / pCard: two blocks, one 256-byte image ===
      const image = new Uint8Array(256);
      image.fill(0xEE);
      // Header and owner area (bytes 0-first punch) are zero, as on a real SI8
      for (let i = 0; i < smallLayout(cardNumber).first; i++) image[i] = 0;
      image[24] = seriesOf(cardNumber);
      image[25] = (cardNumber >> 16) & 0xFF;
      image[26] = (cardNumber >> 8) & 0xFF;
      image[27] = cardNumber & 0xFF;
      image[22] = punches.length;
      image[8] = todayFlags();
      image[10] = (36000 >> 8) & 0xFF; // check 10:00:00
      image[11] = 36000 & 0xFF;
      if (punches.length > 0 || hasFinish) {
        image[14] = (36300 >> 8) & 0xFF; // start 10:05:00
        image[15] = 36300 & 0xFF;
      } else {
        image[14] = 0xEE;
        image[15] = 0xEE;
      }
      if (hasFinish) {
        image[16] = todayFlags();
        image[18] = (38700 >> 8) & 0xFF; // finish 10:45:00
        image[19] = 38700 & 0xFF;
      } else {
        image[18] = 0xEE;
        image[19] = 0xEE;
      }
      const layout = smallLayout(cardNumber);
      for (let i = 0; i < Math.min(punches.length, layout.max); i++) {
        const p = punches[i];
        if (layout.tCard) {
          // 8 bytes: code, unit serial (18 bits), date with PM flag, time, 1/256 s
          const now = new Date();
          const date = ((now.getFullYear() % 16) << 10) | ((now.getMonth() + 1) << 6) | (now.getDate() << 1)
            | (p.time >= 43200 ? 1 : 0);
          const serial = 145678;
          const t = p.time % 43200;
          image.set([p.controlCode, (serial >> 10) & 0xFF, (serial >> 2) & 0xFF, ((serial & 3) << 6) | (date >> 8),
            date & 0xFF, (t >> 8) & 0xFF, t & 0xFF, 0], layout.first + i * 8);
          continue;
        }
        const off = layout.first + i * 4;
        image[off] = (p.controlCode >> 2) & 0xC0; // PTD: high bits of the code
        image[off + 1] = p.controlCode & 0xFF;
        image[off + 2] = (p.time >> 8) & 0xFF;
        image[off + 3] = p.time & 0xFF;
      }
      return image.slice(blockNum * 128, blockNum * 128 + 128);
    }

    if (blockNum === 0) {
      // === Block 0: Header (same offsets for SI8 and SI10) ===
      // Clear first 32 bytes (header area)
      for (let i = 0; i < 32; i++) block[i] = 0;
      block[24] = seriesOf(cardNumber);
      // Card number at offsets 25-27
      block[25] = (cardNumber >> 16) & 0xFF;
      block[26] = (cardNumber >> 8) & 0xFF;
      block[27] = cardNumber & 0xFF;
      // Punch count at offset 22
      block[22] = punches.length;
      block[20] = Math.max(0, punches.length - 1); // reserve pointer
      // Check time at offset 10-11 (10:00:00 = 36000s)
      block[8] = todayFlags();
      block[10] = (36000 >> 8) & 0xFF;
      block[11] = 36000 & 0xFF;
      if (punches.length > 0 || hasFinish) {
        // Start time at offset 14-15 (10:05:00 = 36300s)
        block[14] = (36300 >> 8) & 0xFF;
        block[15] = 36300 & 0xFF;
      } else {
        block[14] = 0xEE;
        block[15] = 0xEE;
      }
      if (hasFinish) {
        // Finish time at offset 18-19 (10:45:00 = 38700s)
        block[16] = todayFlags();
        block[18] = (38700 >> 8) & 0xFF;
        block[19] = 38700 & 0xFF;
      } else {
        block[18] = 0xEE;
        block[19] = 0xEE;
      }

      // SI10/SIAC: personal data starts at offset 32 (not punches)
      const personalBytes = buildPersonalDataBytes(currentOwnerData);
      for (let i = 0; i < Math.min(personalBytes.length, 96) && i + 32 < 128; i++) {
        block[32 + i] = personalBytes[i];
      }
      // Terminate personal data with 0xEE (already filled)
    } else if (blockNum >= 1 && blockNum <= 3) {
      // === SI10 Blocks 1-3: Personal data continuation ===
      // Personal data that overflows from block 0 offset 32 (96 bytes)
      const personalBytes = buildPersonalDataBytes(currentOwnerData);
      const block0PersonalLen = Math.min(personalBytes.length, 96);
      const remaining = personalBytes.slice(block0PersonalLen);
      const blockStart = (blockNum - 1) * 128;
      for (let i = 0; i < 128 && blockStart + i < remaining.length; i++) {
        block[i] = remaining[blockStart + i];
      }
      if (blockNum === 3 && isSiac(cardNumber)) {
        // Battery: date, voltage (stored 2.71 V, measured 2.98 V), threshold 2.44 V, flag, mark
        block[60] = 24; block[61] = 5; block[62] = 1;
        block[71] = batteryMeasured ? 12 : 9;
        block[84] = 6; block[85] = 0xAA;
        block[112] = 0x73; block[113] = 0x69; block[114] = 0x61; block[115] = 0x63;
      }
    } else if (blockNum >= 4) {
      // === SI10 Blocks 4-7: Punches ===
      const punchBlockIdx = blockNum - 4; // 0-3
      const punchStart = punchBlockIdx * 32; // 32 punches per block
      for (let i = 0; i < 32 && punchStart + i < punches.length; i++) {
        const p = punches[punchStart + i];
        const off = i * 4;
        block[off] = (p.controlCode >> 2) & 0xC0; // PTD: high bits of the code
        block[off + 1] = p.controlCode & 0xFF;
        block[off + 2] = (p.time >> 8) & 0xFF;
        block[off + 3] = p.time & 0xFF;
      }
    }
    return block;
  }

  // SI5: one 128-byte block, 12-hour times, at most 30 punches with time.
  function buildSI5Block(cardNumber, punches, hasFinish) {
    const d = new Uint8Array(128);
    const n = si5Number(cardNumber);
    const put = (at, sec) => { const t = sec % 43200; d[at] = (t >> 8) & 0xFF; d[at + 1] = t & 0xFF; };
    d[4] = n.high; d[5] = n.low; d[6] = n.series;
    d[19] = d[20] = d[21] = d[22] = 0xEE;
    if (punches.length > 0 || hasFinish) put(19, 36300);
    if (hasFinish) put(21, 38700);
    d[23] = Math.min(punches.length, 30) + 1;
    put(25, 36000);
    punches.slice(0, 30).forEach((p, k) => {
      const at = 32 + Math.floor(k / 5) * 16 + 1 + (k % 5) * 3;
      d[at] = p.controlCode;
      put(at + 1, p.time);
    });
    return d;
  }

  // SI6: block 0 is the header, punches 1-64 in blocks 6-7, 65-192 in 2-5.
  function buildSI6Block(cardNumber, punches, blockNum, hasFinish) {
    const d = new Uint8Array(128).fill(0xEE);
    const record = (at, code, sec) => {
      const t = sec % 43200;
      d[at] = todayFlags() | (sec >= 43200 ? 1 : 0) | ((code >> 2) & 0xC0);
      d[at + 1] = code & 0xFF; d[at + 2] = (t >> 8) & 0xFF; d[at + 3] = t & 0xFF;
    };
    if (blockNum === 0) {
      for (let i = 4; i < 8; i++) d[i] = 0xED;
      d[11] = (cardNumber >> 16) & 0xFF; d[12] = (cardNumber >> 8) & 0xFF; d[13] = cardNumber & 0xFF;
      d[18] = punches.length; d[19] = punches.length + 1;
      if (hasFinish) record(20, 2, 38700);
      if (punches.length > 0 || hasFinish) record(24, 1, 36300);
      record(28, 3, 36000);
      return d;
    }
    const first = [6, 7, 2, 3, 4, 5].indexOf(blockNum) * 32;
    if (first >= 0) punches.slice(first, first + 32).forEach((p, k) => record(k * 4, p.controlCode, p.time));
    return d;
  }

  function buildReadoutResponseFrame(blockData, blockNum, cmd) {
    // Station code (2 bytes) + block number (1 byte) + block data (128 bytes) = 131 bytes
    const data = new Uint8Array(131);
    data[0] = 0x00; data[1] = 0x7D; // station code
    data[2] = blockNum || 0; // block number
    data.set(blockData, 3);
    return buildFrame(cmd || 0xEF, Array.from(data));
  }

  // ── Mock state ──

  let readController = null;
  let writtenData = [];
  let connected = false;
  let cardInserted = false;
  let currentCardNumber = 0;
  let currentPunches = [];
  let currentHasFinish = true;
  let currentOwnerData = null; // { firstName, lastName, club, ... }
  // Block numbers the mock never answers (a card that cannot be read completely)
  let currentSilentBlocks = [];
  let pendingBlockRequests = [];
  // Set when the host has asked the SIAC to measure its battery (EA 7E ...)
  let batteryMeasured = false;

  // Check if a card number corresponds to an SI10/SI11/SIAC card
  function isLargeCard(cn) {
    return cn >= 7000001 && cn <= 9999999;
  }

  function isSiac(cn) {
    return cn >= 8000001 && cn <= 8999999;
  }

  // Encode a string to CP850 bytes (simplified: ASCII + Scandinavian chars)
  function encodeCp850(str) {
    const cp850Map = {
      'å': 0x86, 'ä': 0x84, 'ö': 0x94, 'Å': 0x8F, 'Ä': 0x8E, 'Ö': 0x99,
      'æ': 0x91, 'Æ': 0x92, 'ø': 0x9B, 'Ø': 0x9D, 'ü': 0x81, 'Ü': 0x9A,
      'é': 0x82, 'É': 0x90, 'è': 0x8A, 'ê': 0x88, 'ë': 0x89,
      'á': 0xA0, 'í': 0xA1, 'ó': 0xA2, 'ú': 0xA3, 'ñ': 0xA4, 'Ñ': 0xA5,
    };
    const bytes = [];
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (cp850Map[ch] !== undefined) {
        bytes.push(cp850Map[ch]);
      } else {
        bytes.push(ch.charCodeAt(0) & 0xFF);
      }
    }
    return bytes;
  }

  // Build semicolon-separated personal data bytes for SI10/SIAC
  function buildPersonalDataBytes(ownerData) {
    if (!ownerData) return [];
    const fields = [
      ownerData.firstName || '',
      ownerData.lastName || '',
      ownerData.sex || '',
      ownerData.dateOfBirth || '',
      ownerData.club || '',
      ownerData.email || '',
      ownerData.phone || '',
      ownerData.city || '',
      ownerData.street || '',
      ownerData.postcode || '',
      ownerData.country || '',
    ];
    return encodeCp850(fields.join(';'));
  }

  function enqueueBytes(bytes) {
    if (readController) {
      readController.enqueue(new Uint8Array(bytes));
    }
  }

  // ── Mock Serial Port ──

  const mockPort = {
    getInfo: () => ({ usbVendorId: 0x10C4, usbProductId: 0xEA60 }),

    open: async (options) => {
      connected = true;
      writtenData = [];
    },

    close: async () => {
      connected = false;
      readController = null;
    },

    get readable() {
      if (!connected) return null;
      return new ReadableStream({
        start(controller) {
          readController = controller;
        },
        cancel() {
          readController = null;
        }
      });
    },

    get writable() {
      if (!connected) return null;
      return new WritableStream({
        write(chunk) {
          const bytes = new Uint8Array(chunk);
          writtenData.push(bytes);

          // Check if this is a read command (0xEF) and respond
          // Frame sent by client: WAKEUP + STX + CMD(0xEF) + LEN(1) + BLOCK_NUM + CRC(2) + ETX
          for (let i = 0; i < bytes.length; i++) {
            if (bytes[i] === 0x02 && bytes[i + 1] === 0xB1 && cardInserted && isSI5(currentCardNumber)) {
              setTimeout(() => {
                const block = buildSI5Block(currentCardNumber, currentPunches, currentHasFinish);
                enqueueBytes(buildFrame(0xB1, [0x00, 0x7D, ...block]));
              }, 10);
            }
            if (bytes[i] === 0x02 && bytes[i + 1] === 0xE1 && cardInserted && isSI6(currentCardNumber)) {
              const blockNum = bytes[i + 3];
              if (currentSilentBlocks.indexOf(blockNum) !== -1) continue;
              setTimeout(() => {
                const block = buildSI6Block(currentCardNumber, currentPunches, blockNum, currentHasFinish);
                enqueueBytes(buildReadoutResponseFrame(block, blockNum, 0xE1));
              }, 10);
              continue;
            }
            if (bytes[i] === 0x02 && bytes[i + 1] === 0xEA && bytes[i + 3] === 0x7E && cardInserted && isSiac(currentCardNumber)) {
              batteryMeasured = true;
              setTimeout(() => enqueueBytes(buildFrame(0xEA, [0x00, 0x7D, 0x7E])), 10);
              continue;
            }
            if (bytes[i] === 0x02 && bytes[i + 1] === 0xEF && cardInserted && !isSI5(currentCardNumber) && !isSI6(currentCardNumber)) {
              // LEN byte is at i+2, BLOCK_NUM at i+3
              const blockNum = bytes[i + 3];
              if (currentSilentBlocks.indexOf(blockNum) !== -1) continue;
              setTimeout(() => {
                const blockData = buildReadoutBlock(currentCardNumber, currentPunches, blockNum, currentHasFinish);
                const response = buildReadoutResponseFrame(blockData, blockNum);
                enqueueBytes(response);
              }, 10);
            }
          }
        }
      });
    }
  };

  // ── Mock navigator.serial ──

  const mockSerial = {
    requestPort: async (options) => {
      return mockPort;
    },

    getPorts: async () => {
      return connected ? [mockPort] : [];
    },

    addEventListener: (type, listener) => {
      // No-op for now
    },

    removeEventListener: (type, listener) => {
      // No-op for now
    }
  };

  // Install mock
  Object.defineProperty(navigator, 'serial', {
    value: mockSerial,
    writable: false,
    configurable: true
  });

  // ── Global test control API ──

  window.__siMock = {
    insertCard: function(cardNumber, punches, options) {
      cardInserted = true;
      batteryMeasured = false;
      currentCardNumber = cardNumber;
      currentPunches = punches || [];
      currentHasFinish = options && options.hasFinish === false ? false : true;
      currentOwnerData = (options && options.ownerData) || null;
      currentSilentBlocks = (options && options.silentBlocks) || [];

      // Send detection frame
      const detFrame = buildDetectionFrame(cardNumber);
      enqueueBytes(detFrame);

      return true;
    },

    removeCard: function() {
      cardInserted = false;
      const frame = buildCardRemovedFrame();
      enqueueBytes(frame);
      return true;
    },

    isConnected: function() {
      return connected;
    },

    getWrittenData: function() {
      return writtenData;
    },

    reset: function() {
      connected = false;
      cardInserted = false;
      currentCardNumber = 0;
      currentPunches = [];
      currentHasFinish = true;
      currentOwnerData = null;
      currentSilentBlocks = [];
      writtenData = [];
      readController = null;
    }
  };
})();
`;
}
