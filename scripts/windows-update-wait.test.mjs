import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const source = await readFile(new URL('../src-tauri/src/updater/mod.rs', import.meta.url), 'utf8');
const installer = source.slice(source.indexOf('async fn install('), source.indexOf('async fn install_macos('));

test('Windows waits only on live work permits and retires a stranded runtime before handoff', () => {
  assert.match(installer, /if !quiesce\.ready\(\) \{\s*service\.change\(app, \|s\| s\.phase = "waiting"/);
  assert.doesNotMatch(installer, /cancel_flags/);
  assert.match(installer, /retire_orphaned_for_update\(quiesce\.active_count\(\)\)/);
});

test('Windows retry can reuse verified bytes only after a fresh signed release check', () => {
  assert.ok(installer.indexOf('fresh_update(') < installer.indexOf('cached_package'));
  assert.match(installer, /ReleaseIdentity::new\(&channel, &update\)/);
  assert.match(installer, /remember_verified\(identity, bytes\.clone\(\)\)/);
});
