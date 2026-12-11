import { describe, expect, it, vi } from 'vitest';

import { duplicatePhotoMetadata } from '../../fixtures/duplicatePhoto';
import { LayoutInspectorProvider } from '../../../src/views/layoutInspector';
import type { ConnectionProfile } from '../../../src/types/fm';

const profile: ConnectionProfile = {
  id: 'p1',
  name: 'Dev',
  authMode: 'direct',
  serverUrl: 'https://fm.example.com',
  database: 'CRM'
};

function createProvider() {
  const profileStore = {
    getProfile: vi.fn().mockResolvedValue(profile)
  };
  const schemaService = {
    getLayoutSchema: vi.fn().mockResolvedValue({
      supported: true,
      fromCache: false,
      fields: [
        { name: 'Name', type: 'normal', result: 'number', maxRepeat: 2 },
        { name: 'GlobalStatus', result: 'text', isGlobal: true, validation: { notEmpty: true } }
      ],
      metadata: {
        portalMetaData: {
          Lines: [{ name: 'LineItems::Amount', result: 'number' }]
        },
        valueLists: [{ name: 'Statuses', values: [] }]
      }
    }),
    invalidateLayout: vi.fn()
  };

  return {
    provider: new LayoutInspectorProvider(profileStore as never, schemaService as never),
    profileStore,
    schemaService
  };
}

describe('LayoutInspectorProvider', () => {
  it('says how many fields a portal has, in the singular and the plural', async () => {
    const { provider, schemaService } = createProvider();
    provider.selectLayout('p1', 'Contact Details');
    const categories = await provider.getChildren();
    const portals = categories.find((category) => category.label === 'Portals');
    const [single] = await provider.getChildren(portals);
    expect(single?.tooltip).toContain('1 field');
    expect(single?.tooltip).not.toContain('1 fields');

    schemaService.getLayoutSchema.mockResolvedValueOnce({
      supported: true,
      fromCache: false,
      fields: [],
      metadata: {
        portalMetaData: {
          Lines: [
            { name: 'LineItems::Amount', result: 'number' },
            { name: 'LineItems::Quantity', result: 'number' }
          ]
        },
        valueLists: []
      }
    } as never);
    provider.selectLayout('p1', 'Orders');
    const again = await provider.getChildren();
    const portalsAgain = again.find((category) => category.label === 'Portals');
    const [plural] = await provider.getChildren(portalsAgain);
    expect(plural?.tooltip).toContain('2 fields');
  });

  it('renders one key for duplicate Photo containers', async () => {
    const { provider, schemaService } = createProvider();
    schemaService.getLayoutSchema.mockResolvedValueOnce({
      supported: true,
      fromCache: false,
      fields: duplicatePhotoMetadata.fieldMetaData,
      metadata: duplicatePhotoMetadata
    } as never);
    provider.selectLayout('p1', 'Contact Details');
    const categories = await provider.getChildren();
    const fields = await provider.getChildren(categories[0]);
    expect(fields.map((field) => field.label)).toEqual(['Photo']);
    expect(fields.map((field) => field.description)).toEqual(['container']);
    expect(categories[0]?.description).toBe('1 (repeated fields shown once)');
    expect(categories[0]?.tooltip).toContain('Repeated fields are shown once');
    expect(categories[0]?.tooltip).toContain('Photo');
  });

  it('renders the four layout inspector categories for the selected layout', async () => {
    const { provider } = createProvider();
    provider.selectLayout('p1', 'Contacts');

    const children = await provider.getChildren();

    expect(children.map((item) => item.label)).toEqual([
      'Fields',
      'Portals',
      'Value Lists',
      'Field Validation'
    ]);
    expect(children.map((item) => item.description)).toEqual(['3', '1', '1', '1']);
  });

  it('uses its session cache until refresh is requested', async () => {
    const { provider, schemaService } = createProvider();
    provider.selectLayout('p1', 'Contacts');

    await provider.getChildren();
    await provider.getChildren();

    expect(schemaService.getLayoutSchema).toHaveBeenCalledTimes(1);

    await provider.refreshCurrent();
    await provider.getChildren();

    expect(schemaService.invalidateLayout).toHaveBeenCalledWith(profile, 'Contacts');
    expect(schemaService.getLayoutSchema).toHaveBeenCalledTimes(2);
  });
});

it('shows result type, kind and repetitions in the Fields tree', async () => {
  const { provider } = createProvider();
  provider.selectLayout('p1', 'Contacts');
  const categories = await provider.getChildren();
  const fields = await provider.getChildren(categories[0]);
  expect(fields[0]?.description).toContain('number');
  expect(fields[0]?.tooltip).toContain('Kind: normal');
  expect(fields[0]?.tooltip).toContain('Repetitions: 2');
});
