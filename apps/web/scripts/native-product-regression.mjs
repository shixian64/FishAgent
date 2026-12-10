// Each scenario gets its own Chrome profile, API runtime and temporary DB.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const scenarios = [
  ['republish', null], ['lost-receipt', 'REPUBLISH_E2E_LOST_ACK'],
  ['manual-description', 'LISTING_MANUAL_E2E'], ['batch-prices', 'BATCH_REPRICE_E2E'],
  ['batch-selection', 'BATCH_SELECTION_E2E'], ['search', 'CATALOG_QUERY_E2E'],
  ['catalog-summaries', 'CATALOG_SUMMARIES_E2E'], ['catalog-sync', 'CATALOG_SYNC_ISOLATION_E2E'],
  ['knowledge-conflicts', 'KNOWLEDGE_CONFLICT_E2E'], ['draft-copy', 'DRAFT_COPY_E2E'],
  ['draft-preview', 'DRAFT_PREVIEW_E2E'], ['draft-metadata', 'DRAFT_METADATA_E2E'],
  ['draft-close', 'DRAFT_CLOSE_E2E'],
];
const selected = process.argv.slice(2);
for (const name of selected) {
  if (!scenarios.some(([id]) => id === name)) throw Error('Unknown scenario: '+name);
}
const env = {...process.env};
if (!env.INVITE_TEST_DATABASE_URL) throw Error('Set INVITE_TEST_DATABASE_URL to a disposable PostgreSQL instance');
// Do not let a shell flag from an earlier single-scenario run select the wrong branch.
for (const [,flag] of scenarios) if (flag) delete env[flag];
delete env.LISTING_XGJ_E2E;
for (const [name,flag] of scenarios) {
  if (selected.length && !selected.includes(name)) continue;
  console.log('Native product regression: '+name);
  const result = spawnSync(process.execPath,['--import','tsx','apps/web/scripts/e2e-listing-republish.mjs'],
    {cwd:root,stdio:'inherit',env:flag ? {...env,[flag]:'1'} : env});
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
