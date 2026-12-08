#!/usr/bin/env node
import * as fs from 'fs';
import * as path from 'path';
import { planWithProviders } from './ai';
import { loadProjectConfig } from './config';
import { diffSpecs, formatSpecDiff } from './diff';
import { toBrunoCollection } from './exporters/bruno';
import { toHurlFiles } from './exporters/hurl';
import { toK6Script } from './exporters/k6';
import { toPostmanV3Environment, toPostmanV3Files } from './exporters/postman-v3';
import { OpenApiPostmanGenerator } from './generator';
import { formatRunCoverage, formatRunCoverageMarkdown, runCoverage } from './run-coverage';
import { runCollection } from './runner';
import { loadSpec } from './spec';
import { AgentPlan, CoverageReport, OpenApiSpec, PostmanCollection, PostmanEnvironment, PostmanItem, ProjectConfig } from './types';

type Flags = Record<string, string | boolean | string[]>;

const BOOLEAN_FLAGS = new Set(['negative', 'examples', 'safe', 'ai', 'run', 'bail', 'help', 'allow-breaking', 'oauth-token']);
const REPEATABLE_FLAGS = new Set(['env-var', 'tag', 'exclude-tag']);
const GENERATE_FLAGS = new Set(['tag', 'exclude-tag', 'coverage', 'oauth-token', 'spec', 'out', 'env', 'config', 'profile', 'base-url', 'response-time', 'negative', 'examples', 'safe', 'ai', 'ai-provider', 'ai-fallback', 'ai-timeout', 'ai-max-output', 'model', 'plan-out', 'run', 'report-dir', 'iteration-data', 'run-timeout', 'bail', 'env-var', 'bruno', 'k6', 'hurl', 'format']);
const CONVERT_FLAGS = new Set(['collection', 'environment', 'bruno', 'k6', 'hurl']);
const DIFF_FLAGS = new Set(['old', 'new', 'format', 'allow-breaking']);
const RUN_FLAGS = new Set(['collection', 'environment', 'report-dir', 'iteration-data', 'run-timeout', 'bail', 'env-var']);
const COVERAGE_FLAGS = new Set(['run', 'coverage', 'out', 'format']);

function printUsage(exitCode = 1): never {
  console.error(`OpenAPI Postman Test Generator

Usage:
  openapi-postman generate --spec <file-or-url> [options]
  openapi-postman run --collection <file> [options]
  openapi-postman diff --old <file-or-url> --new <file-or-url> [options]
  openapi-postman coverage --run <newman.json> --coverage <file> [options]
  openapi-postman convert --collection <file> [--environment <file>] --bruno <dir> | --k6 <file> | --hurl <dir>

Generate options:
  --out <file>             Collection output (default: generated/api.collection.json, or the
                           folder generated/api.collection with --format v3)
  --format <v2.1|v3>       Postman collection format (default: v2.1). v3 writes the YAML
                           collection folder of Postman v12, run by the Postman CLI, not Newman
  --env <file>             Environment output (default: generated/api.environment.json)
  --config <file>          YAML/JSON project configuration
  --profile <name>         Apply a named environment profile from the config
  --base-url <url>         Override the server URL
  --response-time <ms>     Response-time assertion threshold
  --negative               Generate negative test variants
  --examples               One request per named request-body example (the first is always sent)
  --safe                   Skip DELETE operations
  --tag <names>            Only the operations with one of these tags (repeatable, or
                           comma-separated; "Default" names the untagged ones)
  --exclude-tag <names>    Leave out the operations with one of these tags
  --oauth-token            Start by fetching an OAuth2 client credentials token
  --coverage <file>        Write which operations and documented responses have a test
  --ai                     Use an AI provider to plan workflows and variable mappings
  --ai-provider <name>     Provider: openai, codex, claude, antigravity, or configured command
  --ai-fallback <names>    Comma-separated fallback providers
  --ai-timeout <ms>        Timeout for each provider (default: 120000)
  --ai-max-output <bytes>  Maximum provider output (default: 1048576)
  --model <model>          Optional provider-specific model override
  --plan-out <file>        Save the structured AI plan
  --run                    Run the generated collection immediately
  --bruno <directory>      Also write the tests as a Bruno collection folder
  --k6 <file>              Also write the tests as a k6 script
  --hurl <directory>       Also write the tests as Hurl files with a vars.env

Run options:
  --environment <file>     Postman environment file
  --iteration-data <file>  JSON or CSV data file for data-driven runs
  --run-timeout <ms>       Maximum total Newman runtime (default: 300000)
  --report-dir <directory> Report output directory (default: generated/reports)
  --bail                   Stop after the first failure
  --env-var <key=value>    Runtime variable such as an OTP (repeatable)

Convert options (a generated collection to another tool's format):
  --collection <file>      Postman collection written by generate
  --environment <file>     Postman environment written by generate
  --bruno <directory>      Bruno collection folder to write
  --k6 <file>              k6 script to write
  --hurl <directory>       Hurl files to write (and vars.env for --variables-file)

Diff options:
  --format <text|json>     Output format (default: text)
  --allow-breaking         Exit 0 even when breaking changes are found

Coverage options (what a run exercised of the document):
  --run <file>             Newman JSON report of the run (newman.json in the report directory)
  --coverage <file>        Coverage report written by generate --coverage
  --out <file>             Also write the run coverage as JSON
  --format <text|markdown|json>  Output format (default: text)`);
  process.exit(exitCode);
}

