const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { OpenApiPostmanGenerator } = require('../dist/generator');

// OpenAPI 3.2: an `in: querystring` parameter is the whole query string, sent as its form fields;
// examples may give `dataValue` (the data) or `serializedValue` (the text as sent) instead of `value`.
const ok = { 200: { description: 'OK' } };
const form = (schema, extra = {}) => ({ 'application/x-www-form-urlencoded': { schema, ...extra } });
const spec = {
  openapi: '3.2.0',
  info: { title: 'Shop', version: '1' },
  paths: {
    '/search': {
      get: {
        operationId: 'search',
        parameters: [{
          name: 'filter', in: 'querystring', required: true,
          content: form({ $ref: '#/components/schemas/Filter' }, { examples: { shoes: { dataValue: { q: 'red shoes', page: 2 } } } }),
        }],
        responses: ok,
      },
    },
    '/serialized': {
      get: {
        operationId: 'serialized',
        parameters: [{
          name: 'all', in: 'querystring', required: true,
          content: form({ type: 'object' }),
          examples: { plus: { serializedValue: 'foo=a+%2B+b&bar=true' } },
        }],
        responses: ok,
      },
    },
    '/generated': {
      get: {
        operationId: 'generated',
        parameters: [{ name: 'all', in: 'querystring', content: form({ $ref: '#/components/schemas/Filter' }) }],
        responses: ok,
      },
    },
    '/jsonpath': {
      get: {
        operationId: 'jsonpath',
        parameters: [{ name: 'select', in: 'querystring', content: { 'application/jsonpath': { schema: { type: 'string' } } } }],
        responses: ok,
      },
    },
    '/colors': {
      get: {
        operationId: 'colors',
        parameters: [
          { name: 'color', in: 'query', required: true, explode: false, schema: { type: 'array', items: { type: 'string' } },
            examples: { two: { dataValue: ['blue', 'black'] } } },
          { name: 'limit', in: 'query', required: true, schema: { type: 'integer' }, examples: { five: { serializedValue: 'limit=5' } } },
          { name: 'X-Trace', in: 'header', required: true, schema: { type: 'string' }, examples: { t: { dataValue: 'abc' } } },
        ],
        responses: ok,
      },
    },
    '/pets': {
      post: {
        operationId: 'createPet',
        requestBody: {
          content: {
            'application/json': {
              schema: { type: 'object', properties: { name: { type: 'string' } } },
              examples: { cat: { dataValue: { name: 'Tom' } }, dog: { dataValue: { name: 'Rex' } } },
            },
          },
        },
        responses: { 201: { description: 'Created' } },
      },
    },
  },
  components: {
    schemas: {
      Filter: { type: 'object', required: ['q'], properties: { q: { type: 'string', example: 'shoes' }, page: { type: 'integer', example: 1 } } },
    },
  },
};

const requests = collection => collection.item.flatMap(folder => folder.item || [folder]);
const generator = new OpenApiPostmanGenerator(spec, { requestExamples: true });
const items = requests(generator.generate());
const byId = id => items.find(item => item.id === `op:${id}`);
const query = id => (byId(id).request.url.query || []).map(({ key, value, disabled }) => [key, value, Boolean(disabled)]);

assert.deepEqual(query('search'), [['q', 'red shoes', false], ['page', '2', false]], 'the dataValue of the form is sent field by field');
assert.deepEqual(query('serialized'), [['foo', 'a + b', false], ['bar', 'true', false]], 'a serializedValue is sent as written');
// optional, so written switched off like any optional query parameter
assert.deepEqual(query('generated'), [['q', 'shoes', true], ['page', '1', true]], 'without an example the schema gives the fields');
assert.equal(byId('jsonpath').request.url.query, undefined);
assert.ok(generator.getWarnings().some(warning => /jsonpath/.test(warning) && /application\/jsonpath/.test(warning)), generator.getWarnings().join('\n'));
assert.deepEqual(query('colors'), [['color', 'blue,black', false], ['limit', '5', false]]);
assert.equal(byId('colors').request.header.find(header => header.key === 'X-Trace').value, 'abc');
assert.deepEqual(JSON.parse(byId('createPet').request.body.raw), { name: 'Tom' }, 'a body dataValue is sent');
const dog = items.find(item => item.id === 'op:createPet#example-dog');
assert.ok(dog, 'a further dataValue body example gets its own request');
assert.deepEqual(JSON.parse(dog.request.body.raw), { name: 'Rex' });

// the CLI, and an export that reads the query entries
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oapg-querystring-'));
  fs.writeFileSync(path.join(dir, 'spec.json'), JSON.stringify(spec));
  const cli = path.join(__dirname, '..', 'dist', 'index.js');
  const result = spawnSync(process.execPath, [cli, 'generate', '--spec', path.join(dir, 'spec.json'), '--out', path.join(dir, 'out.json'), '--hurl', path.join(dir, 'hurl')], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const hurl = fs.readdirSync(path.join(dir, 'hurl')).filter(name => name.endsWith('.hurl')).map(name => fs.readFileSync(path.join(dir, 'hurl', name), 'utf8')).join('\n');
  assert.match(hurl, /\/search\n(?:.*\n)*?\[QueryStringParams\]\nq: red shoes\npage: 2\n/, hurl);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('querystring tests passed');
