import {
  allowsStaffChanges,
  buildStaffCalendar,
  buildStaffTimeline,
  intakeRelatedRecords,
  intakeLayout,
  isIsoDay,
  staffEditDefinition,
  lockedStaffFields,
  parseStaffCalendarMove,
  parseStaffDashboardFilter,
  planStaffCalendarMove,
  summarizeStaffDashboard,
  validateIntakeSubmission,
  validateStaffCell,
  type IntakeDefinition,
  type LayoutDefinition,
  type StaffDashboardRow
} from '@fmweb/shared';
import type { ConnectionProfile } from '../types/fm';
import type { FMClient } from './fmClient';

interface StaffTarget {
  definition: IntakeDefinition;
  layout: LayoutDefinition;
  profile: ConnectionProfile;
  /** Rechecks current workspace, session and connection identity. */
  assertAllowed(): Promise<void>;
  /** Rechecks the record-write policy before an edit is dispatched. */
  assertEditAllowed(): Promise<void>;
  listRecords: Pick<FMClient, 'listRecords'>['listRecords'];
  getRecord: Pick<FMClient, 'getRecord'>['getRecord'];
  editRecord: Pick<FMClient, 'editRecord'>['editRecord'];
}

export type StaffRequest =
  | { route: 'staffList'; payload: unknown }
  | { route: 'staffGetRecord'; payload: unknown }
  | { route: 'staffEditRecord'; payload: unknown }
  | { route: 'staffEditCell'; payload: unknown }
  | { route: 'staffDashboard'; payload: unknown }
  | { route: 'staffTimeline'; payload: unknown }
  | { route: 'staffCalendar'; payload: unknown }
  | { route: 'staffMoveEvent'; payload: unknown };

const MAX_LIST = 200;
/** The export carries every submission up to this ceiling, and says so when it reaches it. */
const EXPORT_CEILING = 10000;

function foundCountOf(result: { dataInfo?: unknown }): number | undefined {
  const info =
    result.dataInfo && typeof result.dataInfo === 'object'
      ? (result.dataInfo as Record<string, unknown>)
      : undefined;
  return typeof info?.foundCount === 'number' ? info.foundCount : undefined;
}

/**
 * The staff review side of a portal: read the submissions a form created and edit the fields
 * that form maps, on the layout and connection the extension approved. Every answer is shaped
 * by the form's own field list, so a staff response never carries a field the form does not
 * map, and every edit goes through the same validation as the public form.
 */
export class FmWebStaffService {
  private readonly target: StaffTarget;

  constructor(target: StaffTarget) {
    this.target = {
      ...target,
      definition: structuredClone(target.definition),
      layout: structuredClone(target.layout),
      profile: structuredClone(target.profile)
    };
    if (!this.target.layout.fmLayoutName)
      throw new Error('A FileMaker layout is required for staff review.');
    intakeLayout(this.target.definition, this.target.layout);
  }

  public async handle(request: StaffRequest): Promise<Record<string, unknown>> {
    if (
      (request.route === 'staffEditRecord' ||
        request.route === 'staffEditCell' ||
        request.route === 'staffMoveEvent') &&
      !allowsStaffChanges(this.target.definition)
    )
      return { status: 'rejected' };
    if (request.route === 'staffList') return this.list(request.payload);
    if (request.route === 'staffGetRecord') return this.get(request.payload);
    if (request.route === 'staffEditCell') return this.editCell(request.payload);
    if (request.route === 'staffDashboard') return this.dashboard(request.payload);
    if (request.route === 'staffTimeline') return this.timeline(request.payload);
    if (request.route === 'staffCalendar') return this.calendar(request.payload);
    if (request.route === 'staffMoveEvent') return this.moveEvent(request.payload);
    return this.edit(request.payload);
  }