/** `valued` names flags that take a value in this command although they are boolean in others. */
function parseFlags(args: string[], valued = new Set<string>()): Flags {
  const flags: Flags = {};
  for (let index = 0; index < args.length; index++) {
    const token = args[index];
    if (!token.startsWith('--')) throw new Error(`Unexpected argument: ${token}`);
    const key = token.slice(2);
    if (BOOLEAN_FLAGS.has(key) && !valued.has(key)) { flags[key] = true; continue; }
    const next = args[index + 1];
    if (!next || next.startsWith('--')) throw new Error(`--${key} requires a value`);
    else if (REPEATABLE_FLAGS.has(key)) { flags[key] = [...(flags[key] as string[] | undefined || []), next]; index++; }
    else { flags[key] = next; index++; }
  }
  return flags;
}

function validateFlags(flags: Flags, allowed: Set<string>): void {
  const unknown = Object.keys(flags).filter(key => !allowed.has(key));
  if (unknown.length) throw new Error(`Unknown option(s): ${unknown.map(key => `--${key}`).join(', ')}`);
}

function stringFlag(flags: Flags, key: string): string | undefined {
  const value = flags[key];
  return typeof value === 'string' ? value : undefined;
}

function envVarsFlag(flags: Flags): Record<string, string> | undefined {
  const values = flags['env-var'];
  if (!Array.isArray(values)) return undefined;
  return Object.fromEntries(values.map(value => {
    const separator = value.indexOf('=');
    if (separator <= 0) throw new Error(`--env-var must be KEY=VALUE: ${value}`);
    return [value.slice(0, separator), value.slice(separator + 1)];
  }));
}

/** A repeatable flag whose values may also be comma-separated: --tag a,b --tag c. */
function listFlag(flags: Flags, key: string): string[] {
  const values = flags[key];
  return (Array.isArray(values) ? values : []).flatMap(value => value.split(',')).map(value => value.trim()).filter(Boolean);
}

const SKIP_REASON_TEXT = { disabled: 'disabled in the config', 'tag filter': 'by the tag filter', 'safe mode': 'in safe mode' } as const;

