import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { createBlankLayout, layoutDefinitionSchema } from '../src/layout-schema';
import { intakeDefinitionSchema, intakeLayout, validateIntakeSubmission } from '../src/intake';
import { LayoutContainer } from '../src/ui-renderer';

describe('intake date instructions', () => {
  it('reserves separate lines for short help and an error before the next field', () => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement('div');document.body.appendChild(host);const root = createRoot(host);
    try {
      const source = createBlankLayout('Registration');
      const fields = ['Name', 'Email'].map((name, index) => ({ type: 'field',
        id: `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`, name, fmFieldName: name,
        x: 24, y: 24 + index * 80, width: 560, height: 34, helpText: index === 0 ? 'Short help.' : undefined }));
      const layout = layoutDefinitionSchema.parse({ ...source, objects: fields });
      act(() => root.render(<LayoutContainer layout={layout} mode="runtime" runtimeData={{ creating: true, editing: true,
        viewport: { width: 640, height: 600 }, fieldValues: {}, fieldErrors: { Name: 'This field is required.' } }} />));
      const controls = host.querySelectorAll<HTMLElement>('[data-fm-field-id]');
      expect(parseFloat(controls[0].style.height)).toBeGreaterThanOrEqual(34 + 24 + 2 * 20);
      expect(parseFloat(controls[1].style.top)).toBeGreaterThanOrEqual(parseFloat(controls[0].style.top) + parseFloat(controls[0].style.height) + 16);
      const input = host.querySelector('input')!;
      expect(input.getAttribute('aria-describedby')?.split(' ')).toHaveLength(2);
    } finally { act(() => root.unmount());host.remove(); }
  });
  it('renders the ISO instruction that intake validation accepts without changing legacy date instructions', () => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement('div');document.body.appendChild(host);const root = createRoot(host);
    try {
      const source = createBlankLayout('Registration');
      const layout = layoutDefinitionSchema.parse({ ...source, objects: [{ type: 'field',
        id: '11111111-1111-4111-8111-111111111111', name: 'Date', fmFieldName: ' Date ',
        x: 24, y: 24, width: 240, height: 34, format: 'date' }] });
      const definition = intakeDefinitionSchema.parse({ schemaVersion: 1, id: 'registration', layoutId: source.id,
        environmentId: 'sample', title: 'Registration', fields: [{ id: 'date', fmFieldName: ' Date ', label: 'Event date', kind: 'date', required: true, helpText: 'Choose the workshop date.' }] });
      act(() => root.render(<LayoutContainer layout={intakeLayout(definition, layout)} mode="runtime"
        runtimeData={{ creating: true, editing: true, fieldValues: {} }} />));
      expect(host.textContent).toContain('Choose a date, or type it as YYYY-MM-DD.');
      expect(host.textContent).toContain('Choose the workshop date.');
      expect(host.querySelector('input')?.getAttribute('aria-label')).toBe('Event date');
      expect(host.querySelector('input')?.getAttribute('aria-required')).toBe('true');
      expect(host.textContent).not.toContain("server's date format");
      // A form date (YYYY-MM-DD) gets the browser's date picker.
      expect(host.querySelector('input')?.getAttribute('type')).toBe('date');
      act(() => root.render(<LayoutContainer layout={intakeLayout(definition, layout)} mode="runtime"
        runtimeData={{ creating: true, editing: true, fieldValues: { ' Date ': '2026-11-16' } }} />));
      expect(host.querySelector('input')?.getAttribute('type')).toBe('date');
      expect(host.querySelector('input')?.value).toBe('2026-11-16');
      // A stored value that is not a plain ISO date stays visible as text: a date input would blank it.
      act(() => root.render(<LayoutContainer layout={intakeLayout(definition, layout)} mode="runtime"
        runtimeData={{ creating: true, editing: true, fieldValues: { ' Date ': '11/16/2026' } }} />));
      expect(host.querySelector('input')?.getAttribute('type')).toBe('text');
      expect(host.querySelector('input')?.value).toBe('11/16/2026');
      // An impossible date (30 February) stays visible as text: a date input would blank it.
      act(() => root.render(<LayoutContainer layout={intakeLayout(definition, layout)} mode="runtime"
        runtimeData={{ creating: true, editing: true, fieldValues: { ' Date ': '2026-02-30' } }} />));
      expect(host.querySelector('input')?.getAttribute('type')).toBe('text');
      expect(host.querySelector('input')?.value).toBe('2026-02-30');
      expect(validateIntakeSubmission(definition, { date: '2026-11-16' }).valid).toBe(true);
      expect(validateIntakeSubmission(definition, { date: '11/16/2026' }).valid).toBe(false);
      act(() => root.render(<LayoutContainer layout={intakeLayout(definition, layout)} mode="runtime"
        runtimeData={{ creating: true, editing: true, fieldValues: {}, fieldErrors: { ' Date ': 'Enter a real ISO date.' } }} />));
      const input = host.querySelector('input')!;
      expect(input.getAttribute('aria-invalid')).toBe('true');
      const error = document.getElementById(input.getAttribute('aria-errormessage')!)!;
      expect(error.textContent).toBe('Enter a real ISO date.');
      expect(input.getAttribute('aria-describedby')).toContain(error.id);
      act(() => root.render(<LayoutContainer layout={layout} mode="runtime"
        runtimeData={{ creating: true, editing: true, fieldValues: {} }} />));
      expect(host.textContent).toContain("Use the server's date format");
      // Layouts that keep FileMaker's server date format stay a text box.
      expect(host.querySelector('input')?.getAttribute('type')).toBe('text');
      expect(host.textContent).not.toContain('Choose a date');
      expect(host.querySelector('input')?.getAttribute('aria-label')).toBe(' Date ');
      expect(host.querySelector('input')?.hasAttribute('aria-invalid')).toBe(false);
    } finally { act(() => root.unmount());host.remove(); }
  });
});