  private async list(payload: unknown): Promise<Record<string, unknown>> {
    if (!this.boundForm(payload)) return { status: 'invalid', errors: [] };
    // The screen is a summary; the export carries the whole value. A truncated file would be a
    // silent loss of what someone wrote.
    const full = Boolean(
      payload && typeof payload === 'object' && (payload as Record<string, unknown>).full === true
    );
    try {
      await this.target.assertAllowed();
    } catch {
      return { status: 'rejected' };
    }
    try {
      const first = await this.target.listRecords(
        this.target.profile,
        this.target.layout.fmLayoutName!,
        { limit: MAX_LIST, dateFormats: 0 }
      );
      const found = foundCountOf(first);
      let rows = first.data ?? [];
      if (full) {
        // The export carries EVERY submission: it pages over the count the server reports, up
        // to a documented ceiling. A page that cannot be read fails the export loudly - a file
        // that silently stops early is the one thing an export must never be.
        // The ceiling alone bounds the walk: a count that understates must not end it early.
        for (let gathered = rows.length; gathered < EXPORT_CEILING;) {
          const page = await this.target.listRecords(
            this.target.profile,
            this.target.layout.fmLayoutName!,
            { limit: MAX_LIST, offset: gathered + 1, dateFormats: 0 }
          );
          const more = page.data ?? [];
          rows = rows.concat(more);
          gathered += more.length;
          // Only an EMPTY page ends the walk: a server that caps the page size below what was
          // asked must not end the export early. Rows the server sent are kept - only the
          // ceiling cuts - so an understated count cannot drop real rows either.
          if (more.length === 0) break;
        }
        rows = rows.slice(0, EXPORT_CEILING);
      } else if (typeof found === 'number' && found > rows.length) {
        // A table with more rows than one page shows its NEWEST submissions: what just arrived
        // is what the review is for, not the oldest page. The tail is an improvement, not a
        // requirement: a blip on the second request keeps the page that already arrived rather
        // than losing the list to it.
        try {
          const tail = await this.target.listRecords(
            this.target.profile,
            this.target.layout.fmLayoutName!,
            { limit: MAX_LIST, offset: Math.max(1, found - MAX_LIST + 1), dateFormats: 0 }
          );
          if (tail.data?.length) rows = tail.data;
        } catch {
          /* keep the head page */
        }
      }
      // The list is a summary: values stay short enough that 200 of them fit the reply bound,
      // and the record view fetches the full values for one record at a time.
      const records = rows
        .map((record) => this.shape(record, full ? 10000 : 1024, !full))
        .filter((record) => record !== undefined);
      // A capped list says it is capped: an export must not silently drop rows, and the count
      // the server reports is what says how much lies beyond the cap.
      // A ceiling cut is a cut whatever the count says: an understated count must not hide it.
      const truncated =
        (full && records.length >= EXPORT_CEILING) ||
        (typeof found === 'number' ? found > records.length : !full && rows.length > MAX_LIST);
      return {
        status: 'ok',
        records,
        ...(truncated ? { truncated: true } : {}),
        ...(typeof found === 'number' ? { foundCount: found } : {})
      };
    } catch {
      return { status: 'uncertain' };
    }
  }

  private async get(payload: unknown): Promise<Record<string, unknown>> {
    const recordId = readRecordId(payload);
    if (!recordId || !this.boundForm(payload))
      return { status: 'invalid', errors: [{ message: 'A record id is required.' }] };
    try {
      await this.target.assertAllowed();
    } catch {
      return { status: 'rejected' };
    }
    try {
      const record = await this.target.getRecord(
        this.target.profile,
        this.target.layout.fmLayoutName!,
        recordId,
        undefined,
        { dateFormats: 0 }
      );
      const shaped = this.shape(record);
      const related = intakeRelatedRecords(this.target.definition, record.portalData);
      for (const group of this.target.definition.related ?? []) {
        for (const row of related[group.id] ?? []) {
          for (const field of group.fields) {
            if (field.kind === 'date' && typeof row.values[field.id] === 'string')
              row.values[field.id] = isoDate(row.values[field.id]!);
          }
        }
      }
      return shaped
        ? {
            status: 'ok',
            record: { ...shaped, ...(this.target.definition.related?.length ? { related } : {}) }
          }
        : { status: 'invalid', errors: [{ message: 'The record has no readable fields.' }] };
    } catch {
      return { status: 'uncertain' };
    }
  }