/** The lines `generate` prints about what the collection covers of the document. */
function coverageLines(coverage: CoverageReport, negative: boolean): string[] {
  const { operations, responses } = coverage;
  const reasons = (Object.keys(SKIP_REASON_TEXT) as Array<keyof typeof SKIP_REASON_TEXT>)
    .map(reason => ({ reason, count: operations.skipped.filter(entry => entry.reason === reason).length }))
    .filter(item => item.count)
    .map(item => `${item.count} ${SKIP_REASON_TEXT[item.reason]}`);
  const leftOut = operations.skipped.length
    ? ` (${operations.skipped.length} operation${operations.skipped.length === 1 ? '' : 's'} left out: ${reasons.join(', ')})`
    : '';
  const lines = [`Coverage:     ${operations.covered}/${operations.total} operations, ${responses.covered}/${responses.total} documented responses${leftOut}`];
  const errors = responses.uncovered.filter(entry => /^[45]/.test(entry.status)).length;
  const count = (n: number, noun: string): string => `${n} documented ${noun}${n === 1 ? ' has' : 's have'} no test`;
  if (errors && !negative) lines.push(`Uncovered:    ${count(errors, 'error response')}; --negative generates them where it can`);
  else if (responses.uncovered.length) lines.push(`Uncovered:    ${count(responses.uncovered.length, 'response')}; --coverage <file> lists them`);
  return lines;
}

function numberFlag(flags: Flags, key: string): number | undefined {
  const raw = stringFlag(flags, key);
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`--${key} must be a positive number`);
  return value;
}