it.each(['radio', 'checkbox'] as const)('renders accessible intake %s choices with errors and separate space', (display) => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');document.body.appendChild(host);const root = createRoot(host);
  try {
    const source = createBlankLayout('Choices');
    const layout = layoutDefinitionSchema.parse({ ...source, objects: [{ type: 'field',
      id: '11111111-1111-4111-8111-111111111111', name: 'Choice', fmFieldName: ' Choice ',
      x: 24, y: 24, width: 240, height: 34 }] });
    const definition = intakeDefinitionSchema.parse({ schemaVersion: 7, id: 'choices', layoutId: source.id,
      environmentId: 'sample', title: 'Choices', fields: [{ id: 'choice', fmFieldName: ' Choice ', label: 'Pick your choices',
        kind: 'select', display, options: ['One', 'Two', 'Three'], required: true, helpText: 'Choose below.' }] });
    const derived = intakeLayout(definition, layout);
    expect(derived.objects[0].height).toBeGreaterThanOrEqual(72);
    let changed: unknown;
    act(() => root.render(<LayoutContainer layout={derived} mode="runtime" runtimeData={{ creating: true, editing: true,
      fieldValues: { ' Choice ': 'One' }, fieldErrors: { ' Choice ': 'Check your choices.' },
      onFieldChange: (_name, value) => { changed = value; } }} />));
    const group = host.querySelector(`[role="${display === 'radio' ? 'radiogroup' : 'group'}"]`)!;
    expect(group.getAttribute('aria-label')).toBe(display === 'checkbox' ? 'Pick your choices (required)' : 'Pick your choices');
    expect(group.getAttribute('aria-required')).toBe(display === 'radio' ? 'true' : null);
    expect(group.getAttribute('aria-invalid')).toBe('true');
    const error = document.getElementById(group.getAttribute('aria-errormessage')!)!;
    expect(error.textContent).toBe('Check your choices.');
    expect(group.getAttribute('aria-describedby')).toContain(error.id);
    const inputs = [...group.querySelectorAll<HTMLInputElement>(`input[type="${display}"]`)];
    expect(inputs).toHaveLength(3);
    expect(inputs[0].checked).toBe(true);
    expect(inputs.every((input) => !input.disabled && input.closest('label')?.textContent)).toBe(true);
    act(() => inputs[1].click());
    expect(changed).toBe(display === 'checkbox' ? 'One\rTwo' : 'Two');
  } finally { act(() => root.unmount());host.remove(); }
});

it('offers No answer on optional radio inputs and reserves room for every choice', () => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');document.body.appendChild(host);const root = createRoot(host);
  try {
    const source = createBlankLayout('Choices');
    const layout = layoutDefinitionSchema.parse({ ...source, objects: [{ type: 'field',
      id: '11111111-1111-4111-8111-111111111111', name: 'Choice', fmFieldName: ' Choice ',
      x: 24, y: 24, width: 240, height: 34 }] });
    const definition = intakeDefinitionSchema.parse({ schemaVersion: 7, id: 'choices', layoutId: source.id,
      environmentId: 'sample', title: 'Choices', fields: [{ id: 'choice', fmFieldName: ' Choice ', label: 'Choices',
        kind: 'select', display: 'radio', options: ['One', 'Two', 'Three'] }] });
    const derived = intakeLayout(definition, layout);
    act(() => root.render(<LayoutContainer layout={derived} mode="runtime"
      runtimeData={{ creating: true, editing: true, fieldValues: {} }} />));
    const inputs = [...host.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(inputs.map((input) => input.value)).toEqual(['', 'One', 'Two', 'Three']);
    expect(inputs[0].checked).toBe(true);
    expect(inputs.slice(1).every((input) => !input.checked)).toBe(true);
    expect(host.textContent).toContain('No answer');
    expect(host.textContent).not.toContain('(empty)');
    expect(derived.objects[0].height).toBe(inputs.length * 24);
    // Existing records still offer their exact stored value when the list changes.
    act(() => root.render(<LayoutContainer layout={derived} mode="runtime"
      runtimeData={{ editing: true, fieldValues: { ' Choice ': ' Stored ' } }} />));
    expect(host.querySelector<HTMLInputElement>('input[value=" Stored "]')?.checked).toBe(true);
  } finally { act(() => root.unmount());host.remove(); }
});

describe('checkbox selection text', () => {
  it('leaves no separator behind when a later choice is unticked, and keeps a stored trailing one', async () => {
    const { checkboxSelection } = await import('../src/ui-renderer');
    expect(checkboxSelection('One\rTwo', ['One'])).toBe('One');
    expect(checkboxSelection('One\r\nTwo\r\nThree', ['One', 'Three'])).toBe('One\r\nThree');
    expect(checkboxSelection('One\rTwo\r', ['One'])).toBe('One\r');
    expect(checkboxSelection('One', ['One', 'Two'])).toBe('One\rTwo');
  });
});
