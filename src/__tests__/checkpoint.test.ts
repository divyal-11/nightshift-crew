import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { CheckpointManager } from '../utils/checkpoint-manager.js';

test('CheckpointManager loads and saves atomically using tmp files', async () => {
  const testFile = resolve(tmpdir(), `checkpoint-${Date.now()}.json`);
  const manager = new CheckpointManager(testFile);

  const initial = await manager.load();
  assert.equal(initial, undefined);

  const step = { foo: 'bar', n: 1 };
  await manager.save(step);
  assert.ok(existsSync(testFile));

  const loaded: any = await manager.load();
  assert.deepEqual(loaded, step);

  if (existsSync(testFile)) rmSync(testFile);
});
