import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = dirname(fileURLToPath(import.meta.url));
const root = join(directory, 'public');
const inventory = await readFile(join(directory, 'SHA256SUMS'), 'utf8');
const expected = new Map();
for (const line of inventory.trimEnd().split(/\r?\n/)) {
  const match = /^([a-f0-9]{64})  ((?:(?:runtime|standalone)\/)?[\w.-]+)$/.exec(line);
  assert.ok(match, 'Invalid checksum entry');
  assert.ok(!expected.has(match[2]), 'Duplicate file in the inventory');
  expected.set(match[2], match[1]);
}
assert.equal(expected.size, 51, 'Expected the reviewed 51-file distribution');
assert.ok((await lstat(root)).isDirectory(), 'Public root must be a directory');

async function verifyDirectory(relative = '') {
  for (const item of await readdir(join(root, relative), { withFileTypes: true })) {
    const path = relative + item.name;
    if (item.isDirectory()) {
      assert.ok(['runtime', 'standalone'].includes(path), 'Unexpected directory: ' + path);
      await verifyDirectory(path + '/');
      continue;
    }
    const fullPath = join(root, path);
    assert.ok(item.isFile() && (await lstat(fullPath)).nlink === 1, 'Expected a regular file: ' + path);
    assert.ok(expected.has(path), 'Unexpected file: ' + path);
    const digest = createHash('sha256').update(await readFile(fullPath)).digest('hex');
    assert.equal(digest, expected.get(path), 'Unreviewed content: ' + path);
    expected.delete(path);
  }
}

await verifyDirectory();
assert.equal(expected.size, 0, 'Missing files: ' + [...expected.keys()].join(', '));

// Verify the unconfigured MCP contract independently of the inventory.
const manifest = JSON.parse(await readFile(join(root, 'agent-manifest.json'), 'utf8'));
assert.equal(manifest.llm_router.router_profile, 'configuration_required');
for (const network of manifest.networks) {
  assert.equal(network.mcp_endpoints?.length ?? 0, 0, 'Unexpected MCP declaration');
  assert.match(network.hocon, /^\.\/[\w-]+\.network\.json$/);
  const definition = JSON.parse(await readFile(join(root, network.hocon), 'utf8'));
  for (const agent of definition.tools) {
    assert.ok(agent.tools.every(tool => typeof tool === 'string' && tool !== 'getStoreInformation'),
      'Unexpected MCP tool reference');
  }
}
console.log('Verified 51 public files and the unconfigured MCP contract.');
