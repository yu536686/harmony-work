import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('the Windows Harvis entry points use the same account-authorized task service', () => {
  const tasks = source('src-tauri/src/commands/harvis_jobs.rs');
  const router = source('src-tauri/src/codex_runtime/service.rs');
  const launch = source('src-tauri/src/app/bootstrap.rs');
  const skills = source('src-tauri/src/skills/loader.rs');
  const mcp = source('src-tauri/workbuddy-mcp-host/src/harvis.rs');
  const card = source('src/components/Chat/HarvisChatJobs.tsx');
  assert.match(tasks, /harvis_account_options/);
  assert.match(tasks, /harvis_set_model/);
  assert.match(tasks, /active_harvis_credentials/);
  assert.match(tasks, /upload_creative_reference_file/);
  assert.match(tasks, /reference_paths/);
  assert.match(router, /harvis_jobs::enqueue_chat/);
  assert.match(router, /sync_codex_harvis_skills/);
  assert.match(router, /Harvis AI 创作规范/);
  assert.match(launch, /harvis_jobs::start_worker/);
  assert.match(skills, /codex_imagegen_harvis_skill_markdown/);
  assert.match(mcp, /reference_paths/);
  assert.match(card, /Harvis 创作/);
});
