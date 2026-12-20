import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as vscode from 'vscode';

import { registerCoreCommands } from '../../../src/commands/index';
import * as adkProject from '../../../src/services/adkProject';
import * as certificateTrust from '../../../src/services/certificateTrust';
import { command, resetCommandMocks, profile } from '../../helpers/commandHarness';

// The wizard is the thing every guard in this file is guarding, so spy on it rather than
// constructing a webview panel: what matters here is whether it is opened, with which profile.
const wizard = vi.hoisted(() => ({ createOrShow: vi.fn() }));

vi.mock('../../../src/webviews/connectionWizard', () => ({
  ConnectionWizardPanel: { createOrShow: wizard.createOrShow, currentPanel: undefined }
}));

type Spy = ReturnType<typeof vi.fn>;

interface MockDeps {
  context: vscode.ExtensionContext;
  profileStore: {
    upsertProfile: Spy;
    removeProfile: Spy;
    getProfile: Spy;
    listProfiles: Spy;
    getActiveProfileId: Spy;
    setActiveProfileId: Spy;
  };
  secretStore: Record<string, Spy>;
  savedQueriesStore: Record<string, Spy>;
  fmClient: Record<string, Spy>;
  logger: Record<string, Spy>;
  roleGuard: { assertFeature: Spy; isProfileLocked: Spy };
  refreshExplorer: Spy;
  refreshConnectionStatus: Spy;
  onProfileDisconnected: Spy;
}

/** Registers the commands under test; the mock deps only have to satisfy the guard logic. */
function register(deps: MockDeps): void {
  registerCoreCommands(deps as never);
}

function makeDeps(overrides: Partial<MockDeps> = {}): MockDeps {
  return {
    context: {
      subscriptions: [],
      extensionUri: { fsPath: '/ext' }
    } as unknown as vscode.ExtensionContext,
    profileStore: baseProfileStore(),
    secretStore: {
      setPassword: vi.fn(),
      deletePassword: vi.fn(),
      setProxyApiKey: vi.fn(),
      deleteProxyApiKey: vi.fn(),
      clearProfileSecretsForRetarget: vi.fn(),
      getPassword: vi.fn(),
      getProxyApiKey: vi.fn()
    },
    savedQueriesStore: { removeQueriesForProfile: vi.fn() },
    fmClient: {
      createSession: vi.fn(),
      deleteSession: vi.fn(),
      invalidateProfileCache: vi.fn(),
      clearAuthPause: vi.fn(),
      listLayouts: vi.fn().mockResolvedValue([]),
      findRecords: vi.fn().mockResolvedValue({ data: [] })
    },
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    roleGuard: {
      assertFeature: vi.fn().mockResolvedValue(true),
      isProfileLocked: vi.fn().mockReturnValue(false)
    },
    refreshExplorer: vi.fn(),
    refreshConnectionStatus: vi.fn(),
    onProfileDisconnected: vi.fn(),
    ...overrides
  };
}

function baseProfileStore(): MockDeps['profileStore'] {
  return {
    upsertProfile: vi.fn(),
    removeProfile: vi.fn(),
    getProfile: vi.fn(),
    listProfiles: vi.fn().mockResolvedValue([]),
    getActiveProfileId: vi.fn().mockReturnValue(undefined),
    setActiveProfileId: vi.fn()
  };
}

/** A full profile store whose `getProfile` answers for `p1` only. */
function storeWithProfile(found: typeof profile | undefined): MockDeps['profileStore'] {
  const store = baseProfileStore();
  store.getProfile = vi.fn().mockResolvedValue(found);
  return store;
}

const DENYING_GUARD: MockDeps['roleGuard'] = {
  assertFeature: vi.fn().mockResolvedValue(false),
  isProfileLocked: vi.fn().mockReturnValue(false)
};

const LOCKED_GUARD: MockDeps['roleGuard'] = {
  assertFeature: vi.fn().mockResolvedValue(true),
  isProfileLocked: vi.fn().mockReturnValue(true)
};

