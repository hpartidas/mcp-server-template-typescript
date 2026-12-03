/**
 * ADR-MCP-0010 MCP-NFR-SEC-0007 / MCP-NFR-SEC-0019: find identity and
 * tenant-like property names anywhere in a tool input schema.
 *
 * Tenant rule, as the ADR states it: split each property name into words
 * (camelCase, PascalCase, snake_case, kebab-case, and letter/digit
 * boundaries), compare case-insensitively, and flag the name when any word
 * is in {@link TENANT_WORDS}. Whole words only: `organizer`, `teamwork`,
 * `tenancy` and `orgchart` are single words outside the list and pass.
 */
export const TENANT_WORDS: ReadonlySet<string> = new Set([
  'tenant',
  'tenants',
  'org',
  'orgs',
  'organization',
  'organizations',
  'organisation',
  'organisations',
  'workspace',
  'workspaces',
  'team',
  'teams',
  'company',
  'companies',
]);

// A bare "id" (the entity itself, e.g. a widget id) is fine and expected:
// it narrows a query, it never replaces the owner filter (ADR-MCP-0010).
export const IDENTITY_FIELD_PATTERN =
  /^(user|account|owner|caller|actor)[_-]?(id|Id)$|^email$|^sub$|^client[_-]?id$|^clientId$/i;

export function split_words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([A-Za-z])([0-9])/g, '$1 $2')
    .replace(/([0-9])([A-Za-z])/g, '$1 $2')
    .split(/[\s_-]+/)
    .filter((word) => word.length > 0)
    .map((word) => word.toLowerCase());
}

export function is_tenant_like(name: string): boolean {
  return split_words(name).some((word) => TENANT_WORDS.has(word));
}

type JsonSchema = Record<string, unknown>;

function is_schema(value: unknown): value is JsonSchema {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function strings_in(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string');
  }
  return [];
}

/** The literal name fragments inside a regex source: runs of letters,
 * digits, `_` and `-`. `^(tenant|org)Id$` gives tenant, org, Id. */
export function pattern_name_fragments(pattern: string): string[] {
  return pattern
    .replace(/\\[a-zA-Z]/g, ' ')
    .split(/[^A-Za-z0-9_-]+/)
    .filter((fragment) => fragment.length > 0);
}

// Keywords whose value is one subschema.
const SINGLE_SUBSCHEMA_KEYWORDS = [
  'additionalProperties',
  'unevaluatedProperties',
  'items',
  'additionalItems',
  'unevaluatedItems',
  'contains',
  'not',
  'if',
  'then',
  'else',
] as const;
// Keywords whose value is an array of subschemas.
const SUBSCHEMA_ARRAY_KEYWORDS = [
  'prefixItems',
  'items',
  'anyOf',
  'oneOf',
  'allOf',
] as const;
// Keywords whose value maps a name or label to a subschema.
const SUBSCHEMA_MAP_KEYWORDS = [
  'dependentSchemas',
  '$defs',
  'definitions',
] as const;

/**
 * Every property name a schema declares or constrains, at any depth:
 * - names: `properties` keys, `required`, `dependentRequired` (keys and
 *   values), `dependencies` (keys, and the array form's values);
 * - name constraints: `propertyNames` (`const`, `enum`, `pattern`, and the
 *   same inside its `anyOf`/`oneOf`/`allOf`), and each `patternProperties`
 *   key, both read as regex fragments;
 * - subschemas walked: `properties` and `patternProperties` values,
 *   `additionalProperties`, `unevaluatedProperties`, `items` (schema or
 *   array), `prefixItems`, `additionalItems`, `unevaluatedItems`,
 *   `contains`, `dependentSchemas`, `dependencies` (schema form),
 *   `anyOf`/`oneOf`/`allOf`/`not`, `if`/`then`/`else`, `$defs` and
 *   `definitions`;
 * - `$ref` and `$dynamicRef`: resolved wherever a subschema can appear,
 *   including inside `propertyNames`, and the target is read in the same
 *   mode (as a schema, or as a name constraint). Forms resolved: `#`; a
 *   `#/...` JSON Pointer (with `~0`/`~1` and percent escapes); zod's
 *   unescaped `#/$defs/<id>` and `#/definitions/<id>`, where `<id>` may
 *   contain `/` or `%` (looked up as one key first); a plain-name anchor
 *   `#name` matching exactly one `$anchor` or `$dynamicAnchor`; and any of
 *   these prefixed by the root's own `$id`. Any other reference, or one
 *   that does not resolve, throws {@link UnresolvedSchemaRefError}, so the
 *   test fails instead of skipping part of the schema.
 * - A document with an own `$id` on any object other than the root (a nested
 *   resource with its own base URI) throws {@link NestedSchemaIdError}
 *   before anything is read, so no pointer can reach inside one and be
 *   resolved against the wrong base. Each node is read once per mode, so
 *   cycles terminate.
 */