  private async edit(payload: unknown): Promise<Record<string, unknown>> {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload))
      return { status: 'invalid', errors: [] };
    const value = payload as Record<string, unknown>;
    const recordId = readRecordId(value);
    const modId =
      typeof value.modId === 'string' && /^\d{1,80}$/.test(value.modId) ? value.modId : undefined;
    if (!recordId || !modId)
      return {
        status: 'invalid',
        errors: [{ message: 'A record id and its version are required.' }]
      };
    if (
      Object.keys(value).some((key) => !['intakeId', 'recordId', 'modId', 'values'].includes(key))
    ) {
      return { status: 'invalid', errors: [] };
    }
    if (!this.boundForm(value)) return { status: 'invalid', errors: [] };
    // Like the hosted route's role check, an edit the write policy disallows is refused up front,
    // even when every value it sends turns out to be unchanged.
    try {
      await this.target.assertEditAllowed();
    } catch {
      return { status: 'rejected' };
    }
    // A read-only rule is decided against the stored record and the proposed values, both read
    // here: the client's copy of either is not trusted, and the version rides the write below.
    let stored: Record<string, string> = {};
    let storedModId: string | undefined;
    try {
      await this.target.assertAllowed();
      const record = await this.target.getRecord(
        this.target.profile,
        this.target.layout.fmLayoutName!,
        recordId,
        undefined,
        { dateFormats: 0 }
      );
      const shaped = this.shape(record);
      if (!shaped?.modId && this.target.definition.fields.some((field) => field.readOnly)) {
        return { status: 'uncertain' };
      }
      stored = shaped?.values ?? {};
      storedModId = shaped?.modId;
    } catch {
      return { status: 'uncertain' };
    }
    // The version comes from the same read, as on the hosted route: a stale edit is a conflict
    // even when nothing would be written.
    if (storedModId !== undefined && storedModId !== modId) return { status: 'conflict' };
    // The same validation the public form runs: only the form's own inputs, its own rules. Staff
    // never re-upload a file, so a required file field is not required again here.
    const checked = validateIntakeSubmission(
      staffEditDefinition(this.target.definition),
      value.values,
      new Date(),
      stored
    );
    if (!checked.valid) return { status: 'invalid', errors: checked.errors };
    const locked = lockedStaffFields(this.target.definition, stored, checked.fieldData);
    if (locked.length) {
      return {
        status: 'invalid',
        errors: locked.map((field) => ({
          fieldId: field.id,
          message: `${field.label} is read-only while another answer is set as it is. Reload the record to see its current values.`
        }))
      };
    }
    // An unchanged locked value is left out of the patch: the write never carries it. The
    // decision uses the values as stored (ISO dates), before the conversion below.
    const lockedUnchanged = this.target.definition.fields
      .filter(
        (field) =>
          field.readOnly &&
          String(checked.fieldData[field.fmFieldName] ?? '') ===
            String(stored[field.fmFieldName] ?? '')
      )
      .map((field) => field.fmFieldName);
    const patch = this.usDates(checked.fieldData);
    for (const name of lockedUnchanged) delete patch[name];
    // Nothing left to write (every sent field was an unchanged locked value): a no-op.
    if (Object.keys(patch).length === 0) return { status: 'ok' };
    try {
      await this.target.assertAllowed();
      await this.target.assertEditAllowed();
    } catch {
      return { status: 'rejected' };
    }
    try {
      const result = await this.target.editRecord(
        this.target.profile,
        this.target.layout.fmLayoutName!,
        recordId,
        patch,
        undefined,
        { modId, dateFormats: 0 }
      );
      return {
        status: 'ok',
        ...(typeof result?.modId === 'string' ? { modId: result.modId } : {})
      };
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      // 306 is FileMaker's refusal to overwrite a record that changed since the version read;
      // the write was not made, so this is a conflict to show, not an uncertain outcome.
      if (String(code) === '306') return { status: 'conflict' };
      // Validation refusals leave the record unchanged; anything else cannot be undone here.
      if (['201', '500', '502', '504', '506', '509'].includes(String(code))) {
        return {
          status: 'invalid',
          errors: [{ message: 'FileMaker refused the value; check the field rules.' }]
        };
      }
      return { status: 'uncertain' };
    }
  }

  /**
   * One grid cell: the field the cell names and its value, checked against the published grid
   * columns and that field's own rules - the same check the deployed route runs - then written
   * alone with the record's version. Nothing else on the row travels, so a summary value, a
   * display field or a neighbouring cell can never ride along, and a version that went stale is
   * refused rather than overwritten, exactly like the whole-record edit above.
   */
  /** The staff timeline's complete bounded read, clipped here so no raw rows cross the bridge. */
  private async timeline(payload: unknown): Promise<Record<string, unknown>> {
    if (
      !payload ||
      typeof payload !== 'object' ||
      Array.isArray(payload) ||
      !this.boundForm(payload)
    ) {
      return { status: 'invalid', errors: [] };
    }
    const value = payload as Record<string, unknown>;
    if (Object.keys(value).some((key) => !['intakeId', 'anchorDay', 'scale'].includes(key))) {
      return { status: 'invalid', errors: [] };
    }
    const config = this.target.definition.staffTimeline;
    const label =
      config && this.target.definition.fields.find((field) => field.id === config.labelFieldId);
    const start =
      config && this.target.definition.fields.find((field) => field.id === config.startFieldId);
    const end =
      config && this.target.definition.fields.find((field) => field.id === config.endFieldId);
    if (
      !config ||
      !label ||
      label.kind === 'file' ||
      !start ||
      start.kind !== 'date' ||
      !end ||
      end.kind !== 'date' ||
      end.id === start.id
    ) {
      return { status: 'invalid', errors: [{ message: 'This form has no staff timeline.' }] };
    }
    const scale = value.scale === undefined ? 'month' : value.scale;
    if (
      (scale !== 'week' && scale !== 'month') ||
      (value.anchorDay !== undefined &&
        (typeof value.anchorDay !== 'string' || !isIsoDay(value.anchorDay)))
    ) {
      return {
        status: 'invalid',
        errors: [{ message: 'Use a week or month scale and a real YYYY-MM-DD anchor day.' }]
      };
    }
    const names = [...new Set([label, start, end].map((field) => field.fmFieldName))];
    const dateNames = new Set([start.fmFieldName, end.fmFieldName]);
    try {
      await this.target.assertAllowed();
    } catch {
      return { status: 'rejected' };
    }
    try {
      const first = await this.target.listRecords(
        this.target.profile,
        this.target.layout.fmLayoutName!,
        { limit: 200, dateFormats: 0 }
      );
      const found = foundCountOf(first);
      // More than the ceiling can never be complete, so the rest is not read just to say so.
      if (found !== undefined && found > EXPORT_CEILING)
        return { status: 'ok', unavailable: true, foundCount: found };
      let raw = first.data ?? [];
      let endedOnEmpty = raw.length === 0;
      while (!endedOnEmpty && raw.length < EXPORT_CEILING) {
        const page = await this.target.listRecords(
          this.target.profile,
          this.target.layout.fmLayoutName!,
          { limit: 200, offset: raw.length + 1, dateFormats: 0 }
        );
        const more = page.data ?? [];
        if (more.length === 0) {
          endedOnEmpty = true;
          break;
        }
        raw = raw.concat(more);
      }
      const capped = raw.slice(0, EXPORT_CEILING);
      const complete = typeof found === 'number' ? capped.length >= found : endedOnEmpty;
      if (!complete) {
        return {
          status: 'ok',
          unavailable: true,
          ...(typeof found === 'number' ? { foundCount: found } : {})
        };
      }
      const rows: StaffDashboardRow[] = capped.map((record) => {
        const values: Record<string, string> = {};
        for (const name of names) {
          const item = record.fieldData?.[name];
          // Direct reads use US date order (dateFormats: 0); the timeline compares ISO days.
          if (typeof item === 'string') values[name] = dateNames.has(name) ? isoDate(item) : item;
          else if (typeof item === 'number' && Number.isFinite(item)) values[name] = String(item);
        }
        return { recordId: String(record.recordId ?? ''), values };
      });
      return {
        status: 'ok',
        timeline: buildStaffTimeline(
          rows,
          {
            labelField: label.fmFieldName,
            startField: start.fmFieldName,
            endField: end.fmFieldName
          },
          {
            scale,
            ...(typeof value.anchorDay === 'string' ? { anchorDay: value.anchorDay } : {})
          }
        )
      };
    } catch {
      return { status: 'uncertain' };
    }
  }

  /** The staff calendar's complete bounded read, built here so no raw rows cross the bridge. */
  private async calendar(payload: unknown): Promise<Record<string, unknown>> {
    if (
      !payload ||
      typeof payload !== 'object' ||
      Array.isArray(payload) ||
      !this.boundForm(payload)
    ) {
      return { status: 'invalid', errors: [] };
    }
    const value = payload as Record<string, unknown>;
    if (Object.keys(value).some((key) => !['intakeId', 'monthAnchor'].includes(key))) {
      return { status: 'invalid', errors: [] };
    }
    const config = this.target.definition.staffCalendar;
    const label =
      config && this.target.definition.fields.find((field) => field.id === config.labelFieldId);
    const start =
      config && this.target.definition.fields.find((field) => field.id === config.startFieldId);
    const end = config?.endFieldId
      ? this.target.definition.fields.find((field) => field.id === config.endFieldId)
      : undefined;
    if (
      !config ||
      !label ||
      label.kind === 'file' ||
      !start ||
      start.kind !== 'date' ||
      (config.endFieldId !== undefined && (!end || end.kind !== 'date' || end.id === start.id))
    ) {
      return { status: 'invalid', errors: [{ message: 'This form has no staff calendar.' }] };
    }
    if (
      value.monthAnchor !== undefined &&
      (typeof value.monthAnchor !== 'string' || !isIsoDay(value.monthAnchor))
    ) {
      return {
        status: 'invalid',
        errors: [{ message: 'Use a real YYYY-MM-DD month anchor day.' }]
      };
    }
    const names = [
      ...new Set([label, start, ...(end ? [end] : [])].map((field) => field.fmFieldName))
    ];
    const dateNames = new Set([start.fmFieldName, ...(end ? [end.fmFieldName] : [])]);
    try {
      await this.target.assertAllowed();
    } catch {
      return { status: 'rejected' };
    }
    try {
      const first = await this.target.listRecords(
        this.target.profile,
        this.target.layout.fmLayoutName!,
        { limit: 200, dateFormats: 0 }
      );
      const found = foundCountOf(first);
      // More than the ceiling can never be complete, so the rest is not read just to say so.
      if (found !== undefined && found > EXPORT_CEILING)
        return { status: 'ok', unavailable: true, foundCount: found };
      let raw = first.data ?? [];
      let endedOnEmpty = raw.length === 0;
      while (!endedOnEmpty && raw.length < EXPORT_CEILING) {
        const page = await this.target.listRecords(
          this.target.profile,
          this.target.layout.fmLayoutName!,
          { limit: 200, offset: raw.length + 1, dateFormats: 0 }
        );
        const more = page.data ?? [];
        if (more.length === 0) {
          endedOnEmpty = true;
          break;
        }
        raw = raw.concat(more);
      }
      const capped = raw.slice(0, EXPORT_CEILING);
      const complete = typeof found === 'number' ? capped.length >= found : endedOnEmpty;
      if (!complete) {
        return {
          status: 'ok',
          unavailable: true,
          ...(typeof found === 'number' ? { foundCount: found } : {})
        };
      }
      const rows: StaffDashboardRow[] = capped.map((record) => {
        const values: Record<string, string> = {};
        for (const name of names) {
          const item = record.fieldData?.[name];
          // Direct reads use US date order (dateFormats: 0); the calendar compares ISO days.
          if (typeof item === 'string') values[name] = dateNames.has(name) ? isoDate(item) : item;
          else if (typeof item === 'number' && Number.isFinite(item)) values[name] = String(item);
        }
        return { recordId: String(record.recordId ?? ''), values };
      });
      return {
        status: 'ok',
        calendar: buildStaffCalendar(
          rows,
          {
            labelField: label.fmFieldName,
            startField: start.fmFieldName,
            ...(end ? { endField: end.fmFieldName } : {})
          },
          {
            ...(typeof value.monthAnchor === 'string' ? { monthAnchor: value.monthAnchor } : {})
          }
        )
      };
    } catch {
      return { status: 'uncertain' };
    }
  }

  /** The staff dashboard's complete bounded read, aggregated here so only figures cross the bridge. */
  private async dashboard(payload: unknown): Promise<Record<string, unknown>> {
    if (
      !payload ||
      typeof payload !== 'object' ||
      Array.isArray(payload) ||
      !this.boundForm(payload)
    ) {
      return { status: 'invalid', errors: [] };
    }
    const value = payload as Record<string, unknown>;
    if (
      Object.keys(value).some((key) => !['intakeId', 'filter'].includes(key)) ||
      (value.filter !== undefined && typeof value.filter !== 'string')
    ) {
      return { status: 'invalid', errors: [] };
    }
    const config = this.target.definition.staffDashboard;
    const sum =
      config && this.target.definition.fields.find((field) => field.id === config.sumFieldId);
    const group =
      config && this.target.definition.fields.find((field) => field.id === config.groupFieldId);
    const filterField = config?.filterFieldId
      ? this.target.definition.fields.find((field) => field.id === config.filterFieldId)
      : undefined;
    if (
      !config ||
      !sum ||
      sum.kind !== 'number' ||
      !group ||
      group.kind === 'file' ||
      (config.filterFieldId !== undefined && (!filterField || filterField.kind === 'file'))
    ) {
      return { status: 'invalid', errors: [{ message: 'This form has no staff dashboard.' }] };
    }
    const parsedFilter = parseStaffDashboardFilter(value.filter, filterField?.maxLength);
    if (!parsedFilter.ok) {
      return {
        status: 'invalid',
        errors: [
          { ...(filterField ? { fieldId: filterField.id } : {}), message: parsedFilter.message }
        ]
      };
    }
    const names = [
      ...new Set(
        [sum, group, ...(filterField ? [filterField] : [])].map((field) => field.fmFieldName)
      )
    ];
    try {
      await this.target.assertAllowed();
    } catch {
      return { status: 'rejected' };
    }
    try {
      const first = await this.target.listRecords(
        this.target.profile,
        this.target.layout.fmLayoutName!,
        { limit: 200, dateFormats: 0 }
      );
      const found = foundCountOf(first);
      // More than the ceiling can never be complete, so the rest is not read just to say so.
      if (found !== undefined && found > EXPORT_CEILING)
        return { status: 'ok', unavailable: true, foundCount: found };
      let raw = first.data ?? [];
      let endedOnEmpty = raw.length === 0;
      while (!endedOnEmpty && raw.length < EXPORT_CEILING) {
        const page = await this.target.listRecords(
          this.target.profile,
          this.target.layout.fmLayoutName!,
          { limit: 200, offset: raw.length + 1, dateFormats: 0 }
        );
        const more = page.data ?? [];
        if (more.length === 0) {
          endedOnEmpty = true;
          break;
        }
        raw = raw.concat(more);
      }
      const capped = raw.slice(0, EXPORT_CEILING);
      const complete = typeof found === 'number' ? capped.length >= found : endedOnEmpty;
      if (!complete) {
        return {
          status: 'ok',
          unavailable: true,
          ...(typeof found === 'number' ? { foundCount: found } : {})
        };
      }
      const rows: StaffDashboardRow[] = capped.map((record) => {
        const values: Record<string, string> = {};
        for (const name of names) {
          const item = record.fieldData?.[name];
          if (typeof item === 'string') values[name] = item;
          else if (typeof item === 'number' && Number.isFinite(item)) values[name] = String(item);
        }
        return { recordId: String(record.recordId ?? ''), values };
      });
      return {
        status: 'ok',
        summary: summarizeStaffDashboard(rows, {
          sumField: sum.fmFieldName,
          groupField: group.fmFieldName,
          ...(parsedFilter.equals !== undefined && filterField
            ? { filter: { field: filterField.fmFieldName, equals: parsedFilter.equals } }
            : {})
        })
      };
    } catch {
      return { status: 'uncertain' };
    }
  }

  private async editCell(payload: unknown): Promise<Record<string, unknown>> {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload))
      return { status: 'invalid', errors: [] };
    const value = payload as Record<string, unknown>;
    const recordId = readRecordId(value);
    const modId =
      typeof value.modId === 'string' && /^\d{1,80}$/.test(value.modId) ? value.modId : undefined;
    const fieldId = typeof value.fieldId === 'string' ? value.fieldId : undefined;
    if (!recordId || !modId || fieldId === undefined || typeof value.value !== 'string') {
      return {
        status: 'invalid',
        errors: [{ message: 'A record id, its version and one cell are required.' }]
      };
    }
    if (
      Object.keys(value).some(
        (key) => !['intakeId', 'recordId', 'modId', 'fieldId', 'value'].includes(key)
      )
    ) {
      return { status: 'invalid', errors: [] };
    }
    if (!this.boundForm(value)) return { status: 'invalid', errors: [] };
    const checked = validateStaffCell(this.target.definition, fieldId, value.value);
    if (!checked.editable)
      return {
        status: 'invalid',
        errors: [{ message: 'This cell is not editable through the grid.' }]
      };
    if (!checked.valid) return { status: 'invalid', errors: checked.errors };
    try {
      await this.target.assertAllowed();
      await this.target.assertEditAllowed();
    } catch {
      return { status: 'rejected' };
    }
    try {
      if (this.target.definition.fields.some((field) => field.readOnly)) {
        const record = await this.target.getRecord(
          this.target.profile,
          this.target.layout.fmLayoutName!,
          recordId,
          undefined,
          { dateFormats: 0 }
        );
        const stored = this.shape(record);
        if (!stored?.modId) return { status: 'uncertain' };
        if (stored.modId !== modId) return { status: 'conflict' };
        if (lockedStaffFields(this.target.definition, stored.values, checked.fieldData).length) {
          return { status: 'invalid', errors: [{ fieldId, message: 'This cell is read-only.' }] };
        }
      }
      const result = await this.target.editRecord(
        this.target.profile,
        this.target.layout.fmLayoutName!,
        recordId,
        checked.fieldData,
        undefined,
        { modId, dateFormats: 0 }
      );
      return {
        status: 'ok',
        ...(typeof result?.modId === 'string' ? { modId: result.modId } : {})
      };
    } catch (error) {
      return refusedWrite(error);
    }
  }

  /** Match registration: the form uses ISO dates, while direct and proxy writes use US order. */
  private usDates(
    fieldData: Readonly<Record<string, string | number>>
  ): Record<string, string | number> {
    const written = { ...fieldData };
    for (const field of this.target.definition.fields) {
      const date = written[field.fmFieldName];
      const parts =
        field.kind === 'date' && typeof date === 'string'
          ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
          : null;
      if (parts) written[field.fmFieldName] = `${parts[2]}/${parts[3]}/${parts[1]}`;
    }
    return written;
  }

  /** Move one calendar event by a day: only its date fields are written, and only if unchanged. */
  private async moveEvent(payload: unknown): Promise<Record<string, unknown>> {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload))
      return { status: 'invalid', errors: [] };
    const value = payload as Record<string, unknown>;
    const recordId = readRecordId(value);
    const move = parseStaffCalendarMove(value);
    if (
      !recordId ||
      !move ||
      !this.boundForm(value) ||
      Object.keys(value).some(
        (key) => !['intakeId', 'recordId', 'start', 'end', 'days'].includes(key)
      )
    ) {
      return { status: 'invalid', errors: [] };
    }
    try {
      await this.target.assertAllowed();
      await this.target.assertEditAllowed();
    } catch {
      return { status: 'rejected' };
    }
    const layout = this.target.layout.fmLayoutName!;
    let stored: ReturnType<FmWebStaffService['shape']>;
    try {
      stored = this.shape(
        await this.target.getRecord(this.target.profile, layout, recordId, undefined, {
          dateFormats: 0
        })
      );
    } catch {
      stored = undefined;
    }
    if (!stored?.modId) {
      return {
        status: 'invalid',
        errors: [{ message: 'The record could not be read, so nothing was moved. Try again.' }]
      };
    }
    const plan = planStaffCalendarMove(this.target.definition, stored.values, move);
    if (plan.status !== 'ok') return { ...plan };
    try {
      const result = await this.target.editRecord(
        this.target.profile,
        layout,
        recordId,
        this.usDates(plan.fieldData),
        undefined,
        { modId: stored.modId, dateFormats: 0 }
      );
      return {
        status: 'ok',
        ...(typeof result?.modId === 'string' ? { modId: result.modId } : {})
      };
    } catch (error) {
      return refusedWrite(error);
    }
  }

  /** The request names this form, or names no form at all: anything else is refused. */
  private boundForm(payload: unknown): boolean {
    const named = boundFormId(payload);
    return named === undefined || named === this.target.definition.id;
  }

  /** One record as the staff screens render it: the form's mapped fields only, as text. */
  private shape(
    record: { recordId?: string; modId?: string; fieldData?: Record<string, unknown> },
    maxChars = 10000,
    includeGridColumns = false
  ): { recordId: string; modId?: string; values: Record<string, string> } | undefined {
    if (!record || typeof record.recordId !== 'string' || !/^\d{1,80}$/.test(record.recordId))
      return undefined;
    const values: Record<string, string> = Object.create(null) as Record<string, string>;
    for (const field of this.target.definition.fields) {
      const name = field.fmFieldName;
      const item = record.fieldData?.[name];
      // The full read's cap is the form contract's own maximum, so a value the form accepted is
      // never cut; the summary is a screen-sized view of the same value.
      if (typeof item === 'string')
        values[name] = (field.kind === 'date' ? isoDate(item) : item).slice(0, maxChars);
      else if (typeof item === 'number' && Number.isFinite(item)) values[name] = String(item);
    }
    if (includeGridColumns) {
      for (const name of this.target.definition.staffGrid?.columns ?? []) {
        if (Object.hasOwn(values, name)) continue;
        const item = record.fieldData?.[name];
        if (typeof item === 'string') values[name] = item.slice(0, maxChars);
        else if (typeof item === 'number' && Number.isFinite(item)) values[name] = String(item);
      }
    }
    return {
      recordId: record.recordId,
      ...(typeof record.modId === 'string' && /^\d{1,80}$/.test(record.modId)
        ? { modId: record.modId }
        : {}),
      values
    };
  }
}

