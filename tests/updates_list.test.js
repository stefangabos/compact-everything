import './environment.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compare_versions } from '../extension/shared/add_on.js';

const read = path => JSON.parse(readFileSync(new URL('../' + path, import.meta.url), 'utf8'));

test('the list of updates rises, links each version with a hash, and ends at the version of the add-on', () => {
    const manifest = read('extension/manifest.json');
    const { id, strict_min_version, update_url } = manifest.browser_specific_settings.gecko;
    const { updates } = read(update_url.split('/').at(-1)).addons[id];
    updates.forEach((update, index) => {
        assert.ok(index === 0 || compare_versions(update.version, updates[index - 1].version) > 0, update.version);
        assert.ok(update.update_link.endsWith('/' + update.version + '/compact-everything.xpi'), update.version);
        assert.match(update.update_hash, /^sha256:[0-9a-f]{64}$/);
    });
    assert.ok(compare_versions(updates.at(-1).version, manifest.version) <= 0);
    assert.equal(updates.at(-1).applications.gecko.strict_min_version, strict_min_version);
});
