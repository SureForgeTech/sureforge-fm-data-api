import { jobStatusText } from '../services/jobRunner';
import * as vscode from 'vscode';

import type { EnvironmentSetStore } from '../enterprise/environmentSetStore';
import type { OfflineModeService } from '../offline/offlineModeService';
import type { FMClient } from '../services/fmClient';
import type { JobRunner } from '../services/jobRunner';
import type { Logger } from '../services/logger';
import type { ProfileStore } from '../services/profileStore';
import type { SavedQueriesStore } from '../services/savedQueriesStore';
import { UNSUPPORTED_METADATA_MESSAGE, type SchemaService } from '../services/schemaService';
import type { SchemaSnapshotStore } from '../services/schemaSnapshotStore';
import type { ConnectionProfile, FileMakerFieldMetadata, JobSummary } from '../types/fm';
import { toShortErrorSummary, toUserErrorMessage } from '../utils/errorUx';
import { fieldType, layoutFieldKind } from '@fmweb/shared/dist/record-edit';
import { extractValueLists } from '../utils/valueListParser';
import { describeTlsSettings } from '../utils/tlsProfile';
import { NO_LAYOUTS_MESSAGE } from '../commands/common';

export type ExplorerNodeKind =
  | 'offlineBadge'
  | 'jobsRoot'
  | 'job'
  | 'environmentSetsRoot'
  | 'environmentSet'
  | 'environmentSetAction'
  | 'profile'
  | 'savedQueriesRoot'
  | 'savedQuery'
  | 'layout'
  | 'fieldsRoot'
  | 'field'
  | 'schemaSnapshotsRoot'
  | 'schemaSnapshot'
  | 'schemaDiffAction'
  | 'valueListsRoot'
  | 'valueList'
  | 'placeholder';

export class FMExplorerItem extends vscode.TreeItem {
  public readonly kind: ExplorerNodeKind;
  public readonly profileId?: string;
  public readonly layoutName?: string;
  public readonly queryId?: string;
  public readonly fieldName?: string;
  public readonly snapshotId?: string;
  public readonly jobId?: string;
  public readonly environmentSetId?: string;

  public constructor(options: {
    id?: string;
    kind: ExplorerNodeKind;
    label: string;
    collapsibleState?: vscode.TreeItemCollapsibleState;
    profileId?: string;
    layoutName?: string;
    queryId?: string;
    fieldName?: string;
    snapshotId?: string;
    jobId?: string;
    environmentSetId?: string;
    description?: string;
    tooltip?: string;
    contextValue?: string;
    command?: vscode.Command;
    iconPath?: vscode.ThemeIcon;
  }) {
    super(options.label, options.collapsibleState ?? vscode.TreeItemCollapsibleState.None);

    this.id = options.id;
    this.kind = options.kind;
    this.profileId = options.profileId;
    this.layoutName = options.layoutName;
    this.queryId = options.queryId;
    this.fieldName = options.fieldName;
    this.snapshotId = options.snapshotId;
    this.jobId = options.jobId;
    this.environmentSetId = options.environmentSetId;
    this.description = options.description;
    this.tooltip = options.tooltip;
    this.contextValue = options.contextValue;
    this.command = options.command;
    this.iconPath = options.iconPath;
  }
}

export class FMExplorerProvider implements vscode.TreeDataProvider<FMExplorerItem> {
  private readonly onDidChangeTreeDataEmitter = new vscode.EventEmitter<
    FMExplorerItem | undefined
  >();

  public readonly onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event;

  public constructor(
    private readonly profileStore: ProfileStore,
    private readonly savedQueriesStore: SavedQueriesStore,
    private readonly fmClient: FMClient,
    private readonly schemaService: SchemaService,
    private readonly snapshotStore: SchemaSnapshotStore,
    private readonly jobRunner: JobRunner,
    private readonly environmentSetStore: EnvironmentSetStore,
    private readonly offlineModeService: OfflineModeService,
    private readonly logger: Pick<Logger, 'debug' | 'info' | 'warn' | 'error'>
  ) {}