/** What a failed write means for the staff screen; anything unknown stays unconfirmed. */
function refusedWrite(error: unknown): Record<string, unknown> {
  const code = String((error as { code?: unknown }).code);
  // 306 is FileMaker's refusal to overwrite a record that changed since the version read.
  if (code === '306') return { status: 'conflict' };
  if (['201', '500', '502', '504', '506', '509'].includes(code)) {
    return {
      status: 'invalid',
      errors: [{ message: 'FileMaker refused the value; check the field rules.' }]
    };
  }
  return { status: 'uncertain' };
}

/** Reads explicitly use US order; preserve anything that is not a real, plain date. */
function isoDate(value: string): string {
  const us = /^(\d{1,2})\/(\d{1,2})\/((?!0000)\d{4})$/.exec(value);
  if (!us) return value;
  const iso = `${us[3]}-${us[1]!.padStart(2, '0')}-${us[2]!.padStart(2, '0')}`;
  const date = new Date(`${iso}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : value;
}

/** One form, one service: a request that names another form is not this service's to answer. */
function boundFormId(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return undefined;
  const value = (payload as Record<string, unknown>).intakeId;
  return typeof value === 'string' ? value : undefined;
}

function readRecordId(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return undefined;
  const value = (payload as Record<string, unknown>).recordId;
  return typeof value === 'string' && /^\d{1,80}$/.test(value) ? value : undefined;
}
