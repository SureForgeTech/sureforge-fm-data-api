import { isJsonObject } from '../responseGuard';

const hasSourceContext =
  JSON.parse('0', (_key, _value, context?: { source?: string }) => context?.source) === '0';
const jsonStringOrNumber =
  /"[^"\\]*(?:\\[\s\S][^"\\]*)*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/g;

/** Compare decimal values without depending on exponent notation or insignificant zeroes. */
function decimalIdentity(text: string): string {
  const [mantissa, exponent = '0'] = text.split(/[eE]/);
  const [integer, fraction = ''] = mantissa!.split('.');
  const digits = `${integer}${fraction}`.replace(/^-?0*/, '');
  if (!digits) return '0';
  let end = digits.length;
  while (digits.charCodeAt(end - 1) === 48) end--;
  const significant = digits.slice(0, end);
  return `${significant}e${Number(exponent) - fraction.length + digits.length - significant.length}`;
}

function losesPrecision(source: string, number: number): boolean {
  const roundTrip = String(number);
  return (
    source !== roundTrip &&
    (!Number.isFinite(number) || decimalIdentity(source) !== decimalIdentity(roundTrip))
  );
}

/** Axios must pass the original JSON text here before its default parser rounds the numbers. */
export function parseResponseJson(body: unknown): unknown {
  if (typeof body !== 'string') return body;

  try {
    if (hasSourceContext) {
      let changed = false;
      try {
        const exact: unknown = JSON.parse(
          body,
          (_key, value: unknown, context?: { source?: string }) => {
            if (
              typeof value !== 'number' ||
              context?.source === undefined ||
              !losesPrecision(context.source, value)
            )
              return value;
            changed = true;
            return context.source;
          }
        );
        if (!changed) return exact;
        const plain: unknown = JSON.parse(body);
        copyExactFields(plain, exact);
        return plain;
      } catch (error) {
        // The reviver walks recursively. A deeply nested value can still be read by the pre-pass.
        if (!(error instanceof RangeError)) throw error;
      }
    }

    // Validate the original first. The pre-pass must never make invalid JSON acceptable.
    const plain: unknown = JSON.parse(body);
    const rewritten = body.replace(jsonStringOrNumber, (source) =>
      source[0] !== '"' && losesPrecision(source, Number(source)) ? JSON.stringify(source) : source
    );
    if (rewritten !== body) copyExactFields(plain, JSON.parse(rewritten));
    return plain;
  } catch {
    // The response guard supplies the existing error for non-JSON and incomplete responses.
    return body;
  }
}

function recordsOf(envelope: unknown): unknown[] {
  return isJsonObject(envelope) &&
    isJsonObject(envelope.response) &&
    Array.isArray(envelope.response.data)
    ? envelope.response.data
    : [];
}

function copyExactFields(plain: unknown, exact: unknown): void {
  const exactRecords = recordsOf(exact);
  recordsOf(plain).forEach((record, index) => {
    const exactRecord = exactRecords[index];
    if (!isJsonObject(record) || !isJsonObject(exactRecord)) return;
    if (isJsonObject(exactRecord.fieldData)) record.fieldData = exactRecord.fieldData;

    const exactPortals = exactRecord.portalData;
    if (!isJsonObject(record.portalData) || !isJsonObject(exactPortals)) return;
    for (const [portal, rows] of Object.entries(record.portalData)) {
      const exactRows = exactPortals[portal];
      if (!Array.isArray(rows) || !Array.isArray(exactRows)) continue;
      rows.forEach((row: unknown, rowIndex) => {
        const exactRow: unknown = exactRows[rowIndex];
        if (!isJsonObject(row) || !isJsonObject(exactRow)) return;
        for (const field of Object.keys(row)) {
          if (field !== 'recordId' && field !== 'modId') row[field] = exactRow[field];
        }
      });
    }
  });
}
