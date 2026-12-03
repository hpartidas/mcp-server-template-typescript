import { readFileSync, readdirSync, type Dirent } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';

/**
 * AST check behind test/ci/architecture-gates.spec.ts (ADR-MCP-0011
 * Amendment A1, MCP-NFR-OBS-0003): the only `fetch` in production source is
 * the one inside `UpstreamHttpClient`'s ES private method `#fetch`, and
 * every reference to `#fetch` is a call inside a function passed to
 * `with_call_logging`.
 *
 * `#fetch` is private, so `tsc` already stops any other class, subclass
 * included, from naming it; this check guards the one class that can. It
 * parses each file with the TypeScript compiler, so a comment, a string, a
 * property named `fetch` or a type (`typeof fetch`) never counts. It checks
 * direct references only. Aliasing the global object is closed by the
 * ESLint ban on `globalThis`, `window`, `self` and `global`, not here.
 */

export const SHARED_HTTP_FILE = 'upstream/upstream-http.client.ts';
const SHARED_HTTP_CLASS = 'UpstreamHttpClient';
const PRIVATE_FETCH = '#fetch';
const CALL_LOGGER = 'with_call_logging';
const GLOBAL_OBJECTS = new Set(['globalThis', 'window', 'self', 'global']);

/** Every source extension `tsc` compiles from `src/`. */
export const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts'];

export type HttpCallViolationKind =
  'fetch_outside_shared_client' | 'private_fetch_outside_call_logger';

export interface HttpCallViolation {
  /** Relative to the scanned root, `/`-separated. */
  file: string;
  line: number;
  kind: HttpCallViolationKind;
}

export interface HttpCallScan {
  filesScanned: number;
  /** Every value reference to fetch found, allowed or not. */
  fetchReferences: number;
  /** Every reference to `#fetch` found, allowed or not. */
  privateFetchReferences: number;
  violations: HttpCallViolation[];
}

function is_test_or_declaration(name: string): boolean {
  return /\.(spec|test)\.[cm]?tsx?$/.test(name) || /\.d\.[cm]?ts$/.test(name);
}

/** Non-test source files under `root`, recursively, in every extension
 * `tsc` compiles. */
export function list_source_files(root: string): string[] {
  const out: string[] = [];
  const entries: Dirent[] = readdirSync(root, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      out.push(...list_source_files(full));
    } else if (
      SOURCE_EXTENSIONS.some((ext) => entry.name.endsWith(ext)) &&
      !is_test_or_declaration(entry.name)
    ) {
      out.push(full);
    }
  }
  return out;
}

/** True when `node` sits in a type position (`typeof fetch`, an
 * annotation), which makes no call. */
function in_type_position(node: ts.Node): boolean {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (ts.isTypeNode(n)) return true;
    if (ts.isStatement(n) || ts.isSourceFile(n)) return false;
  }
  return false;
}

/** True when `node` is the identifier `fetch` used as a value, not a
 * property name, a declaration name, an import/export specifier or a type. */
function is_free_fetch_identifier(node: ts.Node): boolean {
  if (!ts.isIdentifier(node) || node.text !== 'fetch') return false;
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
    return false;
  }
  if (
    (ts.isPropertyAssignment(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent)) &&
    parent.name === node
  ) {
    return false;
  }
  if (ts.isBindingElement(parent) && parent.propertyName === node) {
    return false;
  }
  if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) {
    return false;
  }
  return !in_type_position(node);
}

/** `globalThis.fetch`, `window['fetch']` and the like. */
function is_global_fetch_access(node: ts.Node): boolean {
  if (ts.isPropertyAccessExpression(node)) {
    return (
      node.name.text === 'fetch' &&
      ts.isIdentifier(node.expression) &&
      GLOBAL_OBJECTS.has(node.expression.text)
    );
  }
  if (ts.isElementAccessExpression(node)) {
    return (
      ts.isStringLiteralLike(node.argumentExpression) &&
      node.argumentExpression.text === 'fetch' &&
      ts.isIdentifier(node.expression) &&
      GLOBAL_OBJECTS.has(node.expression.text)
    );
  }
  return false;
}

/** Any `x.#fetch` reference: a call, `.call`, `.bind` or a bare read. */
function is_private_fetch_reference(
  node: ts.Node
): node is ts.PropertyAccessExpression {
  return (
    ts.isPropertyAccessExpression(node) &&
    ts.isPrivateIdentifier(node.name) &&
    node.name.text === PRIVATE_FETCH
  );
}

/** True when `node` is inside `UpstreamHttpClient`'s `#fetch` method. */
function inside_private_fetch(node: ts.Node): boolean {
  for (let n: ts.Node | undefined = node; n !== undefined; n = n.parent) {
    if (
      ts.isMethodDeclaration(n) &&
      ts.isPrivateIdentifier(n.name) &&
      n.name.text === PRIVATE_FETCH &&
      ts.isClassDeclaration(n.parent) &&
      n.parent.name?.text === SHARED_HTTP_CLASS
    ) {
      return true;
    }
  }
  return false;
}

/** True when some enclosing function is an argument of a
 * `with_call_logging(...)` call. */
function inside_call_logger_callback(node: ts.Node): boolean {
  for (let n: ts.Node | undefined = node; n !== undefined; n = n.parent) {
    const parent: ts.Node | undefined = n.parent;
    if (
      (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) &&
      parent !== undefined &&
      ts.isCallExpression(parent) &&
      parent.arguments.includes(n) &&
      ts.isIdentifier(parent.expression) &&
      parent.expression.text === CALL_LOGGER
    ) {
      return true;
    }
  }
  return false;
}

/** An allowed `#fetch` reference is the callee of a direct call inside the
 * call logger's callback. `.call`, `.bind` and a bare read are not. */
function is_logged_private_fetch_call(
  node: ts.PropertyAccessExpression
): boolean {
  const parent = node.parent;
  return (
    ts.isCallExpression(parent) &&
    parent.expression === node &&
    inside_call_logger_callback(node)
  );
}

function read_if_present(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

export function scan_http_call_sites(root: string): HttpCallScan {
  const files = list_source_files(root);
  const violations: HttpCallViolation[] = [];
  let fetchReferences = 0;
  let privateFetchReferences = 0;

  for (const file of files) {
    const relative = path.relative(root, file).split(path.sep).join('/');
    const text = read_if_present(file);
    // security-gates.spec.ts plants and removes files under src/ while this
    // scan may run in another jest worker. A file that vanished between the
    // listing and the read is not source, so it is skipped.
    if (text === undefined) continue;
    const source = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      true,
      file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    );
    const line_of = (node: ts.Node): number =>
      source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;

    const visit = (node: ts.Node): void => {
      if (is_global_fetch_access(node) || is_free_fetch_identifier(node)) {
        fetchReferences += 1;
        const allowed =
          relative === SHARED_HTTP_FILE && inside_private_fetch(node);
        if (!allowed) {
          violations.push({
            file: relative,
            line: line_of(node),
            kind: 'fetch_outside_shared_client',
          });
        }
      }
      if (is_private_fetch_reference(node)) {
        privateFetchReferences += 1;
        if (!is_logged_private_fetch_call(node)) {
          violations.push({
            file: relative,
            line: line_of(node),
            kind: 'private_fetch_outside_call_logger',
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }

  return {
    filesScanned: files.length,
    fetchReferences,
    privateFetchReferences,
    violations,
  };
}
