import { acceptsNewRecords, allowsStaffChanges, type IntakeDefinition } from '@fmweb/shared';

import { displayText } from '../ai/aiText';

/**
 * The exact FileMaker name as the guide and the messages show it. The text keeps its spaces; the
 * characters that would break markdown or a message are escaped, the way this repository shows
 * every other layout, script and field name.
 */
function exactName(name: string): string {
  return displayText(name, Infinity);
}
/** One saved portal form and the exact FileMaker layout it writes to. */
export interface PortalAccessForm {
  definition: IntakeDefinition;
  layoutName: string;
}

/** What one portal form needs from the FileMaker account that serves it. */
export interface PortalAccessNeed {
  formId: string;
  title: string;
  /** The exact FileMaker layout name, spaces included. */
  layoutName: string;
  /** Visitors may add records through this form. */
  creates: boolean;
  /** Staff who may edit can change records through this form. */
  staffChanges: boolean;
  /** The form writes a file into a container field after the record is created. */
  edits: boolean;
  /** The related table occurrence names the form creates rows in. */
  relatedTables: string[];
  /** The one script the portal runs after an accepted submission. */
  scripts: string[];
  /** The portal features that are switched on for this form. */
  features: string[];
}

/** What the saved portals need from an account, read without the full definitions. */
export interface PortalAccessRequirement {
  layoutName?: string;
  scriptName?: string;
}

/** What one name means for the account. */
export type ScopeOutcome = 'allowed' | 'denied' | 'unknown';

export interface ScopeEntry {
  name: string;
  outcome: ScopeOutcome;
  detail: string;
}

export interface AccountScopeReport {
  layouts: ScopeEntry[];
  scripts: ScopeEntry[];
  /** Visible to the account, but no saved portal uses them. */
  extraLayouts: string[];
  extraScripts: string[];
  /** Whether the layout list could be read at all. A failed probe is never a pass. */
  layoutsRead: boolean;
  /** Whether the script list could be read at all. */
  scriptsRead: boolean;
  /** Saved portals that could not be read and were left out of the comparison. */
  skippedPortals: number;
  /**
   * The account reaches exactly what the saved portals use: nothing extra, nothing refused,
   * nothing unknown, and every saved portal was read. A portal that could not be read, or a
   * probe that failed, leaves the comparison short of what it would claim.
   */
  allClear: boolean;
  /** What this check cannot tell about the account. */
  cannotTell: string[];
}