async function generate(flags: Flags): Promise<{ collection: string; environment: string }> {
  validateFlags(flags, GENERATE_FLAGS);
  const specLocation = stringFlag(flags, 'spec');
  if (!specLocation) throw new Error('--spec is required');
  const format = stringFlag(flags, 'format') || 'v2.1';
  if (format !== 'v2.1' && format !== 'v3') throw new Error('--format must be v2.1 or v3');
  if (format === 'v3' && flags.run) throw new Error('--run uses Newman, which runs only v2.1 collections; run a v3 folder with the Postman CLI: postman collection run <folder>');
  if (flags['env-var'] !== undefined && !flags.run) throw new Error('--env-var requires --run when generating');
  envVarsFlag(flags);
  const config = loadProjectConfig(stringFlag(flags, 'config'));
  const profileName = stringFlag(flags, 'profile');
  const profile = profileName ? config.profiles?.[profileName] : undefined;
  if (profileName && !profile) throw new Error(`Unknown config profile: ${profileName}`);
  const { spec, warnings: specWarnings } = await loadSpec<OpenApiSpec>(specLocation);
  for (const warning of specWarnings) console.warn(`Warning: ${warning}`);
  let agentPlan: AgentPlan | undefined;
  if (flags.ai) {
    const aiConfig = config.ai || {};
    const provider = stringFlag(flags, 'ai-provider') || aiConfig.provider || 'openai';
    const fallback = stringFlag(flags, 'ai-fallback')?.split(',').map(value => value.trim()).filter(Boolean) || aiConfig.fallback;
    const result = await planWithProviders(spec, {
      provider,
      fallback,
      model: stringFlag(flags, 'model') || aiConfig.model || process.env.AI_MODEL || process.env.OPENAI_MODEL,
      timeoutMs: numberFlag(flags, 'ai-timeout') || aiConfig.timeoutMs,
      maxOutputBytes: numberFlag(flags, 'ai-max-output') || aiConfig.maxOutputBytes,
      providers: aiConfig.providers,
    });
    agentPlan = result.plan;
    const planPath = path.resolve(stringFlag(flags, 'plan-out') || 'generated/agent-plan.json');
    fs.mkdirSync(path.dirname(planPath), { recursive: true });
    fs.writeFileSync(planPath, `${JSON.stringify(agentPlan, null, 2)}\n`, 'utf8');
    console.log(`AI provider:  ${result.provider}`);
    console.log(`AI plan:      ${planPath}`);
    for (const failure of result.failedProviders) console.warn(`Warning: AI provider ${failure.provider} failed: ${failure.error}`);
  }
  const merged: ProjectConfig = {
    ...config,
    baseUrl: stringFlag(flags, 'base-url') || profile?.baseUrl || config.baseUrl,
    responseTimeMs: numberFlag(flags, 'response-time') || config.responseTimeMs,
    safeMode: Boolean(flags.safe) || config.safeMode,
    includeNegative: Boolean(flags.negative) || config.includeNegative || Boolean(agentPlan?.negativeScenarios.length),
    requestExamples: Boolean(flags.examples) || config.requestExamples,
    variables: { ...(config.variables || {}), ...(profile?.variables || {}) },
    operationOrder: agentPlan?.operationOrder || config.operationOrder,
    variableMappings: agentPlan?.variableMappings || config.variableMappings,
    negativeScenarios: agentPlan?.negativeScenarios || config.negativeScenarios,
    // a flag adds to what the config lists: the file holds the usual choice, the flag one run's
    includeTags: [...(config.includeTags || []), ...listFlag(flags, 'tag')],
    excludeTags: [...(config.excludeTags || []), ...listFlag(flags, 'exclude-tag')],
    oauthClientCredentials: Boolean(flags['oauth-token']) || config.oauthClientCredentials,
  };
  const generator = new OpenApiPostmanGenerator(spec, merged);
  const collection = generator.generate();
  const environment = generator.generateEnvironment(profile?.environmentName);
  const collectionPath = path.resolve(stringFlag(flags, 'out') || (format === 'v3' ? 'generated/api.collection' : 'generated/api.collection.json'));
  const environmentPath = path.resolve(stringFlag(flags, 'env') || 'generated/api.environment.json');
  fs.mkdirSync(path.dirname(environmentPath), { recursive: true });
  let collectionNote = '';
  if (format === 'v3') collectionNote = ` (Postman Collection v3, ${writePostmanV3(collectionPath, collection)} files)`;
  else {
    fs.mkdirSync(path.dirname(collectionPath), { recursive: true });
    fs.writeFileSync(collectionPath, `${JSON.stringify(collection, null, 2)}\n`, 'utf8');
  }
  const environmentOutput = format === 'v3' ? toPostmanV3Environment(environment) : environment;
  fs.writeFileSync(environmentPath, `${JSON.stringify(environmentOutput, null, 2)}\n`, 'utf8');
  console.log(`Generated ${countRequests(collection.item)} requests`);
  console.log(`Collection:   ${collectionPath}${collectionNote}`);
  console.log(`Environment:  ${environmentPath}`);
  const coverage = generator.getCoverage();
  for (const line of coverageLines(coverage, Boolean(merged.includeNegative))) console.log(line);
  const coverageFile = stringFlag(flags, 'coverage');
  if (coverageFile) {
    const target = path.resolve(coverageFile);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `${JSON.stringify(coverage, null, 2)}\n`, 'utf8');
    console.log(`Coverage file: ${target}`);
  }
  writeOtherFormats(flags, collection, environment);
  for (const warning of [...(agentPlan?.warnings || []), ...generator.getWarnings()]) console.warn(`Warning: ${warning}`);
  return { collection: collectionPath, environment: environmentPath };
}

/** The request and definition files of a v3 collection; a renamed request must not be left to run. */
function isPostmanV3File(directory: string, name: string): boolean {
  return /\.request\.ya?ml$/i.test(name) || (name === 'definition.yaml' && path.basename(directory) === '.resources');
}

/** Removes the requests and definitions of the collection, then every folder left empty; other files stay. */
function clearPostmanV3(directory: string): void {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      clearPostmanV3(target);
      if (!fs.readdirSync(target).length) fs.rmdirSync(target);
    } else if (isPostmanV3File(directory, entry.name)) fs.rmSync(target);
  }
}

