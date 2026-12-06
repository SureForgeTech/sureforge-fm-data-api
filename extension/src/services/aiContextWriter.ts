import { execFile } from 'child_process';
import { randomBytes } from 'crypto';
import { chmod, mkdir, readFile, rm, stat, writeFile } from 'fs/promises';
import { dirname, join } from 'path';

import { AI_CONTEXT_END_MARKER, AI_CONTEXT_START_MARKER } from './aiContextRenderer';
import { resolveConfinedFile } from '../utils/pathConfinement';
import { renameReplacing } from '../utils/renameReplacing';

const MAX_EXISTING_FILE_BYTES = 5 * 1024 * 1024;

export type SectionWriteMode = 'created' | 'replaced' | 'appended';

interface SectionMarkers {
  start: string;
  end: string;
  name: string;
  preserveEndOfLine?: boolean;
  markdownMarkerName?: string;
}

const AI_CONTEXT_MARKERS: SectionMarkers = {
  start: AI_CONTEXT_START_MARKER, end: AI_CONTEXT_END_MARKER, name: 'filemaker-ai-context'
};

export class MarkersMissingError extends Error {
  public constructor(section = AI_CONTEXT_MARKERS.name) {
    super(`The file exists but has no ${section} section.`);
    this.name = 'MarkersMissingError';
  }
}

/**
 * Puts `wrapped` (content already between the start and end markers) into `existing`:
 *  - no file, or an empty file: the new text is the file;
 *  - one well-formed marker pair: only that section is replaced, the rest is kept byte for byte;
 *  - no markers: throws MarkersMissingError unless `allowAppend`, which adds the section at the end;
 *  - anything else (a lone marker, two sections, reversed markers): refused, nothing guessed.
 */
export function applyMarkerSection(
  existing: string | undefined,
  wrappedText: string,
  allowAppend: boolean,
  markers: SectionMarkers = AI_CONTEXT_MARKERS
): { text: string; mode: SectionWriteMode } {
  let wrapped = wrappedText;
  if (existing === undefined || existing.length === 0) {
    return { text: wrapped, mode: 'created' };
  }

  const { starts, ends } = markers.markdownMarkerName
    ? findMarkdownMarkers(existing, markers, markers.markdownMarkerName)
    : { starts: findOccurrences(existing, markers.start), ends: findOccurrences(existing, markers.end) };
  const [startIndex] = starts;
  const [endIndex] = ends;
  if (startIndex === undefined && endIndex === undefined) {
    if (!allowAppend) {
      throw new MarkersMissingError(markers.name);
    }
    const eol = detectEol(existing);
    const separator = existing.endsWith('\n\n') ? '' : existing.endsWith('\n') ? eol : `${eol}${eol}`;
    return { text: `${existing}${separator}${toEol(wrapped, eol)}`, mode: 'appended' };
  }

  if (starts.length !== 1 || ends.length !== 1 || startIndex === undefined || endIndex === undefined || endIndex < startIndex) {
    throw new Error(
      `The file has a malformed ${markers.name} section (a missing, repeated or reversed marker). Fix or remove the markers and run the command again.`
    );
  }
  const eol = detectEol(existing.slice(startIndex, endIndex));
  wrapped = toEol(wrapped, eol === '\n' ? detectEol(existing) : eol);

  let tailStart = endIndex + markers.end.length;
  if (markers.preserveEndOfLine) {
    wrapped = wrapped.replace(/\r?\n$/, '');
  } else if (existing[tailStart] === '\r' && existing[tailStart + 1] === '\n') {
    tailStart += 2;
  } else if (existing[tailStart] === '\n') {
    tailStart += 1;
  }

  return {
    text: `${existing.slice(0, startIndex)}${wrapped}${existing.slice(tailStart)}`,
    mode: 'replaced'
  };
}

/** The line ending of the first line break in `text` (`\n` when there is none). */
function detectEol(text: string): '\n' | '\r\n' {
  const index = text.indexOf('\n');
  return index > 0 && text[index - 1] === '\r' ? '\r\n' : '\n';
}

function toEol(text: string, eol: '\n' | '\r\n'): string {
  return eol === '\n' ? text : text.replace(/\r?\n/g, '\r\n');
}

function findOccurrences(text: string, needle: string): number[] {
  const offsets: number[] = [];
  let index = text.indexOf(needle);
  while (index !== -1) {
    offsets.push(index);
    index = text.indexOf(needle, index + needle.length);
  }
  return offsets;
}

type FenceContainer = 'quote' | number;
const markdownLines = /([^\r\n]*)(?:\r\n|\r|\n|$)/g;