  public refresh(): void {
    this.onDidChangeTreeDataEmitter.fire(undefined);
  }

  public async getTreeItem(element: FMExplorerItem): Promise<vscode.TreeItem> {
    return element;
  }

  /** Required by VS Code's TreeView.reveal; also keeps parent identity stable across refreshes. */
  public async getParent(element: FMExplorerItem): Promise<FMExplorerItem | undefined> {
    const { profileId, layoutName, environmentSetId } = element;
    switch (element.kind) {
      case 'savedQueriesRoot':
      case 'layout': {
        if (!profileId) return undefined;
        const profile = await this.profileStore.getProfile(profileId);
        return new FMExplorerItem({
          id: `profile:${profileId}`,
          kind: 'profile',
          label: profile?.name ?? profileId,
          profileId,
          collapsibleState: vscode.TreeItemCollapsibleState.Collapsed
        });
      }
      case 'savedQuery':
        return profileId
          ? new FMExplorerItem({
              id: `savedQueriesRoot:${profileId}`,
              kind: 'savedQueriesRoot',
              label: 'Saved Queries',
              profileId,
              collapsibleState: vscode.TreeItemCollapsibleState.Collapsed
            })
          : undefined;
      case 'fieldsRoot':
      case 'valueListsRoot':
      case 'schemaSnapshotsRoot':
      case 'schemaDiffAction':
        return profileId && layoutName
          ? new FMExplorerItem({
              id: `layout:${profileId}:${layoutName}`,
              kind: 'layout',
              label: layoutName,
              profileId,
              layoutName,
              collapsibleState: vscode.TreeItemCollapsibleState.Collapsed
            })
          : undefined;
      case 'field':
      case 'valueList':
      case 'schemaSnapshot': {
        if (!profileId || !layoutName) return undefined;
        const section =
          element.kind === 'field'
            ? ('fieldsRoot' as const)
            : element.kind === 'valueList'
              ? ('valueListsRoot' as const)
              : ('schemaSnapshotsRoot' as const);
        const label =
          section === 'fieldsRoot'
            ? 'Fields'
            : section === 'valueListsRoot'
              ? 'Value Lists'
              : 'Schema Snapshots';
        return new FMExplorerItem({
          id: `${section}:${profileId}:${layoutName}`,
          kind: section,
          label,
          profileId,
          layoutName,
          collapsibleState: vscode.TreeItemCollapsibleState.Collapsed
        });
      }
      case 'environmentSet':
        return new FMExplorerItem({
          id: 'environmentSetsRoot',
          kind: 'environmentSetsRoot',
          label: 'Environment Sets',
          collapsibleState: vscode.TreeItemCollapsibleState.Collapsed
        });
      case 'environmentSetAction':
        return environmentSetId
          ? new FMExplorerItem({
              id: `environmentSet:${environmentSetId}`,
              kind: 'environmentSet',
              label: environmentSetId,
              environmentSetId,
              collapsibleState: vscode.TreeItemCollapsibleState.Collapsed
            })
          : undefined;
      case 'job':
        return new FMExplorerItem({
          id: 'jobsRoot',
          kind: 'jobsRoot',
          label: 'Jobs',
          collapsibleState: vscode.TreeItemCollapsibleState.Collapsed
        });
      default:
        return undefined;
    }
  }

  public async getChildren(element?: FMExplorerItem): Promise<FMExplorerItem[]> {
    if (!element) {
      return this.getRootItems();
    }

    switch (element.kind) {
      case 'environmentSetsRoot':
        return this.getEnvironmentSetItems();
      case 'environmentSet':
        return this.getEnvironmentSetChildren(element.environmentSetId);
      case 'jobsRoot':
        return this.getJobItems();
      case 'profile':
        return this.getProfileChildren(element.profileId);
      case 'savedQueriesRoot':
        return this.getSavedQueryItems(element.profileId);
      case 'layout':
        return this.getLayoutChildren(element.profileId, element.layoutName);
      case 'fieldsRoot':
        return this.getFieldItems(element.profileId, element.layoutName);
      case 'schemaSnapshotsRoot':
        return this.getSchemaSnapshotItems(element.profileId, element.layoutName);
      case 'valueListsRoot':
        return this.getValueListItems(element.profileId, element.layoutName);
      default:
        return [];
    }
  }

