const assert = require('node:assert/strict');
const { OpenApiPostmanGenerator } = require('../dist/generator');

// A negative variant that puts a bad value into an optional parameter or form field must also send
// it: optional entries are written disabled, and a disabled entry is not sent by Postman, Newman,
// Bruno, k6 or Hurl. The other optional entries stay as they were.
const flatten = items => items.flatMap(item => item.item ? flatten(item.item) : [item]);
const byName = (items, name) => {
  const found = items.find(item => item.name === name);
  assert.ok(found, `${name} in ${items.map(item => item.name).join(', ')}`);
  return found;
};
const query = (item, key) => item.request.url.query.find(entry => entry.key === key);
const header = (item, key) => item.request.header.find(entry => entry.key === key);
const field = (item, key) => (item.request.body.urlencoded || item.request.body.formdata).find(entry => entry.key === key);

// ---- OpenAPI 3: query, header and urlencoded body fields
{
  const spec = {
    openapi: '3.0.3', info: { title: 'Params', version: '1' },
    paths: {
      '/search': { get: {
        operationId: 'search',
        parameters: [
          { name: 'q', in: 'query', schema: { type: 'string' } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1 } },
          { name: 'sort', in: 'query', schema: { type: 'string', enum: ['asc', 'desc'] } },
          { name: 'X-Mode', in: 'header', schema: { type: 'string', enum: ['fast', 'full'] } },
          { name: 'X-Page', in: 'header', schema: { type: 'integer', minimum: 1 } },
        ],
        responses: { 200: { description: 'Results' }, 400: { description: 'Bad request' } },
      } },
      '/orders': { post: {
        operationId: 'placeOrder',
        requestBody: { content: { 'application/x-www-form-urlencoded': { schema: {
          type: 'object', required: ['petId'],
          properties: {
            petId: { type: 'integer' },
            kind: { type: 'string', enum: ['pickup', 'delivery'] },
            count: { type: 'integer', minimum: 1 },
            note: { type: 'string' },
          },
        } } } },
        responses: { 201: { description: 'Placed' }, 400: { description: 'Bad request' } },
      } },
    },
  };
  const negativeScenarios = [
    { operationId: 'search', name: 'limit too small', kind: 'boundary', field: 'limit' },
    { operationId: 'search', name: 'bad sort', kind: 'invalid_enum', field: 'sort' },
    { operationId: 'search', name: 'bad mode', kind: 'invalid_enum', field: 'X-Mode' },
    { operationId: 'search', name: 'page too small', kind: 'boundary', field: 'X-Page' },
    { operationId: 'placeOrder', name: 'bad kind', kind: 'invalid_enum', field: 'kind' },
    { operationId: 'placeOrder', name: 'count too small', kind: 'boundary', field: 'count' },
  ];
  const items = flatten(new OpenApiPostmanGenerator(spec, { includeNegative: true, negativeScenarios }).generate().item);

  const positive = byName(items, 'search');
  for (const key of ['q', 'limit', 'sort']) assert.equal(query(positive, key).disabled, true, `positive ${key}`);
  for (const key of ['X-Mode', 'X-Page']) assert.equal(header(positive, key).disabled, true, `positive ${key}`);

  const limit = byName(items, '[Negative] search - limit too small');
  assert.deepEqual([query(limit, 'limit').value, query(limit, 'limit').disabled], ['0', false]);
  const sort = byName(items, '[Negative] search - bad sort');
  assert.deepEqual([query(sort, 'sort').value, query(sort, 'sort').disabled], ['__invalid_enum__', false]);
  const mode = byName(items, '[Negative] search - bad mode');
  assert.deepEqual([header(mode, 'X-Mode').value, header(mode, 'X-Mode').disabled], ['__invalid_enum__', false]);
  const page = byName(items, '[Negative] search - page too small');
  assert.deepEqual([header(page, 'X-Page').value, header(page, 'X-Page').disabled], ['0', false]);
  // Only the entry under test is switched on.
  for (const variant of [limit, sort, mode, page]) {
    assert.equal(query(variant, 'q').disabled, true, `${variant.name}: q`);
    for (const key of ['limit', 'sort']) {
      if (!variant.name.includes(key === 'limit' ? 'limit' : 'sort')) assert.equal(query(variant, key).disabled, true, `${variant.name}: ${key}`);
    }
    for (const key of ['X-Mode', 'X-Page']) {
      if (!variant.name.includes(key === 'X-Mode' ? 'mode' : 'page')) assert.equal(header(variant, key).disabled, true, `${variant.name}: ${key}`);
    }
  }

  const kind = byName(items, '[Negative] placeOrder - bad kind');
  assert.deepEqual([field(kind, 'kind').value, field(kind, 'kind').disabled], ['__invalid_enum__', false]);
  assert.equal(field(kind, 'count').disabled, true);
  assert.equal(field(kind, 'note').disabled, true);
  assert.equal(field(kind, 'petId').disabled, false);
  const count = byName(items, '[Negative] placeOrder - count too small');
  assert.deepEqual([field(count, 'count').value, field(count, 'count').disabled], ['0', false]);
  assert.equal(field(count, 'kind').disabled, true);
  assert.equal(field(count, 'note').disabled, true);
}

