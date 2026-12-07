import SwaggerParser from '@apidevtools/swagger-parser';
import { Operation, PathItem } from './types';

/** The methods a path item has a field for, as `generate` sends them; `query` is OpenAPI 3.2. */
const FIELD_METHODS = ['get', 'post', 'put', 'delete', 'patch', 'head', 'options', 'query'] as const;
/** Every method with a field of its own, which `additionalOperations` must not repeat. */
const ALL_FIELDS = new Set<string>([...FIELD_METHODS, 'trace']);
/** An HTTP method name: a token of RFC 9110 (`COPY`, `M-SEARCH`). */
const METHOD_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;

export interface PathItemOperation {
  /** As it is sent: upper case (`GET`, `QUERY`, `COPY`). */
  method: string;
  operation: Operation;
}

/**
 * The operations of a path item: those of its fields (`get` ... `options`, and `query` since OpenAPI 3.2), then
 * those of `additionalOperations` (OpenAPI 3.2) under a method name that has no field of its own. A key there that
 * is not a method name, or that names a method with a field (`POST`), is left out, as is an entry that is not an
 * object. `fields` narrows the fields read (`diff` reads `trace` as well).
 */
export function pathItemOperations(pathItem: PathItem, fields: readonly string[] = FIELD_METHODS): PathItemOperation[] {
  const out: PathItemOperation[] = [];
  const item = pathItem as unknown as Record<string, unknown>;
  for (const field of fields) {
    const operation = item[field];
    if (isOperation(operation)) out.push({ method: field.toUpperCase(), operation });
  }
  const extra = item.additionalOperations;
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return out;
  for (const [name, operation] of Object.entries(extra as Record<string, unknown>)) {
    if (!METHOD_NAME.test(name) || ALL_FIELDS.has(name.toLowerCase()) || !isOperation(operation)) continue;
    const method = name.toUpperCase();
    if (!out.some(entry => entry.method === method)) out.push({ method, operation });
  }
  return out;
}

function isOperation(value: unknown): value is Operation {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** What `loadSpec` read: the document with its references resolved, and what the reading could not check. */
export interface LoadedSpec<T = unknown> {
  spec: T;
  warnings: string[];
}

/**
 * Reads, resolves and validates an OpenAPI 3.x or Swagger 2.0 document. Swagger Parser has no schema for OpenAPI 3.2
 * yet, so a 3.2 document has its references resolved and its shape checked, and a warning says it was not validated.
 */
export async function loadSpec<T = unknown>(location: string): Promise<LoadedSpec<T>> {
  try {
    return { spec: await new SwaggerParser().validate(location) as unknown as T, warnings: [] };
  } catch (error) {
    if (!/^Unsupported OpenAPI version: 3\.2\.\d+/.test(error instanceof Error ? error.message : '')) throw error;
  }
  // An ES module: a dynamic import keeps it loadable from this CommonJS build.
  const { dereference } = await import('@apidevtools/json-schema-ref-parser');
  const spec = await dereference(location) as Record<string, unknown>;
  if (!spec.info || typeof spec.info !== 'object') throw new SyntaxError(`${location}: an OpenAPI document needs an info object`);
  if (!spec.paths || typeof spec.paths !== 'object' || Array.isArray(spec.paths)) throw new SyntaxError(`${location}: an OpenAPI document needs a paths object`);
  return {
    spec: spec as unknown as T,
    warnings: [`OpenAPI ${String(spec.openapi)}: references were resolved, but the document was not validated against a schema (Swagger Parser has none for 3.2 yet)`],
  };
}