/** Writes the collection as a v3 folder and returns how many files it holds. */
function writePostmanV3(directory: string, collection: PostmanCollection): number {
  if (fs.existsSync(directory)) {
    if (!fs.statSync(directory).isDirectory()) throw new Error(`--format v3 writes a folder, and ${directory} is a file`);
    if (fs.readdirSync(directory).length) {
      if (!fs.existsSync(path.join(directory, '.resources', 'definition.yaml'))) {
        throw new Error(`${directory} is not empty and is not a Postman v3 collection folder; give --out a new or empty folder`);
      }
      clearPostmanV3(directory);
    }
  }
  const files = toPostmanV3Files(collection);
  for (const file of files) {
    const target = path.join(directory, file.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, file.content, 'utf8');
  }
  return files.length;
}

/** Writes the Bruno folder, the k6 script and the Hurl files when their flags are given. */
function writeOtherFormats(flags: Flags, collection: PostmanCollection, environment?: PostmanEnvironment): void {
  const brunoDirectory = stringFlag(flags, 'bruno');
  if (brunoDirectory) {
    const directory = path.resolve(brunoDirectory);
    const files = toBrunoCollection(collection, environment);
    for (const file of files) {
      const target = path.join(directory, file.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, file.content, 'utf8');
    }
    console.log(`Bruno:        ${directory} (${files.length} files)`);
  }
  const k6File = stringFlag(flags, 'k6');
  if (k6File) {
    const target = path.resolve(k6File);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, toK6Script(collection, environment, { fileName: path.basename(target) }), 'utf8');
    console.log(`k6:           ${target}`);
  }
  const hurlDirectory = stringFlag(flags, 'hurl');
  if (hurlDirectory) {
    const directory = path.resolve(hurlDirectory);
    const files = toHurlFiles(collection, environment);
    fs.mkdirSync(directory, { recursive: true });
    for (const file of files) fs.writeFileSync(path.join(directory, file.path), file.content, 'utf8');
    console.log(`Hurl:         ${directory} (${files.length} files)`);
  }
}

function readJsonFile<T>(file: string, label: string): T {
  const resolved = path.resolve(file);
  if (!fs.existsSync(resolved)) throw new Error(`${label} file not found: ${resolved}`);
  try {
    return JSON.parse(fs.readFileSync(resolved, 'utf8')) as T;
  } catch (error) {
    // The ES2020 library has no `cause` option on the Error constructor.
    const failure: Error & { cause?: unknown } = new Error(`${label} file is not valid JSON: ${resolved} (${error instanceof Error ? error.message : String(error)})`);
    failure.cause = error;
    throw failure;
  }
}

function convert(flags: Flags): void {
  validateFlags(flags, CONVERT_FLAGS);
  const collectionFile = stringFlag(flags, 'collection');
  if (!collectionFile) throw new Error('--collection is required');
  if (!stringFlag(flags, 'bruno') && !stringFlag(flags, 'k6') && !stringFlag(flags, 'hurl')) {
    throw new Error('Give --bruno <directory>, --k6 <file>, --hurl <directory>, or several');
  }
  const collection = readJsonFile<PostmanCollection>(collectionFile, 'Collection');
  if (!Array.isArray(collection.item) || !collection.info?.name) throw new Error(`Not a Postman collection: ${path.resolve(collectionFile)}`);
  const environmentFile = stringFlag(flags, 'environment');
  const environment = environmentFile ? readJsonFile<PostmanEnvironment>(environmentFile, 'Environment') : undefined;
  writeOtherFormats(flags, collection, environment);
}

async function run(flags: Flags): Promise<void> {
  validateFlags(flags, RUN_FLAGS);
  const collection = stringFlag(flags, 'collection');
  if (!collection) throw new Error('--collection is required');
  const result = await runCollection({
    collection,
    environment: stringFlag(flags, 'environment'),
    reportDir: stringFlag(flags, 'report-dir') || 'generated/reports',
    iterationData: stringFlag(flags, 'iteration-data'),
    timeoutMs: numberFlag(flags, 'run-timeout'),
    bail: Boolean(flags.bail),
    envVars: envVarsFlag(flags),
  });
  console.log(`Completed ${result.requests} requests and ${result.assertions} assertions with ${result.failures} failure(s)`);
  if (result.failures) process.exitCode = 1;
}