  private async getRootItems(): Promise<FMExplorerItem[]> {
    const profiles = await this.profileStore.listProfiles();
    const hasProfiles = profiles.length > 0;
    const jobs = this.getVisibleJobs(hasProfiles);
    // VS Code shows the Add Connection welcome view only when the tree is empty.
    if (!hasProfiles && jobs.length === 0) return [];

    const items: FMExplorerItem[] = [];
    const offlineActive = this.offlineModeService.isOfflineModeEnabled();

    if (offlineActive) {
      items.push(
        new FMExplorerItem({
          kind: 'offlineBadge',
          label: 'OFFLINE MODE',
          description: 'Metadata cache only',
          tooltip: 'Offline mode is enabled. Write operations are disabled.',
          iconPath: new vscode.ThemeIcon('cloud-offline'),
          contextValue: 'fmOfflineBadge',
          command: {
            command: 'filemakerDataApiTools.toggleOfflineMode',
            title: 'Toggle Offline Mode'
          }
        })
      );
    }

    // Hide Environment Sets entirely until the user has at least one set or
    // we're in a state where env-set children are meaningful. Same idea for
    // Jobs: don't surface a node that's just going to say "No active jobs".
    const envSets = await this.environmentSetStore.listEnvironmentSets();
    if (envSets.length > 0) {
      items.push(
        new FMExplorerItem({
          id: 'environmentSetsRoot',
          kind: 'environmentSetsRoot',
          label: 'Environment Sets',
          collapsibleState: vscode.TreeItemCollapsibleState.Collapsed,
          contextValue: 'fmEnvironmentSetsRoot',
          iconPath: new vscode.ThemeIcon('organization')
        })
      );
    }

    if (jobs.length > 0) {
      items.push(
        new FMExplorerItem({
          id: 'jobsRoot',
          kind: 'jobsRoot',
          label: 'Jobs',
          collapsibleState: vscode.TreeItemCollapsibleState.Collapsed,
          contextValue: 'fmJobsRoot',
          iconPath: new vscode.ThemeIcon('history')
        })
      );
    }

    if (hasProfiles) {
      const profileItems = await this.getProfileItems();
      items.push(...profileItems);
    }

    return items;
  }

  private async getEnvironmentSetItems(): Promise<FMExplorerItem[]> {
    const sets = await this.environmentSetStore.listEnvironmentSets();
    if (sets.length === 0) {
      return [
        new FMExplorerItem({
          kind: 'placeholder',
          label: 'No environment sets',
          description: 'Run FileMaker: Create Environment Set',
          iconPath: new vscode.ThemeIcon('info'),
          command: {
            command: 'filemakerDataApiTools.createEnvironmentSet',
            title: 'Create Environment Set'
          }
        })
      ];
    }

    return sets.map(
      (set) =>
        new FMExplorerItem({
          id: `environmentSet:${set.id}`,
          kind: 'environmentSet',
          label: set.name,
          environmentSetId: set.id,
          description: `${set.profiles.length} ${set.profiles.length === 1 ? 'profile' : 'profiles'}`,
          tooltip: `${set.profiles.join('\n')}\nCreated: ${set.createdAt}`,
          collapsibleState: vscode.TreeItemCollapsibleState.Collapsed,
          contextValue: 'fmEnvironmentSet',
          iconPath: new vscode.ThemeIcon('organization'),
          command: {
            command: 'filemakerDataApiTools.compareEnvironments',
            title: 'Compare Environments',
            arguments: [{ environmentSetId: set.id }]
          }
        })
    );
  }

