import { PostmanCollection, PostmanEnvironment } from '../types';
import { slug } from './bruno';
import { FlatRequest, flattenCollection, variableDefaults } from './flatten';

export interface HurlFile {
  /** Relative to the output folder. */
  path: string;
  content: string;
}

const VARIABLES_FILE = 'vars.env';
const SINGLE_FILE = 'api.hurl';
const TEMPLATE_PART = /(\{\{[^{}]+\}\})/;
/** How deep the asserts follow required properties into nested objects. */
const MAX_SCHEMA_DEPTH = 4;

/**
 * Hurl variable names start with a letter and hold letters, digits, `_` and `-`; a Postman name
 * outside that (`pet.id`) gets one new name, used in every file and in vars.env alike.
 */
class VariableNames {
  private readonly names = new Map<string, string>();
  private readonly taken = new Set<string>();

  constructor(known: string[]) {
    // Names Hurl takes as they are keep them, so a renamed one cannot take theirs.
    for (const name of known) if (VariableNames.valid(name)) this.get(name);
  }

  static valid(name: string): boolean {
    // The names of Hurl's functions cannot be variables.
    return /^[A-Za-z][A-Za-z0-9_-]*$/.test(name) && !['newUuid', 'newDate', 'getEnv'].includes(name);
  }

  get(raw: string): string {
    const name = raw.trim();
    const known = this.names.get(name);
    if (known) return known;
    let base = name.replace(/[^A-Za-z0-9_-]/g, '_');
    if (!VariableNames.valid(base)) base = `v${base}`;
    let candidate = base;
    for (let suffix = 2; this.taken.has(candidate); suffix++) candidate = `${base}_${suffix}`;
    this.names.set(name, candidate);
    this.taken.add(candidate);
    return candidate;
  }
}

/** Text with `{{variables}}`: the variables get their Hurl names, the rest is escaped by `escape`. */
function withTemplates(text: string, names: VariableNames, escape: (literal: string) => string): string {
  return text.split(TEMPLATE_PART)
    .map((part, index) => (index % 2 === 1 ? `{{${names.get(part.slice(2, -2))}}}` : escape(part)))
    .join('');
}

/** The value of a header, query entry or URL: `#` would start a comment and `\` an escape. */
function escapeValue(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/#/g, '\\#').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t');
}

/** A header name or a query, form or basic-auth key: other characters than these are escaped. */
function escapeKey(text: string): string {
  let out = '';
  for (const character of text) {
    if (/[A-Za-z0-9_\-.[\]@$]/.test(character)) out += character;
    else if (character === '#' || character === ':' || character === '\\') out += `\\${character}`;
    else out += `\\u{${character.codePointAt(0)!.toString(16)}}`;
  }
  return out;
}