async function diff(flags: Flags): Promise<void> {
  validateFlags(flags, DIFF_FLAGS);
  const oldLocation = stringFlag(flags, 'old');
  const newLocation = stringFlag(flags, 'new');
  if (!oldLocation || !newLocation) throw new Error('--old and --new are required');
  const format = stringFlag(flags, 'format') || 'text';
  if (format !== 'text' && format !== 'json') throw new Error('--format must be text or json');
  // loadSpec uses a parser instance per document: a shared one keeps the first document's references.
  const [oldSpec, newSpec] = [(await loadSpec(oldLocation)).spec, (await loadSpec(newLocation)).spec];
  const result = diffSpecs(oldSpec, newSpec);
  console.log(format === 'json' ? JSON.stringify(result, null, 2) : formatSpecDiff(result));
  // A non-zero exit lets a pipeline stop a release that would break clients.
  if (result.breaking && !flags['allow-breaking']) process.exitCode = 1;
}

/** Joins a Newman report with the coverage report: what of the document the run exercised and passed. */
function coverage(flags: Flags): void {
  // `--run` is a boolean for generate; here it names the report.
  validateFlags(flags, COVERAGE_FLAGS);
  const runFile = stringFlag(flags, 'run');
  const coverageFile = stringFlag(flags, 'coverage');
  if (!runFile || !coverageFile) throw new Error('--run <newman.json> and --coverage <file> are required');
  const format = stringFlag(flags, 'format') || 'text';
  if (!['text', 'markdown', 'json'].includes(format)) throw new Error('--format must be text, markdown or json');
  const report = runCoverage(readJsonFile<CoverageReport>(coverageFile, 'Coverage'), readJsonFile<unknown>(runFile, 'Newman report'));
  const outFile = stringFlag(flags, 'out');
  if (outFile) {
    const target = path.resolve(outFile);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }
  if (format === 'json') console.log(JSON.stringify(report, null, 2));
  else if (format === 'markdown') process.stdout.write(formatRunCoverageMarkdown(report));
  else {
    console.log(formatRunCoverage(report));
    if (outFile) console.log(`Run coverage: ${path.resolve(outFile)}`);
  }
}

function countRequests(items: PostmanItem[]): number {
  return items.reduce((total, item) => total + (item.request ? 1 : 0) + (item.item ? countRequests(item.item) : 0), 0);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (!args.length) return printUsage();
  if (args.includes('--help') || args.includes('-h')) return printUsage(0);
  const explicitCommand = ['generate', 'run', 'diff', 'convert', 'coverage'].includes(args[0]);
  const command = explicitCommand ? args.shift()! : 'generate';
  // Preserve compatibility with the original positional syntax.
  if (!explicitCommand && args[0] && !args[0].startsWith('--')) {
    const spec = args.shift()!;
    const out = args[0] && !args[0].startsWith('--') ? args.shift()! : undefined;
    args.unshift('--spec', spec);
    if (out) args.push('--out', out);
  }
  if (command === 'coverage') return coverage(parseFlags(args, new Set(['run'])));
  const flags = parseFlags(args);
  if (command === 'run') return run(flags);
  if (command === 'diff') return diff(flags);
  if (command === 'convert') return convert(flags);
  const generated = await generate(flags);
  if (flags.run) await run({
    collection: generated.collection,
    environment: generated.environment,
    'report-dir': stringFlag(flags, 'report-dir') || 'generated/reports',
    ...(stringFlag(flags, 'iteration-data') ? { 'iteration-data': stringFlag(flags, 'iteration-data')! } : {}),
    ...(stringFlag(flags, 'run-timeout') ? { 'run-timeout': stringFlag(flags, 'run-timeout')! } : {}),
    bail: Boolean(flags.bail),
    ...(Array.isArray(flags['env-var']) ? { 'env-var': flags['env-var'] } : {}),
  });
}

main().catch(error => { console.error(`Error: ${error instanceof Error ? error.message : String(error)}`); process.exit(1); });