  private async getEnvironmentSetChildren(
    environmentSetId: string | undefined
  ): Promise<FMExplorerItem[]> {
    if (!environmentSetId) {
      return [];
    }

    return [
      new FMExplorerItem({
        kind: 'environmentSetAction',
        label: 'Compare Environments',
        environmentSetId,
        contextValue: 'fmEnvironmentSetAction',
        iconPath: new vscode.ThemeIcon('diff'),
        command: {
          command: 'filemakerDataApiTools.compareEnvironments',
          title: 'Compare Environments',
          arguments: [{ environmentSetId }]
        }
      }),
      new FMExplorerItem({
        kind: 'environmentSetAction',
        label: 'Diff Layout Across Environments…',
        environmentSetId,
        contextValue: 'fmEnvironmentSetAction',
        iconPath: new vscode.ThemeIcon('symbol-structure'),
        command: {
          command: 'filemakerDataApiTools.diffLayoutAcrossEnvironments',
          title: 'Diff Layout Across Environments',
          arguments: [{ environmentSetId }]
        }
      }),
      new FMExplorerItem({
        kind: 'environmentSetAction',
        label: 'Export Comparison Report',
        environmentSetId,
        contextValue: 'fmEnvironmentSetAction',
        iconPath: new vscode.ThemeIcon('export'),
        command: {
          command: 'filemakerDataApiTools.exportEnvironmentComparisonReport',
          title: 'Export Environment Comparison Report',
          arguments: [{ environmentSetId }]
        }
      }),
      new FMExplorerItem({
        kind: 'environmentSetAction',
        label: 'Open Set JSON',
        environmentSetId,
        contextValue: 'fmEnvironmentSetAction',
        iconPath: new vscode.ThemeIcon('json'),
        command: {
          command: 'filemakerDataApiTools.openEnvironmentSetJson',
          title: 'Open Environment Set JSON',
          arguments: [{ environmentSetId }]
        }
      })
    ];
  }

  private getVisibleJobs(includeHistory: boolean): JobSummary[] {
    const active = this.jobRunner.listJobs();
    if (!includeHistory) {
      return active.filter(({ status }) => ['queued', 'running', 'cancelling'].includes(status));
    }
    const activeIds = new Set(active.map((job) => job.id));
    return [...active, ...this.jobRunner.listRecentJobs().filter((job) => !activeIds.has(job.id))];
  }

  private async getJobItems(): Promise<FMExplorerItem[]> {
    const profiles = await this.profileStore.listProfiles();
    const jobs = this.getVisibleJobs(profiles.length > 0);
    if (jobs.length === 0) {
      return [
        new FMExplorerItem({
          kind: 'placeholder',
          label: 'No active jobs',
          description: 'Run FileMaker: Show Jobs for recent history.',
          iconPath: new vscode.ThemeIcon('info')
        })
      ];
    }

    return jobs.map((job) => this.toJobTreeItem(job));
  }

  private toJobTreeItem(job: JobSummary): FMExplorerItem {
    return new FMExplorerItem({
      kind: 'job',
      label: job.name,
      jobId: job.id,
      description: `${jobStatusText(job)} • ${job.progress}%${job.details && jobStatusText(job) !== job.details ? ` • ${job.details}` : ''}`,
      tooltip: `${job.startedAt}${job.details ? `\n${job.details}` : ''}`,
      contextValue: ['queued', 'running'].includes(job.status) ? 'fmJobRunning' : 'fmJob',
      iconPath: new vscode.ThemeIcon(job.status === 'failed' ? 'error' : 'history'),
      command: {
        command: 'filemakerDataApiTools.showJobs',
        title: 'Show Jobs',
        arguments: [{ jobId: job.id }]
      }
    });
  }

