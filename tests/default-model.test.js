const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DEFAULT_MODEL } = require('../extension/default-model.js');
const background = require('../extension/background.js');
const inlineTranslationSession = require('../extension/inline-translation-session.js');

const EXTENSION_DIR = path.join(__dirname, '..', 'extension');

function countStandaloneMentions(source, value) {
  const pattern = new RegExp(
    `(?<![\\w.-])${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w.-])`,
    'g'
  );
  return (source.match(pattern) || []).length;
}

exports.name = 'default model';
exports.tests = [
  {
    name: 'agrees with the settings the worker stores when the reader has chosen none',
    async fn() {
      const worker = background.createBackgroundWorker({
        chrome: { storage: { local: { async get() { return {}; } } } },
      });
      const response = await new Promise((resolve) =>
        worker.handlers.onMessage({ type: 'GET_SETTINGS' }, {}, resolve)
      );
      assert.equal(response.ok, true);
      assert.equal(
        response.settings.model,
        DEFAULT_MODEL
      );
    },
  },
  {
    name: 'agrees with the settings the Inline Translation Session snapshots when none are supplied',
    fn() {
      assert.equal(
        inlineTranslationSession.createSettingsSnapshot({}).model,
        DEFAULT_MODEL
      );
    },
  },
  {
    name: 'is written down in exactly one place',
    fn() {
      const homes = fs
        .readdirSync(EXTENSION_DIR)
        .filter((file) => /\.(js|html|json)$/.test(file))
        .filter(
          (file) =>
            countStandaloneMentions(
              fs.readFileSync(path.join(EXTENSION_DIR, file), 'utf8'),
              DEFAULT_MODEL
            ) > 0
        );

      assert.deepEqual(homes, ['default-model.js']);
      assert.equal(
        countStandaloneMentions(
          fs.readFileSync(path.join(EXTENSION_DIR, 'default-model.js'), 'utf8'),
          DEFAULT_MODEL
        ),
        1
      );
    },
  },
];