// ---- Swagger 2.0: an optional formData parameter
{
  const spec = {
    swagger: '2.0', info: { title: 'Forms', version: '1' }, host: 'api.test', basePath: '/', schemes: ['https'],
    consumes: ['application/x-www-form-urlencoded'],
    paths: {
      '/pets': { post: {
        operationId: 'addPet',
        parameters: [
          { name: 'name', in: 'formData', type: 'string', required: true },
          { name: 'status', in: 'formData', type: 'string', enum: ['available', 'sold'] },
          { name: 'tag', in: 'formData', type: 'string' },
        ],
        responses: { 200: { description: 'Added' }, 400: { description: 'Bad request' } },
      } },
    },
  };
  const negativeScenarios = [{ operationId: 'addPet', name: 'bad status', kind: 'invalid_enum', field: 'status' }];
  const items = flatten(new OpenApiPostmanGenerator(spec, { includeNegative: true, negativeScenarios }).generate().item);
  assert.equal(field(byName(items, 'addPet'), 'status').disabled, true);
  const status = byName(items, '[Negative] addPet - bad status');
  assert.deepEqual([field(status, 'status').value, field(status, 'status').disabled], ['__invalid_enum__', false]);
  assert.equal(field(status, 'tag').disabled, true);
}

// ---- Swagger 2.0: the bounds of a non-body parameter sit on the parameter itself
{
  const spec = {
    swagger: '2.0', info: { title: 'Bounds', version: '1' }, host: 'api.test', basePath: '/', schemes: ['https'],
    consumes: ['application/x-www-form-urlencoded'],
    paths: {
      '/pets/{id}': {
        get: {
          operationId: 'getPet',
          parameters: [
            { name: 'id', in: 'path', type: 'integer', required: true, maximum: 999 },
            { name: 'limit', in: 'query', type: 'integer', minimum: 1, multipleOf: 5 },
            { name: 'code', in: 'query', type: 'string', minLength: 3 },
            { name: 'X-Page', in: 'header', type: 'integer', maximum: 100, exclusiveMaximum: true },
            { name: 'sort', in: 'query', type: 'string', enum: ['asc', 'desc'] },
          ],
          responses: { 200: { description: 'Pet' }, 400: { description: 'Bad request' } },
        },
        post: {
          operationId: 'updatePet',
          parameters: [
            { name: 'id', in: 'path', type: 'integer', required: true },
            { name: 'name', in: 'formData', type: 'string', required: true },
            { name: 'age', in: 'formData', type: 'integer', maximum: 30 },
          ],
          responses: { 200: { description: 'Updated' }, 400: { description: 'Bad request' } },
        },
      },
    },
  };
  const negativeScenarios = [
    { operationId: 'getPet', name: 'id too large', kind: 'boundary', field: 'id' },
    { operationId: 'getPet', name: 'limit too small', kind: 'boundary', field: 'limit' },
    { operationId: 'getPet', name: 'code too short', kind: 'boundary', field: 'code' },
    { operationId: 'getPet', name: 'page too large', kind: 'boundary', field: 'X-Page' },
    { operationId: 'getPet', name: 'bad sort', kind: 'invalid_enum', field: 'sort' },
    { operationId: 'updatePet', name: 'too old', kind: 'boundary', field: 'age' },
  ];
  const generator = new OpenApiPostmanGenerator(spec, { includeNegative: true, negativeScenarios });
  const items = flatten(generator.generate().item);
  assert.deepEqual(generator.getWarnings().filter(warning => /not found/.test(warning)), []);
  assert.equal(byName(items, '[Negative] getPet - id too large').request.url.raw, '{{baseUrl}}/pets/1000');
  const limit = byName(items, '[Negative] getPet - limit too small');
  assert.deepEqual([query(limit, 'limit').value, query(limit, 'limit').disabled], ['-4', false]);
  const code = byName(items, '[Negative] getPet - code too short');
  assert.deepEqual([query(code, 'code').value, query(code, 'code').disabled], ['xx', false]);
  const page = byName(items, '[Negative] getPet - page too large');
  assert.deepEqual([header(page, 'X-Page').value, header(page, 'X-Page').disabled], ['100', false]);
  const sort = byName(items, '[Negative] getPet - bad sort');
  assert.equal(query(sort, 'sort').value, '__invalid_enum__');
  const age = byName(items, '[Negative] updatePet - too old');
  assert.deepEqual([field(age, 'age').value, field(age, 'age').disabled], ['31', false]);

  // Without a plan, --negative makes an out-of-range variant from the first bounded parameter.
  const defaults = flatten(new OpenApiPostmanGenerator(spec, { includeNegative: true }).generate().item);
  const names = defaults.map(item => item.name).join(', ');
  assert.ok(defaults.some(item => item.name === '[Negative] getPet - out-of-range id'), names);
  assert.ok(defaults.some(item => item.name === '[Negative] updatePet - out-of-range age'), names);
}


