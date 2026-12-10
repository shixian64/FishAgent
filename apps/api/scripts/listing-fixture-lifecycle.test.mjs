import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import pg from 'pg';
import { testDatabase } from './invite-registration/test-support.mjs';

test('dropping a generated fixture DB allows a still-closing backend to exit normally', {
  skip: !process.env.INVITE_TEST_DATABASE_URL, timeout: 20000,
}, async () => {
  const db = await testDatabase();
  const draining = new pg.Client({ connectionString: db.url });
  await draining.connect();
  let clientError;
  draining.on('error', error => { clientError = error; });
  // Another socket can still be visible to PostgreSQL after an idle pg.Pool.end().
  // Hold a real connection while cleanup starts, then finish normally.
  const close = db.close();
  try {
    await delay(200);
    assert.equal((await draining.query('select 1 as n')).rows[0].n, 1);
  } finally {
    await draining.end();
    await close;
  }
  assert.equal(clientError, undefined);
});
