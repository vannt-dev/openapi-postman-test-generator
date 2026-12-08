const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { OpenApiPostmanGenerator } = require('../dist/generator');
const { toHurlFiles } = require('../dist/exporters/hurl');

const cli = path.join(__dirname, '..', 'dist', 'index.js');

// A petstore with what the Hurl writer has to get right: two tags, the three kinds of credentials,
// a JSON body, required and nullable response properties, several 2xx codes, a 204, a text body,
// a form, a header value with `#`, a query value with `&` and a path parameter whose name Hurl
// does not take as a variable name.
const petstore = {
  openapi: '3.0.3',
  info: { title: 'Petstore', version: '1.0.0' },
  servers: [{ url: 'https://pets.example.com/v1' }],
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer' },
      basicAuth: { type: 'http', scheme: 'basic' },
      apiKey: { type: 'apiKey', in: 'header', name: 'X-Api-Key' },
    },
    schemas: {
      Pet: {
        type: 'object',
        required: ['id', 'name', 'tags', 'owner', 'nickname', 'weird-key'],
        properties: {
          id: { type: 'integer', format: 'int64', readOnly: true },
          name: { type: 'string', example: 'Rex "the dog" #1' },
          weight: { type: 'number' },
          tags: { type: 'array', items: { type: 'string' } },
          nickname: { type: 'string', nullable: true },
          'weird-key': { type: 'boolean' },
          owner: {
            type: 'object', required: ['email'],
            properties: { email: { type: 'string', format: 'email' }, phone: { type: 'string' } },
          },
        },
      },
    },
  },
  security: [{ bearerAuth: [] }],
  paths: {
    '/pets': {
      get: {
        tags: ['pets'], operationId: 'listPets', summary: 'List pets',
        parameters: [
          { name: 'q', in: 'query', required: true, schema: { type: 'string', example: 'a b&c=d' } },
          { name: 'X-Trace', in: 'header', required: true, schema: { type: 'string', example: 'abc#1\\x' } },
        ],
        responses: { 200: { description: 'Pets', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/Pet' } } } } } },
      },
      post: {
        tags: ['pets'], operationId: 'createPet', summary: 'Create a pet',
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/Pet' } } } },
        responses: {
          // Integer keys come in ascending order, in YAML as in JavaScript: 200 is the first one.
          201: { description: 'Created', content: { 'application/json': { schema: { type: 'object' } } } },
          200: {
            description: 'Stored',
            headers: { 'X-Rate-Limit': { required: true, schema: { type: 'integer' } } },
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Pet' } } },
          },
        },
      },
    },
    '/pets/{pet.id}': {
      parameters: [{ name: 'pet.id', in: 'path', required: true, schema: { type: 'integer', example: 7 } }],
      delete: { tags: ['pets'], operationId: 'deletePet', security: [{ basicAuth: [] }], responses: { 204: { description: 'Gone' } } },
      put: {
        tags: ['pets'], operationId: 'renamePet', security: [{ apiKey: [] }],
        requestBody: { content: { 'text/plain': { schema: { type: 'string', example: 'line one\nline `two` \\ #3' } } } },
        responses: { 200: { description: 'Renamed', content: { 'text/plain': { schema: { type: 'string' } } } } },
      },
    },
    '/store/orders': {
      post: {
        tags: ['store'], operationId: 'placeOrder', security: [],
        requestBody: { content: { 'application/x-www-form-urlencoded': { schema: {
          type: 'object', required: ['petId', 'note'],
          properties: { petId: { type: 'integer', example: 7 }, note: { type: 'string', example: 'x#y: z' } },
        } } } },
        responses: { '2XX': { description: 'Placed', content: { 'application/json': { schema: {
          allOf: [{ type: 'object', required: ['orderId'], properties: { orderId: { type: 'string' } } }],
        } } } } },
      },
    },
  },
};

/** The Hurl variable names used in `text`, in order. */
function variablesIn(text) {
  return [...text.matchAll(/\{\{([^{}]+)\}\}/g)].map(match => match[1].trim());
}

/**
 * Every variable a file uses is in vars.env, listed there as a credential to pass with --secret
 * (`# name=`), or captured by an earlier entry of that file.
 */
function assertVariablesDefined(files) {
  const vars = new Set(files.find(file => file.path === 'vars.env').content.split('\n')
    .map(line => line.replace(/^# (?=[A-Za-z][A-Za-z0-9_-]*=$)/, ''))
    .filter(line => line && !line.startsWith('#')).map(line => line.slice(0, line.indexOf('='))));
  for (const variable of vars) assert.match(variable, /^[A-Za-z][A-Za-z0-9_-]*$/, `vars.env name ${variable}`);
  for (const file of files.filter(item => item.path.endsWith('.hurl'))) {
    const captured = new Set();
    for (const line of file.content.split('\n')) {
      const capture = line.match(/^([A-Za-z][A-Za-z0-9_-]*): (?:jsonpath|header) /);
      for (const name of variablesIn(line)) {
        assert.match(name, /^[A-Za-z][A-Za-z0-9_-]*$/, `${file.path}: ${line}`);
        assert.ok(vars.has(name) || captured.has(name), `${file.path} uses {{${name}}} before it is defined: ${line}`);
      }
      if (capture) captured.add(capture[1]);
    }
  }
}

function entryOf(content, title) {
  const start = content.indexOf(`# ${title}\n`);
  assert.ok(start >= 0, `entry ${title} in\n${content}`);
  const next = content.indexOf('\n\n# ', start + 1);
  return `${content.slice(start, next < 0 ? undefined : next).trimEnd()}
`;
}

// ---- one file per tag folder, with the requests, headers, bodies and asserts of each operation
{
  const generator = new OpenApiPostmanGenerator(petstore, { responseTimeMs: 1500 });
  const collection = generator.generate();
  const environment = generator.generateEnvironment();
  // A filled-in secret of the environment is not written to vars.env.
  environment.values.find(entry => entry.key === 'bearerAuth_token').value = 'real-secret-token';
  for (const [key, value] of [['price', '1.50'], ['code', '007'], ['flag', 'true'], ['empty', ''], ['count', '12']]) {
    environment.values.push({ key, value, enabled: true, type: 'default' });
  }
  const files = toHurlFiles(collection, environment);
  const byPath = Object.fromEntries(files.map(file => [file.path, file.content]));
  assert.deepEqual(files.map(file => file.path), ['01-pets.hurl', '02-store.hurl', 'vars.env']);
  assertVariablesDefined(files);

  const pets = byPath['01-pets.hurl'];
  assert.match(pets, /^# Petstore - Generated API Tests\n/);
  assert.match(pets, /hurl --test --variables-file vars\.env 01-pets\.hurl/);

  const list = entryOf(pets, 'List pets');
  assert.match(list, /\nGET \{\{baseUrl\}\}\/pets\n/);
  // `#` and `\` in a value would start a comment or an escape.
  assert.match(list, /\nX-Trace: abc\\#1\\\\x\n/);
  assert.match(list, /\nAuthorization: Bearer \{\{bearerAuth_token\}\}\n/);
  // Hurl encodes the query itself, so the value is written as it is meant.
  assert.match(list, /\n\[QueryStringParams\]\nq: a b&c=d\n/);
  assert.match(list, /\nHTTP 200\n\[Asserts\]\nduration < 1500\nheader "Content-Type" contains "json"\njsonpath "\$" isCollection\n/);
  // Inside an array nothing is asserted: the list may be empty.
  assert.doesNotMatch(list, /\$\[0\]/);

  const create = entryOf(pets, 'Create a pet');
  assert.match(create, /\nPOST \{\{baseUrl\}\}\/pets\n/);
  assert.match(create, /\nContent-Type: application\/json\n/);
  // The JSON body is the example the Postman collection sends, as it is.
  const postmanBody = collection.item[0].item.find(item => item.name === 'Create a pet').request.body.raw;
  assert.ok(create.includes(`\n${postmanBody}\n`), create);
  assert.match(postmanBody, /"Rex \\"the dog\\" #1"/);
  // The first documented 2xx is the status Hurl checks; its schema gives the JSON asserts.
  // The created id is kept for later requests, as the Postman script does: it is a required property.
  assert.match(create, /\nHTTP 200\n\[Captures\]\nid: jsonpath "\$\.id"\n\[Asserts\]\n/);
  for (const line of [
    'header "X-Rate-Limit" exists',
    'jsonpath "$" isCollection',
    'jsonpath "$.id" exists', 'jsonpath "$.id" isInteger',
    'jsonpath "$.name" exists', 'jsonpath "$.name" isString',
    'jsonpath "$.tags" exists', 'jsonpath "$.tags" isCollection',
    'jsonpath "$.owner" exists', 'jsonpath "$.owner" isCollection',
    'jsonpath "$.owner.email" exists', 'jsonpath "$.owner.email" isString',
    'jsonpath "$.nickname" exists',
    'jsonpath "$[\'weird-key\']" exists', 'jsonpath "$[\'weird-key\']" isBoolean',
  ]) assert.ok(create.split('\n').includes(line), `${line} in\n${create}`);
  // A nullable property is checked for presence only; optional ones are not checked.
  assert.doesNotMatch(create, /nickname" is/);
  assert.doesNotMatch(create, /jsonpath "[^"]*(weight|phone)/);

  const remove = entryOf(pets, 'deletePet');
  // `pet.id` is no Hurl variable name; the same new name is used in the URL and in vars.env.
  assert.match(remove, /\nDELETE \{\{baseUrl\}\}\/pets\/\{\{pet_id\}\}\n/);
  assert.match(remove, /\n\[Options\]\nuser: \{\{basicAuth_username\}\}:\{\{basicAuth_password\}\}\n/);
  assert.doesNotMatch(remove, /Authorization/);
  assert.match(remove, /\nHTTP 204\n/);
  assert.doesNotMatch(remove, /Content-Type" contains|jsonpath/);

  const rename = entryOf(pets, 'renamePet');
  assert.match(rename, /\nX-Api-Key: \{\{apiKey\}\}\n/);
  assert.match(rename, /\nContent-Type: text\/plain\n/);
  // A text body in a multiline string: backslashes and backticks escaped, `#` kept.
  assert.match(rename, /\n```\nline one\nline \\`two\\` \\\\ #3\n```\n/);
  assert.match(rename, /\nHTTP 200\n\[Asserts\]\nduration < 1500\nbody != ""\n/);
  assert.doesNotMatch(rename, /Content-Type" contains/);

  const store = byPath['02-store.hurl'];
  const order = entryOf(store, 'placeOrder');
  assert.doesNotMatch(order, /Authorization|BasicAuth/);
  assert.match(order, /\n\[FormParams\]\npetId: 7\nnote: x\\#y: z\n/);
  // A 2XX range is a status range in Hurl; allOf parts are merged for the asserts.
  assert.match(order, /\nHTTP \*\n\[Captures\]\norderId: jsonpath "\$\.orderId"\n\[Asserts\]\nstatus >= 200\nstatus < 300\nduration < 1500\nheader "Content-Type" contains "json"\njsonpath "\$" isCollection\njsonpath "\$\.orderId" exists\njsonpath "\$\.orderId" isString\n/);

  const vars = byPath['vars.env'];
  assert.match(vars, /^baseUrl=https:\/\/pets\.example\.com\/v1$/m);
  assert.match(vars, /^pet_id=7$/m);
  // Credentials are listed for --secret, never written as values, even when the environment has one.
  assert.match(vars, /^# bearerAuth_token=$/m);
  assert.doesNotMatch(vars, /real-secret-token/);
  assert.match(vars, /^# basicAuth_username=$/m);
  assert.match(vars, /^# apiKey=$/m);
  assert.doesNotMatch(vars, /^(bearerAuth_token|basicAuth_username|apiKey)=/m);
  // Hurl reads `1.50`, `007`, `true` and an empty value as other types: they are quoted.
  assert.match(vars, /^price="1\.50"$/m);
  assert.match(vars, /^code="007"$/m);
  assert.match(vars, /^flag="true"$/m);
  assert.match(vars, /^empty=""$/m);
  assert.match(vars, /^count=12$/m);
  // Every request carries its credentials, so a file can be run alone.
  assert.doesNotMatch(Object.values(byPath).join('\n'), /\{\{pet\.id\}\}/);
}

// ---- a workflow (setup, set order, captured values) is one file, so captured values carry over
{
  const spec = {
    openapi: '3.0.3', info: { title: 'Jobs', version: '1' },
    servers: [{ url: 'http://api.test' }],
    paths: {
      '/jobs': { post: { tags: ['jobs'], operationId: 'startJob', responses: { 202: { description: 'Accepted' } } } },
      '/files/{fileId}': { get: {
        tags: ['files'], operationId: 'getFile',
        parameters: [{ name: 'fileId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'File', content: { 'application/json': { schema: { type: 'object' } } } } },
      } },
    },
  };
  const generator = new OpenApiPostmanGenerator(spec, {
    setup: [{ name: 'Log in', method: 'POST', url: '/login', body: { user: 'a' }, expectStatus: [200, 201], extract: { session: '$.token' } }],
    asyncOperations: [{ operationId: 'startJob', statusJsonPath: '$.state', successValues: ['done', 'ok.'], maxAttempts: 5, intervalMs: 250, extract: { fileId: '$.result.id' } }],
  });
  const collection = generator.generate();
  const files = toHurlFiles(collection, generator.generateEnvironment());
  assert.deepEqual(files.map(file => file.path), ['api.hurl', 'vars.env']);
  assertVariablesDefined(files);
  const content = files[0].content;
  assert.ok(content.indexOf('# Log in') < content.indexOf('# startJob') && content.indexOf('# startJob') < content.indexOf('# Poll: startJob'));
  const login = entryOf(content, 'Log in');
  assert.match(login, /\nPOST \{\{baseUrl\}\}\/login\n/);
  assert.match(login, /\n\{\n {2}"user": "a"\n\}\n/);
  // Several accepted codes that are not documented responses: a range, with the list in a comment.
  assert.match(login, /\nHTTP \*\n/);
  assert.match(login, /\n\[Captures\]\nsession: jsonpath "\$\.token"\n/);
  const start = entryOf(content, 'startJob');
  assert.match(start, /\nHTTP 202\n/);
  assert.match(start, /\n\[Captures\]\nstartJob_statusUrl: header "Location"\n/);
  const poll = entryOf(content, 'Poll: startJob');
  assert.match(poll, /\nGET \{\{startJob_statusUrl\}\}\n/);
  assert.match(poll, /\n\[Options\]\nretry: 4\nretry-interval: 250\n/);
  assert.match(poll, /\nHTTP \*\n/);
  assert.match(poll, /\n\[Captures\]\nfileId: jsonpath "\$\.result\.id"\n/);
  assert.match(poll, /\njsonpath "\$\.state" matches "\^\(done\|ok\\\\\.\)\$"\n/);
}

// ---- setup and teardown requests run first and last, so they make one file even without captures
{
  const generator = new OpenApiPostmanGenerator(petstore, {
    setup: [{ name: 'Seed', method: 'POST', url: '/seed' }],
    teardown: [{ name: 'Clean up', method: 'DELETE', url: '/seed' }],
  });
  const files = toHurlFiles(generator.generate(), generator.generateEnvironment());
  assert.deepEqual(files.map(file => file.path), ['api.hurl', 'vars.env']);
  assertVariablesDefined(files);
  const content = files[0].content;
  assert.ok(content.indexOf('# Seed') < content.indexOf('# List pets'));
  assert.ok(content.indexOf('# placeOrder') < content.indexOf('# Clean up'));
}

// ---- the CLI: generate --hurl and convert --hurl
{
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'openapi-postman-hurl-'));
  try {
    const fixture = path.join(__dirname, '..', 'fixtures', 'petstore.openapi.yaml');
    const collectionPath = path.join(temp, 'api.collection.json');
    const environmentPath = path.join(temp, 'api.environment.json');
    const output = execFileSync(process.execPath, [cli, 'generate', '--spec', fixture, '--out', collectionPath, '--env', environmentPath, '--hurl', path.join(temp, 'hurl')], { encoding: 'utf8' });
    assert.match(output, /Hurl:\s+.*hurl \(\d+ files\)/);
    const written = fs.readdirSync(path.join(temp, 'hurl')).sort();
    assert.ok(written.includes('vars.env') && written.some(name => name.endsWith('.hurl')), written.join(', '));
    const converted = execFileSync(process.execPath, [cli, 'convert', '--collection', collectionPath, '--environment', environmentPath, '--hurl', path.join(temp, 'converted')], { encoding: 'utf8' });
    assert.match(converted, /Hurl:/);
    for (const name of written) {
      assert.equal(fs.readFileSync(path.join(temp, 'converted', name), 'utf8'), fs.readFileSync(path.join(temp, 'hurl', name), 'utf8'));
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

console.log('Hurl export tests passed');
