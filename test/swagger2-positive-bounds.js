const assert = require('node:assert/strict');
const { OpenApiPostmanGenerator } = require('../dist/generator');

// Swagger 2.0 keeps the bounds of a non-body parameter on the parameter itself. The positive request
// must send values inside those bounds, and a pattern the generator cannot satisfy must not abort it.
const flatten = items => items.flatMap(item => item.item ? flatten(item.item) : [item]);
const query = (item, key) => item.request.url.query.filter(entry => entry.key === key).map(entry => entry.value);
const header = (item, key) => item.request.header.find(entry => entry.key === key)?.value;
const field = (item, key) => (item.request.body.urlencoded || item.request.body.formdata).find(entry => entry.key === key)?.value;
const inRange = (label, value, min, max) => {
  const number = Number(value);
  assert.ok(number >= min && number <= max, `${label}: ${value} not in [${min}, ${max}]`);
};
const lengthIn = (label, value, min, max) => {
  assert.ok(value.length >= min && value.length <= max, `${label}: "${value}" length not in [${min}, ${max}]`);
};

// ---- Bounds on query, path, header and formData parameters
{
  const spec = {
    swagger: '2.0', info: { title: 'Bounds', version: '1' }, host: 'api.test', basePath: '/', schemes: ['https'],
    consumes: ['application/x-www-form-urlencoded'],
    paths: { '/items/{code}': { post: {
      operationId: 'placeItem',
      parameters: [
        { name: 'code', in: 'path', required: true, type: 'string', minLength: 6, maxLength: 8 },
        { name: 'limit', in: 'query', required: true, type: 'integer', minimum: 10, maximum: 20 },
        { name: 'short', in: 'query', required: true, type: 'string', maxLength: 2 },
        { name: 'ratio', in: 'query', type: 'number', minimum: 5, exclusiveMinimum: true, maximum: 9 },
        { name: 'sort', in: 'query', type: 'string', enum: ['asc', 'desc'] },
        { name: 'ids', in: 'query', type: 'array', minItems: 2, items: { type: 'integer', minimum: 5 } },
        { name: 'X-Count', in: 'header', required: true, type: 'integer', minimum: 100 },
        { name: 'X-Tag', in: 'header', required: true, type: 'string', minLength: 10 },
        { name: 'qty', in: 'formData', required: true, type: 'integer', minimum: 3, multipleOf: 3 },
        { name: 'name', in: 'formData', required: true, type: 'string', minLength: 7, maxLength: 9 },
      ],
      responses: { 201: { description: 'Placed' } },
    } } },
  };
  const collection = new OpenApiPostmanGenerator(spec).generate();
  const [item] = flatten(collection.item);
  const code = collection.variable.find(variable => variable.key === 'code').value;
  lengthIn('path code', code, 6, 8);
  inRange('query limit', query(item, 'limit')[0], 10, 20);
  lengthIn('query short', query(item, 'short')[0], 0, 2);
  const ratio = Number(query(item, 'ratio')[0]);
  assert.ok(ratio > 5 && ratio <= 9, `query ratio: ${ratio}`);
  assert.ok(['asc', 'desc'].includes(query(item, 'sort')[0]), 'query sort');
  const ids = query(item, 'ids').flatMap(value => value.split(','));
  assert.ok(ids.length >= 2, `query ids: ${ids}`);
  for (const id of ids) inRange('query ids item', id, 5, Infinity);
  inRange('header X-Count', header(item, 'X-Count'), 100, Infinity);
  lengthIn('header X-Tag', header(item, 'X-Tag'), 10, Infinity);
  const qty = Number(field(item, 'qty'));
  assert.ok(qty >= 3 && qty % 3 === 0, `formData qty: ${qty}`);
  lengthIn('formData name', field(item, 'name'), 7, 9);
}

// ---- A pattern: kept when the example matches it, never a reason to abort the collection
{
  const spec = {
    swagger: '2.0', info: { title: 'Patterns', version: '1' }, host: 'api.test', basePath: '/', schemes: ['https'],
    consumes: ['multipart/form-data'],
    paths: { '/codes': { post: {
      operationId: 'sendCode',
      parameters: [
        { name: 'word', in: 'query', required: true, type: 'string', pattern: '^[a-z]+$', minLength: 5 },
        { name: 'cc', in: 'query', required: true, type: 'string', pattern: '^[A-Z]{3}$', minLength: 3, maxLength: 3 },
        { name: 'X-Ref', in: 'header', required: true, type: 'string', pattern: '^REF-[0-9]+$', maxLength: 6 },
        { name: 'upload', in: 'formData', required: true, type: 'file' },
      ],
      responses: { 200: { description: 'Sent' } },
    } } },
  };
  const [item] = flatten(new OpenApiPostmanGenerator(spec).generate().item);
  const word = query(item, 'word')[0];
  assert.match(word, /^[a-z]+$/, 'query word matches its pattern');
  lengthIn('query word', word, 5, Infinity);
  assert.match(query(item, 'cc')[0], /^[A-Z]{3}$/, 'query cc matches its pattern');
  assert.match(header(item, 'X-Ref'), /^REF-[0-9]+$/, 'header X-Ref matches its pattern');
  lengthIn('header X-Ref', header(item, 'X-Ref'), 0, 6);
  const upload = item.request.body.formdata.find(entry => entry.key === 'upload');
  assert.equal(upload.type, 'file');
  assert.equal(upload.value, '');
}

// ---- A body schema reads its bounds from the schema, as before
{
  const spec = {
    swagger: '2.0', info: { title: 'Body', version: '1' }, host: 'api.test', basePath: '/', schemes: ['https'],
    paths: { '/things': { post: {
      operationId: 'makeThing',
      parameters: [{ name: 'body', in: 'body', required: true, schema: {
        type: 'object', required: ['n', 's'],
        properties: {
          n: { type: 'integer', minimum: 10, maximum: 20 },
          s: { type: 'string', minLength: 6, maxLength: 8 },
          e: { type: 'string', enum: ['x', 'y'] },
        },
      } }],
      responses: { 201: { description: 'Made' } },
    } } },
  };
  const [item] = flatten(new OpenApiPostmanGenerator(spec).generate().item);
  const body = JSON.parse(item.request.body.raw);
  inRange('body n', body.n, 10, 20);
  lengthIn('body s', body.s, 6, 8);
  assert.equal(body.e, 'x');
}

// ---- OpenAPI 3: a parameter schema still carries its bounds, and a pattern beyond the generator
// still asks for an explicit example
{
  const base = { openapi: '3.0.3', info: { title: 'OAS', version: '1' } };
  const bounded = { ...base, paths: { '/a': { get: { operationId: 'a', parameters: [
    { name: 'limit', in: 'query', required: true, schema: { type: 'integer', minimum: 10, maximum: 20 } },
  ], responses: { 200: { description: 'ok' } } } } } };
  const [item] = flatten(new OpenApiPostmanGenerator(bounded).generate().item);
  assert.equal(query(item, 'limit')[0], '10');
  const patterned = { ...base, paths: { '/a': { get: { operationId: 'a', parameters: [
    { name: 'cc', in: 'query', required: true, schema: { type: 'string', pattern: '^(?=.*Q)[A-Z]{3}$' } },
  ], responses: { 200: { description: 'ok' } } } } } };
  assert.throws(() => new OpenApiPostmanGenerator(patterned).generate(), /provide an explicit example/);
}

console.log('Swagger 2.0 positive bounds tests passed');
