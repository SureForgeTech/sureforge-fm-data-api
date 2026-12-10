import { expect, it, vi } from 'vitest';
import { parseResponseJson } from '../../src/services/fmClient/responseJson';

const integer = '12345678901234567890';
const decimal = '0.12345678901234567890123';
const escapedText = '"12345678901234567890"\\end';
const body = `{"response":{"data":[{"recordId":${integer},"modId":${integer},
  "fieldData":{" Exact field ":${integer},"recordId":${decimal},"text":${JSON.stringify(escapedText)},
    "negative":-4.0000000000000000000001,"exponent":-12345678901234567890e+2,
    "underflow":1e-999,"overflow":1e999,"exactLarge":9007199254740992,
    "normal":[1.20e+1,0.25,2,1e-7,0e9999,-0],"\\u0030":[${decimal}],"__proto__":${decimal}},
  "portalData":{" Exact portal ":[{"recordId":${integer},"modId":${integer},"Related::Amount":${decimal}}]},
  "portalDataInfo":[{"foundCount":${integer}}]}],"dataInfo":{"foundCount":${integer},"totalRecordCount":${integer}}},
  "messages":[{"code":"0"}]}`;

it.each(['runtime parser', 'fallback tokenizer'])(
  'preserves only rounded record values with the %s',
  async (mode) => {
    let parse = parseResponseJson;
    if (mode === 'fallback tokenizer') {
      vi.resetModules();
      const original = JSON.parse;
      const spy = vi.spyOn(JSON, 'parse').mockImplementation((text, reviver) =>
        original(
          text,
          reviver &&
            function (this: unknown, key, value) {
              return reviver.call(this, key, value);
            }
        )
      );
      try {
        parse = (await import('../../src/services/fmClient/responseJson')).parseResponseJson;
      } finally {
        spy.mockRestore();
      }
    }

    const parsed = parse(body);
    expect(parsed).toMatchObject({
      response: {
        data: [
          {
            recordId: Number(integer),
            modId: Number(integer),
            fieldData: {
              ' Exact field ': integer,
              recordId: decimal,
              text: escapedText,
              negative: '-4.0000000000000000000001',
              exponent: '-12345678901234567890e+2',
              underflow: '1e-999',
              overflow: '1e999',
              exactLarge: 9007199254740992,
              normal: [12, 0.25, 2, 1e-7, 0, -0],
              '0': [decimal]
            },
            portalData: {
              ' Exact portal ': [
                { recordId: Number(integer), modId: Number(integer), 'Related::Amount': decimal }
              ]
            },
            portalDataInfo: [{ foundCount: Number(integer) }]
          }
        ],
        dataInfo: { foundCount: Number(integer), totalRecordCount: Number(integer) }
      }
    });
    const fieldData = (
      parsed as { response: { data: Array<{ fieldData: Record<string, unknown> }> } }
    ).response.data[0]!.fieldData;
    expect(Object.getOwnPropertyDescriptor(fieldData, '__proto__')?.value).toBe(decimal);
    expect(Object.getPrototypeOf(fieldData)).toBe(Object.prototype);
    const invalid = `{${integer}:1}`;
    expect(parse(invalid)).toBe(invalid);
  }
);
