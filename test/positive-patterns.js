const assert = require('node:assert/strict');
const { OpenApiPostmanGenerator } = require('../dist/generator');
const { exampleFor } = require('../dist/generator/example');

// Positive examples must match the `pattern` of their schema, must not abort the collection when a
// body pattern is beyond the generator, and must not use a `default` that breaks the schema's bounds.
const flatten = items => items.flatMap(item => item.item ? flatten(item.item) : [item]);
const query = (item, key) => item.request.url.query.find(entry => entry.key === key)?.value;
const header = (item, key) => item.request.header.find(entry => entry.key === key)?.value;
const none = schema => schema;
const base = { openapi: '3.0.3', info: { title: 'Patterns', version: '1' } };
const bodyOperation = (schema, contentType = 'application/json') => ({ post: {
  operationId: 'make',
  requestBody: { required: true, content: { [contentType]: { schema } } },
  responses: { 201: { description: 'Made' } },
} });

// ---- exampleFor builds strings that match common patterns
for (const [pattern, extra] of [
  ['^[A-Z]{3}$', {}],
  ['^REF-[0-9]+$', { maxLength: 6 }],
  ['^\\d{4}-\\d{2}-\\d{2}$', {}],
  ['^[a-f0-9]{8,}$', { minLength: 10 }],
  ['^(?:EUR|USD)$', {}],
  ['^[^a-z\\s]{2}\\.[A-Z]?x*$', {}],
  ['^\\+?[1-9]\\d{1,14}$', {}],
  ['^(?<area>[0-9]{3})-[0-9]{4}$', {}],
  ['^[A-Za-z_][A-Za-z0-9_]*$', { minLength: 5, maxLength: 5 }],
]) {
  const schema = { type: 'string', pattern, ...extra };
  const value = exampleFor(schema, none);
  assert.match(value, new RegExp(pattern), `${pattern}: ${value}`);
  assert.ok(value.length >= (extra.minLength ?? 0) && value.length <= (extra.maxLength ?? Infinity), `${pattern} length: ${value}`);
}
// A pattern the plain example already meets keeps that example.
assert.equal(exampleFor({ type: 'string', pattern: '^[a-z]+$' }, none), 'test');
// Beyond the generator (a look-ahead): exampleFor still asks for an explicit example.
assert.throws(() => exampleFor({ type: 'string', pattern: '^(?=.*[0-9])[a-z0-9]{8}$' }, none), /provide an explicit example/);
// So are Unicode property escapes and values too long to build.
assert.throws(() => exampleFor({ type: 'string', pattern: '^\\p{L}+$' }, none), /provide an explicit example/);
assert.throws(() => exampleFor({ type: 'string', pattern: '^((a{1000}){1000}){1000}$' }, none), /provide an explicit example/);

