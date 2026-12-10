import MarkdownIt from 'markdown-it';
import { describe, expect, it } from 'vitest';

import { applyMarkerSection } from '../../src/services/aiContextWriter';

const markerName = 'filemaker-data-api-tools:web-portal';
const start = `<!-- ${markerName}:start -->`;
const end = `<!-- ${markerName}:end -->`;
const markers = {
  start,
  end,
  name: 'FileMaker web portal guidance',
  markdownMarkerName: markerName,
  preserveEndOfLine: true
};
const wrapped = `${start}\nNew guidance\n${end}\n`;
const parser = new MarkdownIt('commonmark');

describe('applyMarkerSection in Markdown', () => {
  it.each([
    ['-', '  '],
    ['*', '  '],
    ['1.', '   '],
    ['1.     indented', '   ']
  ])('preserves example markers after the list item %s', (item, indent) => {
    const original = [item, `${indent}\`\`\``, 'x', '```', start, 'example', end].join('\n');
    expect(() => applyMarkerSection(original, wrapped, true, markers)).toThrow(
      /unclosed code fence/
    );
    const closed = `${original}\n\`\`\``;
    expect(applyMarkerSection(closed, wrapped, true, markers)).toEqual({
      mode: 'appended',
      text: `${closed}\n\n${wrapped}`
    });
  });

  it.each([
    { name: 'an HTML comment', before: ['<!--', '```', '-->'], after: ['<!--', '```', '-->'] },
    {
      name: 'a div block',
      before: ['# Notes', '', '<div>', '```', '</div>', ''],
      after: ['', '<details>', '```', '</details>']
    },
    { name: 'a pre block', before: ['<pre>', '```', '</pre>'], after: ['<pre>', '```', '</pre>'] }
  ])('ignores fence-like lines in $name', ({ before, after }) => {
    const original = [...before, '```markdown', start, 'example', end, '```', ...after].join('\n');
    expect(applyMarkerSection(original, wrapped, true, markers)).toEqual({
      mode: 'appended',
      text: `${original}\n\n${wrapped}`
    });
  });

  it.each([
    { name: 'an HTML comment', lines: ['<!--', 'comment text', start] },
    { name: 'a div block', lines: ['<div>', start, 'example', end, '</div>'] },
    { name: 'a pre block', lines: ['<pre>', start, 'example', end, '</pre>'] }
  ])('ignores marker lines already inside $name', ({ lines }) => {
    const prefix = `${lines.join('\n')}\n\n`;
    const original = `${prefix}${start}\nOld guidance\n${end}`;
    expect(applyMarkerSection(original, wrapped, true, markers)).toEqual({
      mode: 'replaced',
      text: `${prefix}${wrapped.slice(0, -1)}`
    });
  });

  it('refuses an append when the new markers would be inside an unclosed HTML block', () => {
    expect(() => applyMarkerSection('<pre>\nExample', wrapped, true, markers)).toThrow(
      /check the section markers/i
    );
  });

  it('refuses to edit markers in a fence beyond the parser nesting limit', () => {
    const original = ['- '.repeat(11) + 'Deep list', '', '```', start, 'Example', end, '```'].join(
      '\n'
    );
    expect(() => applyMarkerSection(original, wrapped, true, markers)).toThrow(
      /too many nested lists or quotes/
    );
  });

  it('refuses a replacement when the new end marker would be inside a fence', () => {
    const original = `${start}\nOld guidance\n${end}\n`;
    expect(() => applyMarkerSection(original, `${start}\n\`\`\`\n${end}\n`, true, markers)).toThrow(
      /check the section markers/i
    );
  });

  it.each(['```\nexample\n```', '    example'])(
    'refuses to delete a code block between real markers: %s',
    (example) => {
      const original = `${start}\n\n${example}\n\n${end}`;
      expect(() => applyMarkerSection(original, wrapped, true, markers)).toThrow(
        /contains a code block/
      );
    }
  );

  it('updates guidance above an unclosed fence and preserves the rest of the file', () => {
    const suffix = '\r\n\r\n~~~markdown\r\nexample';
    const original = `\uFEFF${start}\r\nOld guidance\r\n${end}${suffix}`;
    expect(applyMarkerSection(original, wrapped, true, markers)).toEqual({
      mode: 'replaced',
      text: `\uFEFF${wrapped.slice(0, -1).replace(/\n/g, '\r\n')}${suffix}`
    });
  });

  it('preserves surrounding bytes and every original code block in 5,000 generated documents', () => {
    let seed = 0x5eed1234;
    function choose<T>(options: readonly T[]): T {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return options[Math.floor((seed / 0x100000000) * options.length)]!;
    }

    const indents = ['', ' ', '  ', '   ', '    ', '     ', '      ', '\t'];
    const fences = indents.flatMap((indent) =>
      ['```', '````', '~~~', '~~~text'].map((fence) => indent + fence)
    );
    const items = ['-', '*', '1.', '2.'].flatMap((item) =>
      indents.flatMap((indent) => [item + indent, `${item}${indent}item`])
    );
    const lines = [
      ...fences,
      ...items,
      '>',
      '> quote',
      '> ```',
      '> - ~~~',
      '> > quote',
      '<!--',
      '-->',
      '<div>',
      '</div>',
      '<pre>',
      '</pre>',
      '<details>',
      '</details>',
      start,
      end,
      `quoted ${start}`,
      'plain text',
      '  plain text',
      '',
      ''
    ];
    const counts = { appended: 0, replaced: 0, refused: 0 };
    for (let i = 0; i < 5_000; i++) {
      const randomLines = Array.from({ length: choose([1, 3, 6, 9, 12, 15]) }, () => choose(lines));
      if (i % 3 === 0)
        randomLines.splice(Math.floor(randomLines.length / 2), 0, '', start, '', end, '');
      const original =
        (i % 7 === 0 ? '\uFEFF' : '') +
        randomLines.map((line) => line + choose(['\n', '\r\n', '\r'])).join('');
      let applied: ReturnType<typeof applyMarkerSection>;
      try {
        applied = applyMarkerSection(original, wrapped, true, markers);
      } catch (error) {
        expect((error as Error).message, `case ${i}`).toMatch(/marker|Markdown|code block/);
        counts.refused++;
        continue;
      }

      const message = `case ${i}: ${JSON.stringify(original)}`;
      const updated = inspect(applied.text);
      expect(updated.starts, message).toHaveLength(1);
      expect(updated.ends, message).toHaveLength(1);
      const newStart = updated.starts[0]!;
      const newEnd = updated.ends[0]!;
      expect(newStart, message).toBeLessThan(newEnd);
      if (applied.mode === 'appended') {
        expect(applied.text.slice(0, original.length), message).toBe(original);
        expect(updated.offsets[newStart], message).toBeGreaterThanOrEqual(original.length);
        counts.appended++;
      } else {
        expect(applied.mode, message).toBe('replaced');
        const previous = inspect(original);
        expect(previous.starts, message).toHaveLength(1);
        expect(previous.ends, message).toHaveLength(1);
        const oldStart = previous.starts[0]!;
        const oldEnd = previous.ends[0]!;
        expect(
          previous.code.every(([from, to]) => to <= oldStart || from > oldEnd),
          message
        ).toBe(true);
        expect(applied.text.slice(0, updated.offsets[newStart]), message).toBe(
          original.slice(0, previous.offsets[oldStart])
        );
        expect(applied.text.slice(updated.offsets[newEnd]! + end.length), message).toBe(
          original.slice(previous.offsets[oldEnd]! + end.length)
        );
        counts.replaced++;
      }
    }
    expect(counts.appended).toBeGreaterThan(100);
    expect(counts.replaced).toBeGreaterThan(100);
    expect(counts.refused).toBeGreaterThan(100);
  }, 60_000); // About 1 s locally; slow Windows CI runners have taken over 5 s.
});

function inspect(text: string) {
  const source = text.replace(/^\uFEFF/, '');
  const tokens = parser.parse(source.replace(/\r\n?/g, '\n'), {});
  const code = tokens.flatMap(({ type, map }) =>
    map && (type === 'fence' || type === 'code_block') ? [map] : []
  );
  const html = tokens.flatMap(({ type, map }) => (map && type === 'html_block' ? [map] : []));
  const starts: number[] = [];
  const ends: number[] = [];
  const offsets: number[] = [];
  let offset = text.length - source.length;
  for (const [index, line] of source.split(/(?<=\n)|(?<=\r)(?!\n)/).entries()) {
    offsets.push(offset);
    offset += line.length;
    const content = line.replace(/\r\n?$|\n$/, '');
    if (content !== start && content !== end) continue;
    if (
      code.some(([from, to]) => from <= index && index < to) ||
      html.some(([from, to]) => from < index && index < to)
    )
      continue;
    (content === start ? starts : ends).push(index);
  }
  return { starts, ends, offsets, code };
}
