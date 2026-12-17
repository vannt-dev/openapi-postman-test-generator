# Changelog

## 0.15.0 - 2026-12-17

- OpenAPI 3.2 `in: querystring`: the parameter that describes the whole query string is now sent. The fields of its `application/x-www-form-urlencoded` form come from its first named example, else from its schema, and go into the request's query; the Hurl, Bruno, k6 and Postman v3 outputs carry them too. A query string of another media type is not sent, and a warning names the operation. Such a parameter used to be left out, so the request went without its query.
- OpenAPI 3.2 examples: a named example with `dataValue` is used like one with `value`, for parameters and request bodies (with `--examples`, a body example with only a `dataValue` gets its own request). A `serializedValue` is sent as written for a query parameter (`limit=5`), a querystring, a header and a simple path parameter.

## 0.14.2 - 2026-12-16

- Positive requests: a string with a `pattern` now gets a value that matches it, in request bodies and in parameters (OpenAPI 3 and Swagger 2.0). A body such as `{ "currency": "^[A-Z]{3}$" }` used to stop `generate` with "provide an explicit example", and a Swagger 2.0 parameter was sent with a value that did not match. When a pattern is beyond the generator (a look-ahead or a back-reference), a body is still written without that pattern and a Swagger 2.0 parameter is still sent, and a warning names the operation (and the parameter or form field) so an explicit example can be added. An OpenAPI 3 parameter with such a pattern still asks for an explicit example.
- Positive requests: a `default` outside the schema's own bounds (`minimum`, `maxLength`, `pattern`, `enum`, ...) is no longer used as the example; a value inside the bounds is built instead. Such a default used to stop `generate` (OpenAPI 3) or be sent as-is (Swagger 2.0 parameters).

## 0.14.1 - 2026-12-12