  private async getProfileItems(): Promise<FMExplorerItem[]> {
    const profiles = await this.profileStore.listProfiles();

    if (profiles.length === 0) {
      return [
        new FMExplorerItem({
          kind: 'placeholder',
          label: 'No connection profiles configured',
          description: 'Run FileMaker: Add Connection Profile',
          tooltip: 'Create a FileMaker connection profile to get started.',
          command: {
            command: 'filemakerDataApiTools.addConnectionProfile',
            title: 'Add Connection Profile'
          },
          iconPath: new vscode.ThemeIcon('info')
        })
      ];
    }

    const activeProfileId = this.profileStore.getActiveProfileId();

    return profiles.map((profile) => {
      const connected = profile.id === activeProfileId;
      const contextValue = connected ? 'fmProfileConnected' : 'fmProfile';

      return new FMExplorerItem({
        id: `profile:${profile.id}`,
        kind: 'profile',
        label: profile.name,
        profileId: profile.id,
        description: `${profile.database} (${profile.authMode})${profile.allowSelfSigned === true && !profile.pinnedCertSha256 ? ' ⚠ no TLS checks' : ''}`,
        tooltip: [
          `${profile.serverUrl}\nDatabase: ${profile.database}`,
          describeTlsSettings(profile)
        ]
          .filter(Boolean)
          .join('\n'),
        collapsibleState: vscode.TreeItemCollapsibleState.Collapsed,
        contextValue,
        iconPath: connected ? new vscode.ThemeIcon('plug') : new vscode.ThemeIcon('circle-outline')
      });
    });
  }

  private async getProfileChildren(profileId: string | undefined): Promise<FMExplorerItem[]> {
    if (!profileId) {
      return [];
    }

    const children: FMExplorerItem[] = [
      new FMExplorerItem({
        id: `savedQueriesRoot:${profileId}`,
        kind: 'savedQueriesRoot',
        label: 'Saved Queries',
        profileId,
        collapsibleState: vscode.TreeItemCollapsibleState.Collapsed,
        contextValue: 'fmSavedQueriesRoot',
        iconPath: new vscode.ThemeIcon('bookmark')
      })
    ];

    const profile = await this.profileStore.getProfile(profileId);
    if (!profile) {
      return children;
    }

    try {
      const layouts = await this.fmClient.listLayouts(profile);

      if (layouts.length === 0) {
        children.push(
          new FMExplorerItem({
            kind: 'placeholder',
            label: 'No layouts found',
            description: NO_LAYOUTS_MESSAGE,
            tooltip: NO_LAYOUTS_MESSAGE,
            iconPath: new vscode.ThemeIcon('warning')
          })
        );

        return children;
      }

      children.push(
        ...layouts.map(
          (layout) =>
            new FMExplorerItem({
              id: `layout:${profileId}:${layout}`,
              kind: 'layout',
              label: layout,
              profileId,
              layoutName: layout,
              tooltip: `Layout: ${layout}`,
              collapsibleState: vscode.TreeItemCollapsibleState.Collapsed,
              contextValue: 'fmLayout',
              iconPath: new vscode.ThemeIcon('table')
            })
        )
      );
    } catch (error) {
      this.logger.warn('Failed to list layouts for profile in explorer.', {
        profileId,
        error
      });

      const failure = explorerFailureText(error, 'Click this row to diagnose the connection.');
      children.push(
        new FMExplorerItem({
          kind: 'placeholder',
          label: EXPLORER_FAILURE_LABELS.layouts,
          description: failure.description,
          tooltip: failure.tooltip,
          iconPath: new vscode.ThemeIcon('error'),
          command: {
            command: 'filemakerDataApiTools.diagnoseConnection',
            title: 'Diagnose Connection',
            arguments: [{ profileId }]
          }
        })
      );
    }

    return children;
  }

