const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// OpenAPI 3.2: the query operation and the methods under additionalOperations get requests like the others.
const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openapi32-'));
const collectionPath = path.join(outputDir, 'collection.json');
const brunoDir = path.join(outputDir, 'bruno');
const k6Path = path.join(outputDir, 'k6.js');
const v3Dir = path.join(outputDir, 'v3');
const spec = path.resolve('fixtures/openapi32.yaml');
const cli = args => execFileSync(process.execPath, [path.resolve('dist/index.js'), ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

cli(['--spec', spec, '--out', collectionPath, '--bruno', brunoDir, '--k6', k6Path]);
const collection = JSON.parse(fs.readFileSync(collectionPath, 'utf8'));
const requests = collection.item.flatMap(folder => folder.item || []);
const byId = id => requests.find(item => item.id === `op:${id}`);

const search = byId('searchItems');
assert.ok(search, 'the query operation has a request');
assert.equal(search.request.method, 'QUERY');
assert.equal(search.request.url.raw, '{{baseUrl}}/search');
assert.equal(search.request.body.mode, 'raw');
assert.deepEqual(JSON.parse(search.request.body.raw), { q: 'shoes' }, 'the body schema behind a $ref is resolved');
assert.ok(search.request.header.some(header => header.key === 'Content-Type' && header.value === 'application/json'));
assert.ok(search.event[0].script.exec.join('\n').includes('200'));

const copy = byId('copyFile');
assert.ok(copy, 'an additionalOperations method has a request');
assert.equal(copy.request.method, 'COPY');
assert.equal(copy.request.url.raw, '{{baseUrl}}/files/{{id}}');
assert.ok(copy.request.header.some(header => header.key === 'Destination' && header.value === '/files/f2'));
assert.ok(byId('getFile'), 'the fields of the path item are read as before');

// Bruno writes a method it has no block for as `http { method: ... }`
const bruFiles = fs.readdirSync(brunoDir, { recursive: true }).map(String).filter(name => name.endsWith('.bru'));
const bru = bruFiles.map(name => fs.readFileSync(path.join(brunoDir, name), 'utf8'));
assert.ok(bru.some(text => /^http \{\n {2}method: QUERY\n {2}url: \{\{baseUrl\}\}\/search\n/m.test(text)), bru.join('\n---\n'));
assert.ok(bru.some(text => /^http \{\n {2}method: COPY\n/m.test(text)));
assert.ok(bru.some(text => /^get \{\n/m.test(text)), 'a standard method keeps its own block');
assert.match(fs.readFileSync(k6Path, 'utf8'), /"method": "QUERY"|method: 'QUERY'|"QUERY"/);

cli(['--spec', spec, '--out', v3Dir, '--format', 'v3']);
const v3 = fs.readdirSync(v3Dir, { recursive: true }).map(String).filter(name => name.endsWith('.request.yaml')).map(name => fs.readFileSync(path.join(v3Dir, name), 'utf8'));
assert.ok(v3.some(text => /method: QUERY/.test(text)), v3.join('\n---\n'));

// coverage counts them
const coveragePath = path.join(outputDir, 'coverage.json');
cli(['--spec', spec, '--out', collectionPath, '--coverage', coveragePath]);
const coverage = JSON.parse(fs.readFileSync(coveragePath, 'utf8'));
assert.deepEqual(coverage.byOperation.map(entry => `${entry.method} ${entry.path}`).sort(), ['COPY /files/{id}', 'GET /files/{id}', 'QUERY /search']);

// diff compares them: a removed QUERY or COPY operation is breaking
const newer = path.join(outputDir, 'newer.yaml');
fs.writeFileSync(newer, fs.readFileSync(spec, 'utf8').replace(/ {4}additionalOperations:[\s\S]*?(?=components:)/, '').replace('  /search:\n    query:', '  /search:\n    post:'));
let diffOut = '';
try { cli(['diff', '--old', spec, '--new', newer]); } catch (error) { diffOut = error.stdout; }
assert.match(diffOut, /COPY \/files\/\{id\}/);
assert.match(diffOut, /QUERY \/search/);

// the library: the generator reads them from a document object too
const { OpenApiPostmanGenerator } = require('../dist/generator');
const generated = new OpenApiPostmanGenerator({
  openapi: '3.2.0', info: { title: 'x', version: '1' },
  paths: { '/cache': { additionalOperations: { PURGE: { operationId: 'purge', responses: { 204: { description: 'gone' } } }, POST: { responses: { 200: { description: 'ignored: post has its own field' } } } } } },
}).generate();
const items = generated.item.flatMap(folder => folder.item || []);
assert.deepEqual(items.map(item => item.request.method), ['PURGE']);

// --safe: DELETE and every method outside the standard and read-only ones are left out
const safeGenerator = new OpenApiPostmanGenerator({
  openapi: '3.2.0', info: { title: 'x', version: '1' },
  paths: { '/r': {
    get: { responses: { 200: { description: 'ok' } } },
    post: { responses: { 201: { description: 'ok' } } },
    delete: { responses: { 204: { description: 'ok' } } },
    query: { responses: { 200: { description: 'ok' } } },
    additionalOperations: Object.fromEntries(['SEARCH', 'PROPFIND', 'REPORT', 'PURGE', 'MOVE', 'COPY', 'UNLOCK', 'LINK']
      .map(method => [method, { responses: { 200: { description: 'ok' } } }])),
  } },
}, { safeMode: true });
const safeItems = safeGenerator.generate().item.flatMap(folder => folder.item || []);
assert.deepEqual(safeItems.map(item => item.request.method).sort(), ['GET', 'POST', 'PROPFIND', 'QUERY', 'REPORT', 'SEARCH']);
assert.deepEqual(safeGenerator.getCoverage().operations.skipped.map(entry => `${entry.method} ${entry.reason}`).sort(),
  ['COPY safe mode', 'DELETE safe mode', 'LINK safe mode', 'MOVE safe mode', 'PURGE safe mode', 'UNLOCK safe mode']);

// Newman sends these methods: a run against a server that answers them passes
const http = require('node:http');
const { runCollection } = require('../dist/runner');
async function runAgainstServer() {
  const seen = [];
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      seen.push(`${request.method} ${request.url} ${body}`.trim());
      response.setHeader('Content-Type', 'application/json');
      if (request.method === 'QUERY' && request.url === '/search') { response.writeHead(200); response.end('["a"]'); return; }
      if (request.method === 'COPY' && request.url === '/files/f1') { response.writeHead(201); response.end(); return; }
      if (request.method === 'GET' && request.url === '/files/f1') { response.writeHead(200); response.end(); return; }
      response.writeHead(404);
      response.end('{}');
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  try {
    const runPath = path.join(outputDir, 'run.collection.json');
    cli(['--spec', spec, '--out', runPath, '--base-url', `http://127.0.0.1:${server.address().port}`]);
    const result = await runCollection({ collection: runPath, reportDir: path.join(outputDir, 'reports') });
    assert.equal(result.failures, 0);
    assert.equal(result.requests, 3);
    const query = seen.find(line => line.startsWith('QUERY /search '));
    assert.ok(query, seen.join(' | '));
    assert.deepEqual(JSON.parse(query.slice('QUERY /search '.length)), { q: 'shoes' });
    assert.ok(seen.some(line => line.startsWith('COPY /files/f1')), seen.join(' | '));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

runAgainstServer().then(() => console.log('OpenAPI 3.2 tests passed'), error => { console.error(error); process.exit(1); });