- `--negative`: a missing-field variant that leaves no form field to send now keeps its `Content-Type`. An empty form body went out without one, so a server that checks the type first answered 415 where the test expects 400 or 422. An empty urlencoded body gets `application/x-www-form-urlencoded`; an empty multipart body is sent as a well-formed empty multipart message with its boundary. Swagger 2.0 `formData` and OpenAPI 3 form bodies alike.
- Dependencies: node-forge (used by Newman, dev only) is held at 1.4.4 or newer, which fixes the multi-prime RSA key advisory (Dependabot alert #42).

## 0.14.0 - 2026-12-10

- `generate --hurl <directory>` and `convert --hurl <directory>` write the tests as plain-text [Hurl](https://hurl.dev) files: one `.hurl` file per tag folder (a workflow with setup, teardown, a set order or values carried between tags becomes one `api.hurl` in run order) and a `vars.env` for `hurl --variables-file` with the base URL and path parameter examples. Credentials are listed there as `# name=` for `--secret`, never with their value. Each request keeps its headers, credentials, query and body, and its checks become Hurl asserts: the status, the response time, the JSON `Content-Type`, required response headers and every required response property with its type. Variable mappings, `extract` values and the `id` of a created resource become captures, and a polled job retries. Library users get `toHurlFiles`. See "Hurl output" in the README.
- `--negative`: a variant that puts a bad value into an optional query parameter, header or form field now sends it. The entry used to stay switched off like other optional entries, so the check ran against a valid request and failed on a correct server. Other optional entries stay as they were.
- `--negative` on a Swagger 2.0 document now reads the bounds a query, header, path or form parameter carries on itself (`minimum`, `maximum`, `exclusiveMinimum`/`exclusiveMaximum`, `minLength`, `maxLength`, `pattern`, `multipleOf`, `minItems`/`maxItems`/`uniqueItems`). **Behaviour change:** collections generated with `--negative` from such a document carry new `[Negative] <request> - out-of-range <parameter>` requests (expecting 400, 404 or 422). OpenAPI 3 documents and the positive requests do not change.

## 0.13.0 - 2026-12-07

- OpenAPI 3.2: the `query` operation and the methods under `additionalOperations` (COPY, PURGE and the like) get requests, tests, coverage and `diff` entries, sent with their own method. A 3.2 document is read with its references resolved but is not validated against a schema (Swagger Parser has none for 3.2 yet), and `generate` says so in a warning. In Bruno output such a method is written as `http { method: QUERY ... }`.
- `--safe` now leaves out every method that may change data besides DELETE as well: only GET, HEAD, OPTIONS, TRACE, QUERY, SEARCH, PROPFIND and REPORT are kept next to POST, PUT and PATCH, so a COPY, MOVE or PURGE under `additionalOperations` is skipped and listed in the coverage as left out in safe mode.
- `--negative` adds three variants where the document allows them: a request without its required body (expects a 4xx), a body sent as `text/plain` when the operation does not accept it (expects 415) and, for methods that do not write (GET, HEAD, QUERY and the like), an `Accept` the operation cannot answer (expects 406). Swagger 2.0 `consumes` and `produces` count too. **Behaviour change:** a collection generated with `--negative` (or the Action's `negative: true`) now carries these requests, so a server that ignores `Content-Type` or `Accept` fails them; the earlier `#negative-<n>` item ids are kept. A plan in the config or from AI can ask for them as `missing_body`, `unsupported_content_type` and `unacceptable_accept`.

## 0.12.0 - 2026-11-26

- `generate --format v3` writes the collection as a Postman Collection v3 folder (the YAML files of Postman v12: `.resources/definition.yaml` and one `<name>.request.yaml` per request, in order), checked against the published v3.0.0 schema. Run it with the Postman CLI (`postman collection run <folder>`); Newman runs only v2.1, so `--run` with `--format v3` is refused. `--out` is then a folder (default `generated/api.collection`); writing again into a v3 folder replaces its request and definition files. The default output is still v2.1.

## 0.11.1 - 2026-11-17

- Dependencies: openai 7.47.0 and js-yaml 5.5.0 are now the lowest versions accepted, so a fresh install takes the current ones. Nothing in the generated collections changes.
- Releases are published to npm with provenance by the release tag (npm trusted publishing).

## 0.11.0 - 2026-10-28

- `generate --examples` (config `requestExamples: true`) sends every named example of a request body, not only the first: each further one gets its own request, `<request> (example: <summary or name>)`, with the same checks and the item id `op:<operationId>#example-<name>`, which `coverage --run` counts for the operation. Examples with only an `externalValue` are left out. Off by default, so existing collections do not change.
- Security: zod 4.6.7, undici 8.12.3 and fast-uri 3.1.9 (#42), for new advisories in the versions before them.

## 0.10.0 - 2026-10-21

- Check the response headers the spec declares (`responses.<code>.headers`). A header marked `required: true` must be present, and a header that is sent must match its schema (type, `enum`, `pattern`, bounds), its text read as the declared type first. An optional header that is not sent gets no test, `format` is not checked on headers, and `Content-Type` entries are ignored. Swagger 2.0 headers are checked when sent, split by `collectionFormat`. Negative variants check the headers of the error response they provoke, and the Bruno and k6 outputs run the same checks. On by default; `responseHeaderAssertions: false` in the configuration turns it off.
- `diff` compares response headers: a removed header, one no longer required or a changed type is breaking; an added header, one that became required or a new enum value is not. Header names compare without regard to case.
- Add `openapi-postman coverage --run <newman.json> --coverage <file>`: joins the Newman JSON report of a run with the coverage report of `generate --coverage` and says, for every documented operation, whether the run passed it, failed it, did not run it or left it out, and for every documented response whether it was received on a passing request, only on failing ones, only planned, or has no test. It also lists status codes the spec does not list, requests outside the spec (setup, teardown, token, polls) and the failed checks. Output is text, `--format markdown` or `--format json`, and `--out` writes the JSON; it exits with 0 whatever the run's result. Library users get `runCoverage`, `formatRunCoverage` and `formatRunCoverageMarkdown`.
- The GitHub Action adds the run coverage to the job summary when Newman ran and exposes the file as the `run-coverage` output; the step still fails when an assertion fails.
- Generated requests now carry an item id (`op:<operationId>`, with `#negative-<n>` for negative variants), which Newman copies into its report. A collection generated by an older version has no ids, so `coverage --run` counts its requests as extra and says to regenerate.

## 0.9.0 - 2026-10-13

- Add a tag filter. `generate --tag <names>` keeps the operations that carry one of the tags and `--exclude-tag <names>` leaves out the ones that do; both take a comma-separated list, may be repeated, compare names without regard to case, and know the untagged operations as `Default`. `includeTags` and `excludeTags` in the project configuration do the same, and a flag adds to them. A tag that no operation carries is reported as a warning. Setup and teardown requests are not filtered.
- Add a coverage report. `generate` now prints how many operations of the document have a request and how many of their documented responses a generated request expects, with the operations it left out and why (disabled in the config, the tag filter, safe mode); `--coverage <file>` writes the whole report as JSON, every operation with its documented and covered responses. It describes the collection, not a run: a response counts when a request is written to expect it. `OpenApiPostmanGenerator.getCoverage()` returns the same report to library users.
- Add the OAuth2 client credentials flow. With `--oauth-token` (or `oauthClientCredentials: true` in the configuration), the collection starts with one request per security scheme that has that flow (`flows.clientCredentials` in OpenAPI 3, `flow: application` in Swagger 2.0): it posts the client id and secret of the environment to the token endpoint and keeps the access token where the other requests read it. The environment gains `<scheme>_clientId`, `<scheme>_clientSecret` and `<scheme>_tokenUrl`. Without the option nothing changes: the token stays a value to supply.
- Add a GitHub Action (`action.yml`): it generates the collection, writes the coverage to the job summary, runs the tests with Newman and fails the job when an assertion fails.

## 0.8.0 - 2026-10-10

- Add Bruno and k6 output. `generate --bruno <directory>` and `--k6 <file>` write the tests as a Bruno collection folder and as a k6 script next to the Postman files, and `openapi-postman convert --collection <file> [--environment <file>]` does the same for a collection generated earlier. Requests, headers, bodies, authentication and variables are native to each tool; the test scripts are the collection's own, run on a small stand-in for the part of Postman's `pm` object they use, so status and response-time checks, schema assertions, identifier capture, setup and teardown, and async job polling behave as they do in Postman. In k6 every test is a check and a threshold fails the run when one fails. Schema assertions in these two outputs use a built-in validator for the keywords the generator emits; other keywords are ignored. Also exported as `toBrunoCollection` and `toK6Script`.

## 0.7.0 - 2026-10-08

- Add `openapi-postman diff --old <spec> --new <spec>`: lists what changed between two versions of an API description and marks the changes that can break an existing client (a removed operation or success response, a new required parameter or property, a removed response property, a changed type, a removed request enum value, newly required credentials). It exits 1 when a breaking change is found unless `--allow-breaking` is given, and `--format json` prints the list for other tools. Swagger 2.0 and OpenAPI 3.x documents can be compared with each other. Also exported as `diffSpecs` and `formatSpecDiff`.

## 0.6.0 - 2026-09-29

- Add `setup` and `teardown` requests to the project config for seed data and cleanup. They run in `Setup` and `Teardown` folders, are kept in safe mode, support `expectStatus` and JSONPath `extract`, and send no API credentials unless `inheritAuth: true`.
- Add `asyncOperations`: a `Poll: <operationId>` request follows the operation and polls its 2xx `Location` header (resolved against the request URL) or a fixed `statusUrl` until a success or failure value, with `intervalMs` and `maxAttempts`. It reuses the operation's credentials unless `inheritAuth: false`.
- Add a repeatable `--env-var KEY=VALUE` option to `run` and `generate --run` for runtime values such as OTPs; values are masked in error messages.
- Fix identifiers captured by `variableMappings` (including a login token mapped to `bearerAuth_token`) being hidden by placeholders in the generated environment file when running with `--environment`.
- `PostmanUrl.path` is now optional in the TypeScript declarations.

## 0.5.0 - 2026-09-24

- Require Node.js 22 or newer; Node.js 20 reached end of life on 2026-04-30. CI tests Node.js 22 and 24.
- Update dependencies within their ranges: `@apidevtools/swagger-parser` 13.1.0, `openai` 7.23.0, `zod` 4.6.5, `js-yaml` 5.4.2, and lint tooling.

- Keep response schema assertions valid for Newman/Ajv: drop OpenAPI-only formats such as `int64` and `double`, convert OAS 3.0 boolean `exclusiveMinimum`/`exclusiveMaximum`, and allow `null` in nullable enums. Previously these schemas failed every matching response.
- Generate boundary negatives only for violable bounds (`minLength: 0` no longer sends a valid empty string) and honor exclusive bounds.
- Send the declared response media type in `Accept` for requests with a body.
- Reject, instead of crashing, when an AI command exits before reading its prompt, so fallback providers still run.
- `runCollection` reports missing input files as a rejected promise.

## 0.4.0 - 2026-09-22

- Generate and validate examples against supported schema constraints; invalid defaults, contradictory compositions, and unsupported synthesis now fail explicitly. Provide valid explicit examples for unsupported synthesis.
- Remove write-only fields and their requirements from response assertions, including referenced and composed schemas.
- Preserve configured authentication values while marking environment variables secret.
- Verify the packed npm artifact by installing it in a clean consumer and exercising CLI, library exports, and TypeScript declarations.

- Preserved configured/AI workflow order across tags and applied response mappings to target path, query, header, and top-level body fields.
- Added array/bracket JSONPath extraction and support for mapping sources using any HTTP method.
- Applied AI-planned negative scenarios and changed boundary negatives to genuinely out-of-range values.
- Added strict Zod validation for project configuration, named environment profiles, iteration data, runner timeouts, and `generate --run --bail` support.
- Added OpenAPI `2XX` responses, named parameter examples, repeated query parameters, API-key cookies, combined security handling, and more JSON Schema keywords.
- Prevented stale Newman reports from masking failed invocations, closed stdin for Windows npm PowerShell shims, and added request-level HTML reporting.
- Replaced the synthetic runner check with a real local HTTP/Newman end-to-end test and expanded regression coverage.
- Updated the OpenAI SDK and Node.js type definitions without adding Newman's vulnerable legacy dependency tree to the published package.

## 0.3.1 - 2026-09-08

- Fixed `openapi-postman run` crashing with `EINVAL` on Windows: `execFile()` cannot spawn a `.cmd` file directly without `shell: true`, so newman is now launched through the same safe Windows shim resolution used by the AI CLI providers.
- Added Windows-specific test coverage (`resolveWindowsCommand`, an end-to-end `runCollection()` run) and added `windows-latest` to the CI matrix so this class of bug is caught automatically going forward.
- Replaced untyped `Record<string, unknown>` casts on generated Postman requests with proper `PostmanRequest`/`PostmanHeader`/`PostmanBody` types.
- Deduplicated negative-test-variant generation and security-scheme classification in `OpenApiPostmanGenerator`, and extracted pure helpers (`exampleFor`, `toJsonSchema`, `classifySecurityScheme`) into `src/generator/`.
- Deduplicated the CLI AI provider executor/unwrap logic shared by the Claude and Antigravity providers.

## 0.3.0 - 2026-09-08

- Replaced the OpenAI-only planner integration with a provider-neutral contract and registry.
- Added Codex, Claude Code, Antigravity, OpenAI SDK, and safe custom-command adapters.
- Added provider fallback, timeouts, output limits, shared schema validation, and read-only planning prompts.
- Added provider tests and configuration examples for account-based CLI authentication.

## 0.2.0 - 2026-09-08

- Added status-specific and media-type-aware response validation.
- Added multipart, cookie, parameter serialization, negative tests, boundary tests, and safe mode.
- Added operation ordering, variable mappings, YAML configuration, and an optional structured AI planner.
- Added a Newman runner with JSON, JUnit, and HTML reports.
- Added end-to-end tests, CI, package metadata, and English documentation.