function quoted(text: string): string {
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** The literal characters of a URL that are not sent as they are: spaces and anything not ASCII. */
function encodeUrlText(text: string): string {
  return text.replace(/[^\x21-\x7e]/g, character => encodeURIComponent(character));
}

function regexEscape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The JSON a generated script holds on one line as `const <name> = <json>;`. */
function scriptConstant<T>(lines: string[], name: string): T | undefined {
  const prefix = `const ${name} = `;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith(prefix) || !trimmed.endsWith(';')) continue;
    try {
      return JSON.parse(trimmed.slice(prefix.length, -1)) as T;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function scriptMatch(lines: string[], pattern: RegExp): RegExpMatchArray | null {
  for (const line of lines) {
    const match = line.match(pattern);
    if (match) return match;
  }
  return null;
}

interface ResponseDefinition { contentType?: string; schema?: Record<string, unknown> | null }
interface HeaderCheck { required?: boolean }
interface Extraction { variable: string; responseJsonPath: string }

/** The status line of an entry and the status asserts that go with it. */
interface Status {
  line: string;
  asserts: string[];
  comment?: string;
  /** The key the response definitions and headers are looked up by: "201", "2XX". */
  keys: string[];
  noContent: boolean;
}

function rangeKey(code: number): string {
  return `${String(code).charAt(0)}XX`;
}

function statusOf(test: string[], definitions: Record<string, ResponseDefinition> | undefined): Status {
  const list = scriptMatch(test, /pm\.expect\(pm\.response\.code\)\.to\.be\.oneOf\((\[[\d, ]*\])\)/);
  const codes: number[] = list ? JSON.parse(list[1]) : [];
  // One accepted code, or the first documented one of several: Hurl checks one exact status.
  if (codes.length === 1 || (codes.length > 1 && definitions && definitions[String(codes[0])])) {
    const code = codes[0];
    return { line: `HTTP ${code}`, asserts: [], keys: [String(code), rangeKey(code)], noContent: code === 204 };
  }
  if (codes.length > 1) {
    return {
      line: 'HTTP *',
      asserts: [`status >= ${Math.min(...codes)}`, `status <= ${Math.max(...codes)}`],
      comment: `# The Postman test accepts ${codes.join(', ')}`,
      keys: [], noContent: false,
    };
  }
  const range = scriptMatch(test, /pm\.expect\(pm\.response\.code\)\.to\.be\.within\((\d+), (\d+)\)/);
  if (range) {
    const [low, high] = [Number(range[1]), Number(range[2])];
    return { line: 'HTTP *', asserts: [`status >= ${low}`, `status < ${high + 1}`], keys: [rangeKey(low)], noContent: false };
  }
  return { line: 'HTTP *', asserts: [], keys: [], noContent: false };
}

/** The value under one of `keys`, compared without regard to case ("2XX", "2xx"), else `default`. */
function lookup<T>(record: Record<string, T> | undefined, keys: string[]): T | undefined {
  if (!record) return undefined;
  for (const key of [...keys, 'default']) {
    const found = Object.keys(record).find(candidate => candidate.toLowerCase() === key.toLowerCase());
    if (found) return record[found];
  }
  return undefined;
}

interface MergedSchema { types: string[]; properties: Record<string, Record<string, unknown>>; required: string[] }

/** The type, properties and required names of a schema with its allOf parts merged in. */
function mergeSchema(schema: Record<string, unknown>, depth = 0): MergedSchema {
  const merged: MergedSchema = {
    types: ([] as unknown[]).concat(schema.type ?? []).map(String),
    properties: { ...(schema.properties as MergedSchema['properties'] || {}) },
    required: Array.isArray(schema.required) ? schema.required.map(String) : [],
  };
  if (depth < 12 && Array.isArray(schema.allOf)) {
    for (const part of schema.allOf as Array<Record<string, unknown>>) {
      const child = mergeSchema(part, depth + 1);
      if (!merged.types.length) merged.types = child.types;
      Object.assign(merged.properties, child.properties);
      merged.required.push(...child.required.filter(name => !merged.required.includes(name)));
    }
  }
  if (!merged.types.length && Object.keys(merged.properties).length) merged.types = ['object'];
  return merged;
}

const TYPE_PREDICATES: Record<string, string> = {
  string: 'isString', integer: 'isInteger', number: 'isNumber', boolean: 'isBoolean', array: 'isCollection', object: 'isCollection',
};

/** A predicate for a schema of one type; none for a nullable or a mixed one. */
function typePredicate(types: string[]): string | undefined {
  return types.length === 1 ? TYPE_PREDICATES[types[0]] : undefined;
}

/** `$.name`, `$['odd-name']`, or undefined for a name a JSONPath in Hurl cannot hold safely. */
function childPath(parent: string, name: string): string | undefined {
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return `${parent}.${name}`;
  if (/['\\{}\n\r]/.test(name)) return undefined;
  return `${parent}['${name}']`;
}

/**
 * The checks of the response schema Hurl can make without a schema validator: the type of the
 * body, and that every required property is there with its type, followed into required objects.
 * Nothing inside arrays is checked, since an empty list is valid.
 */
function schemaAsserts(schema: Record<string, unknown>): string[] {
  const lines: string[] = [];
  const walk = (merged: MergedSchema, path: string, depth: number): void => {
    if (typePredicate(merged.types) !== 'isCollection' || merged.types[0] !== 'object' || depth >= MAX_SCHEMA_DEPTH) return;
    for (const name of merged.required) {
      const child = childPath(path, name);
      if (!child) continue;
      lines.push(`jsonpath ${quoted(child)} exists`);
      const property = merged.properties[name];
      if (!property) continue;
      const childSchema = mergeSchema(property);
      const predicate = typePredicate(childSchema.types);
      if (predicate) lines.push(`jsonpath ${quoted(child)} ${predicate}`);
      walk(childSchema, child, depth + 1);
    }
  };
  const root = mergeSchema(schema);
  const predicate = typePredicate(root.types);
  if (predicate) lines.push(`jsonpath "$" ${predicate}`);
  walk(root, '$', 0);
  return lines;
}

/** What the request's Postman test script checks and keeps, as Hurl captures and asserts. */
function responseSection(request: FlatRequest, names: VariableNames): { lines: string[]; captures: string[] } {
  const test = request.test;
  const definitions = scriptConstant<Record<string, ResponseDefinition>>(test, 'responseDefinitions');
  const status = statusOf(test, definitions);
  const asserts = [...status.asserts];
  const duration = scriptMatch(test, /pm\.expect\(pm\.response\.responseTime\)\.to\.be\.below\((\d+)\)/);
  if (duration) asserts.push(`duration < ${duration[1]}`);

  const definition = lookup(definitions, status.keys);
  const bodyAsserts: string[] = [];
  if (definition && !status.noContent) {
    if ((definition.contentType || '').includes('json')) {
      asserts.push('header "Content-Type" contains "json"');
      if (definition.schema) bodyAsserts.push(...schemaAsserts(definition.schema));
    } else if (definition.schema) bodyAsserts.push('body != ""');
  }
  const headers = lookup(scriptConstant<Record<string, Record<string, HeaderCheck>>>(test, 'responseHeaders'), status.keys);
  for (const [name, check] of Object.entries(headers || {})) {
    if (check.required) asserts.push(`header ${quoted(name)} exists`);
  }
  asserts.push(...bodyAsserts);

  const captures: string[] = [];
  // The generated script keeps `id` and `*Id` of a created resource for later requests. Hurl
  // fails an entry whose capture finds nothing, so only properties the schema requires (and the
  // asserts above check) are captured.
  const persistsIds = test.some(line => line.includes('.filter(k => k === "id" || /Id$/.test(k))'));
  if (persistsIds && definition?.schema && !status.noContent && (definition.contentType || '').includes('json')) {
    const root = mergeSchema(definition.schema);
    if (root.types.length === 1 && root.types[0] === 'object') {
      for (const name of root.required.filter(key => key === 'id' || /Id$/.test(key))) {
        const path = childPath('$', name);
        if (path) captures.push(`${names.get(name)}: jsonpath ${quoted(path)}`);
      }
    }
  }
  const extractions = [
    ...scriptConstant<Extraction[]>(test, 'mappings') || [],
    ...scriptConstant<Extraction[]>(test, 'extractions') || [],
  ];
  for (const { variable, responseJsonPath } of extractions) {
    captures.push(`${names.get(variable)}: jsonpath ${quoted(responseJsonPath)}`);
  }
  const statusUrl = scriptMatch(test, /setVariable\(("[^"]+"), require\("url"\)/);
  let captureComment: string | undefined;
  if (statusUrl) {
    captures.push(`${names.get(JSON.parse(statusUrl[1]))}: header "Location"`);
    captureComment = '# The status URL is the Location header as sent: a relative one is not resolved';
  }
  // A poll: the request is sent again until the job reports one of its success values.
  const successValues = scriptConstant<string[]>(test, 'successValues');
  const statusPath = scriptConstant<string>(test, 'statusPath');
  if (successValues?.length && statusPath) {
    asserts.push(`jsonpath ${quoted(statusPath)} matches ${quoted(`^(${successValues.map(regexEscape).join('|')})$`)}`);
  }

  const lines = [status.line];
  if (status.comment) lines.push(status.comment);
  if (captures.length) lines.push(...(captureComment ? [captureComment] : []), '[Captures]', ...captures);
  if (asserts.length) lines.push('[Asserts]', ...asserts);
  return { lines, captures: captures.map(line => line.slice(0, line.indexOf(':'))) };
}

/** `retry` and `retry-interval` for a poll, from its scripts. */
function pollOptions(request: FlatRequest): string[] {
  const attempts = scriptMatch(request.test, /\} else if \(attempts < (\d+)\) \{/);
  if (!attempts || !scriptConstant<string[]>(request.test, 'successValues')) return [];
  const interval = scriptMatch(request.prerequest, /setTimeout\(function \(\) \{\}, (\d+)\);/);
  return [`retry: ${Math.max(Number(attempts[1]) - 1, 0)}`, ...(interval ? [`retry-interval: ${interval[1]}`] : [])];
}

function bodyLines(request: FlatRequest, names: VariableNames): string[] {
  const body = request.body;
  if (!body || body.mode !== 'raw' || body.raw === '') return [];
  const trimmed = body.raw.trim();
  // A JSON object or array is a body of its own in Hurl, `{{variables}}` included.
  if (body.language === 'json' && (trimmed.startsWith('{') || trimmed.startsWith('['))) {
    return withTemplates(trimmed, names, literal => literal).split('\n');
  }
  if (!/[\r\n]/.test(body.raw)) {
    return [`\`${withTemplates(body.raw, names, literal => literal.replace(/[\\`#]/g, '\\$&'))}\``];
  }
  // Hurl takes a multiline string as it is written, without escapes, and ends it with a line break.
  // Text holding the closing fence itself is sent as base64 instead (its variables then stay as written).
  if (body.raw.includes('```')) return [`base64,${Buffer.from(body.raw, 'utf8').toString('base64')};`];
  return ['```', ...withTemplates(body.raw, names, literal => literal).split(/\r?\n/), '```'];
}

function keyValues(section: string, entries: Array<[string, string]>, names: VariableNames): string[] {
  if (!entries.length) return [];
  return [section, ...entries.map(([key, value]) => `${withTemplates(key, names, escapeKey)}: ${withTemplates(value, names, escapeValue)}`)];
}

function entry(request: FlatRequest, names: VariableNames): { text: string; captures: string[] } {
  const value = (text: string): string => withTemplates(text, names, escapeValue);
  const multipart = request.body?.mode === 'formdata';
  // Hurl writes the multipart Content-Type itself: it carries the boundary.
  const headers = request.headers.filter(([key]) => !(multipart && key.toLowerCase() === 'content-type'));
  const lines = [
    `# ${request.name.replace(/\s+/g, ' ')}`,
    `${request.method} ${withTemplates(request.url, names, literal => escapeValue(encodeUrlText(literal)))}`,
    ...headers.map(([key, text]) => `${withTemplates(key, names, escapeKey)}: ${value(text)}`),
  ];
  const hasAuthorization = headers.some(([key]) => key.toLowerCase() === 'authorization');
  if (request.auth?.type === 'bearer' && !hasAuthorization) lines.push(`Authorization: Bearer ${value(request.auth.token)}`);
  const options = pollOptions(request);
  // Basic credentials as the `user` option (curl's --user): it takes variables in both parts.
  if (request.auth?.type === 'basic' && !hasAuthorization) options.push(`user: ${value(request.auth.username)}:${value(request.auth.password)}`);
  if (options.length) lines.push('[Options]', ...options);
  lines.push(...keyValues('[QueryStringParams]', request.query, names));
  if (request.body?.mode === 'urlencoded') lines.push(...keyValues('[FormParams]', request.body.fields, names));
  if (request.body?.mode === 'formdata') lines.push(...keyValues('[MultipartFormData]', request.body.fields, names));
  lines.push(...bodyLines(request, names));
  const response = responseSection(request, names);
  lines.push('', ...response.lines);
  return { text: lines.join('\n'), captures: response.captures };
}

/**
 * A value for the variables file, which reads `true`, `null` or `1.50` as a boolean, null or
 * number; those are quoted when the number would not be written back the same, so `007` stays `007`.
 */
function variableValue(text: string): string {
  const value = text.replace(/\r?\n/g, ' ');
  const typed = value === '' || /^(true|false|null|[+-]?(inf|infinity|nan))$/i.test(value)
    || (value.trim() !== '' && !Number.isNaN(Number(value)) && String(Number(value)) !== value);
  return typed || value.startsWith('"') ? `"${value}"` : value;
}

function variablesUsed(text: string): string[] {
  return [...text.matchAll(/\{\{([^{}]+)\}\}/g)].map(match => match[1].trim());
}

/**
 * Writes the collection as Hurl files (https://hurl.dev) and a `vars.env` for
 * `hurl --test --variables-file vars.env *.hurl`: one file per folder of the collection (a tag),
 * or a single `api.hurl` when it is a workflow, since a value captured in one Hurl file does not
 * reach another. Each request is an entry with its headers, credentials and body; its asserts
 * are those of the Postman test: the status, the response time, a JSON Content-Type, required
 * response headers, and the required properties of the response schema with their types.
 */
export function toHurlFiles(collection: PostmanCollection, environment?: PostmanEnvironment): HurlFile[] {
  const requests = flattenCollection(collection);
  const defaults = variableDefaults(collection, environment);
  const names = new VariableNames([
    ...Object.keys(defaults),
    ...requests.flatMap(request => variablesUsed(JSON.stringify([request.url, request.query, request.headers, request.auth, request.body]))),
  ]);
  const entries = requests.map(request => ({ request, ...entry(request, names) }));

  // Folders in the order they first appear; loose requests mean a set order across folders.
  const groups = new Map<string, typeof entries>();
  for (const item of entries) {
    const key = item.request.folder[0] ?? '';
    groups.set(key, [...(groups.get(key) || []), item]);
  }
  const capturedIn = new Map<string, string>();
  for (const [key, items] of groups) for (const item of items) for (const name of item.captures) capturedIn.set(name, key);
  const crossesFiles = [...groups].some(([key, items]) => items.some(item => variablesUsed(item.text)
    .some(name => capturedIn.has(name) && capturedIn.get(name) !== key)));
  // Setup and teardown run before and after everything else, which separate files would not.
  const workflowFolders = requests.some(request => request.folder.length === 1 && ['Setup', 'Teardown'].includes(request.folder[0]));
  const single = groups.has('') || crossesFiles || workflowFolders;

  const files: HurlFile[] = [];
  const write = (fileName: string, items: typeof entries): void => {
    const header = [
      `# ${collection.info.name}`,
      '#',
      '# Generated by openapi-postman-test-generator. Run it with:',
      `#   hurl --test --variables-file ${VARIABLES_FILE} ${fileName}`,
    ];
    files.push({ path: fileName, content: `${[header.join('\n'), ...items.map(item => item.text)].join('\n\n')}\n` });
  };
  if (single) write(SINGLE_FILE, entries);
  else {
    let number = 0;
    for (const [folder, items] of groups) write(`${String(++number).padStart(2, '0')}-${slug(folder)}.hurl`, items);
  }

  const values = new Map<string, string>();
  // The secrets of the environment (credentials) are never written out, not even when filled in:
  // they are listed for --secret, which may not name a variable the file defines too.
  const secretKeys = new Set((environment?.values || []).filter(entry => entry.enabled && entry.type === 'secret').map(entry => entry.key));
  const secrets = new Set<string>();
  for (const [key, text] of Object.entries(defaults)) {
    if (secretKeys.has(key)) secrets.add(names.get(key));
    else values.set(names.get(key), variableValue(String(text)));
  }
  const captured = new Set(entries.flatMap(item => item.captures));
  // Hurl stops at a variable it does not know, where Postman would send the placeholder.
  for (const name of entries.flatMap(item => variablesUsed(item.text))) {
    if (!values.has(name) && !secrets.has(name) && !captured.has(name)) values.set(name, variableValue(''));
  }
  const lines = [
    `# Variables of ${collection.info.name.replace(/\s+/g, ' ')} for hurl --variables-file.`,
    ...[...values].map(([key, text]) => `${key}=${text}`),
  ];
  if (secrets.size) {
    lines.push('', '# Credentials: pass each with --secret name=value (or --secrets-file), or remove the "# " and fill it in.',
      ...[...secrets].map(key => `# ${key}=`));
  }
  files.push({ path: VARIABLES_FILE, content: `${lines.join('\n')}\n` });
  return files;
}