  private async getSavedQueryItems(profileId: string | undefined): Promise<FMExplorerItem[]> {
    if (!profileId) {
      return [];
    }

    const queries = await this.savedQueriesStore.listSavedQueries({ profileId });

    if (queries.length === 0) {
      return [
        new FMExplorerItem({
          kind: 'placeholder',
          label: 'No saved queries',
          description: 'Use Query Builder to save one.',
          iconPath: new vscode.ThemeIcon('info')
        })
      ];
    }

    return queries.map(
      (query) =>
        new FMExplorerItem({
          kind: 'savedQuery',
          label: query.name,
          profileId,
          queryId: query.id,
          description: query.layout,
          tooltip: `${query.layout}${query.lastRunAt ? `\nLast run: ${query.lastRunAt}` : ''}`,
          contextValue: 'fmSavedQuery',
          command: {
            command: 'filemakerDataApiTools.openSavedQuery',
            title: 'Open Saved Query',
            arguments: [
              {
                profileId,
                queryId: query.id
              }
            ]
          },
          iconPath: new vscode.ThemeIcon('symbol-constant')
        })
    );
  }

  private async getLayoutChildren(
    profileId: string | undefined,
    layoutName: string | undefined
  ): Promise<FMExplorerItem[]> {
    if (!profileId || !layoutName) {
      return [];
    }

    return [
      new FMExplorerItem({
        id: `fieldsRoot:${profileId}:${layoutName}`,
        kind: 'fieldsRoot',
        label: 'Fields',
        profileId,
        layoutName,
        collapsibleState: vscode.TreeItemCollapsibleState.Collapsed,
        contextValue: 'fmFieldsRoot',
        iconPath: new vscode.ThemeIcon('symbol-field')
      }),
      new FMExplorerItem({
        id: `valueListsRoot:${profileId}:${layoutName}`,
        kind: 'valueListsRoot',
        label: 'Value Lists',
        profileId,
        layoutName,
        collapsibleState: vscode.TreeItemCollapsibleState.Collapsed,
        contextValue: 'fmValueListsRoot',
        iconPath: new vscode.ThemeIcon('list-unordered')
      }),
      new FMExplorerItem({
        id: `schemaSnapshotsRoot:${profileId}:${layoutName}`,
        kind: 'schemaSnapshotsRoot',
        label: 'Schema Snapshots',
        profileId,
        layoutName,
        collapsibleState: vscode.TreeItemCollapsibleState.Collapsed,
        contextValue: 'fmSchemaSnapshotsRoot',
        iconPath: new vscode.ThemeIcon('versions')
      }),
      new FMExplorerItem({
        kind: 'schemaDiffAction',
        label: 'Diff Snapshots…',
        profileId,
        layoutName,
        contextValue: 'fmSchemaDiffAction',
        command: {
          command: 'filemakerDataApiTools.diffSchemaSnapshots',
          title: 'Diff Schema Snapshots',
          arguments: [{ profileId, layout: layoutName }]
        },
        iconPath: new vscode.ThemeIcon('diff')
      })
    ];
  }

  private async getSchemaSnapshotItems(
    profileId: string | undefined,
    layoutName: string | undefined
  ): Promise<FMExplorerItem[]> {
    if (!profileId || !layoutName) {
      return [];
    }

    const snapshots = await this.snapshotStore.listSnapshots({
      profileId,
      layout: layoutName
    });

    if (snapshots.length === 0) {
      return [
        new FMExplorerItem({
          kind: 'placeholder',
          label: 'No snapshots captured',
          description: 'Run FileMaker: Capture Schema Snapshot',
          iconPath: new vscode.ThemeIcon('info')
        })
      ];
    }

    return snapshots.map(
      (snapshot) =>
        new FMExplorerItem({
          kind: 'schemaSnapshot',
          label: snapshot.capturedAt,
          profileId,
          layoutName,
          snapshotId: snapshot.id,
          description: snapshot.source,
          tooltip: `${snapshot.id}\n${snapshot.capturedAt}`,
          contextValue: 'fmSchemaSnapshot',
          iconPath: new vscode.ThemeIcon('history'),
          command: {
            command: 'filemakerDataApiTools.openSchemaSnapshotJson',
            title: 'Open Schema Snapshot JSON',
            arguments: [{ snapshotId: snapshot.id }]
          }
        })
    );
  }

