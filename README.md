# OpenAPI Postman Test Generator

[![CI](https://github.com/vannt-dev/openapi-postman-test-generator/actions/workflows/ci.yml/badge.svg)](https://github.com/vannt-dev/openapi-postman-test-generator/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node.js 22+](https://img.shields.io/badge/Node.js-22%2B-339933.svg)](https://nodejs.org/)
[![npm](https://img.shields.io/npm/v/openapi-postman-test-generator.svg)](https://www.npmjs.com/package/openapi-postman-test-generator)
[![npm downloads](https://img.shields.io/npm/d18m/openapi-postman-test-generator.svg)](https://www.npmjs.com/package/openapi-postman-test-generator)
[![Official vannt-dev build](https://vannt-dev.github.io/badges/official.svg)](https://vannt-dev.github.io/official.html)

**[View the project landing page →](https://vannt-dev.github.io/openapi-postman-test-generator/)**

Generate runnable Postman collections, environments, workflow-aware test scripts, negative cases, and Newman reports from Swagger 2.0 or OpenAPI 3.x specifications.

The core generator is deterministic. An optional AI planner uses structured model output to infer operation order and identifier mappings, while the deterministic generator remains responsible for producing the collection.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/vannt-dev/openapi-postman-test-generator/main/docs/diagrams/overview-dark.svg">
  <img alt="generate reads an OpenAPI 3.x or Swagger 2.0 spec, an optional configuration file and, optionally, the operation order and identifier mappings of an AI planner (Codex, Claude Code, Antigravity or OpenAI), and writes a Postman collection and environment, a Bruno folder and k6 script, and a coverage report; run executes the collection with Newman into HTML, JUnit and JSON reports, and coverage says what the run exercised of the document." src="https://raw.githubusercontent.com/vannt-dev/openapi-postman-test-generator/main/docs/diagrams/overview-light.svg">
</picture>

## Features

- Swagger 2.0 and OpenAPI 3.x files or URLs, including the OpenAPI 3.2 `query` operation and `additionalOperations`
- JSON, form-urlencoded, multipart uploads, text, and binary responses
- Every named example of a request body as its own request (`--examples`)
- Path, query, header, cookie, array, and deep-object parameters
- Bearer, Basic, OAuth token placeholders, API keys, and combined security requirements
- Status-specific JSON Schema assertions and media-type-aware response handling
- Response header assertions: required headers are present, declared header values match their schema
- Response assertions respect write-only fields; generated authentication variables retain configured values.
- Synthesized examples are checked against supported type, numeric, string, array, object, and composition constraints. A string with a `pattern` gets a value that matches it (literals, character classes, escapes, groups, alternation and quantifiers); a `default` that breaks the schema's own bounds or pattern is passed over and a value inside them is built instead. When a body or Swagger 2.0 parameter pattern is beyond the generator (a look-ahead or a back-reference, say), the request is still written, without that pattern, and a warning names the operation (and the parameter or form field): give it an explicit example. Other unsupported synthesis or conflicting constraints produce an error; provide a valid explicit example for complex patterns, formats, or uniqueness constraints. This is a bounded generator, not a complete JSON Schema validator.
- CRUD-oriented ordering with configurable operation order
- Identifier extraction and target substitution between dependent requests
- Optional missing-field, invalid-enum, boundary, and unauthorized cases, plus missing-body, unsupported Content-Type (415) and unacceptable Accept (406) cases
- Named environment profiles and JSON/CSV iteration data
- Safe mode that excludes `DELETE` operations and the custom methods of OpenAPI 3.2 that may change data
- A tag filter (`--tag`, `--exclude-tag`) to generate the tests of a part of the API
- A coverage report: which operations have a request and which documented responses a test expects
- Coverage of a run: which documented operations and responses a Newman run exercised, passed or failed
- OAuth2 client credentials: the collection can start by fetching its own access token
- A GitHub Action that generates, runs and reports in one step
- Setup and teardown requests, async job polling, and runtime variables such as OTPs
- Newman execution with CLI, JSON, JUnit, and standalone HTML reports
- Per-request HTML reporting with status, duration, and assertion counts
- Provider-neutral AI planner with schema-validated output and fallback providers
- Built-in OpenAI SDK, Codex CLI, Claude Code, and Antigravity CLI adapters
- `diff` command that lists the changes between two versions of a spec and fails on the ones that break clients
- The same tests as a [Bruno](https://www.usebruno.com/) collection folder or a [k6](https://k6.io/) script, with the same checks, variable capture and job polling
- [Hurl](#hurl-output) files with the status, Content-Type and required-property checks written as Hurl asserts
- Optional [Postman Collection v3](#postman-collection-v3-output) output, the YAML folder Postman v12 keeps in Git, for the Postman CLI
- Safe custom-command adapter and a public provider registry for future integrations

## Requirements

- Node.js 22 or newer
- A Swagger 2.0 or OpenAPI 3.x document
- Newman available on `PATH` when running generated collections (`npm install --global newman`)
- An authenticated provider CLI when using Codex, Claude, or Antigravity
- `OPENAI_API_KEY` only when the OpenAI SDK provider is selected

## Install

Install the published CLI (Node.js 22 or newer):

```bash
npm install --global openapi-postman-test-generator@0.12.0
openapi-postman --help
openapi-postman generate --spec ./openapi.yaml --out ./collection.json --env ./environment.json
```

Upgrade with the same install command. Version 0.12.0 adds `generate --format v3`, which writes a
Postman Collection v3 folder for the Postman CLI; the default output is still v2.1, so existing
collections do not change. See [release notes](CHANGELOG.md).

For use as a library:

```bash
npm install openapi-postman-test-generator@0.12.0
```

```javascript
const { OpenApiPostmanGenerator } = require('openapi-postman-test-generator');
const spec = require('./openapi.json'); // Parsed, resolved OpenAPI document.
const generator = new OpenApiPostmanGenerator(spec);
const collection = generator.generate();
```

TypeScript declarations are included. Newman and authenticated AI providers are optional
external tools; deterministic collection generation does not need them.

## Build from source

```bash
npm install
npm run build
```

## Generate a collection

```bash
node dist/index.js generate \
  --spec ./fixtures/petstore.openapi.yaml \
  --out ./generated/api.collection.json \
  --env ./generated/api.environment.json
```

Generate additional negative tests and skip destructive operations:

```bash
node dist/index.js generate \
  --spec ./openapi.yaml \
  --negative \
  --safe \
  --config ./examples/openapi-postman.config.yaml
```

`--negative` (or `includeNegative: true`) adds, for each operation, variants of its request that a server
should reject: a required body field or parameter left out, a value outside its enum or its bounds, no
credentials, and three about how HTTP frames the request:

| Variant | When | Expected |
| --- | --- | --- |
| missing request body | the body is required (`requestBody.required: true`, a required `in: body` parameter) | any 4xx |
| unsupported Content-Type | the body is sent as raw text and its media types (`requestBody.content`, `consumes`) have no `*/*`; the same body goes with `text/plain`, or `application/xml` or `application/octet-stream` when that one is declared | 415 |
| unacceptable Accept | a method that does not change data (`GET`, `HEAD`, `OPTIONS`, `QUERY`, ...), so a write is never repeated; a success response declares its media types (`content`, or `produces` with a response schema) and they have no `*/*`; the request asks for `application/x-unacceptable`, or `text/x-unacceptable` when `application/*` is declared | 406 |

A 415 or 406 the document lists counts as covered. A server that ignores `Accept` or `Content-Type` fails
those checks: either make it answer as HTTP says, or plan the negative cases you want with
`negativeScenarios` (kinds `missing_required`, `invalid_enum`, `boundary`, `unauthorized`, `missing_body`,
`unsupported_content_type`, `unacceptable_accept`), which replaces the generic list.

A request body with several named examples (`content.<type>.examples`) is sent with the first one. To
send every one, add `--examples` (or `requestExamples: true` in the configuration): each further example
gets its own request, named `<request> (example: <summary or name>)`, with the same checks. Run coverage
counts those requests for their operation. Examples without an inline `value` are left out.

```bash
node dist/index.js generate --spec ./openapi.yaml --examples
```

Generate the tests of a part of the API. A tag filter keeps the operations that carry one of the tags, or
leaves out the ones that do; names are compared without regard to case, a list may be comma-separated or
the flag repeated, and `Default` names the operations without tags:

```bash
node dist/index.js generate --spec ./openapi.yaml --tag Orders,Payments --exclude-tag Internal
```

`includeTags` and `excludeTags` in the configuration file hold the usual choice; a flag adds to it. Setup
and teardown requests are never filtered.

The legacy syntax remains supported:

```bash
npm run generate -- --spec ./openapi.yaml
```

## Run the generated tests

```bash
node dist/index.js run \
  --collection ./generated/api.collection.json \
  --environment ./generated/api.environment.json \
  --report-dir ./generated/reports
```

Or generate and run in one command by adding `--run`. The report directory contains `report.html`, `junit.xml`, and `newman.json`.

Use a JSON or CSV data file for data-driven runs and optionally cap total runtime:

```bash
node dist/index.js run \
  --collection ./generated/api.collection.json \
  --iteration-data ./test-data.csv \
  --run-timeout 300000 \
  --bail
```

## What the collection covers

`generate` ends with a summary of what the collection tests of the document:

```
Generated 14 requests
Coverage:     9/10 operations, 12/21 documented responses (1 operation left out: 1 in safe mode)
Uncovered:    9 documented error responses have no test; --negative generates them where it can
```

An operation is covered when the collection holds a request for it; the ones left out are counted with the
reason (disabled in the configuration, the tag filter, safe mode). A documented response is covered when a
generated request is written to expect it: the success responses always, the error responses that the
negative variants provoke (`--negative`). It is a statement about the collection, not about a run; for
what a run did, see [Coverage of a run](#coverage-of-a-run).

`--coverage <file>` writes the whole report as JSON: every operation with its tags, whether it is in the
collection, the responses the document describes and the ones a request expects. `default` is not a status
and is not counted.

```bash
node dist/index.js generate --spec ./openapi.yaml --negative --coverage ./generated/api.coverage.json
```

## OpenAPI 3.2 methods

The `query` operation of a path item (the HTTP `QUERY` method: a safe request that carries its query in the
body) and the operations under `additionalOperations` (`COPY`, `PURGE`, `PROPFIND`, ...) get requests,
tests, coverage entries and `diff` comparisons like any other operation, sent with their own method. An
`additionalOperations` key that is not a method name, or that names a method with a field of its own
(`POST`, `QUERY`), is left out. The Bruno output writes such a method as `http { method: QUERY ... }`,
the k6 script and both Postman formats send it as it is; Newman runs it like any other request.
`--safe` leaves out, besides `DELETE`, every such method except the ones that only read (`QUERY`, `SEARCH`,
`PROPFIND`, `REPORT`): `COPY`, `MOVE`, `PURGE`, `UNLOCK` and the rest are counted as left out in safe mode.

An `in: querystring` parameter (the whole query string as one value) is sent as the fields of its
`application/x-www-form-urlencoded` form: from the first named example, else from the schema. A query string
of another media type (`application/jsonpath`, ...) is not sent, and a warning names the operation. Named
examples may give `dataValue` (the data, used like `value`) or `serializedValue` (the text as sent): a query
parameter's `serializedValue` (`limit=5`), a querystring's (`q=red+shoes&page=2`) and a header's or simple
path parameter's are sent as written.

Swagger Parser, which reads and validates the other versions, has no schema for OpenAPI 3.2 yet: a 3.2
document has its references resolved and is read, and a warning says it was not validated against a schema.

## Coverage of a run

`coverage` joins the Newman report of a run (`newman.json` in the report directory) with the coverage
report of the collection, and says what the run exercised of the document:

```bash
node dist/index.js generate --spec ./openapi.yaml --negative --coverage ./generated/api.coverage.json --run
node dist/index.js coverage --run ./generated/reports/newman.json --coverage ./generated/api.coverage.json \
  --out ./generated/api.run-coverage.json
```

```text
Run:          7 requests, 1 with a failed check
Operations:   3/5 passed, 1 failed, 0 not run, 1 left out
Responses:    5/6 documented responses passed, 0 failed, 1 planned only, 0 with no test
Failed:       GET /stats (getStats): Status code is successful (200): expected 500 to be one of [ 200 ]
Planned only: GET /stats (getStats) 200
Undocumented: GET /stats (getStats) returned 500
Extra:        1 request outside the document: Health check
```

- An operation **passed** when every request sent for it passed its checks, **failed** when one did not,
  is **not run** when it is in the collection but no request for it was sent (a `--bail` run, a
  request a script skipped), and **left out** when it is not in the collection.
- A documented response **passed** when the run received it at least once on a request whose checks all
  passed, **failed** when it was received only on requests that failed a check, is **planned only**
  when a request expects it but the run never received it, and has **no test** otherwise. A status code
  falls under its own entry or its range (`4XX`).
- Status codes the run received that the document does not list are named, and so are the requests that
  stand for no operation (setup and teardown steps, the OAuth2 token request, job polls): **extra**.

The requests are linked to the operations by the item id the generator writes on each of them
(`op:<operationId>`), which Newman copies into its report; a collection generated by an older version
has no such ids and its requests all count as extra. `--format markdown` prints the summary as Markdown
(the action's job summary) and `--format json` as JSON, the shape `--out` writes. The command reports;
it exits with 0 whatever the run's result. Also exported as `runCoverage`.

## Response headers

The headers a response declares (`responses.<code>.headers`) are checked by the test script of every
request that expects that response, the negative variants included:

- A header marked `required: true` (OpenAPI 3) must be present.
- A header that is present must match its schema: type, `enum`, `pattern`, numeric and length bounds. The
  value is read as the declared type first (`"12"` is the integer 12, `"true"` the boolean, `a, b` a
  list of two).
- A header that is not required and not sent has no test, so a documented but optional header never fails.
- Swagger 2.0 has no `required` on headers: the type on the header is checked when the header is sent, and
  presence is only checked when a header says `required: true` anyway. `collectionFormat` decides how a
  list is split.
- `format` is not checked on headers: HTTP dates (`Last-Modified`, `Expires`) are not RFC 3339 date-times,
  and specs label them `date-time` often. An object-valued header, or one described by a media type, is
  only checked for presence. A `Content-Type` entry is ignored, as OpenAPI says.

The checks are on by default because they only test what the document states as fact. If a spec
declares headers the server does not send yet, `responseHeaderAssertions: false` in the configuration
leaves them out. The Bruno folder and the k6 script run the same checks.

## OAuth2 client credentials

An API protected by OAuth2 needs an access token before its first request. By default the token is a
value you supply (`<scheme>_token` in the environment). With `--oauth-token`, or `oauthClientCredentials: true`
in the configuration, the collection fetches it itself: for every security scheme with a client credentials
flow (`flows.clientCredentials` in OpenAPI 3, `flow: application` in Swagger 2.0) a `Get access token`
request is put first in the `Setup` folder. It posts `grant_type=client_credentials` with the client id,
the client secret and the scopes of the document to the token endpoint, and keeps `access_token` where the
other requests read it.

```bash
node dist/index.js generate --spec ./openapi.yaml --oauth-token --run \
  --env-var oauth_clientId=my-client --env-var oauth_clientSecret="$CLIENT_SECRET"
```

The environment gains `<scheme>_clientId` and `<scheme>_clientSecret` (empty, to fill in or to pass with
`--env-var`) and `<scheme>_tokenUrl` (the endpoint the document names, to override for another
environment). The token request sends no API credentials. When no scheme has that flow, `generate` says so
and changes nothing. The same request is written to the Bruno folder and the k6 script.

## GitHub Action

```yaml
# .github/workflows/api-tests.yml
name: API tests
on: [pull_request]
jobs:
  api-tests:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      # start the API under test here, or point base-url at a deployed one
      - uses: vannt-dev/openapi-postman-test-generator@v0.12.0
        with:
          spec: openapi.yaml
          base-url: http://localhost:3000 # optional
          negative: true # optional
          exclude-tag: Internal # optional; tag and exclude-tag take a list
          oauth-token: true # optional
          env-vars: | # optional, one KEY=VALUE a line
            oauth_clientId=ci-client
            oauth_clientSecret=${{ secrets.API_CLIENT_SECRET }}
```

The action generates the collection, the environment and the coverage report into `generated/`
(`output-dir`), adds the coverage lines, the result of the run and the [coverage of the
run](#coverage-of-a-run) to the job summary, and fails the job when an assertion fails. `run: false`
only generates. Its outputs are `collection`, `environment`, `coverage`, `report-dir` (with
`report.html`, `junit.xml` and `newman.json`), `failures` and `run-coverage` (`api.run-coverage.json`).
It runs on Linux and macOS runners.

## Bruno and k6 output

The generated tests can also be written for Bruno and for k6, next to the Postman files or from a collection generated earlier:

```bash
# While generating
node dist/index.js generate --spec ./openapi.yaml --bruno ./generated/bruno --k6 ./generated/api.k6.js

# From an existing collection
node dist/index.js convert \
  --collection ./generated/api.collection.json \
  --environment ./generated/api.environment.json \
  --bruno ./generated/bruno --k6 ./generated/api.k6.js
```

Run them with the tools themselves:

```bash
cd generated/bruno && bru run -r --env "<environment name>" --env-var bearerAuth_token=...
k6 run -e baseUrl=https://staging.example.com -e bearerAuth_token=... generated/api.k6.js
```

Requests, headers, bodies, authentication and variables are written in each tool's own form: `.bru` files in numbered folders with an environment file for Bruno, one script with a request table for k6. The test scripts are the collection's own. Each output carries a small stand-in for the part of Postman's `pm` object those scripts use, so a status check, a response-time limit, a schema or header assertion, an extracted identifier or a polled background job behaves the same in all three tools. In Bruno every `pm.test` is a test; in k6 it is a check, and the script's threshold fails the run when any check fails.

Things to know:

- The schema assertion uses a validator written for these outputs that covers the keywords the generator emits (types, `required`, `properties`, `additionalProperties`, `items`, `enum`, `const`, numeric and length bounds, `pattern`, `allOf`/`anyOf`/`oneOf`). Other keywords are ignored rather than failed. Postman and Newman keep using Ajv.
- The k6 script runs one virtual user once. Raise `vus` and `iterations` in its `options`, or pass `--vus` and `--duration`, to use it as a load test; the checks stay the same.
- A Bruno collection that has both folders and requests in a set order (setup, ordered operations, teardown) gets a `Requests` folder for the ordered ones, because Bruno runs subfolders before the requests beside them.
- Multipart file fields are sent as text parts in k6, and `--iteration-data` files are for Newman only.
- Secret environment values are not written out: Bruno lists them under `vars:secret`, and k6 takes them with `-e`.

Also exported as `toBrunoCollection` and `toK6Script`.

## Hurl output

`--hurl <directory>` writes the tests as plain-text [Hurl](https://hurl.dev) files, from `generate` or
from an existing collection with `convert`:

```bash
node dist/index.js generate --spec ./openapi.yaml --hurl ./generated/hurl
node dist/index.js convert --collection ./generated/api.collection.json \
  --environment ./generated/api.environment.json --hurl ./generated/hurl

cd generated/hurl
hurl --test --jobs 1 --variables-file vars.env --secret bearerAuth_token=... *.hurl
```

The folder holds one `.hurl` file per tag folder of the collection (`01-pets.hurl`, `02-store.hurl`)
and a `vars.env` for `--variables-file` with the base URL and the path parameter examples. The
credentials of the environment are listed there as comments (`# bearerAuth_token=`), never with
their value: pass them with `--secret`, or remove the `# ` and fill them in. Hurl runs files in
parallel in `--test` mode and keeps a captured value inside one file, so a workflow (setup or
teardown requests, a set operation order, or a value captured in one tag and used in another) is
written as a single `api.hurl` in run order, and `--jobs 1` keeps the tag files in order.

Each request is one entry: the method and URL with `{{baseUrl}}` and the path parameters as Hurl
variables, the headers, the credentials (`Authorization: Bearer {{bearerAuth_token}}`, the `user`
option for basic, the API key header or query entry as a variable), the query in
`[QueryStringParams]`, and the same body as the Postman request (JSON as it is, text in a multiline
string, forms in `[FormParams]` or `[MultipartFormData]`). Its asserts are the ones the Postman test
makes that Hurl can write without a script:

- `HTTP <code>` for the first documented 2xx (codes in ascending order, as the document's keys are
  read), or `HTTP *` with `status >=` and `status <` (or `<=`) for a `2XX` range or a list of
  accepted codes
- `duration < <ms>` for the response-time limit
- `header "Content-Type" contains "json"` for a JSON response, and `header "<name>" exists` for each
  required response header
- the response schema, lite: the body type (`jsonpath "$" isCollection`), then for every required
  property `jsonpath "$.name" exists` and its type (`isString`, `isInteger`, `isNumber`,
  `isBoolean`, `isCollection`), followed into required objects. `allOf` parts are merged.

Things to know:

- Hurl checks one status. When an operation documents several 2xx codes, the file expects the
  first; Postman accepts any of them. A request that accepts a list of codes (401 or 403) is checked
  as the range from the lowest to the highest.
- The full JSON Schema check is not written: nothing inside arrays (an empty list is valid),
  `oneOf`/`anyOf`, bounds, `enum` or `pattern`. The Postman, Bruno and k6 outputs check those.
- Values configured as variable mappings or `extract` become `[Captures]`, and so do the `id` and
  `*Id` properties the Postman script keeps from a POST response, when the response schema requires
  them (Hurl fails an entry whose capture finds nothing).
- A polled background job is sent again with `[Options] retry` until its status matches a success
  value. The status URL is the job's `Location` header as sent: a relative one is not resolved.
- A Postman variable name Hurl does not accept (`pet.id`, `newUuid`) is renamed the same way in
  every file and in `vars.env` (`pet_id`). Values Hurl would read as another type (`007`, `1.50`,
  `true`) are quoted there.

Also exported as `toHurlFiles`.

## Postman Collection v3 output

Postman v12 keeps collections in Git as [Collection format 3.0.0](https://learning.postman.com/docs/use/use-collections/collections-schemas/): a folder of YAML files instead of one JSON file. `--format v3` writes the tests in that form. The default stays v2.1.

```bash
node dist/index.js generate --spec ./openapi.yaml --format v3 \
  --out ./postman/collections/api --env ./generated/api.environment.json
```

`--out` is then a folder, `generated/api.collection` by default. Each request is a `<name>.request.yaml` file. The collection and each folder are described in `.resources/definition.yaml`, and an `order` field keeps the run order (setup, the operations, teardown). Names are made safe for file names the way Postman does it, so `Poll: createExport` becomes `Poll- createExport.request.yaml` and keeps its name inside the file. The folder belongs to the generator: when `--out` already holds a v3 collection, every request and definition file in it is removed before the new ones are written, so a renamed request does not linger. Other files stay. Point `--out` at a folder of its own, not at a collection edited by hand. If the folder is not empty and is not a v3 collection, `generate` refuses to write to it.

Newman runs only v2.1, so run a v3 folder with the [Postman CLI](https://learning.postman.com/docs/postman-cli/postman-cli-collections/) (`--run` is refused with `--format v3`):

```bash
postman collection run ./postman/collections/api \
  --environment ./generated/api.environment.json --env-var bearerAuth_token=...
```

Things to know:

- The requests, headers, query parameters, bodies, credentials and test scripts are the same as in the v2.1 file, written in the shapes of the [published v3.0.0 schema](https://schema.postman.com/collection/json/v3.0.0/draft-07/collection.json). The tests check the output against that schema.
- The schema describes the collection as one document. How it is split into files, and the `order` field, come from Postman's documentation and from the files `postman collection migrate` writes.
- With `--format v3` the environment marks no value as `secret`. In a v3 run the Postman CLI (1.94) leaves a value marked `secret` as `{{name}}`, even when it is given with `--env-var`.
- Bruno, k6, Hurl and `--coverage` output work as with v2.1. `coverage --run` reads a Newman report, so it needs a v2.1 run.

Also exported as `toPostmanV3Collection` (one schema-shaped document), `toPostmanV3Files` and `toPostmanV3Environment`.

## Compare two versions of a spec

Before regenerating tests for a new version of an API, see what changed and whether existing clients survive it:

```bash
openapi-postman diff --old ./openapi.v1.yaml --new ./openapi.v2.yaml
```

```text
Breaking changes (2)
  DELETE /pets/{petId}  operation removed
  POST /pets  request body application/json: kind  new required property

Non-breaking changes (1)
  GET /pets  query parameter "cursor"  optional parameter added
```

The command exits with status 1 when it finds a breaking change, so a pipeline can stop on it; `--allow-breaking` keeps the exit status at 0, and `--format json` prints the changes as JSON (`severity`, `code`, `operation`, `location`, `message`). Either side may be a file or a URL, and a Swagger 2.0 document can be compared with the OpenAPI 3.x one that replaced it.

A change is breaking when a client written against the old version can fail against the new one:

| Where | Breaking | Not breaking |
| --- | --- | --- |
| Operations | removed | added, deprecated |
| Parameters | new required one, became required, type changed, enum value removed | new optional one, removed, became optional, enum value added |
| Request body | became required, media type removed, new required property, property became required, type changed | new optional property, property removed, media type added |
| Responses | success (2xx) response removed, media type removed, property removed, property no longer required, type changed | response added, other response removed, property added, enum value added |
| Response headers | removed, no longer required, type changed | added (required or not), became required, enum value added |
| Security | an operation that needed no credentials now needs them | |

Path parameters are matched by position, so renaming `{id}` to `{petId}` is not a change. Header names are compared without regard to case, and a `Content-Type` header entry is ignored. Not compared: descriptions and examples, numeric and length limits, `additionalProperties`, callbacks, links and servers. A changed `oneOf` or `anyOf` is reported as non-breaking with a note to compare it by hand, because the command does not judge it.

## Optional AI planning

The local CLI providers reuse the account session already established by their own login command. They do not require this project to store an API key.

Use Codex with its cached login:

```bash
node dist/index.js generate \
  --spec ./openapi.yaml \
  --ai \
  --ai-provider codex
```

Claude Code and Antigravity work the same way:

```bash
node dist/index.js generate --spec ./openapi.yaml --ai --ai-provider claude
node dist/index.js generate --spec ./openapi.yaml --ai --ai-provider antigravity
```

Configure automatic fallback when a CLI is unavailable, logged out, times out, or returns an invalid plan:

```bash
node dist/index.js generate \
  --spec ./openapi.yaml \
  --ai \
  --ai-provider codex \
  --ai-fallback claude,antigravity,openai
```

The OpenAI SDK provider still supports direct API access:

Set credentials and explicitly choose a model:

```bash
export OPENAI_API_KEY="your-key"
export OPENAI_MODEL="your-supported-model"

node dist/index.js generate \
  --spec ./openapi.yaml \
  --ai \
  --ai-provider openai \
  --plan-out ./generated/agent-plan.json
```

`--model <model>` overrides the provider's model (`ai.model` in the configuration, or the `AI_MODEL` or
`OPENAI_MODEL` variable). `--ai-timeout <ms>` sets the timeout for each provider (default 120000) and
`--ai-max-output <bytes>` the largest output a provider may return (default 1048576); in the
configuration they are `ai.timeoutMs` and `ai.maxOutputBytes`.

Every provider receives the same read-only planning prompt and must return the same schema-validated plan. Codex runs with a read-only sandbox and Claude runs in plan permission mode. The deterministic generator—not the AI provider—writes Postman scripts. Planned operation ordering, variable mappings, target substitutions, and negative scenarios are all validated and applied by the generator.

### Add any command-based provider

Define it in the project configuration without modifying source code:

```yaml
ai:
  provider: local-agent
  fallback: [codex]
  timeoutMs: 120000
  maxOutputBytes: 1048576
  providers:
    local-agent:
      type: command
      command: my-agent
      args: [--json-schema, "{schema}"]
      input: stdin
      output: stdout-json
```

Commands are launched directly without a shell. Supported argument placeholders are `{prompt}`, `{schema}`, `{schemaFile}`, `{outputFile}`, and `{model}`. The command must print either the plan JSON itself or a JSON envelope containing `structured_output`, `output_parsed`, `result`, or `response`; set `output: output-file` when it writes to `{outputFile}` instead. Library consumers can register an `AiProvider` implementation with `AiProviderRegistry` for SDK-based integrations.

## Configuration

See [`examples/openapi-postman.config.yaml`](examples/openapi-postman.config.yaml). Explicit CLI flags override config values.
For example, `--base-url <url>` overrides `baseUrl` (and the profile's), and `--response-time <ms>`
overrides `responseTimeMs`, the response-time assertion threshold.

```yaml
baseUrl: https://test-api.example.com
responseTimeMs: 2000
safeMode: true
includeNegative: true
requestExamples: false
variables:
  tenantId: test-tenant
operationOrder: [login, createUser, getUser, deleteUser]
variableMappings:
  - sourceOperationId: createUser
    responseJsonPath: $.data.id
    variable: userId
    targetOperationIds: [getUser, deleteUser]
disabledOperations: [chargeCreditCard]
includeTags: [Orders, Payments]
excludeTags: [Internal]
oauthClientCredentials: true
responseHeaderAssertions: true # false leaves out the response header checks
negativeScenarios:
  - operationId: createUser
    name: email is required
    kind: missing_required
    field: email
profiles:
  staging:
    baseUrl: https://staging-api.example.com
    environmentName: Staging API
    variables:
      tenantId: staging-tenant
ai:
  provider: codex
  fallback: [claude, antigravity]
  providers:
    codex:
      type: codex
      command: codex
```

Select a profile with `--profile staging`. Base variables are merged with profile variables, with profile values taking precedence. A login operation can bootstrap later authenticated requests by mapping its returned token to the security variable (for example, `bearerAuth_token`) and placing login first in `operationOrder`.

## Setup, teardown, async jobs, and OTP

OpenAPI does not describe seed data, background jobs, or one-time passwords, so the generator
does not guess them. Declare them in the project configuration instead:

```yaml
setup:
  - name: Seed tenant
    method: POST
    url: /admin/seed                  # a leading "/" is prefixed with {{baseUrl}}
    headers: { X-Admin-Key: "{{adminKey}}" }
    body: { name: test }              # objects are sent as JSON, strings as raw text
    expectStatus: [201]               # default: any 2xx
    extract: { tenantId: $.id }       # stored as a collection variable
teardown:
  - name: Delete tenant
    method: DELETE
    url: /admin/tenants/{{tenantId}}
asyncOperations:
  - operationId: createExport
    statusJsonPath: $.status
    successValues: [done]
    failureValues: [failed]
    intervalMs: 1000                  # default 1000
    maxAttempts: 30                   # default 30
    extract: { exportUrl: $.url }     # applied when the job succeeds
```

- `setup` requests run first, in a `Setup` folder; `teardown` requests run last, in a
  `Teardown` folder. They are explicit, so safe mode keeps them. They send no API credentials
  unless `inheritAuth: true` is set, because their URLs may point outside the API.
- Extracted values (and identifiers captured by `variableMappings`) also replace a variable of
  the same name in the environment, so placeholders in the generated environment file do not
  hide them.
- Each async operation gets a `Poll: <operationId>` request right after it. By default it polls
  the URL in the operation's 2xx `Location` response header, resolved against the request URL;
  set `statusUrl` (for example `/exports/{{exportId}}`) to poll a fixed endpoint instead. The
  poll repeats until a success or failure value appears, or fails after `maxAttempts`. It fails
  at once, without retrying, when there is no status URL.
- The poll reuses the operation's credentials, API-key headers, and cookies. Set
  `inheritAuth: false` when the status URL is a presigned storage link that rejects them.
  Newman follows redirects, so a `303 See Other` API should use `statusUrl`.
- For OTP flows, either fetch the code from a test-only endpoint with a `setup` request and
  `extract: { otp: $.code }`, or pass it when running:

  ```bash
  node dist/index.js run --collection ./generated/api.collection.json --env-var otp=123456
  ```

  `--env-var KEY=VALUE` can be repeated and also works with `generate --run`. The values are
  masked in this tool's error messages, but they are visible to other local processes and
  Newman writes the environment into `newman.json`; prefer CI secrets for real credentials and
  do not publish the report directory.

## Development

```bash
npm run lint
npm test
npm run check
npm pack --dry-run
```

The test suite includes Swagger 2.0 and OpenAPI 3.x smoke tests, regression tests, provider contract and fallback tests, a real local HTTP/Newman end-to-end run, tests that run the generated k6 script and Bruno scripts against stand-ins for those tools, and Windows runner tests. Newman remains an external runtime tool so its legacy transitive dependencies are not shipped to library consumers.

## Safety and limitations

OpenAPI describes an HTTP contract, not every business prerequisite. Seed data, OTP flows, asynchronous jobs, and environment cleanup need explicit configuration (see [Setup, teardown, async jobs, and OTP](#setup-teardown-async-jobs-and-otp)); payment providers and other third-party flows are not automated. Teardown requests do not run when `--bail` stops a run early or Newman is interrupted, so use a disposable test environment. Use `--safe` first against unfamiliar APIs, review generated requests, and never store secrets in committed environment files. Enabling AI sends the summarized API contract to the selected provider; do not enable it for specifications that your provider is not authorized to process.

## License

[MIT](LICENSE)
