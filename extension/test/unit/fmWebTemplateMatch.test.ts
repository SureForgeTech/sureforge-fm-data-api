import { intakeStarters, starterById } from '@fmweb/shared';
import { describe, expect, it } from 'vitest';

import type { DesignerFieldMetadata } from '../../src/fmweb/fieldMetadata';
import {
  matchTemplate,
  missingRequiredFields,
  templateApp
} from '../../src/services/fmWebTemplateMatch';

const field = (
  name: string,
  type = 'text',
  extra: Partial<DesignerFieldMetadata> = {}
): DesignerFieldMetadata => ({ name, type, kind: 'normal', ...extra }) as DesignerFieldMetadata;
const suggestions = (id: string, fields: DesignerFieldMetadata[]) =>
  Object.fromEntries(
    matchTemplate(starterById(id)!, fields).flatMap((question) =>
      question.suggestion ? [[question.id, question.suggestion]] : []
    )
  );

describe('matching a template to FileMaker fields', () => {
  it('recognizes the names FileMaker developers use, and keeps them exactly', () => {
    const fields = [
      field('__pk_ProjectID', 'number', { kind: 'calculation' }),
      field('ProjectName '),
      field('project_status'),
      field('Date Start', 'date'),
      field('DueDate', 'date'),
      field('Project Manager'),
      field('Budget', 'number'),
      field('Comments')
    ];
    expect(suggestions('project-status-tracker', fields)).toEqual({
      project: 'ProjectName ',
      status: 'project_status',
      start: 'Date Start',
      due: 'DueDate',
      owner: 'Project Manager',
      budget: 'Budget',
      notes: 'Comments'
    });
  });

  it('asks for first and last name when the file has no single name field', () => {
    const fields = [field('First Name'), field('Last Name'), field('Email')];
    const questions = matchTemplate(starterById('contact-form')!, fields);
    expect(questions.map((question) => [question.id, question.suggestion]).slice(0, 3)).toEqual([
      ['first-name', 'First Name'],
      ['last-name', 'Last Name'],
      ['email', 'Email']
    ]);
    expect(
      matchTemplate(starterById('contact-form')!, [...fields, field('Full Name')])[0]
    ).toMatchObject({ id: 'name', suggestion: 'Full Name' });
  });

  it('suggests a field once, and never one that cannot hold the answer', () => {
    const matches = suggestions('project-status-tracker', [
      field('Start Date', 'time'),
      field('Due Date', 'timestamp'),
      field('Status', 'number'),
      field('Notes'),
      field('Budget', 'container', { kind: 'container' })
    ]);
    expect(matches).toEqual({ notes: 'Notes' });
    for (const starter of intakeStarters) {
      const found = matchTemplate(starter, [field('Name'), field('Type'), field('Notes')]).flatMap(
        (question) => question.suggestion ?? []
      );
      expect(new Set(found).size).toBe(found.length);
    }
  });

  it('leaves unfamiliar names for the developer to choose', () => {
    expect(suggestions('contact-form', [field('zz_misc'), field('Xyzzy')])).toEqual({});
  });
});

describe('the form made from a template and its matches', () => {
  it('fits every template completely onto a layout with its own field names', () => {
    for (const starter of intakeStarters) {
      const example = starter.example().definition;
      const fields = example.fields.map((item) =>
        field(item.fmFieldName, item.kind === 'number' || item.kind === 'date' ? item.kind : 'text')
      );
      const matches = Object.fromEntries(
        matchTemplate(starter, fields).map((question) => [question.id, question.suggestion!])
      );
      expect(Object.values(matches), starter.id).toEqual(example.fields.map((f) => f.fmFieldName));
      const { definition, layout } = templateApp(starter, 'Web', fields, matches);
      expect(definition).toMatchObject({
        id: starter.id,
        title: starter.copy.title,
        branding: { accentColor: example.branding!.accentColor }
      });
      expect(definition.layoutId).toBe(layout.id);
      expect(layout.fmLayoutName).toBe('Web');
      expect(
        definition.fields.map(({ id, label, kind, options, showWhen, pageId }) => ({
          id,
          label,
          kind,
          options,
          showWhen,
          pageId
        }))
      ).toEqual(
        example.fields.map(({ id, label, kind, options, showWhen, pageId }) => ({
          id,
          label,
          kind,
          options,
          showWhen,
          pageId
        }))
      );
      expect(definition.pages).toEqual(example.pages);
      expect(definition.views).toEqual(example.views);
      expect(definition.staffDashboard).toEqual(example.staffDashboard);
      expect(definition.staffTimeline).toEqual(example.staffTimeline);
      expect(JSON.stringify(definition.fields)).not.toContain('invented');
    }
  });

  it('uses the value list of the solution, and drops what lost its field', () => {
    const starter = starterById('project-status-tracker')!;
    const { definition } = templateApp(
      starter,
      'Projects',
      [field('Title'), field('Stage', 'text', { options: ['Lead', 'Won'] }), field('Total')],
      { project: 'Title', status: 'Stage', budget: 'Total' }
    );
    expect(definition.fields.map((item) => item.id)).toEqual(['project', 'status', 'budget']);
    expect(definition.fields[1]!.options).toEqual(['Lead', 'Won']);
    expect(definition.staffTimeline).toBeUndefined();
    expect(definition.views!.list!.fields).toEqual(['project', 'status']);
  });

  it('asks a follow-up question outright when its trigger is gone', () => {
    const starter = intakeStarters.find((item) =>
      item.example().definition.fields.some((question) => question.showWhen)
    )!;
    const question = starter.example().definition.fields.find((item) => item.showWhen)!;
    const { definition } = templateApp(starter, 'Web', [field('Answer')], {
      [question.id]: 'Answer'
    });
    expect(definition.fields[0]!.showWhen).toBeUndefined();
  });

  it('adds the fields FileMaker requires, so a record can be saved', () => {
    const starter = starterById('contact-form')!;
    const fields = [field('Email'), field('Region', 'text', { required: true })];
    expect(missingRequiredFields(fields, { email: 'Email' })).toEqual(['Region']);
    const { definition } = templateApp(starter, 'Web', fields, { email: 'Email' });
    expect(definition.fields.map((item) => [item.fmFieldName, item.required])).toEqual([
      ['Email', true],
      ['Region', true]
    ]);
  });

  it('refuses a field used twice, a field that is gone, and an empty form', () => {
    const starter = starterById('contact-form')!;
    const fields = [field('Email')];
    expect(() => templateApp(starter, 'Web', fields, {})).toThrow('at least one question');
    expect(() => templateApp(starter, 'Web', fields, { email: 'Gone' })).toThrow('no longer has');
    expect(() => templateApp(starter, 'Web', fields, { email: 'Email', message: 'Email' })).toThrow(
      'same FileMaker field'
    );
  });
});