  private async getFieldItems(
    profileId: string | undefined,
    layoutName: string | undefined
  ): Promise<FMExplorerItem[]> {
    if (!profileId || !layoutName) {
      return [];
    }

    const profile = await this.profileStore.getProfile(profileId);
    if (!profile) {
      return [];
    }

    try {
      const schema = await this.schemaService.getFields(profile, layoutName);

      if (!schema.supported) {
        return [
          new FMExplorerItem({
            kind: 'placeholder',
            label: schema.message ?? UNSUPPORTED_METADATA_MESSAGE,
            tooltip: schema.message ?? UNSUPPORTED_METADATA_MESSAGE,
            command:
              schema.unavailableReason === 'setting'
                ? {
                    command: 'workbench.action.openSettings',
                    title: 'Open Settings',
                    arguments: ['filemaker.schema.metadataEnabled']
                  }
                : undefined,
            iconPath: new vscode.ThemeIcon('warning')
          })
        ];
      }

      if (schema.fields.length === 0) {
        return [
          new FMExplorerItem({
            kind: 'placeholder',
            label: 'No field metadata found',
            description: schema.message,
            iconPath: new vscode.ThemeIcon('info')
          })
        ];
      }

      return schema.fields.map((field) => toFieldTreeItem(field, profileId, layoutName));
    } catch (error) {
      this.logger.warn('Failed to load field metadata for layout.', {
        profileId,
        layoutName,
        error
      });

      const failure = explorerFailureText(
        error,
        'Use FileMaker: Refresh Schema Cache and try again.'
      );
      return [
        new FMExplorerItem({
          kind: 'placeholder',
          label: EXPLORER_FAILURE_LABELS.fields,
          description: failure.description,
          tooltip: failure.tooltip,
          iconPath: new vscode.ThemeIcon('error')
        })
      ];
    }
  }

  private async getValueListItems(
    profileId: string | undefined,
    layoutName: string | undefined
  ): Promise<FMExplorerItem[]> {
    if (!profileId || !layoutName) {
      return [];
    }

    const profile = await this.profileStore.getProfile(profileId);
    if (!profile) {
      return [];
    }

    try {
      const schema = await this.schemaService.getFields(profile, layoutName);

      if (!schema.supported || !schema.metadata) {
        return [
          new FMExplorerItem({
            kind: 'placeholder',
            label: 'Value lists not available',
            iconPath: new vscode.ThemeIcon('info')
          })
        ];
      }

      const valueLists = extractValueLists(schema.metadata);

      if (valueLists.length === 0) {
        return [
          new FMExplorerItem({
            kind: 'placeholder',
            label: 'No value lists on this layout',
            iconPath: new vscode.ThemeIcon('info')
          })
        ];
      }

      return valueLists.map(
        (vl) =>
          new FMExplorerItem({
            kind: 'valueList',
            label: vl.name,
            description: `${vl.values.length} item${vl.values.length === 1 ? '' : 's'}`,
            profileId,
            layoutName,
            contextValue: 'fmValueList',
            iconPath: new vscode.ThemeIcon('list-unordered')
          })
      );
    } catch (error) {
      this.logger.warn('Failed to load value lists for layout.', {
        profileId,
        layoutName,
        error
      });

      const failure = explorerFailureText(
        error,
        'Use FileMaker: Refresh Schema Cache and try again.'
      );
      return [
        new FMExplorerItem({
          kind: 'placeholder',
          label: EXPLORER_FAILURE_LABELS.valueLists,
          description: failure.description,
          tooltip: failure.tooltip,
          iconPath: new vscode.ThemeIcon('error')
        })
      ];
    }
  }

