import { cardSecondsToDs, type SICardReadout } from "../si-protocol";
import type { CardReadPayload } from "./db";

/**
 * The readout's `metadata` as it is stored: what a card with a battery tells
 * about itself, the fractions of the start and finish seconds (1/256 s) and
 * the warnings about odd card memory, joined with ";". Undefined when empty.
 */
export function cardReadMetadata(readout: SICardReadout): CardReadPayload["metadata"] {
  const all: NonNullable<CardReadPayload["metadata"]> = {
    batteryDate: readout.metadata?.batteryDate,
    productionDate: readout.metadata?.productionDate,
    hardwareVersion: readout.metadata?.hardwareVersion,
    softwareVersion: readout.metadata?.softwareVersion,
    clearCount: readout.metadata?.clearCount,
    batteryThreshold: readout.metadata?.batteryThreshold,
    // 0 / 1: the stored metadata holds only text and numbers.
    batteryFlagOk: asNumber(readout.metadata?.batteryFlagOk),
    voltageMeasured: asNumber(readout.metadata?.voltageMeasured),
    startSubSecond: readout.startSubSecond,
    finishSubSecond: readout.finishSubSecond,
    readWarnings: readout.warnings?.join(";"),
  };
  const set = Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined));
  return Object.keys(set).length > 0 ? set : undefined;
}

function asNumber(flag: boolean | undefined): number | undefined {
  return flag === undefined ? undefined : flag ? 1 : 0;
}

/**
 * Build the offline `card.read` outbox payload from a WebSerial readout.
 *
 * SI hardware speaks **seconds since midnight**; the API contract (and the
 * `storeReadout` mutation the queue drains into) is **absolute deciseconds**.
 * The conversion must happen here, exactly like the online path multiplies by
 * 10 before calling `storeReadout` — a payload queued in raw seconds would be
 * applied 10x off once connectivity returns.
 */
export function toOfflineCardReadPayload(
  readout: SICardReadout,
  punchesFresh: boolean,
): CardReadPayload {
  const toDeciseconds = (t: number | null | undefined): number | undefined =>
    t !== null && t !== undefined ? cardSecondsToDs(t) : undefined;

  return {
    cardNo: readout.cardNumber,
    punches: readout.punches.map((p) => ({
      controlCode: p.controlCode,
      time: cardSecondsToDs(p.time),
      ...(p.subSecond != null ? { subSecond: p.subSecond } : {}),
      ...(p.unit != null ? { unit: p.unit } : {}),
    })),
    checkTime: toDeciseconds(readout.checkTime),
    startTime: toDeciseconds(readout.startTime),
    finishTime: toDeciseconds(readout.finishTime),
    cardType: readout.cardType,
    punchesFresh,
    batteryVoltage: readout.batteryVoltage ?? undefined,
    ownerData: readout.ownerData
      ? {
          firstName: readout.ownerData.firstName,
          lastName: readout.ownerData.lastName,
          sex: readout.ownerData.sex,
          dateOfBirth: readout.ownerData.dateOfBirth,
          club: readout.ownerData.club,
          phone: readout.ownerData.phone,
          email: readout.ownerData.email,
          country: readout.ownerData.country,
        }
      : undefined,
    metadata: cardReadMetadata(readout),
  };
}