describe('connection profile command guards', () => {
  beforeEach(() => {
    resetCommandMocks();
    wizard.createOrShow.mockClear();
  });

  describe('addConnectionProfile', () => {
    it('opens nothing when the role guard denies writeOperations', async () => {
      const deps = makeDeps({ roleGuard: DENYING_GUARD });
      register(deps);

      await command('addConnectionProfile')();

      expect(deps.roleGuard.assertFeature).toHaveBeenCalledWith(
        'writeOperations',
        'Add Connection Profile'
      );
      expect(wizard.createOrShow).not.toHaveBeenCalled();
    });

    it('opens the wizard when the role guard allows it', async () => {
      const deps = makeDeps();
      register(deps);

      await command('addConnectionProfile')();

      expect(wizard.createOrShow).toHaveBeenCalledTimes(1);
      expect(wizard.createOrShow).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        undefined,
        expect.objectContaining({ afterSave: undefined })
      );
    });

    it('carries a portal draft through afterSave when the portal asked to continue', async () => {
      register(makeDeps());

      await command('addConnectionProfile')({
        continueToFmWebApp: true,
        draft: true,
        starter: 'starter-9'
      });

      expect(wizard.createOrShow).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        undefined,
        expect.objectContaining({ afterSave: { source: 'draft', starter: 'starter-9' } })
      );
    });

    it('treats a continue request without a draft as a filemaker-sourced afterSave', async () => {
      register(makeDeps());

      await command('addConnectionProfile')({ continueToFmWebApp: true });

      expect(wizard.createOrShow).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        undefined,
        expect.objectContaining({ afterSave: { source: 'filemaker', starter: undefined } })
      );
    });

    it('carries a layout-derived app id and title through afterSave', async () => {
      register(makeDeps());

      await command('addConnectionProfile')({
        continueToFmWebApp: true,
        appId: 'customer-intake',
        title: 'Customer Intake'
      });

      expect(wizard.createOrShow).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        undefined,
        expect.objectContaining({
          afterSave: {
            source: 'filemaker',
            starter: undefined,
            appId: 'customer-intake',
            title: 'Customer Intake'
          }
        })
      );
    });

    it('ignores an unrelated argument', async () => {
      register(makeDeps());

      await command('addConnectionProfile')({ somethingElse: true });

      expect(wizard.createOrShow).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        undefined,
        expect.objectContaining({ afterSave: undefined })
      );
    });
  });

  describe('editConnectionProfile', () => {
    it('does nothing when the profile no longer exists', async () => {
      const deps = makeDeps({ profileStore: storeWithProfile(undefined) });
      register(deps);

      await command('editConnectionProfile')({ profileId: 'p1' });

      expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
        expect.stringContaining('no longer exists')
      );
      expect(wizard.createOrShow).not.toHaveBeenCalled();
      expect(deps.roleGuard.assertFeature).not.toHaveBeenCalled();
    });

    it('refuses a profile locked by enterprise configuration before asking for the feature', async () => {
      const deps = makeDeps({ roleGuard: LOCKED_GUARD, profileStore: storeWithProfile(profile) });
      register(deps);

      await command('editConnectionProfile')({ profileId: 'p1' });

      expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
        'This profile is locked by enterprise configuration.'
      );
      expect(deps.roleGuard.assertFeature).not.toHaveBeenCalled();
      expect(wizard.createOrShow).not.toHaveBeenCalled();
    });

    it('does not open the wizard when the role guard denies writeOperations', async () => {
      const deps = makeDeps({ roleGuard: DENYING_GUARD, profileStore: storeWithProfile(profile) });
      register(deps);

      await command('editConnectionProfile')({ profileId: 'p1' });

      expect(deps.roleGuard.assertFeature).toHaveBeenCalledWith(
        'writeOperations',
        'Edit Connection Profile'
      );
      expect(wizard.createOrShow).not.toHaveBeenCalled();
    });

    it('opens the wizard on the profile being edited', async () => {
      register(makeDeps({ profileStore: storeWithProfile(profile) }));

      await command('editConnectionProfile')({ profileId: 'p1' });

      expect(wizard.createOrShow).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        profile,
        expect.objectContaining({ getTestPolicy: undefined })
      );
    });
  });

  describe('removeConnectionProfile', () => {
    it('does not ask for confirmation when the profile no longer exists', async () => {
      const deps = makeDeps({ profileStore: storeWithProfile(undefined) });
      register(deps);

      await command('removeConnectionProfile')({ profileId: 'p1' });

      expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
        expect.stringContaining('no longer exists')
      );
      expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
      expect(deps.profileStore.removeProfile).not.toHaveBeenCalled();
    });

    it('refuses a locked profile without confirming or removing it', async () => {
      const deps = makeDeps({ roleGuard: LOCKED_GUARD, profileStore: storeWithProfile(profile) });
      register(deps);

      await command('removeConnectionProfile')({ profileId: 'p1' });

      expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
        'This profile is locked by enterprise configuration.'
      );
      expect(deps.profileStore.removeProfile).not.toHaveBeenCalled();
      expect(deps.roleGuard.assertFeature).not.toHaveBeenCalled();
    });

    it('does not confirm or remove when the role guard denies writeOperations', async () => {
      const deps = makeDeps({ roleGuard: DENYING_GUARD, profileStore: storeWithProfile(profile) });
      register(deps);

      await command('removeConnectionProfile')({ profileId: 'p1' });

      expect(deps.roleGuard.assertFeature).toHaveBeenCalledWith(
        'writeOperations',
        'Remove Connection Profile'
      );
      expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
      expect(deps.profileStore.removeProfile).not.toHaveBeenCalled();
    });
  });

  describe('trustServerCertificate', () => {
    it('does nothing when the profile no longer exists', async () => {
      const deps = makeDeps({ profileStore: storeWithProfile(undefined) });
      register(deps);

      await command('trustServerCertificate')({ profileId: 'p1' });

      expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
        expect.stringContaining('no longer exists')
      );
      expect(deps.roleGuard.assertFeature).not.toHaveBeenCalled();
    });

    it('refuses a locked profile before asking for the feature', async () => {
      const deps = makeDeps({ roleGuard: LOCKED_GUARD, profileStore: storeWithProfile(profile) });
      register(deps);

      await command('trustServerCertificate')({ profileId: 'p1' });

      expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
        'This profile is locked by enterprise configuration.'
      );
      expect(deps.roleGuard.assertFeature).not.toHaveBeenCalled();
    });

    it('does not prompt to trust a certificate when the role guard denies writeOperations', async () => {
      const deps = makeDeps({ roleGuard: DENYING_GUARD, profileStore: storeWithProfile(profile) });
      const review = vi
        .spyOn(certificateTrust, 'reviewAndTrustCertificate')
        .mockResolvedValue(undefined);
      register(deps);

      await command('trustServerCertificate')({ profileId: 'p1' });

      expect(deps.roleGuard.assertFeature).toHaveBeenCalledWith(
        'writeOperations',
        'Trust Server Certificate'
      );
      // The decision point is the review itself: nothing downstream of this guard opens a dialog,
      // so asserting on a dialog would pass even with the guard removed.
      expect(review).not.toHaveBeenCalled();
      expect(deps.profileStore.upsertProfile).not.toHaveBeenCalled();
    });
  });

  describe('disconnect', () => {
    it('does nothing when the profile no longer exists', async () => {
      const deps = makeDeps({ profileStore: storeWithProfile(undefined) });
      register(deps);

      await command('disconnect')({ profileId: 'p1' });

      expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
        expect.stringContaining('no longer exists')
      );
      expect(deps.fmClient.deleteSession).not.toHaveBeenCalled();
    });

    it('ends the session, clears the active profile and refreshes the views', async () => {
      const deps = makeDeps({
        profileStore: {
          ...storeWithProfile(profile),
          getActiveProfileId: vi.fn().mockReturnValue('p1')
        }
      });
      register(deps);

      await command('disconnect')({ profileId: 'p1' });

      expect(deps.fmClient.deleteSession).toHaveBeenCalledExactlyOnceWith(profile);
      expect(deps.profileStore.setActiveProfileId).toHaveBeenCalledExactlyOnceWith(undefined);
      expect(deps.onProfileDisconnected).toHaveBeenCalledExactlyOnceWith('p1');
      expect(deps.refreshExplorer).toHaveBeenCalledTimes(1);
      expect(deps.refreshConnectionStatus).toHaveBeenCalledTimes(1);
      expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
        'Disconnected from "Development".'
      );
    });

    it('leaves the active profile alone when disconnecting a different one', async () => {
      const other = { ...profile, id: 'p2', name: 'Other' };
      const deps = makeDeps({
        profileStore: {
          ...storeWithProfile(other),
          getActiveProfileId: vi.fn().mockReturnValue('p1')
        }
      });
      register(deps);

      await command('disconnect')({ profileId: 'p2' });

      expect(deps.profileStore.setActiveProfileId).not.toHaveBeenCalled();
      expect(deps.onProfileDisconnected).toHaveBeenCalledExactlyOnceWith('p2');
      expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
        'Disconnected from "Other".'
      );
    });
  });

  describe('listLayouts', () => {
    it('does nothing when the profile no longer exists', async () => {
      const deps = makeDeps({ profileStore: storeWithProfile(undefined) });
      register(deps);

      await command('listLayouts')({ profileId: 'p1' });

      expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
        expect.stringContaining('no longer exists')
      );
      expect(deps.fmClient.listLayouts).not.toHaveBeenCalled();
    });
  });

  describe('adkConnect', () => {
    it('opens nothing when the role guard denies writeOperations', async () => {
      const deps = makeDeps({ roleGuard: DENYING_GUARD });
      const read = vi.spyOn(adkProject, 'readAdkProject').mockResolvedValue({
        files: [{ key: 'Hosted', kind: 'hosted', database: 'Contacts', host: 'fm.example.test' }],
        issues: []
      });
      try {
        // The picker labels each file with its folder name, so the fixture folder needs one.
        const workspace = vscode.workspace as unknown as { workspaceFolders: unknown[] };
        workspace.workspaceFolders = [
          { uri: vscode.Uri.file('/tmp/workspace'), name: 'workspace' }
        ];
        register(deps);

        await command('adkConnect')();

        expect(deps.roleGuard.assertFeature).toHaveBeenCalledWith(
          'writeOperations',
          'Add Connection Profile'
        );
        expect(wizard.createOrShow).not.toHaveBeenCalled();
      } finally {
        read.mockRestore();
      }
    });

    it('hands a single hosted adk.json file to the connection wizard', async () => {
      const read = vi.spyOn(adkProject, 'readAdkProject').mockResolvedValue({
        files: [{ key: 'Hosted', kind: 'hosted', database: 'Contacts', host: 'fm.example.test' }],
        issues: []
      });
      try {
        // The picker labels every file with its folder name, so the fixture folder needs one.
        const workspace = vscode.workspace as unknown as { workspaceFolders: unknown[] };
        workspace.workspaceFolders = [
          { uri: vscode.Uri.file('/tmp/workspace'), name: 'workspace' }
        ];
        register(makeDeps());

        await command('adkConnect')();

        expect(wizard.createOrShow).toHaveBeenCalledTimes(1);
        expect(wizard.createOrShow).toHaveBeenCalledWith(
          expect.anything(),
          expect.anything(),
          expect.anything(),
          expect.anything(),
          expect.anything(),
          undefined,
          expect.objectContaining({
            prefill: expect.objectContaining({ serverUrl: 'https://fm.example.test' })
          })
        );
      } finally {
        read.mockRestore();
      }
    });
  });
});