// ---- A missing-field variant that leaves no form field to send keeps its Content-Type: an empty
// form body is sent with none, and a server that checks the type first answers 415, not 400.
{
  const contentType = item => (item.request.header.find(entry => entry.key.toLowerCase() === 'content-type' && !entry.disabled) || {}).value;
  const swagger = {
    swagger: '2.0', info: { title: 'Forms', version: '1' }, host: 'localhost', basePath: '/', schemes: ['http'],
    paths: {
      '/plain': { post: { operationId: 'plainForm', consumes: ['application/x-www-form-urlencoded'],
        parameters: [{ in: 'formData', name: 'name', type: 'string', required: true }],
        responses: { 201: { description: 'ok' }, 400: { description: 'bad' } } } },
      '/multi': { post: { operationId: 'multiForm', consumes: ['multipart/form-data'],
        parameters: [{ in: 'formData', name: 'name', type: 'string', required: true }],
        responses: { 201: { description: 'ok' }, 400: { description: 'bad' } } } },
      '/two': { post: { operationId: 'twoFields', consumes: ['application/x-www-form-urlencoded'],
        parameters: [
          { in: 'formData', name: 'name', type: 'string', required: true },
          { in: 'formData', name: 'tag', type: 'string', required: true },
        ],
        responses: { 201: { description: 'ok' }, 400: { description: 'bad' } } } },
    },
  };
  const items = flatten(new OpenApiPostmanGenerator(swagger, { includeNegative: true }).generate().item);

  const plain = byName(items, '[Negative] plainForm - missing name');
  assert.deepEqual(plain.request.body.urlencoded, []);
  assert.equal(contentType(plain), 'application/x-www-form-urlencoded', 'empty urlencoded keeps its type');

  // An empty multipart body is still a well-formed multipart message with its boundary.
  const multi = byName(items, '[Negative] multiForm - missing name');
  assert.equal(multi.request.body.mode, 'raw');
  const boundary = /boundary=(\S+)/.exec(contentType(multi) || '');
  assert.ok(boundary && contentType(multi).startsWith('multipart/form-data;'), `multipart type: ${contentType(multi)}`);
  assert.equal(multi.request.body.raw, `--${boundary[1]}--\r\n`);

  // While another field is still sent, the runner writes the type itself: nothing is added.
  const two = byName(items, '[Negative] twoFields - missing name');
  assert.equal(two.request.body.urlencoded.length, 1);
  assert.equal(contentType(two), undefined);
  assert.equal(contentType(byName(items, 'plainForm')), undefined, 'positive request unchanged');

  // OpenAPI 3: a body field removed by the missing-field variant.
  const oas = {
    openapi: '3.0.3', info: { title: 'Forms', version: '1' },
    paths: { '/only': { post: { operationId: 'onlyField',
      requestBody: { required: true, content: { 'application/x-www-form-urlencoded': { schema: {
        type: 'object', required: ['name'], properties: { name: { type: 'string' } } } } } },
      responses: { 201: { description: 'ok' }, 400: { description: 'bad' } } } } },
  };
  const oasItems = flatten(new OpenApiPostmanGenerator(oas, { includeNegative: true }).generate().item);
  const only = byName(oasItems, '[Negative] onlyField - missing name');
  assert.deepEqual(only.request.body.urlencoded, []);
  assert.equal(contentType(only), 'application/x-www-form-urlencoded');
}

console.log('Negative parameter tests passed');
