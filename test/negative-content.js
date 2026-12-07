const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { OpenApiPostmanGenerator } = require('../dist/generator');
const { runCollection } = require('../dist/runner');

// --negative: a request without its required body, with a Content-Type the operation does not accept, and with an
// Accept header it cannot answer.
const flatten = items => items.flatMap(item => item.item ? flatten(item.item) : [item]);
const header = (item, key) => item.request.header.find(entry => entry.key.toLowerCase() === key.toLowerCase())?.value;
const script = item => item.event[0].script.exec.join('\n');
const negatives = items => items.filter(item => item.name.startsWith('[Negative]'));
const json = schema => ({ 'application/json': { schema } });
const item = { type: 'object', required: ['name'], properties: { name: { type: 'string' } } };

const spec = {
  openapi: '3.0.3', info: { title: 'Items', version: '1' },
  paths: {
    '/items': {
      get: { operationId: 'listItems', responses: { 200: { description: 'Items', content: json({ type: 'array', items: item }) } } },
      post: {
        operationId: 'createItem',
        requestBody: { required: true, content: json(item) },
        responses: { 201: { description: 'Created', content: json(item) }, 400: { description: 'Bad' }, 415: { description: 'Unsupported' } },
      },
      // an optional body: nothing to leave out, but its type is still checked
      put: {
        operationId: 'replaceItems',
        requestBody: { content: json(item) },
        responses: { 204: { description: 'Replaced' } },
      },
      // any request type is accepted
      patch: {
        operationId: 'patchItems',
        requestBody: { required: true, content: { '*/*': { schema: { type: 'string' } } } },
        responses: { 200: { description: 'Patched', content: { 'application/*': { schema: { type: 'string' } } } } },
      },
      // no body and no response content: none of these variants
      delete: { operationId: 'clearItems', responses: { 204: { description: 'Cleared' } } },
    },
    // the response is any application type
    '/blobs': {
      get: { operationId: 'getBlob', responses: { 200: { description: 'Blob', content: { 'application/*': { schema: { type: 'string' } } } } } },
    },
    '/forms': {
      post: {
        operationId: 'postForm',
        requestBody: { required: true, content: { 'application/x-www-form-urlencoded': { schema: item } } },
        responses: { 200: { description: 'ok', content: json(item) } },
      },
    },
  },
};

const plain = flatten(new OpenApiPostmanGenerator(spec).generate().item);
assert.equal(negatives(plain).length, 0, 'without --negative nothing changes');

const generator = new OpenApiPostmanGenerator(spec, { includeNegative: true });
const requests = flatten(generator.generate().item);
const of = id => negatives(requests).filter(entry => entry.id.startsWith(`op:${id}#`));
const named = (id, label) => of(id).find(entry => entry.name.includes(` - ${label}`));

const create = requests.find(entry => entry.id === 'op:createItem');
const missingBody = named('createItem', 'missing request body');
assert.ok(missingBody, of('createItem').map(entry => entry.name).join(', '));
assert.equal(missingBody.request.body, undefined);
assert.equal(header(missingBody, 'Content-Type'), undefined, 'no body, no Content-Type');
assert.equal(missingBody.request.method, 'POST');
assert.match(script(missingBody), /to\.be\.within\(400, 499\)/);

const wrongType = named('createItem', 'unsupported Content-Type');
assert.ok(wrongType);
assert.equal(header(wrongType, 'Content-Type'), 'text/plain');
assert.equal(wrongType.request.body.raw, create.request.body.raw, 'the body is sent as it was');
assert.match(script(wrongType), /to\.be\.oneOf\(\[415\]\)/);

// the Accept variant is sent only with methods that do not write: a POST is not repeated
assert.equal(named('createItem', 'unacceptable Accept'), undefined);
const wrongAccept = named('listItems', 'unacceptable Accept');
assert.ok(wrongAccept, of('listItems').map(entry => entry.name).join(', '));
assert.equal(header(wrongAccept, 'Accept'), 'application/x-unacceptable');
assert.equal(wrongAccept.request.method, 'GET');
assert.match(script(wrongAccept), /to\.be\.oneOf\(\[406\]\)/);

// the existing variants keep their ids; these come after them
assert.ok(of('createItem')[0].name.endsWith('missing name'), of('createItem').map(entry => entry.name).join(', '));
assert.equal(missingBody.id, `op:createItem#negative-${of('createItem').indexOf(missingBody) + 1}`);

assert.equal(named('replaceItems', 'missing request body'), undefined, 'an optional body may be left out');
assert.ok(named('replaceItems', 'unsupported Content-Type'));
assert.equal(named('replaceItems', 'unacceptable Accept'), undefined, 'a 204 declares no content to negotiate');