  public async resolveProfile(
    itemOrId: FMExplorerItem | string
  ): Promise<ConnectionProfile | undefined> {
    const profileId = typeof itemOrId === 'string' ? itemOrId : itemOrId.profileId;
    if (!profileId) {
      return undefined;
    }

    return this.profileStore.getProfile(profileId);
  }
}

/** Expands and selects a connected profile in the Connections tree so its layouts load. */
export async function revealConnectedProfile(
  tree: vscode.TreeView<FMExplorerItem>,
  provider: FMExplorerProvider,
  profileId: string
): Promise<void> {
  const nodes = await provider.getChildren();
  const item = nodes.find((node) => node.kind === 'profile' && node.profileId === profileId);
  if (item) {
    await tree.reveal(item, { expand: true, select: true, focus: true });
  }
}

/**
 * What a tree item says when it could not be filled: the reason, the next step, and where the
 * rest of the detail is.
 */
function failureTooltip(error: unknown, nextStep: string): string {
  return [
    toUserErrorMessage(error, 'Unknown error.'),
    nextStep,
    'The full reason is in the FileMaker Data API Tools output channel.'
  ].join('\n\n');
}

/**
 * What the Explorer shows when a list could not be loaded: the short reason in the row, and the
 * full cause with the next step in the tooltip.
 *
 * The reason names what went wrong, so the row is never the generic advice on its own; the cause
 * itself is in the tooltip, because a row is too narrow for it.
 */
export function explorerFailureText(
  error: unknown,
  nextStep: string
): { description: string; tooltip: string } {
  return {
    description: toShortErrorSummary(error),
    tooltip: failureTooltip(error, nextStep)
  };
}

/** What the Explorer calls the lists it could not load. */
export const EXPLORER_FAILURE_LABELS = {
  layouts: 'Failed to load layouts',
  fields: 'Failed to load fields',
  valueLists: 'Failed to load value lists'
} as const;

/**
 * The text an Explorer field row carries: the field's type, the kind when the kind is not the
 * type's own name, and the repetition count.
 *
 * A calculation, a summary and a container cannot be written like an ordinary field, and a global
 * applies to the whole session, so the kind is shown with the field. The same table names the kind
 * elsewhere.
 */
export function fieldRowDescription(field: FileMakerFieldMetadata): string | undefined {
  const descriptionParts: string[] = [];

  if (field.result) {
    descriptionParts.push(field.result);
  }

  const kind = layoutFieldKind(field);
  const sameAsResult = kind === fieldType(field.result);
  if (kind !== 'normal' && !sameAsResult) {
    descriptionParts.push(kind);
  }

  if (typeof field.repetitions === 'number') {
    descriptionParts.push(`x${field.repetitions}`);
  }

  return descriptionParts.length > 0 ? descriptionParts.join(' • ') : undefined;
}

function toFieldTreeItem(
  field: FileMakerFieldMetadata,
  profileId: string,
  layoutName: string
): FMExplorerItem {
  const kind = layoutFieldKind(field);
  const sameAsResult = kind === fieldType(field.result);

  const tooltip = [
    `Field: ${field.name}`,
    field.result ? `Type: ${field.result}` : undefined,
    kind !== 'normal' && !sameAsResult ? `Kind: ${kind}` : undefined,
    typeof field.repetitions === 'number' ? `Repetitions: ${field.repetitions}` : undefined,
    field.validation ? `Validation: ${JSON.stringify(field.validation)}` : undefined
  ]
    .filter((line): line is string => Boolean(line))
    .join('\n');

  return new FMExplorerItem({
    kind: 'field',
    label: field.name,
    profileId,
    layoutName,
    fieldName: field.name,
    description: fieldRowDescription(field),
    tooltip,
    contextValue: 'fmField',
    command: {
      command: 'filemakerDataApiTools.copyFieldName',
      title: 'Copy Field Name',
      arguments: [{ profileId, layoutName, fieldName: field.name }]
    },
    iconPath: new vscode.ThemeIcon('symbol-field')
  });
}
