#!/usr/bin/env node
/**
 * Reads a "Library check result" issue (ISSUE_BODY, ISSUE_NUMBER) and either
 * writes a reply (--comment <file>) or adds the report to docs/data/verified
 * (--write). Used by .github/workflows/library-check.yml.
 *
 * The issue text is untrusted. Only parseLibraryCheck's output is ever used,
 * and that holds numbers and words from fixed lists, nothing free-form.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { checkTotals, LIBRARY_CHECKS, parseLibraryCheck } = await import('../packages/core/dist/index.js');
const { values } = parseArgs({ options: { comment: { type: 'string' }, write: { type: 'boolean' }, dir: { type: 'string' } } });
const number = Number(process.env.ISSUE_NUMBER);
if (!Number.isInteger(number) || number < 1) throw new Error('ISSUE_NUMBER missing');

/** The JSON in the first ```json block (how GitHub renders the form field). */
function extract(body) {
  const m = /```json\s*\n([\s\S]{2,8000}?)\n```/.exec(String(body ?? '').replace(/\r/g, ''));
  if (!m) throw new Error('Not a library check report: no report found in the issue');
  let data;
  try {
    data = JSON.parse(m[1]);
  } catch {
    throw new Error('Not a library check report: the report is not complete');
  }
  return parseLibraryCheck(data);
}

let report;
let problem;
try {
  report = extract(process.env.ISSUE_BODY);
} catch (e) {
  problem = /^Not a library check report: [\w .]+$/.test(e.message) ? e.message : 'Not a library check report';
}

if (values.comment) {
  const t = report && checkTotals(report);
  const failed = report ? Object.entries(report.checks).filter(([, v]) => v === 'fail').map(([k]) => LIBRARY_CHECKS[k]) : [];
  writeFileSync(
    values.comment,
    report
      ? [
          `Thank you! This report can be read: **Rekordbox ${report.rekordbox ?? '(version unknown)'} on ${report.os}**, ${t.passed} passed, ${t.failed} failed, ${t.skipped} skipped.`,
          ...(failed.length ? ['', `Failed: ${failed.join('; ')}. If you can, ask Claude to "create a diagnostics report" and drag the file here so we can fix it.`] : []),
          ...(report.rekordbox ? [] : ['', 'Which Rekordbox version is it? (Rekordbox → About.)']),
          '',
          'A maintainer will look at it, then add it to the [compatibility page](https://github.com/byw1/rekordbox-mcp/blob/main/docs/compatibility.md).',
        ].join('\n')
      : `This report couldn't be read (${problem}). Ask Claude to "check my library and share the result" again and submit the form it opens without editing the report.`,
  );
}
if (values.write) {
  if (!report) throw new Error(problem);
  if (!report.rekordbox) throw new Error('The report has no Rekordbox version, so it cannot go on the compatibility page. Ask the reporter, then ask them to run the check again with the version.');
  const dir = values.dir ?? join(ROOT, 'docs/data/verified');
  for (const f of readdirSync(dir)) {
    if (f.endsWith('.json') && JSON.parse(readFileSync(join(dir, f), 'utf8')).issue === number) throw new Error(`#${number} was already added as ${f}`);
  }
  const t = checkTotals(report);
  const file = join(dir, `issue-${number}.json`);
  if (existsSync(file)) throw new Error('already added');
  writeFileSync(file, `${JSON.stringify({ label: 'community', issue: number, ...report, passed: t.passed, failed: t.failed }, null, 2)}\n`);
  console.log(`wrote ${file}`);
}