assert.ok(named('patchItems', 'missing request body'));
assert.equal(named('patchItems', 'unsupported Content-Type'), undefined, '*/* accepts every type');
assert.equal(named('patchItems', 'unacceptable Accept'), undefined);
assert.equal(header(named('getBlob', 'unacceptable Accept'), 'Accept'), 'text/x-unacceptable', 'application/* covers application types');

assert.equal(of('clearItems').length, 0);
assert.ok(named('postForm', 'missing request body'));
assert.equal(named('postForm', 'unsupported Content-Type'), undefined, 'a form body is not sent as raw text');

// coverage: the 415 the document declares is expected by a request now
const createCoverage = generator.getCoverage().byOperation.find(entry => entry.operationId === 'createItem');
assert.ok(createCoverage.covered.includes('415'), JSON.stringify(createCoverage));

// Swagger 2.0: consumes and produces, a required body parameter
const swagger = {
  swagger: '2.0', info: { title: 'Old', version: '1' }, consumes: ['application/json'],
  paths: {
    '/pets': {
      get: { operationId: 'listPets', produces: ['application/json'], responses: { 200: { description: 'ok', schema: { type: 'array', items: item } } } },
      post: {
        operationId: 'addPet', produces: ['application/json'],
        parameters: [{ name: 'pet', in: 'body', required: true, schema: item }],
        responses: { 201: { description: 'Created', schema: item } },
      },
      // nothing says what it produces
      put: {
        operationId: 'putPet',
        parameters: [{ name: 'pet', in: 'body', schema: item }],
        responses: { 200: { description: 'ok', schema: item } },
      },
    },
  },
};
const old = flatten(new OpenApiPostmanGenerator(swagger, { includeNegative: true }).generate().item);
const oldNames = id => negatives(old).filter(entry => entry.id.startsWith(`op:${id}#`)).map(entry => entry.name.replace(/^.* - /, ''));
assert.deepEqual(oldNames('listPets'), ['unacceptable Accept']);
assert.deepEqual(oldNames('addPet'), ['missing name', 'missing request body', 'unsupported Content-Type text/plain']);
assert.deepEqual(oldNames('putPet'), ['missing name', 'unsupported Content-Type text/plain']);

// a planned scenario of one of these kinds generates only that one, and says when it cannot
const plannedGenerator = new OpenApiPostmanGenerator(spec, {
  includeNegative: true,
  negativeScenarios: [
    { operationId: 'createItem', name: 'sent as XML text', kind: 'unsupported_content_type' },
    { operationId: 'clearItems', name: 'no body', kind: 'missing_body' },
    { operationId: 'createItem', name: 'wants XML', kind: 'unacceptable_accept' },
  ],
});
const planned = negatives(flatten(plannedGenerator.generate().item));
assert.deepEqual(planned.map(entry => entry.name), ['[Negative] createItem - sent as XML text']);
assert.ok(plannedGenerator.getWarnings().some(warning => /missing_body.*clearItems|clearItems.*missing/i.test(warning)), plannedGenerator.getWarnings().join('\n'));
assert.ok(plannedGenerator.getWarnings().some(warning => /unacceptable_accept test for createItem/.test(warning)), plannedGenerator.getWarnings().join('\n'));

// a run against a server that answers as HTTP says passes
async function runAgainstServer() {
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      const send = (status, value) => {
        response.writeHead(status, value === undefined ? {} : { 'Content-Type': 'application/json' });
        response.end(value === undefined ? undefined : JSON.stringify(value));
      };
      if (!/application\/json|\*\/\*/.test(request.headers.accept || '*/*')) return send(406);
      if (request.method === 'GET') return send(200, []);
      if (!body) return send(400, { error: 'body required' });
      if (!(request.headers['content-type'] || '').startsWith('application/json')) return send(415);
      const parsed = JSON.parse(body);
      if (!parsed.name) return send(400, { error: 'name required' });
      return send(201, { name: parsed.name });
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'negative-content-'));
  try {
    const runSpec = {
      openapi: '3.0.3', info: { title: 'Run', version: '1' }, servers: [{ url: `http://127.0.0.1:${server.address().port}` }],
      paths: { '/items': { get: spec.paths['/items'].get, post: spec.paths['/items'].post } },
    };
    const collectionPath = path.join(temp, 'collection.json');
    fs.writeFileSync(collectionPath, JSON.stringify(new OpenApiPostmanGenerator(runSpec, { includeNegative: true }).generate()));
    const result = await runCollection({ collection: collectionPath, reportDir: path.join(temp, 'reports') });
    assert.equal(result.failures, 0);
    // listItems and its Accept variant; createItem, missing name, missing body, Content-Type
    assert.equal(result.requests, 6);
  } finally {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

runAgainstServer().then(() => console.log('Negative content tests passed'), error => { console.error(error); process.exit(1); });
