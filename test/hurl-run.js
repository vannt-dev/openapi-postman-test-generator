// Runs the generated Hurl files with the real `hurl` against small local servers that answer as
// the specs say. CI installs a pinned Hurl for it; without `hurl` on the PATH (or in $HURL) the
// Hurl part is skipped, unless --require-hurl is given. The same collections also run through
// Newman first, which shows the servers answer the way the specs describe.
const assert = require('node:assert/strict');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { OpenApiPostmanGenerator } = require('../dist/generator');
const { toHurlFiles } = require('../dist/exporters/hurl');
const { runCollection } = require('../dist/runner');

const cli = path.join(__dirname, '..', 'dist', 'index.js');
const requireHurl = process.argv.includes('--require-hurl');
const hurlBinary = process.env.HURL || 'hurl';

function hurlVersion() {
  const result = spawnSync(hurlBinary, ['--version'], { encoding: 'utf8' });
  return result.status === 0 ? result.stdout.split('\n')[0] : undefined;
}

async function listen(handler) {
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      const url = new URL(request.url, 'http://localhost');
      try {
        handler({ request, url, body: Buffer.concat(chunks).toString('utf8') }, response, server);
      } catch (error) {
        response.writeHead(500, { 'Content-Type': 'text/plain' });
        response.end(String(error && error.stack));
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server;
}

function sendJson(response, status, payload, headers = {}) {
  // Shows what a rejected request carried; the negative variants are rejected on purpose.
  if (status >= 400) console.error(`server answered ${status}: ${JSON.stringify(payload)}`);
  response.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  response.end(payload === undefined ? '' : JSON.stringify(payload));
}

function acceptsJson(request) {
  const accept = request.headers.accept || '*/*';
  return /application\/json|application\/\*|\*\/\*/.test(accept);
}

/** fixtures/petstore.openapi.yaml: credentials, Accept, Content-Type and the body are checked. */
function petstoreHandler({ request, url, body }, response) {
  if (request.headers.authorization !== 'Bearer x') return sendJson(response, 401, { error: 'unauthorized' });
  if (!acceptsJson(request)) return sendJson(response, 406, { error: 'not acceptable' });
  const pet = { id: 1, name: 'Miso', status: 'available' };
  if (url.pathname === '/pets' && request.method === 'GET') {
    const limit = url.searchParams.get('limit');
    if (limit !== null && !(/^\d+$/.test(limit) && Number(limit) >= 1)) return sendJson(response, 400, { error: 'limit' });
    return sendJson(response, 200, [pet], { 'X-Total-Count': '1' });
  }
  if (url.pathname === '/pets' && request.method === 'POST') {
    if (!/json/.test(request.headers['content-type'] || '')) return sendJson(response, 415, { error: 'unsupported' });
    let data;
    try { data = JSON.parse(body); } catch { return sendJson(response, 400, { error: 'body' }); }
    if (!data || typeof data.name !== 'string') return sendJson(response, 400, { error: 'name' });
    if (data.status !== undefined && !['available', 'adopted'].includes(data.status)) return sendJson(response, 422, { error: 'status' });
    return sendJson(response, 201, { id: 2, ...data }, { Location: '/pets/2' });
  }
  const match = url.pathname.match(/^\/pets\/(\d+)$/);
  if (match && request.method === 'GET') return sendJson(response, 200, { ...pet, id: Number(match[1]) });
  return sendJson(response, 404, { error: 'not found' });
}

// A second document with what the petstore does not have: an API key and basic credentials,
// text and form bodies, a query value and a header value that need escaping, a path parameter
// Hurl renames, a setup request whose value is captured, and a polled background job.
const featureSpec = {
  openapi: '3.0.3', info: { title: 'Features', version: '1' },
  servers: [{ url: 'http://localhost' }],
  components: { securitySchemes: {
    apiKey: { type: 'apiKey', in: 'header', name: 'X-Api-Key' },
    basicAuth: { type: 'http', scheme: 'basic' },
  } },
  paths: {
    '/search': { get: {
      tags: ['search'], operationId: 'search', security: [{ apiKey: [] }],
      parameters: [
        { name: 'q', in: 'query', required: true, schema: { type: 'string', example: 'a b&c=d #1' } },
        { name: 'X-Trace', in: 'header', required: true, schema: { type: 'string', example: 'abc#1\\x' } },
      ],
      responses: { 200: { description: 'Results', content: { 'application/json': { schema: {
        type: 'object', required: ['results', 'total', 'meta-data'],
        properties: { results: { type: 'array', items: { type: 'string' } }, total: { type: 'integer' }, 'meta-data': { type: 'object', required: ['ratio'], properties: { ratio: { type: 'number' } } } },
      } } } } },
    } },
    '/notes/{note.id}': {
      parameters: [{ name: 'note.id', in: 'path', required: true, schema: { type: 'integer', example: 7 } }],
      put: {
        tags: ['notes'], operationId: 'putNote', security: [{ basicAuth: [] }],
        requestBody: { content: { 'text/plain': { schema: { type: 'string', example: 'line one\nline `two` \\ #3' } } } },
        responses: { 200: { description: 'Saved', content: { 'text/plain': { schema: { type: 'string' } } } } },
      },
      patch: {
        tags: ['notes'], operationId: 'patchNote', security: [{ basicAuth: [] }],
        requestBody: { content: { 'text/plain': { schema: { type: 'string', example: 'a `b` #c \\d' } } } },
        responses: { 204: { description: 'Saved' } },
      },
    },
    '/orders': { post: {
      tags: ['orders'], operationId: 'placeOrder', security: [],
      requestBody: { content: { 'application/x-www-form-urlencoded': { schema: {
        type: 'object', required: ['petId', 'note'],
        properties: { petId: { type: 'integer', example: 7 }, note: { type: 'string', example: 'x#y: z' } },
      } } } },
      responses: { 201: { description: 'Placed', content: { 'application/json': { schema: {
        type: 'object', required: ['orderId'], properties: { orderId: { type: 'string' }, nickname: { type: 'string', nullable: true } },
      } } } } },
    } },
    '/uploads': { post: {
      tags: ['orders'], operationId: 'upload', security: [],
      requestBody: { content: { 'multipart/form-data': { schema: {
        type: 'object', required: ['title'], properties: { title: { type: 'string', example: 'hello #1' } },
      } } } },
      responses: { 200: { description: 'Stored', content: { 'application/json': { schema: { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean' } } } } } } },
    } },
    '/jobs': { post: { tags: ['jobs'], operationId: 'startJob', security: [], responses: { 202: { description: 'Accepted' } } } },
    '/files/{fileId}': { get: {
      tags: ['jobs'], operationId: 'getFile', security: [],
      parameters: [{ name: 'fileId', in: 'path', required: true, schema: { type: 'string', example: 'placeholder' } }],
      responses: { 200: { description: 'File', content: { 'application/json': { schema: { type: 'object', required: ['ready'], properties: { ready: { type: 'boolean' } } } } } } },
    } },
  },
};

const featureOptions = {
  setup: [{ name: 'Log in', method: 'POST', url: '/login', body: { user: 'a' }, expectStatus: [200, 201], extract: { session: '$.token' } }],
  asyncOperations: [{ operationId: 'startJob', statusJsonPath: '$.state', successValues: ['done'], maxAttempts: 6, intervalMs: 100, extract: { fileId: '$.result.id' } }],
};

/** Answers featureSpec; each state is per server, so every run starts afresh. */
function featureHandler() {
  let polls = 0;
  return ({ request, url, body }, response, server) => {
    const basic = `Basic ${Buffer.from('user-1:x').toString('base64')}`;
    if (url.pathname === '/login' && request.method === 'POST') {
      assert.deepEqual(JSON.parse(body), { user: 'a' });
      return sendJson(response, 200, { token: 't-1' });
    }
    if (url.pathname === '/search') {
      if (request.headers['x-api-key'] !== 'x') return sendJson(response, 401, { error: 'key' });
      if (url.searchParams.get('q') !== 'a b&c=d #1' || request.headers['x-trace'] !== 'abc#1\\x') {
        return sendJson(response, 400, { q: url.searchParams.get('q'), trace: request.headers['x-trace'] });
      }
      return sendJson(response, 200, { results: [], total: 0, 'meta-data': { ratio: 0.5 } });
    }
    if (url.pathname === '/notes/7' && (request.method === 'PUT' || request.method === 'PATCH')) {
      if (request.headers.authorization !== basic) return sendJson(response, 401, { error: request.headers.authorization || 'none' });
      const expected = request.method === 'PUT' ? 'line one\nline `two` \\ #3' : 'a `b` #c \\d';
      // A multiline string in Hurl ends with a line break.
      if (body.replace(/\n$/, '') !== expected) return sendJson(response, 400, { body });
      if (request.method === 'PATCH') { response.writeHead(204); return response.end(); }
      response.writeHead(200, { 'Content-Type': 'text/plain' });
      return response.end('saved');
    }
    if (url.pathname === '/orders' && request.method === 'POST') {
      const form = new URLSearchParams(body);
      if (form.get('petId') !== '7' || form.get('note') !== 'x#y: z') return sendJson(response, 400, { body });
      return sendJson(response, 201, { orderId: 'o-1', nickname: null });
    }
    if (url.pathname === '/uploads' && request.method === 'POST') {
      if (!/^multipart\/form-data; boundary=/.test(request.headers['content-type'] || '') || !body.includes('hello #1')) {
        return sendJson(response, 400, { type: request.headers['content-type'], body });
      }
      return sendJson(response, 200, { ok: true });
    }
    if (url.pathname === '/jobs' && request.method === 'POST') {
      polls = 0;
      return sendJson(response, 202, { accepted: true }, { Location: `http://127.0.0.1:${server.address().port}/jobs/1` });
    }
    if (url.pathname === '/jobs/1' && request.method === 'GET') {
      polls++;
      return sendJson(response, 200, polls < 3 ? { state: 'pending' } : { state: 'done', result: { id: 'f-1' } });
    }
    if (url.pathname === '/files/f-1' && request.method === 'GET') return sendJson(response, 200, { ready: true });
    return sendJson(response, 404, { error: `${request.method} ${url.pathname}` });
  };
}

function writeFiles(directory, files) {
  fs.mkdirSync(directory, { recursive: true });
  for (const file of files) fs.writeFileSync(path.join(directory, file.path), file.content, 'utf8');
}

/** The credentials vars.env lists as `# name=`, each passed as --secret name=x. */
function secretArgs(directory) {
  return fs.readFileSync(path.join(directory, 'vars.env'), 'utf8').split('\n')
    .map(line => line.match(/^# ([A-Za-z][A-Za-z0-9_-]*)=$/)).filter(Boolean)
    .flatMap(match => ['--secret', `${match[1]}=${match[1] === 'basicAuth_username' ? 'user-1' : 'x'}`]);
}

/** Runs hurl without blocking: the servers it calls live in this process. */
async function runHurl(directory, label) {
  const files = fs.readdirSync(directory).filter(name => name.endsWith('.hurl')).sort().map(name => path.join(directory, name));
  const args = ['--test', '--jobs', '1', '--variables-file', path.join(directory, 'vars.env'), ...secretArgs(directory), ...files];
  console.log(`$ hurl ${args.join(' ')}`);
  const status = await new Promise((resolve, reject) => {
    const child = spawn(hurlBinary, args, { stdio: 'inherit' });
    child.once('error', reject);
    child.once('close', resolve);
  });
  assert.equal(status, 0, `hurl --test failed for ${label}`);
}

async function main() {
  const version = hurlVersion();
  if (!version && requireHurl) throw new Error(`hurl not found (${hurlBinary})`);
  console.log(version ? `Using ${version}` : 'hurl not found: only the Newman runs are made');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'openapi-postman-hurl-run-'));
  const servers = [];
  try {
    // ---- the petstore fixture with its negative variants, generated by the CLI. The document lists
    // no error responses, so the variants expect the usual HTTP codes (401/403, 400/422, 404, 406,
    // 415), which the server answers when a request breaks the document's rules.
    const petstore = await listen(petstoreHandler);
    servers.push(petstore);
    const petstoreDir = path.join(temp, 'petstore');
    const collectionPath = path.join(petstoreDir, 'api.collection.json');
    const environmentPath = path.join(petstoreDir, 'api.environment.json');
    execFileSync(process.execPath, [
      cli, 'generate', '--spec', path.join(__dirname, '..', 'fixtures', 'petstore.openapi.yaml'),
      '--base-url', `http://127.0.0.1:${petstore.address().port}`, '--negative',
      '--out', collectionPath, '--env', environmentPath, '--hurl', path.join(petstoreDir, 'hurl'),
    ], { stdio: 'inherit' });
    const environment = JSON.parse(fs.readFileSync(environmentPath, 'utf8'));
    environment.values.find(entry => entry.key === 'bearerAuth_token').value = 'x';
    fs.writeFileSync(environmentPath, JSON.stringify(environment));
    const newman = await runCollection({ collection: collectionPath, environment: environmentPath, reportDir: path.join(petstoreDir, 'reports') });
    assert.equal(newman.failures, 0, 'the petstore server answers as the Postman tests expect');
    if (version) await runHurl(path.join(petstoreDir, 'hurl'), 'petstore');

    // ---- the feature document: one api.hurl, since it has a setup request and captures
    const features = await listen(featureHandler());
    servers.push(features);
    const generator = new OpenApiPostmanGenerator(featureSpec, { ...featureOptions, baseUrl: `http://127.0.0.1:${features.address().port}` });
    const collection = generator.generate();
    const featureEnvironment = generator.generateEnvironment();
    const featureDir = path.join(temp, 'features');
    writeFiles(path.join(featureDir, 'hurl'), toHurlFiles(collection, featureEnvironment));
    assert.deepEqual(fs.readdirSync(path.join(featureDir, 'hurl')).sort(), ['api.hurl', 'vars.env']);
    for (const entry of featureEnvironment.values) {
      if (entry.type === 'secret') entry.value = entry.key === 'basicAuth_username' ? 'user-1' : 'x';
    }
    fs.writeFileSync(path.join(featureDir, 'collection.json'), JSON.stringify(collection));
    fs.writeFileSync(path.join(featureDir, 'environment.json'), JSON.stringify(featureEnvironment));
    const featureNewman = await runCollection({
      collection: path.join(featureDir, 'collection.json'), environment: path.join(featureDir, 'environment.json'),
      reportDir: path.join(featureDir, 'reports'),
    });
    assert.equal(featureNewman.failures, 0, 'the feature server answers as the Postman tests expect');
    if (version) await runHurl(path.join(featureDir, 'hurl'), 'features');
  } finally {
    for (const server of servers) server.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }
  console.log(version ? 'Hurl run test passed' : 'Hurl run test passed (Newman only; hurl was not run)');
}

main().catch(error => { console.error(error); process.exit(1); });
