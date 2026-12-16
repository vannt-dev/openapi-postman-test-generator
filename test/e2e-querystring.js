const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { OpenApiPostmanGenerator } = require('../dist/generator');
const { runCollection } = require('../dist/runner');

// Newman sends the fields of an OpenAPI 3.2 `in: querystring` form, and a serializedValue as written.
async function main() {
  const seen = [];
  const server = http.createServer((request, response) => {
    seen.push(request.url);
    response.setHeader('Content-Type', 'application/json');
    response.writeHead(200);
    response.end('[]');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not determine test server port');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'openapi-postman-querystring-'));
  try {
    const form = examples => ({ 'application/x-www-form-urlencoded': { schema: { type: 'object' }, examples } });
    const ok = { 200: { description: 'OK', content: { 'application/json': { schema: { type: 'array' } } } } };
    const spec = {
      openapi: '3.2.0', info: { title: 'Shop', version: '1' },
      servers: [{ url: `http://127.0.0.1:${address.port}` }],
      paths: {
        '/search': { get: { operationId: 'search', responses: ok, parameters: [
          { name: 'filter', in: 'querystring', required: true, content: form({ shoes: { dataValue: { q: 'red shoes', tag: ['a', 'b'] } } }) },
        ] } },
        '/plain': { get: { operationId: 'plain', responses: ok, parameters: [
          { name: 'all', in: 'querystring', required: true, content: form({ plus: { serializedValue: 'foo=a+b%2Fc&bar=true' } }) },
        ] } },
      },
    };
    const collectionPath = path.join(temp, 'collection.json');
    fs.writeFileSync(collectionPath, JSON.stringify(new OpenApiPostmanGenerator(spec).generate()));
    const result = await runCollection({ collection: collectionPath, reportDir: path.join(temp, 'reports') });
    assert.equal(result.failures, 0);
    assert.equal(result.requests, 2);
    const parsed = seen.map(url => new URL(url, 'http://x'));
    const search = parsed.find(url => url.pathname === '/search');
    assert.equal(search.searchParams.get('q'), 'red shoes', seen.join('\n'));
    assert.deepEqual(search.searchParams.getAll('tag'), ['a', 'b']);
    const plain = parsed.find(url => url.pathname === '/plain');
    assert.equal(plain.searchParams.get('foo'), 'a b/c', seen.join('\n'));
    assert.equal(plain.searchParams.get('bar'), 'true');
    console.log(`querystring E2E passed: ${seen.join(' ')}`);
  } finally {
    server.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
