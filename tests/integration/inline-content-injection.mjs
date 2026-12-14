import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import background from '../../extension/background.js';
import domTree from '../dom-tree.js';
import viewportHarness from '../viewport-harness.js';

export const EXTENSION_DIR = fileURLToPath(new URL('../../extension', import.meta.url));

export async function injectInlineContentScriptsAndProbes(page) {
  for (const file of background.getInlineContentScriptFiles()) {
    await page.evaluate(readFileSync(join(EXTENSION_DIR, file), 'utf8'));
  }
  await page.evaluate(`globalThis.createViewportProbe = ${viewportHarness.createViewportProbe.toString()}`);
  await page.evaluate(`globalThis.captureDomTree = ${domTree.captureDomTree.toString()}`);
}