function unique(names: readonly (string | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const name of names) {
    // The exact name matters: FileMaker layouts and scripts carry their spaces.
    if (typeof name !== 'string' || !name.trim() || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

/** The related table occurrences a form creates rows in, by their exact names. */
function relatedTableNames(definition: IntakeDefinition): string[] {
  return unique((definition.related ?? []).map((group) => group.tableOccurrence ?? group.portal));
}

/** The portal features that are switched on for a form, in plain words. */
function featureNames(definition: IntakeDefinition): string[] {
  const features: string[] = ['staff area'];
  if (definition.recordUse)
    features.push(
      definition.recordUse === 'read-only' ? 'records are read-only' : 'no new records'
    );
  if (definition.staffGrid) features.push('staff grid');
  for (const kind of ['list', 'detail'] as const) {
    const view = definition.views?.[kind];
    if (view)
      features.push(
        `record ${kind} (${view.access === 'customer' ? 'signed-in customers: their own records' : view.access})`
      );
  }
  if (definition.staffDashboard) features.push('staff dashboard');
  if (definition.staffTimeline) features.push('staff timeline');
  if (definition.staffCalendar) features.push('staff calendar');
  if (definition.fields.some((field) => field.kind === 'file' && !field.signature))
    features.push('file upload');
  if (definition.fields.some((field) => field.signature)) features.push('signature');
  if (definition.related?.length) features.push('related rows');
  return features;
}

/** What each saved form needs from the account, read from the form's own definition. */
export function portalAccessNeeds(forms: readonly PortalAccessForm[]): PortalAccessNeed[] {
  return forms.map(({ definition, layoutName }) => ({
    formId: definition.id,
    title: definition.title,
    layoutName,
    // A file field is written into its container field after the record exists: that needs edit.
    creates: acceptsNewRecords(definition),
    staffChanges: allowsStaffChanges(definition),
    edits:
      acceptsNewRecords(definition) && definition.fields.some((field) => field.kind === 'file'),
    relatedTables: acceptsNewRecords(definition) ? relatedTableNames(definition) : [],
    scripts: definition.postSubmitScript ? [definition.postSubmitScript.name] : [],
    features: featureNames(definition)
  }));
}

/**
 * The checklist a person follows in FileMaker Pro, built from the portal's own forms. A form that
 * needs nothing beyond creating records names nothing else, so an unused permission is never
 * suggested.
 */
export function accessChecklistMarkdown(needs: readonly PortalAccessNeed[]): string {
  const lines: string[] = [
    '## FileMaker account checklist',
    '',
    'Build the privilege set in FileMaker Pro (File → Manage → Security → Privilege Sets). Creating',
    'the account and the privilege set stays a manual step: this checklist says what to allow.',
    '',
    'Layouts: allow only the layouts named below. The layout itself can be view only; set',
    '**Records via this layout** to modifiable for a form that adds or changes records.',
    'Allow `fmrest` (Access via FileMaker Data API) and nothing else in extended privileges. Deny',
    'Delete on every table. Value lists: allow only those on the layouts named below. Anything this',
    'portal does not name below stays denied.',
    ''
  ];
  for (const need of needs) {
    lines.push('### ' + exactName(need.title) + ' (' + exactName(need.formId) + ')');
    lines.push('');
    lines.push('- Layout: ' + exactName(need.layoutName));
    lines.push(
      need.creates
        ? '- Records: Create one record for each accepted submission; View the records the portal shows. Use a record-level calculation to limit them.'
        : '- Records: View only the records the portal shows. This form never adds a record, so deny Create unless another form here needs it on the same table.' +
            (need.staffChanges ? '' : ' The same goes for Edit.')
    );
    if (need.edits) {
      lines.push(
        '- Edit: needed - the form uploads a file into a container field after the record is created.'
      );
    }
    if (need.relatedTables.length) {
      lines.push(
        '- Related tables: ' +
          need.relatedTables.map((name) => exactName(name)).join(', ') +
          ' - the table occurrence the form creates rows in. Record rights are granted on base' +
          ' tables, so allow create rights on the base table this occurrence belongs to: in' +
          ' Manage → Database the occurrence sits under its base table, and the two names may' +
          ' differ.'
      );
    }
    for (const script of need.scripts) {
      lines.push('- Script: ' + exactName(script));
    }
    lines.push('- Enabled features: ' + need.features.join(', '));
    lines.push('');
  }
  lines.push(
    'Staff members who may change records need record edit rights on the tables above as well. This',
    'checklist cannot see the host staff settings, so it does not switch that on for you.',
    '',
    'The account scope check that runs beside this guide reads which layouts and scripts the account',
    'can see. It cannot tell what the account may do with the records it can see: Delete, record-level',
    'edit rights and record rules are not visible through the Data API, and the check never writes or',
    'deletes a record. A name the account cannot use may be refused by its privilege set or simply',
    'absent from the file.'
  );
  return lines.join('\n');
}

function scopeEntries(
  needed: readonly string[],
  visible: string[] | undefined,
  kind: 'layout' | 'script'
): ScopeEntry[] {
  return needed.map((name) => {
    if (!visible) {
      return {
        name,
        outcome: 'unknown',
        detail: `The ${kind} list could not be read, so this check cannot tell whether the account can use ${name}.`
      };
    }
    if (visible.includes(name)) {
      return {
        name,
        outcome: 'allowed',
        detail: `The account can use ${name}.`
      };
    }
    return {
      name,
      outcome: 'denied',
      detail: `The account cannot use ${name}. The privilege set may refuse it, or it may not exist in the file.`
    };
  });
}

/**
 * The visible names no saved portal uses. A name can only be called extra when the saved portals
 * prove that nothing uses it: a portal that could not be read may still use it, so while one is
 * left out nothing is called extra. When every saved portal was read and none of them needs a
 * name, every visible name is one no portal uses. The rule is the same for layouts and for
 * scripts: a name of either kind is called extra only when no saved portal was left out.
 */
function extraNames(
  visible: string[] | undefined,
  needed: readonly string[],
  skippedPortals: number
): string[] {
  if (!visible) return [];
  // While a saved portal is left out, no visible name can be called extra: that portal may still
  // use it. The same rule covers layouts and scripts.
  if (skippedPortals) return [];
  return visible.filter((name) => !needed.includes(name));
}

/**
 * Compare what the saved portals need with what the account can see. The visible lists come from
 * the same read-only calls the connection test makes; a failed probe leaves the names unknown
 * rather than calling them refused.
 */
export function compareAccountScope(
  requirements: readonly PortalAccessRequirement[],
  visible: { layouts?: string[]; scripts?: string[] },
  options: { skippedPortals?: number } = {}
): AccountScopeReport {
  const neededLayouts = unique(requirements.map((item) => item.layoutName));
  const neededScripts = unique(requirements.map((item) => item.scriptName));
  const visibleLayouts = visible.layouts;
  const visibleScripts = visible.scripts;
  // A saved portal that could not be read is left out of the comparison. The count travels with
  // the report, so the check can say how much it did not cover.
  const skippedPortals = Math.max(0, options.skippedPortals ?? 0);
  const cannotTell = [
    'This check reads which layouts and scripts the account can see. It cannot tell what the account may do with the records it can see: Delete, record-level edit rights and record rules are not visible through the Data API, and this check never writes or deletes a record.',
    'A name the account cannot use may be refused by its privilege set or simply absent from the file.',
    'Creating the account and the privilege set stays a manual step in FileMaker Pro.'
  ];
  if (!visibleLayouts)
    cannotTell.push('The layout list could not be read, so the layouts are unknown.');
  if (!visibleScripts)
    cannotTell.push('The script list could not be read, so the scripts are unknown.');
  const layouts = scopeEntries(neededLayouts, visibleLayouts, 'layout');
  const scripts = scopeEntries(neededScripts, visibleScripts, 'script');
  // A name can only be called extra when the saved portals prove that nothing uses it. A
  // saved portal that runs no script leaves the required set empty, and then every script the
  // account can see is one no portal uses.
  const extraLayouts = extraNames(visibleLayouts, neededLayouts, skippedPortals);
  const extraScripts = extraNames(visibleScripts, neededScripts, skippedPortals);
  const layoutsRead = visibleLayouts !== undefined;
  const scriptsRead = visibleScripts !== undefined;
  // An all-clear needs every name read, allowed and accounted for. A failed probe or a portal
  // that could not be read leaves the comparison short of what it would claim.
  const allClear =
    layoutsRead &&
    scriptsRead &&
    !skippedPortals &&
    !extraLayouts.length &&
    !extraScripts.length &&
    [...layouts, ...scripts].every((entry) => entry.outcome === 'allowed');
  return {
    layouts,
    scripts,
    extraLayouts,
    extraScripts,
    layoutsRead,
    scriptsRead,
    skippedPortals,
    allClear,
    cannotTell
  };
}

/** The sentence a notification carries about the account's reach, and what it cannot tell. */
export function accountScopeSummary(report: AccountScopeReport): string {
  const parts: string[] = [];
  const denied = [...report.layouts, ...report.scripts].filter((item) => item.outcome === 'denied');
  const unknown = [...report.layouts, ...report.scripts].filter(
    (item) => item.outcome === 'unknown'
  );
  const extras: string[] = [];
  if (report.extraLayouts.length) {
    extras.push(
      `${report.extraLayouts.length} ${report.extraLayouts.length === 1 ? 'layout' : 'layouts'} (${report.extraLayouts.map((name) => exactName(name)).join(', ')})`
    );
  }
  if (report.extraScripts.length) {
    extras.push(
      `${report.extraScripts.length} ${report.extraScripts.length === 1 ? 'script' : 'scripts'} (${report.extraScripts.map((name) => exactName(name)).join(', ')})`
    );
  }
  if (extras.length)
    parts.push(
      `the account can see ${extras.join(' and ')} that no saved portal${report.skippedPortals ? ' the check could read' : ''} uses`
    );
  if (denied.length) {
    parts.push(
      `${denied.map((item) => exactName(item.name)).join(', ')} ${denied.length === 1 ? 'is' : 'are'} needed by a saved portal and not available to the account`
    );
  }
  if (unknown.length) {
    parts.push(`${unknown.map((item) => exactName(item.name)).join(', ')} could not be checked`);
  }
  // A probe that failed leaves the names unknown: the check never reports an all-clear it cannot
  // back up.
  if (!report.layoutsRead) parts.push('the layout list could not be read');
  if (!report.scriptsRead) parts.push('the script list could not be read');
  // A saved portal that could not be read is named first: it is what the rest of the sentence
  // leaves out.
  if (report.skippedPortals) {
    parts.unshift(
      `${report.skippedPortals} saved ${report.skippedPortals === 1 ? 'portal' : 'portals'} could not be read and ${report.skippedPortals === 1 ? 'was' : 'were'} left out of the comparison`
    );
  }
  const finding = report.allClear
    ? 'the account reaches exactly what the saved portals use.'
    : parts.length
      ? `${parts.join('; ')}.`
      : 'the account scope could not be checked.';
  return `${finding} It reads only which layouts and scripts the account can see, not what it may do with the records it can see.`;
}