function matchMarkdownContainers(line: string, containers: readonly FenceContainer[]) {
  let content = line;
  let matched = 0;
  for (const container of containers) {
    if (container === 'quote') {
      const prefix = /^ {0,3}> ?/.exec(content)?.[0];
      if (!prefix) break;
      content = content.slice(prefix.length);
    } else {
      // Blank lines can separate blocks in a list item without keeping its indentation.
      if (!content.startsWith(' '.repeat(container)) && /[^ ]/.test(content)) break;
      content = content.slice(container);
    }
    matched++;
  }
  return { content, matched };
}

function expandMarkdownTabs(line: string): string {
  let addedSpaces = 0;
  return line.replace(/\t/g, (_tab, offset: number) => {
    const width = 4 - (offset + addedSpaces) % 4;
    addedSpaces += width - 1;
    return ' '.repeat(width);
  });
}

function markdownFenceOpening(line: string): string | undefined {
  const [, delimiter, info = ''] = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
  return delimiter && (delimiter[0] === '~' || !info.includes('`')) ? delimiter : undefined;
}

function closesMarkdownFence(line: string, openFence: string): boolean {
  const closing = /^ {0,3}(`{3,}|~{3,}) *$/.exec(line)?.[1];
  return closing !== undefined && closing[0] === openFence[0] && closing.length >= openFence.length;
}

function checkTopLevelFences(
  text: string, bom: number, markerOffsets: ReadonlySet<number>, listFenceOpeners: ReadonlySet<number>
): void {
  let openFence: string | undefined;
  const possibleListFences = new Map<string, string>();
  for (const match of text.slice(bom).matchAll(markdownLines)) {
    const line = expandMarkdownTabs(match[1] ?? '');
    const offset = match.index + bom;
    if ((openFence || possibleListFences.size > 0) && markerOffsets.has(offset)) {
      throw new Error('The Markdown file has ambiguous code blocks. Close the code block explicitly and run the command again.');
    }

    for (const [kind, opening] of possibleListFences) {
      if (closesMarkdownFence(line, opening)) possibleListFences.delete(kind);
    }

    if (openFence) {
      if (closesMarkdownFence(line, openFence)) openFence = undefined;
    } else {
      openFence = markdownFenceOpening(line);
    }

    // An earlier list fence can change which raw delimiters the strict scan sees as closing.
    // Check each possible raw opening from the list-aware scan independently. For each
    // delimiter kind, closing the longest opening also closes all shorter ones.
    if (listFenceOpeners.has(offset)) {
      const opening = markdownFenceOpening(line);
      if (opening) {
        const kind = opening.charAt(0);
        if (opening.length > (possibleListFences.get(kind)?.length ?? 0)) possibleListFences.set(kind, opening);
      }
    }
  }
}

function findMarkdownMarkers(text: string, markers: SectionMarkers, markerName: string) {
  const starts: number[] = [];
  const ends: number[] = [];
  const containers: FenceContainer[] = [];
  const listFenceOpeners = new Set<number>();
  let openFence: string | undefined;
  const containerMarker = /^ {0,3}(?:(> ?)|(?:[-+*]|\d{1,9}[.)]) {1,4}(?! ))/;
  const thematicBreak = /^ {0,3}(?:(?:- *){3,}|(?:\* *){3,})$/;
  const bom = text.startsWith('\uFEFF') ? 1 : 0;
  for (const match of text.slice(bom).matchAll(markdownLines)) {
    const line = match[1] ?? '';
    const { content: remaining, matched } = matchMarkdownContainers(expandMarkdownTabs(line), containers);
    if (openFence && matched === containers.length) {
      if (closesMarkdownFence(remaining, openFence)) openFence = undefined;
      continue;
    }
    // A dedent can end a fence and its list item while leaving a parent item open.
    containers.length = matched;
    let content = remaining;
    for (let marker = containerMarker.exec(content); marker && !thematicBreak.test(content); marker = containerMarker.exec(content)) {
      containers.push(marker[1] ? 'quote' : marker[0].length);
      content = content.slice(marker[0].length);
    }
    openFence = markdownFenceOpening(content);
    const offset = match.index + bom;
    if (openFence) {
      if (containers.length > 0) listFenceOpeners.add(offset);
      continue;
    }
    if (line === markers.start) starts.push(offset);
    else if (line === markers.end) ends.push(offset);
    else if (line.includes(markerName)) {
      throw new Error(`The file has a damaged ${markers.name} marker. Fix or remove the markers and run the command again.`);
    }
  }
  if (openFence && containers.length === 0) {
    throw new Error('The Markdown file has an unclosed code fence. Close the fence and run the command again.');
  }
  // A line that looks like a list item can leave the following fence at the top level.
  if (starts.length || ends.length) checkTopLevelFences(text, bom, new Set([...starts, ...ends]), listFenceOpeners);
  return { starts, ends };
}

/**
 * Writes `text` by creating a new file next to the target and renaming it over the target.
 * A rename replaces a link at the target instead of following it, so a link planted after the
 * path check cannot redirect the write. A swapped parent folder is not covered; that needs
 * write access to the workspace by another local process.
 */
export async function writeFileAtomic(targetPath: string, text: string): Promise<void> {
  await mkdir(dirname(targetPath), { recursive: true });
  // path-join disposition: the target path comes from resolveConfinedFile, so this temporary file is written next to a confined target.
  const temporary = join(dirname(targetPath), `.${randomBytes(6).toString('hex')}.tmp`);
  try {
    await writeFile(temporary, text, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    try {
      const existing = await stat(targetPath);
      await chmod(temporary, existing.mode & 0o777);
    } catch {
      // New file: keep the default mode.
    }
    await renameReplacing(temporary, targetPath);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

export class UnsupportedEncodingError extends Error {
  public constructor() {
    super(
      'The target file is not valid UTF-8 text (for example Latin-1 or UTF-16). It was not changed. Convert it to UTF-8 or choose another file.'
    );
    this.name = 'UnsupportedEncodingError';
  }
}

/**
 * Reads an existing file as strict UTF-8 (a BOM is kept as part of the text). Anything else,
 * including UTF-16 and Latin-1 with accented letters, is refused: rewriting it as UTF-8 would
 * corrupt the user's file. Returns undefined when there is no file.
 */
export async function readExistingFile(targetPath: string): Promise<string | undefined> {
  let bytes: Buffer;
  try {
    const stats = await stat(targetPath);
    if (stats.size > MAX_EXISTING_FILE_BYTES) {
      throw new Error('The target file is too large to update (over 5 MB).');
    }
    bytes = await readFile(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }

  if (bytes.includes(0)) {
    throw new UnsupportedEncodingError();
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new UnsupportedEncodingError();
  }
}

/**
 * Writes only if the file still holds what the caller last read (`expected`; undefined means
 * it did not exist), so a prompt in between cannot let this overwrite an edit made meanwhile.
 * A change between this check and the rename remains possible but is a very small window.
 */
export async function writeFileIfUnchanged(
  targetPath: string,
  text: string,
  expected: string | undefined
): Promise<void> {
  const current = await readExistingFile(targetPath);
  if (current !== expected) {
    throw new Error('The target file changed while the command was running. Nothing was written; run the command again.');
  }
  await writeFileAtomic(targetPath, text);
}

/** True when git already tracks `absolutePath` in the repository at `directory`. */
export function isTrackedByGit(directory: string, absolutePath: string): Promise<boolean> {
  return new Promise((resolvePromise) => {
    execFile(
      'git',
      ['-C', directory, 'ls-files', '--error-unmatch', '--', absolutePath],
      { timeout: 5000, windowsHide: true },
      (error) => resolvePromise(!error)
    );
  });
}

/** One `.gitignore` line for a path inside the repository root: anchored, glob characters escaped. */
export function gitignoreLine(relativePath: string): string {
  if (relativePath.includes('\0') || relativePath.includes('\r') || relativePath.includes('\n')) {
    throw new Error('The path cannot be represented as a single .gitignore line.');
  }
  let suffixStart = relativePath.length;
  while (suffixStart > 0 && relativePath[suffixStart - 1] === ' ') {
    suffixStart--;
  }
  const escaped = relativePath.slice(0, suffixStart)
    .replace(/[\\*?[\]]/g, (character) => `\\${character}`)
    .replace(/^([#!])/, '\\$1');
  return `/${escaped}${'\\ '.repeat(relativePath.length - suffixStart)}`;
}

/**
 * Adds the file to the `.gitignore` at the root of the workspace folder (created if missing).
 * Returns false when the line is already there. The `.gitignore` path is confined like any
 * other: a link in its place is refused.
 */
export async function addToGitignore(workspaceRoot: string, relativePath: string): Promise<boolean> {
  const target = await resolveConfinedFile('.gitignore', workspaceRoot, [workspaceRoot]);
  const line = gitignoreLine(relativePath);
  const existing = (await readExistingFile(target.path)) ?? '';
  if (existing.split(/\r?\n/).some((candidate) => candidate === line)) {
    return false;
  }

  const prefix = existing.length === 0 || existing.endsWith('\n') ? existing : `${existing}\n`;
  await writeFileAtomic(
    target.path,
    `${prefix}${prefix.length > 0 ? '\n' : ''}# FileMaker AI context (generated; contains database structure)\n${line}\n`
  );
  return true;
}
