import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveFixture } from './harness.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const inspection = join(root, 'scripts', 'inspect-inline-blocks.mjs');
const fixture = await serveFixture(join(root, 'tests', 'integration', 'fixtures', 'inline-inspection.html'));
try {
  const { stdout } = await promisify(execFile)(process.execPath,
    [inspection, '--url', fixture.url], { timeout: 90000 });
  const result = JSON.parse(stdout);
  assert.deepEqual(Object.keys(result).sort(), ['blocks', 'schemaVersion', 'syntheticProbe']);
  assert.equal(result.schemaVersion, 1);
  assert.equal(result.syntheticProbe, true);
  assert.equal(result.blocks.length, 7);
  assert.deepEqual(result.blocks[0], { index: 0, tagName: 'LI', ok: false, errorCode: 'unsupported_block',
    localRejection: { reason: 'empty_content', tag: 'LI' } });
  assert.deepEqual(result.blocks[1], { index: 1, tagName: 'P', ok: true, sourceChars: 23, sourceProseWordCount: 4 });
  assert.equal(result.blocks[2].ok, false);
  assert.equal(result.blocks[2].localRejection.reason, 'hidden_content');
  assert.deepEqual(result.blocks[3], { index: 3, tagName: 'P', ok: true, sourceChars: 1, sourceProseWordCount: 0 });
  assert.deepEqual(result.blocks[4], { index: 4, tagName: 'P', ok: true, sourceChars: 60000, sourceProseWordCount: 30000 });
  assert.deepEqual(result.blocks[5], { index: 5, tagName: 'P', ok: true, sourceChars: 5, sourceProseWordCount: 1 });
  assert.deepEqual(result.blocks[6], { index: 6, tagName: 'P', ok: false, errorCode: 'unsupported_block',
    localRejection: { reason: 'unsupported_descendant' } });
  assert.equal(stdout.includes('Read the release notes'), false);
  assert.equal(stdout.includes(fixture.url), false);
  const viewport = await promisify(execFile)(process.execPath,
    [inspection, '--viewport', '--url', fixture.url, '--root', '#viewport'], { timeout: 90000 });
  const report = JSON.parse(viewport.stdout);
  assert.deepEqual(report.blocks.map(block => block.viewportState), [
    'not_observed', 'queued', 'unsupported', 'not_observed', 'not_observed', 'not_observed', 'not_observed',
  ]);
  assert.equal(report.blocks[0].localRejection.reason, 'empty_content');
  assert.deepEqual(report.blocks[2].localRejection, { reason: 'unsupported_descendant' });
  assert.equal(report.blocks[6].ok, true);
  assert.doesNotMatch(viewport.stdout, /Visible child|Unsupported prose|Control\.|Hidden prose|npm test|Offscreen prose|sample|#private|#viewport|https?:/i);
  await assert.rejects(promisify(execFile)(process.execPath,
    [inspection, '--url', fixture.url, '--viewport', '--viewport']),
    (error) => error.code === 1 && !error.stdout && error.stderr.startsWith('Usage:'));
  await assert.rejects(promisify(execFile)(process.execPath,
    [inspection, '--url', fixture.url, '--root', '[sample'],
    { timeout: 90000 }), (error) => {
    assert.equal(error.code, 1);
    assert.equal(error.stdout, '');
    assert.equal(error.stderr.trim(), 'Inline block inspection failed');
    return true;
  });
  console.log('PASS inline inspection - parent rejection, own prose metrics and text-free output');
} finally { fixture.close(); }