export function collect_property_names(schema: unknown): string[] {
  const names: string[] = [];
  const seen_schemas = new Set<object>();
  const seen_constraints = new Set<object>();

  assert_no_nested_id(schema);

  const follow_ref = (
    node: JsonSchema,
    next: (target: unknown) => void
  ): void => {
    for (const keyword of ['$ref', '$dynamicRef'] as const) {
      const ref = node[keyword];
      if (ref === undefined) continue;
      if (typeof ref !== 'string') {
        throw new UnresolvedSchemaRefError(JSON.stringify(ref) ?? typeof ref);
      }
      const target = resolve_local_ref(schema, ref);
      if (target === undefined) throw new UnresolvedSchemaRefError(ref);
      next(target);
    }
  };

  const visit_name_constraint = (node: unknown): void => {
    if (!is_schema(node) || seen_constraints.has(node)) return;
    seen_constraints.add(node);
    follow_ref(node, visit_name_constraint);
    names.push(...strings_in(node['const']), ...strings_in(node['enum']));
    for (const pattern of strings_in(node['pattern'])) {
      names.push(...pattern_name_fragments(pattern));
    }
    for (const key of ['anyOf', 'oneOf', 'allOf'] as const) {
      const group = node[key];
      if (Array.isArray(group))
        for (const item of group) visit_name_constraint(item);
    }
  };

  const visit = (node: unknown): void => {
    if (!is_schema(node) || seen_schemas.has(node)) return;
    seen_schemas.add(node);
    follow_ref(node, visit);

    const properties = node['properties'];
    if (is_schema(properties)) {
      for (const [name, child] of Object.entries(properties)) {
        names.push(name);
        visit(child);
      }
    }
    const patternProperties = node['patternProperties'];
    if (is_schema(patternProperties)) {
      for (const [pattern, child] of Object.entries(patternProperties)) {
        names.push(...pattern_name_fragments(pattern));
        visit(child);
      }
    }
    names.push(...strings_in(node['required']));
    const dependentRequired = node['dependentRequired'];
    if (is_schema(dependentRequired)) {
      for (const [name, required] of Object.entries(dependentRequired)) {
        names.push(name, ...strings_in(required));
      }
    }
    const dependencies = node['dependencies'];
    if (is_schema(dependencies)) {
      for (const [name, dependency] of Object.entries(dependencies)) {
        names.push(name, ...strings_in(dependency));
        visit(dependency);
      }
    }
    visit_name_constraint(node['propertyNames']);

    for (const key of SINGLE_SUBSCHEMA_KEYWORDS) visit(node[key]);
    for (const key of SUBSCHEMA_ARRAY_KEYWORDS) {
      const group = node[key];
      if (Array.isArray(group)) for (const item of group) visit(item);
    }
    for (const key of SUBSCHEMA_MAP_KEYWORDS) {
      const group = node[key];
      if (is_schema(group))
        for (const child of Object.values(group)) visit(child);
    }
  };

  visit(schema);
  return names;
}

/** Base class: the scan refuses a schema it cannot read completely, so
 * the test fails instead of passing over part of it. */
export class SchemaScanError extends Error {}