// ---- OpenAPI 3 body: nested, array item and $ref patterns are met
{
  const spec = { ...base,
    components: { schemas: { Code: { type: 'string', pattern: '^[A-Z]{2}[0-9]{2}$' } } },
    paths: { '/things': bodyOperation({
      type: 'object', required: ['currency', 'ref', 'tags', 'code'],
      properties: {
        currency: { type: 'string', pattern: '^[A-Z]{3}$' },
        ref: { type: 'string', pattern: '^REF-[0-9]+$', maxLength: 6 },
        tags: { type: 'array', minItems: 1, items: { type: 'string', pattern: '^#[a-z]+$' } },
        code: { $ref: '#/components/schemas/Code' },
      },
    }) },
  };
  const generator = new OpenApiPostmanGenerator(spec);
  const [item] = flatten(generator.generate().item);
  const body = JSON.parse(item.request.body.raw);
  assert.match(body.currency, /^[A-Z]{3}$/);
  assert.match(body.ref, /^REF-[0-9]+$/);
  assert.ok(body.ref.length <= 6, body.ref);
  assert.match(body.tags[0], /^#[a-z]+$/);
  assert.match(body.code, /^[A-Z]{2}[0-9]{2}$/);
  assert.deepEqual(generator.getWarnings(), []);
}

// ---- OpenAPI 3 form body: a field pattern is met
{
  const spec = { ...base, paths: { '/forms': bodyOperation({
    type: 'object', required: ['zip'], properties: { zip: { type: 'string', pattern: '^[0-9]{5}$' } },
  }, 'application/x-www-form-urlencoded') } };
  const [item] = flatten(new OpenApiPostmanGenerator(spec).generate().item);
  assert.match(item.request.body.urlencoded.find(entry => entry.key === 'zip').value, /^[0-9]{5}$/);
}

// ---- A body pattern beyond the generator no longer aborts the collection: the rest of the body is
// still built, and a warning names the operation so an explicit example can be added
{
  const spec = { ...base, paths: { '/things': bodyOperation({
    type: 'object', required: ['password', 'currency'],
    properties: {
      password: { type: 'string', pattern: '^(?=.*[0-9])[a-z0-9]{8}$' },
      currency: { type: 'string', pattern: '^[A-Z]{3}$' },
    },
  }) } };
  const generator = new OpenApiPostmanGenerator(spec);
  const [item] = flatten(generator.generate().item);
  const body = JSON.parse(item.request.body.raw);
  assert.equal(typeof body.password, 'string');
  assert.match(body.currency, /^[A-Z]{3}$/);
  const warnings = generator.getWarnings();
  assert.equal(warnings.length, 1, warnings.join('\n'));
  assert.match(warnings[0], /make/);
  assert.match(warnings[0], /pattern/);
  assert.match(warnings[0], /explicit example/);
}

// ---- Swagger 2.0 body: the same pattern handling
{
  const spec = {
    swagger: '2.0', info: { title: 'Body', version: '1' }, host: 'api.test', basePath: '/', schemes: ['https'],
    paths: { '/things': { post: {
      operationId: 'makeThing',
      parameters: [{ name: 'body', in: 'body', required: true, schema: {
        type: 'object', required: ['sku'], properties: { sku: { type: 'string', pattern: '^SKU-[0-9]{3}$' } },
      } }],
      responses: { 201: { description: 'Made' } },
    } } },
  };
  const [item] = flatten(new OpenApiPostmanGenerator(spec).generate().item);
  assert.match(JSON.parse(item.request.body.raw).sku, /^SKU-[0-9]{3}$/);
}

// ---- Parameters: the value sent matches the pattern (OpenAPI 3 and Swagger 2.0)
{
  const oas = { ...base, paths: { '/a': { get: { operationId: 'a', parameters: [
    { name: 'cc', in: 'query', required: true, schema: { type: 'string', pattern: '^[A-Z]{3}$' } },
    { name: 'X-Ref', in: 'header', required: true, schema: { type: 'string', pattern: '^REF-[0-9]+$', maxLength: 6 } },
  ], responses: { 200: { description: 'ok' } } } } } };
  const [item] = flatten(new OpenApiPostmanGenerator(oas).generate().item);
  assert.match(query(item, 'cc'), /^[A-Z]{3}$/);
  assert.match(header(item, 'X-Ref'), /^REF-[0-9]+$/);

  const swagger = {
    swagger: '2.0', info: { title: 'Params', version: '1' }, host: 'api.test', basePath: '/', schemes: ['https'],
    paths: { '/codes': { get: {
      operationId: 'listCodes',
      parameters: [
        { name: 'cc', in: 'query', required: true, type: 'string', pattern: '^[A-Z]{3}$' },
        { name: 'pin', in: 'query', required: true, type: 'string', pattern: '^(?=.*7)[0-9]{4}$' },
      ],
      responses: { 200: { description: 'ok' } },
    } } },
  };
  const generator = new OpenApiPostmanGenerator(swagger);
  const [swaggerItem] = flatten(generator.generate().item);
  assert.match(query(swaggerItem, 'cc'), /^[A-Z]{3}$/);
  // A pattern beyond the generator is still sent (the request needs it), and the user is told.
  assert.equal(typeof query(swaggerItem, 'pin'), 'string');
  const warnings = generator.getWarnings();
  assert.equal(warnings.length, 1, warnings.join('\n'));
  assert.match(warnings[0], /listCodes/);
  assert.match(warnings[0], /pin/);
  assert.match(warnings[0], /pattern/);
}

// ---- A default outside the schema's bounds is not used as the example; one inside them is
{
  assert.equal(exampleFor({ type: 'integer', minimum: 10, maximum: 20, default: 5 }, none), 10);
  assert.equal(exampleFor({ type: 'integer', minimum: 10, maximum: 20, default: 15 }, none), 15);
  assert.equal(exampleFor({ type: 'string', maxLength: 3, default: 'toolong' }, none), 'tes');
  assert.equal(exampleFor({ type: 'string', pattern: '^[A-Z]+$', default: 'abc' }, none), 'A');
  assert.equal(exampleFor({ type: 'string', enum: ['a', 'b'], default: 'z' }, none), 'a');

  const spec = { ...base, paths: { '/things': {
    post: { ...bodyOperation({
      type: 'object', required: ['size', 'page'],
      properties: {
        size: { type: 'integer', minimum: 1, maximum: 100, default: 500 },
        page: { type: 'integer', minimum: 1, default: 3 },
      },
    }).post, parameters: [
      { name: 'limit', in: 'query', required: true, schema: { type: 'integer', minimum: 10, maximum: 50, default: 0 } },
    ] },
  } } };
  const [item] = flatten(new OpenApiPostmanGenerator(spec).generate().item);
  const body = JSON.parse(item.request.body.raw);
  assert.equal(body.size, 1);
  assert.equal(body.page, 3);
  assert.equal(query(item, 'limit'), '10');

  const swagger = {
    swagger: '2.0', info: { title: 'Defaults', version: '1' }, host: 'api.test', basePath: '/', schemes: ['https'],
    paths: { '/items': { get: {
      operationId: 'listItems',
      parameters: [{ name: 'limit', in: 'query', required: true, type: 'integer', minimum: 10, maximum: 50, default: 100 }],
      responses: { 200: { description: 'ok' } },
    } } },
  };
  const [swaggerItem] = flatten(new OpenApiPostmanGenerator(swagger).generate().item);
  assert.equal(query(swaggerItem, 'limit'), '10');
}

console.log('Positive pattern and default tests passed');
