import { describe, expect, it } from 'vitest';
import { staffDashboard } from './filemaker-staff-adapter';

const environment = {
  FMWEB_BRIDGE_URL: 'http://127.0.0.1:43123/fm',
  FMWEB_BRIDGE_TOKEN: 'synthetic-bridge-token'
};

function bridgeReply(body: unknown): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })) as unknown as typeof fetch;
}

describe('the staff dashboard preview handoff', () => {
  it('passes a bounded aggregate summary through', async () => {
    const summary = {
      matched: 2,
      total: 5,
      missingAmounts: 0,
      invalidAmounts: 0,
      groups: [{ key: 'Active', label: 'Active', count: 2, total: 5 }]
    };
    const result = await staffDashboard(
      'contacts',
      undefined,
      bridgeReply({ status: 'ok', summary }),
      environment
    );
    expect(result).toEqual({ status: 'ok', summary });
  });

  it('reports an oversized or malformed bridge summary as uncertain instead of an empty ok', async () => {
    const oversized = {
      matched: 1001,
      total: 1001,
      missingAmounts: 0,
      invalidAmounts: 0,
      groups: Array.from({ length: 1001 }, (_, index) => ({
        key: `G${index}`,
        label: `G${index}`,
        count: 1,
        total: 1
      }))
    };
    expect(
      await staffDashboard('contacts', undefined, bridgeReply({ status: 'ok', summary: oversized }), environment)
    ).toEqual({ status: 'uncertain' });

    const malformed = {
      matched: -1,
      total: 5,
      missingAmounts: 0,
      invalidAmounts: 0,
      groups: []
    };
    expect(
      await staffDashboard('contacts', undefined, bridgeReply({ status: 'ok', summary: malformed }), environment)
    ).toEqual({ status: 'uncertain' });
  });
});