/** Thrown for a `$ref` or `$dynamicRef` the scan cannot resolve inside
 * the document. */
export class UnresolvedSchemaRefError extends SchemaScanError {
  constructor(ref: string) {
    super(`schema scan cannot resolve reference ${JSON.stringify(ref)}`);
    this.name = 'UnresolvedSchemaRefError';
  }
}

/** Thrown when any object other than the root has its own `$id`. */
export class NestedSchemaIdError extends SchemaScanError {
  constructor(path: string) {
    super(`schema scan does not support a nested $id (at ${path})`);
    this.name = 'NestedSchemaIdError';
  }
}

/** Fail before reading anything if any object other than the root, at any
 * depth and under any key, has an own `$id`. */
function assert_no_nested_id(root: unknown): void {
  const seen = new Set<object>();
  const walk = (node: unknown, path: string): void => {
    if (typeof node !== 'object' || node === null || seen.has(node)) return;
    seen.add(node);
    if (node !== root && !Array.isArray(node) && Object.hasOwn(node, '$id')) {
      throw new NestedSchemaIdError(path);
    }
    for (const [key, child] of Object.entries(node)) {
      walk(child, `${path}/${key}`);
    }
  };
  walk(root, '#');
}

function decode_pointer_token(raw: string): string | undefined {
  try {
    return decodeURIComponent(raw).replace(/~1/g, '/').replace(/~0/g, '~');
  } catch {
    return undefined;
  }
}

/** Every node in the document whose own `$anchor` or `$dynamicAnchor`
 * equals `name`. */
function find_anchors(root: unknown, name: string): unknown[] {
  const found: unknown[] = [];
  const seen = new Set<object>();
  const walk = (node: unknown): void => {
    if (typeof node !== 'object' || node === null || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const record = node as JsonSchema;
    if (record['$anchor'] === name || record['$dynamicAnchor'] === name) {
      found.push(record);
    }
    for (const child of Object.values(record)) walk(child);
  };
  walk(root);
  return found;
}

/**
 * Resolve a reference against the root document, or `undefined` when it
 * cannot be resolved there. Accepted forms, in order: an optional prefix
 * equal to the root's own `$id`; `#`; zod's unescaped `#/$defs/<id>` or
 * `#/definitions/<id>` looked up as one key; a `#/...` JSON Pointer with
 * `~0`/`~1` and percent escapes; a plain-name anchor `#name` matching
 * exactly one node.
 */
export function resolve_local_ref(root: unknown, ref: string): unknown {
  let local = ref;
  const root_id = is_schema(root) ? root['$id'] : undefined;
  if (typeof root_id === 'string' && ref.startsWith(`${root_id}#`)) {
    local = ref.slice(root_id.length);
  }
  if (!local.startsWith('#')) return undefined;
  if (local === '#') return root;

  if (!local.startsWith('#/')) {
    const anchors = find_anchors(root, local.slice(1));
    return anchors.length === 1 ? anchors[0] : undefined;
  }

  for (const group of ['$defs', 'definitions']) {
    const prefix = `#/${group}/`;
    const defs = is_schema(root) ? root[group] : undefined;
    if (local.startsWith(prefix) && is_schema(defs)) {
      const key = local.slice(prefix.length);
      if (Object.hasOwn(defs, key)) return defs[key];
    }
  }

  let node: unknown = root;
  for (const raw of local.slice(2).split('/')) {
    const token = decode_pointer_token(raw);
    if (token === undefined) return undefined;
    if (Array.isArray(node)) {
      node = node[Number(token)];
    } else if (is_schema(node) && Object.hasOwn(node, token)) {
      node = node[token];
    } else {
      return undefined;
    }
  }
  return node;
}

/** Names in the schema that break MCP-NFR-SEC-0007 or MCP-NFR-SEC-0019. */
export function forbidden_property_names(schema: unknown): string[] {
  return collect_property_names(schema).filter(
    (name) => IDENTITY_FIELD_PATTERN.test(name) || is_tenant_like(name)
  );
}
