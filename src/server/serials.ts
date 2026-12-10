import { HttpError } from "./auth";
import type { Queryable, Row } from "./db";

const NATIONAL_SERIAL_RE = /^(\d{3})-(\d{5})-(\d{4})-(\d)$/;

export function luhnCheckDigit(digits: string): string {
  if (!/^\d+$/.test(digits)) throw new Error("Luhn input must contain only digits");
  let sum = 0;
  for (let offset = 0; offset < digits.length; offset++) {
    let value = Number(digits[digits.length - 1 - offset]);
    if (offset % 2 === 0) {
      value *= 2;
      if (value > 9) value -= 9;
    }
    sum += value;
  }
  return String((10 - (sum % 10)) % 10);
}

export function createNationalSerial(examCode: string, committeeCode: string, sequence: number): string {
  if (!/^\d{3}$/.test(examCode) || !/^\d{5}$/.test(committeeCode) || !Number.isInteger(sequence) || sequence < 1 || sequence > 9999) {
    throw new Error("Invalid national serial fields");
  }
  const seq = String(sequence).padStart(4, "0");
  const body = `${examCode}${committeeCode}${seq}`;
  return `${examCode}-${committeeCode}-${seq}-${luhnCheckDigit(body)}`;
}

export function isValidNationalSerial(serial: string): boolean {
  const match = serial.match(NATIONAL_SERIAL_RE);
  return Boolean(match && luhnCheckDigit(`${match[1]}${match[2]}${match[3]}`) === match[4]);
}

export async function allocateNationalSerial(q: Queryable, examId: string, committeeId: string): Promise<string> {
  const range = (await q.query<Row>(
    `SELECT e.serial_code AS exam_code, c.serial_code AS committee_code,
            r.range_start, r.range_end, r.next_sequence
       FROM exams e
       JOIN exam_committees ec ON ec.exam_id=e.id
       JOIN committees c ON c.id=ec.committee_id
       JOIN committee_serial_ranges r ON r.committee_id=c.id AND r.exam_id=e.id
      WHERE e.id=$1 AND c.id=$2
      FOR UPDATE OF r`,
    [examId, committeeId],
  ))[0];
  if (!range) throw new HttpError(409, "serial_range_not_found");

  const sequence = Number(range.next_sequence);
  if (sequence < Number(range.range_start) || sequence > Number(range.range_end)) {
    throw new HttpError(409, "serial_range_exhausted", { committeeId, rangeEnd: range.range_end });
  }
  await q.query(
    "UPDATE committee_serial_ranges SET next_sequence=$3 WHERE committee_id=$1 AND exam_id=$2",
    [committeeId, examId, sequence + 1],
  );
  return createNationalSerial(String(range.exam_code), String(range.committee_code), sequence);
}
