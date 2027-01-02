import { parseSync } from 'oxc-parser';

/**
 * Static facts about one script. Nothing here ever runs the script.
 *
 * The hard part is minified UMD code such as
 *   !function(t,e){t.Chart=e()}(this,function(){...})
 * so we track which local variables can hold the global object, a function,
 * a constant string, or the value of a named global.
 */
type Node = any;

interface Binding {
  global: boolean;
  /** May refer to an existing page node, a collection, or its mutable DOM state. */
  pageDom: boolean;
  /** Native browser subscription objects this binding may contain. */
  watchers: Set<"observer" | "media-query">;
  /** Globals this may refer to, or be a member of. */
  names: Set<string>;
  /** Globals this may be exactly equal to. */
  exact: Set<string>;
  /** For members of a global: the first step, `pick` in `$.fn.pick.defaults`. */
  via: Set<string>;
  strings: Set<string>;
  fns: Set<Node>;
}

interface Scope {
  parent: Scope | null;
  fn: boolean;
  vars: Map<string, Binding>;
}

export type FactKind =
  | 'read' // global read: `Chart` or `window.Chart`
  | 'write' // global created
  | 'prop' // any other property name: `x.foo`
  | 'text' // word inside a string
  | 'extend' // property added to a named global: `L.foo = ...`
  | 'dynamic-read' // `window[expr]`, eval
  | 'dynamic-write'
  | 'key' // name in an object: `{ foo: 1 }`
  | 'element' // custom element it defines: `my-tag`
  | 'query' // selector it looks up at load, empty if computed
  | 'host-call' // runs something of another library at load: `$(document)`, `L.Marker.include()`
  | 'patch' // changes a built-in: `Array.prototype.x = ...`
  | 'loads-script'
  | 'effect'; // observable browser operation while loading

export interface Fact {
  kind: FactKind;
  name: string;
  /** For `extend` and `host-call`: the other global. */
  target?: string;
  /** For `extend`: the member that is set, or the one it belongs to: `pick` in `$.fn.pick.defaults`. Empty if unknown. */
  members?: string[];
  /** For `host-call`: short strings and object keys among the arguments. */
  strings?: string[];
  keys?: string[];
  /** For `text`: the whole string. */
  whole?: boolean;
  /** For `text`: followed by `(`, `.` or `[`, so it may be code. */
  code?: boolean;
  /** For `read`, `write` and `patch`: the code checks first whether it exists. */
  guarded?: boolean;
  /** For `prop`: it is called. */
  call?: boolean;
  /** A property defined on a private, freshly declared function object. This
   * is not evidence that the property itself was called at startup. */
  localDefinition?: boolean;
  /** A native event feature probe with a null listener and inert options. */
  inertProbe?: boolean;
  /** A startup effect reached only by iterating over one of these selectors. */
  selectors?: string[];
  /** For `extend`: set on the global itself (or `$.fn`), not deeper inside it. For `prop`: false on a built-in object. */
  direct?: boolean;
  /** Can happen while the script loads, before anyone calls it. */
  atLoad?: boolean;
  offset: number;
}

export interface TopLevelFunction {
  name: string;
  start: number;
  end: number;
}

export interface ScriptFacts {
  facts: Fact[];
  functions: TopLevelFunction[];
  /** The search for possible values was cut short, so facts may be missing. */
  incomplete: boolean;
}

const GLOBAL_OBJECTS = new Set(['window', 'self', 'globalThis', 'global', 'top', 'parent', 'frames']);
const isFn = (n: Node): boolean =>
  n?.type === 'FunctionExpression' || n?.type === 'FunctionDeclaration' || n?.type === 'ArrowFunctionExpression';

function children(node: Node): Node[] {
  const out: Node[] = [];
  for (const key in node) {
    if (key === 'type' || key === 'start' || key === 'end' || key === 'range') continue;
    const v = node[key];
    if (Array.isArray(v)) {
      for (const x of v) if (x && typeof x.type === 'string') out.push(x);
    } else if (v && typeof v.type === 'string') out.push(v);
  }
  return out;
}

function patternIds(p: Node, out: Node[] = []): Node[] {
  if (!p) return out;
  switch (p.type) {
    case 'Identifier': out.push(p); break;
    case 'ObjectPattern': for (const q of p.properties) patternIds(q.type === 'RestElement' ? q.argument : q.value, out); break;
    case 'ArrayPattern': for (const q of p.elements) patternIds(q, out); break;
    case 'AssignmentPattern': patternIds(p.left, out); break;
    case 'RestElement': patternIds(p.argument, out); break;
  }
  return out;
}

export const words = (s: string): string[] => s.match(/[A-Za-z_$][\w$]*/g) ?? [];

/** Returns null when the code does not parse. */
export function analyzeScript(
  code: string,
  opts: { module?: boolean; builtins: ReadonlySet<string>; maxRounds?: number; lang?: 'js' | 'jsx' | 'ts' | 'tsx' },
): ScriptFacts | null {
  const parsed = parseSync('script.js', code, {
    lang: opts.lang ?? 'js',
    sourceType: opts.module ? 'module' : 'script',
    preserveParens: false,
  });
  if (parsed.errors.some((e) => e.severity === 'Error')) return null;
  const program: Node = parsed.program;

  // ---- pass 1: scopes and declarations
  const scopeOf = new Map<Node, Scope>(); // identifier/this/function -> scope it is evaluated in
  const parentOf = new Map<Node, Node>();
  const declared = new Set<Node>(); // identifiers that only declare
  const nodes: Node[] = [];
  const ownerOf = new Map<Node, Node>(); // node -> innermost function around it
  const thisFn = new Map<Node, Node | null>(); // ThisExpression -> owning non-arrow function

  const newScope = (parent: Scope | null, fn: boolean): Scope => ({ parent, fn, vars: new Map() });
  const root = newScope(null, true);
  const declare = (scope: Scope, name: string): Binding => {
    let b = scope.vars.get(name);
    if (!b) scope.vars.set(name, (b = { global: false, pageDom: false, watchers: new Set(), names: new Set(), exact: new Set(), via: new Set(), strings: new Set(), fns: new Set() }));
    return b;
  };
  const fnScope = (s: Scope): Scope => { while (!s.fn) s = s.parent!; return s; };

  const work: [Node, Scope, Node | null][] = [[program, root, null]];
  while (work.length) {
    const [node, outer, owner] = work.pop()!;
    let scope = outer;
    let own = owner;
    nodes.push(node);
    if (isFn(node)) {
      if (node.type === 'FunctionDeclaration' && node.id) {
        // Also hoist out of blocks, as sloppy mode does.
        const b = declare(fnScope(outer), node.id.name);
        b.fns.add(node);
        if (outer !== fnScope(outer)) declare(outer, node.id.name).fns.add(node);
        declared.add(node.id);
      }
      scope = newScope(outer, true);
      if (node.type === 'FunctionExpression' && node.id) {
        declare(scope, node.id.name).fns.add(node);
        declared.add(node.id);
      }
      if (node.type !== 'ArrowFunctionExpression') { own = node; declare(scope, 'arguments'); }
      for (const p of node.params) for (const id of patternIds(p)) { declare(scope, id.name); declared.add(id); }
    } else if (['BlockStatement', 'ForStatement', 'ForInStatement', 'ForOfStatement', 'SwitchStatement', 'CatchClause', 'StaticBlock'].includes(node.type)) {
      scope = newScope(outer, false);
      if (node.type === 'CatchClause') for (const id of patternIds(node.param)) { declare(scope, id.name); declared.add(id); }
    } else if (node.type === 'VariableDeclaration') {
      const target = node.kind === 'var' ? fnScope(outer) : outer;
      for (const d of node.declarations) for (const id of patternIds(d.id)) { declare(target, id.name); declared.add(id); }
    } else if (node.type === 'ClassDeclaration' && node.id) {
      declare(outer, node.id.name);
      declared.add(node.id);
    } else if (node.type === 'ClassExpression' && node.id) {
      scope = newScope(outer, false);
      declare(scope, node.id.name);
      declared.add(node.id);
    } else if (/^Import(Default|Namespace)?Specifier$/.test(node.type)) {
      declare(outer, node.local.name);
      declared.add(node.local);
      if (node.imported) declared.add(node.imported);
    }
    scopeOf.set(node, scope);
    if (node.type === 'ThisExpression') thisFn.set(node, own);
    const around = isFn(node) ? node : ownerOf.get(node);
    for (const c of children(node)) {
      if (around) ownerOf.set(c, around);
      parentOf.set(c, node);
      work.push([c, scope, own]);
    }
  }

  const lookup = (id: Node): Binding | null => {
    for (let s: Scope | null = scopeOf.get(id) ?? root; s; s = s.parent) {
      const b = s.vars.get(id.name);
      if (b) return b;
    }
    return null;
  };

  // Identifiers that are names rather than variable references.
  const isName = (id: Node): boolean => {
    const p = parentOf.get(id);
    if (!p) return false;
    if (p.type === 'MemberExpression') return p.property === id && !p.computed;
    if (p.type === 'Property' || p.type === 'MethodDefinition' || p.type === 'PropertyDefinition')
      return p.key === id && !p.computed && !(p.shorthand && p.value === id);
    return p.type === 'LabeledStatement' || p.type === 'BreakStatement' || p.type === 'ContinueStatement' ||
      p.type === 'MetaProperty' || p.type === 'ExportSpecifier';
  };

  // ---- pass 2: what can each variable hold?
  const globalThisFns = new Set<Node>(); // functions called with this === window

  const entered = new Set<Node>();
  const isGlobal = (n: Node): boolean => {
    switch (n?.type) {
      case 'TSAsExpression': case 'TSNonNullExpression': case 'TSTypeAssertion': case 'TSSatisfiesExpression': return isGlobal(n.expression);
      case 'Identifier': { const b = lookup(n); return b ? b.global : GLOBAL_OBJECTS.has(n.name); }
      case 'ThisExpression': { const f = thisFn.get(n); return f ? globalThisFns.has(f) : !opts.module; }
      case 'ConditionalExpression': return isGlobal(n.consequent) || isGlobal(n.alternate);
      case 'LogicalExpression': return isGlobal(n.left) || isGlobal(n.right);
      case 'AssignmentExpression': return isGlobal(n.right);
      case 'SequenceExpression': return isGlobal(n.expressions.at(-1));
      case 'MemberExpression': return !n.computed && GLOBAL_OBJECTS.has(n.property.name) && isGlobal(n.object);
      case 'CallExpression': case 'NewExpression': {
        // Function("return this")()
        const c = n.callee;
        const inner = c?.type === 'CallExpression' || c?.type === 'NewExpression' ? c : null;
        if (inner && inner.callee.type === 'Identifier' && inner.callee.name === 'Function') return true;
        return [...fnsOf(c)].some((f) => {
          if (f.type !== 'ArrowFunctionExpression' || f.body.type === 'BlockStatement' || entered.has(f)) return false;
          entered.add(f); // a function may call itself
          try { return isGlobal(f.body); } finally { entered.delete(f); }
        });
      }
    }
    return false;
  };

  const propName = (n: Node): string[] => {
    if (!n.computed) return [n.property.name];
    return [...stringsOf(n.property)];
  };

  const stringsOf = (n: Node): Set<string> => {
    if (n?.type === 'Literal' && typeof n.value === 'string') return new Set([n.value]);
    if (n?.type === 'TemplateLiteral' && !n.expressions.length) return new Set([n.quasis[0].value.cooked ?? '']);
    if (n?.type === 'Identifier') return lookup(n)?.strings ?? new Set();
    return new Set();
  };

  /** Names of globals this expression may refer to, following member access. */
  const namesOf = (n: Node): Set<string> => {
    switch (n?.type) {
      case 'TSAsExpression': case 'TSNonNullExpression': case 'TSTypeAssertion': case 'TSSatisfiesExpression': return namesOf(n.expression);
      case 'Identifier': {
        const b = lookup(n);
        if (b) return b.names;
        return GLOBAL_OBJECTS.has(n.name) ? new Set() : new Set([n.name]);
      }
      case 'MemberExpression':
        if (isGlobal(n.object)) return new Set(propName(n));
        return namesOf(n.object);
      case 'AssignmentExpression': return new Set([...namesOf(n.right), ...(n.left.type === 'MemberExpression' ? namesOf(n.left) : [])]);
      case 'LogicalExpression': return new Set([...namesOf(n.left), ...namesOf(n.right)]);
      case 'ConditionalExpression': return new Set([...namesOf(n.consequent), ...namesOf(n.alternate)]);
      case 'SequenceExpression': return namesOf(n.expressions.at(-1));
    }
    return new Set();
  };

  /** Like namesOf, but only when the expression is the global itself or its `fn`. */
  const exactOf = (n: Node): Set<string> => {
    switch (n?.type) {
      case 'TSAsExpression': case 'TSNonNullExpression': case 'TSTypeAssertion': case 'TSSatisfiesExpression': return exactOf(n.expression);
      case 'Identifier': {
        const b = lookup(n);
        if (b) return b.exact;
        return GLOBAL_OBJECTS.has(n.name) ? new Set() : new Set([n.name]);
      }
      case 'MemberExpression':
        if (isGlobal(n.object)) return new Set(propName(n));
        return !n.computed && n.property.name === 'fn' ? exactOf(n.object) : new Set();
      case 'AssignmentExpression': return new Set([...exactOf(n.right), ...(n.left.type === 'MemberExpression' ? exactOf(n.left) : [])]);
      case 'LogicalExpression': return new Set([...exactOf(n.left), ...exactOf(n.right)]);
      case 'ConditionalExpression': return new Set([...exactOf(n.consequent), ...exactOf(n.alternate)]);
      case 'SequenceExpression': return exactOf(n.expressions.at(-1));
    }
    return new Set();
  };

  const viaOf = (n: Node): Set<string> => {
    switch (n?.type) {
      case 'Identifier': return lookup(n)?.via ?? new Set();
      case 'MemberExpression':
        if (!n.computed && n.property.name === 'fn' && exactOf(n.object).size) return new Set();
        return exactOf(n.object).size ? new Set(propName(n)) : viaOf(n.object);
      case 'AssignmentExpression': return new Set([...viaOf(n.right), ...(n.left.type === 'MemberExpression' ? viaOf(n.left) : [])]);
      case 'LogicalExpression': return new Set([...viaOf(n.left), ...viaOf(n.right)]);
      case 'ConditionalExpression': return new Set([...viaOf(n.consequent), ...viaOf(n.alternate)]);
      case 'SequenceExpression': return viaOf(n.expressions.at(-1));
    }
    return new Set();
  };

  const fnsOf = (n: Node): Set<Node> => {
    if (isFn(n)) return new Set([n]);
    switch (n?.type) {
      case 'Identifier': return lookup(n)?.fns ?? new Set();
      case 'ConditionalExpression': return new Set([...fnsOf(n.consequent), ...fnsOf(n.alternate)]);
      case 'LogicalExpression': return new Set([...fnsOf(n.left), ...fnsOf(n.right)]);
      case 'AssignmentExpression': return fnsOf(n.right);
      case 'SequenceExpression': return fnsOf(n.expressions.at(-1));
    }
    return new Set();
  };

  // Unlike a detached document.createElement() result, a node returned by
  // a query on the page (or its style/classList/dataset) may affect the page.
  // Follow this origin through aliases and standard DOM navigation only.
  const pageDom = (n: Node): boolean => {
    switch (n?.type) {
      case 'TSAsExpression': case 'TSNonNullExpression': case 'TSTypeAssertion':
      case 'TSSatisfiesExpression': case 'ChainExpression': return pageDom(n.expression);
      case 'Identifier': { const b = lookup(n); return b ? b.pageDom : n.name === 'document'; }
      case 'MemberExpression':
        return (isGlobal(n.object) && propName(n).includes('document')) ||
          (pageDom(n.object) && (propName(n).some((p) => /^(body|head|documentElement|activeElement|scrollingElement|parentNode|parentElement|firstChild|lastChild|firstElementChild|lastElementChild|nextSibling|previousSibling|nextElementSibling|previousElementSibling|children|childNodes|style|classList|dataset|shadowRoot)$/.test(p)) ||
            (n.computed && (propName(n).some((p) => /^\d+$/.test(p)) || (!propName(n).length && (n.property.type !== 'Literal' || /^\d+$/.test(String(n.property.value))))))));
      case 'CallExpression': return n.callee.type === 'MemberExpression' && pageDom(n.callee.object) &&
        propName(n.callee).some((p) => /^(querySelector|querySelectorAll|getElementById|getElementsByClassName|getElementsByTagName|closest|item|namedItem)$/.test(p));
      case 'ConditionalExpression': return pageDom(n.consequent) || pageDom(n.alternate);
      case 'LogicalExpression': return pageDom(n.left) || pageDom(n.right);
      case 'AssignmentExpression': return pageDom(n.right);
      case 'SequenceExpression': return pageDom(n.expressions.at(-1));
    }
    return false;
  };
  type Watcher = "observer" | "media-query";
  // Constructors and factories of browser APIs, not library names.
  // Merely constructing an observer (or reading matchMedia().matches)
  // is not registration. Track the returned object to its subscription call.
  const watchersOf = (n: Node): Set<Watcher> => {
    switch (n?.type) {
      case 'Identifier': return lookup(n)?.watchers ?? new Set();
      case 'NewExpression':
        return [...exactOf(n.callee)].some((name) => /^(MutationObserver|WebKitMutationObserver|ResizeObserver|IntersectionObserver|PerformanceObserver|ReportingObserver)$/.test(name))
          ? new Set(['observer']) : new Set();
      case 'CallExpression': return exactOf(n.callee).has('matchMedia') ? new Set(['media-query']) : new Set();
      case 'TSAsExpression': case 'TSNonNullExpression': case 'TSTypeAssertion':
      case 'TSSatisfiesExpression': case 'ChainExpression': return watchersOf(n.expression);
      case 'ConditionalExpression': return new Set([...watchersOf(n.consequent), ...watchersOf(n.alternate)]);
      case 'LogicalExpression': return new Set([...watchersOf(n.left), ...watchersOf(n.right)]);
      case 'AssignmentExpression': return watchersOf(n.right);
      case 'SequenceExpression': return watchersOf(n.expressions.at(-1));
    }
    return new Set();
  };
  const subscribes = (member: Node): boolean => {
    if (member?.type !== 'MemberExpression') return false;
    const watchers = watchersOf(member.object);
    return propName(member).some((name) =>
      (watchers.has('observer') && name === 'observe') ||
      (watchers.has('media-query') && /^(addListener|addEventListener)$/.test(name)));
  };
  const pageUiCall = (c: Node): boolean => c?.type === 'MemberExpression' && pageDom(c.object) &&
    propName(c).some((name) => /^(focus|blur|click|scroll|scrollTo|scrollBy|scrollIntoView|scrollIntoViewIfNeeded|requestFullscreen|exitFullscreen|showModal|showPopover|hidePopover|togglePopover|showPicker|execCommand|select|setSelectionRange|setRangeText)$/.test(name));
  const domForEach = (c: Node): boolean => c?.type === 'MemberExpression' && pageDom(c.object) && propName(c).includes('forEach');

  let changed = true;
  const add = <T>(set: Set<T>, items: Iterable<T>) => {
    for (const i of items) if (!set.has(i)) { set.add(i); changed = true; }
  };
  const flow = (target: Node, value: Node) => {
    if (target?.type === 'AssignmentPattern') { flow(target.left, target.right); target = target.left; }
    if (target?.type !== 'Identifier' || !value) return;
    const b = lookup(target);
    if (!b) return;
    if (!b.global && isGlobal(value)) { b.global = true; changed = true; }
    if (!b.pageDom && pageDom(value)) { b.pageDom = true; changed = true; }
    add(b.watchers, watchersOf(value));
    add(b.names, namesOf(value));
    add(b.exact, exactOf(value));
    add(b.via, viaOf(value));
    add(b.strings, stringsOf(value));
    add(b.fns, fnsOf(value));
  };
  // Parameters live in the function's own scope, so resolve them there.
  const bindParams = (fn: Node, args: Node[]) => {
    fn.params.forEach((p: Node, i: number) => { if (args[i]) flow(p, args[i]); });
  };

  // Sets only grow, so this always settles. The limit is for pathological input.
  const maxRounds = opts.maxRounds ?? 200;
  const flows = nodes.filter((n) =>
    n.type === 'VariableDeclarator' || n.type === 'AssignmentExpression' || n.type === 'CallExpression' || isFn(n));
  for (let round = 0; changed && round < maxRounds; round++) {
    changed = false;
    for (const n of flows) {
      if (n.type === 'VariableDeclarator') flow(n.id, n.init);
      else if (n.type === 'AssignmentExpression') { if (n.operator === '=' || n.operator === '||=' || n.operator === '??=') flow(n.left, n.right); }
      else if (n.type === 'CallExpression') {
        const c = n.callee;
        for (const f of fnsOf(c)) {
          bindParams(f, n.arguments);
          if (!globalThisFns.has(f) && isFn(c)) { globalThisFns.add(f); changed = true; }
        }
        if (domForEach(c)) for (const f of fnsOf(n.arguments[0])) {
          const p = f.params[0];
          const b = p?.type === 'Identifier' ? lookup(p) : null;
          if (b && !b.pageDom) { b.pageDom = true; changed = true; }
        }
        if (c.type === 'MemberExpression' && !c.computed && (c.property.name === 'call' || c.property.name === 'apply')) {
          for (const f of fnsOf(c.object)) {
            const args = c.property.name === 'call' ? n.arguments.slice(1)
              : n.arguments[1]?.type === 'ArrayExpression' ? n.arguments[1].elements : [];
            bindParams(f, args);
            if (!globalThisFns.has(f) && isGlobal(n.arguments[0])) { globalThisFns.add(f); changed = true; }
          }
        }
      } else for (const p of n.params) if (p.type === 'AssignmentPattern') flow(p.left, p.right);
    }
  }

  const incomplete = changed;

  // ---- which functions can run while the script loads?
  // Follows calls by variable where known and by method name otherwise, and
  // assumes that every function handed to another one is called.
  const atLoad = new Set<Node>();
  {
    const calls = new Map<Node | null, Node[]>();
    const byName = new Map<string, Set<Node>>();
    const unnamed = new Set<Node>();
    const put = (name: string, fns: Iterable<Node>) => {
      if (!byName.has(name)) byName.set(name, new Set());
      for (const f of fns) byName.get(name)!.add(f);
    };
    for (const n of nodes) {
      if (n.type === 'CallExpression' || n.type === 'NewExpression' || n.type === 'TaggedTemplateExpression') {
        const o = ownerOf.get(n) ?? null;
        if (!calls.has(o)) calls.set(o, []);
        calls.get(o)!.push(n);
      } else if (n.type === 'Property' || n.type === 'MethodDefinition' || n.type === 'PropertyDefinition') {
        if (!n.computed && n.key.type === 'Identifier') put(n.key.name, fnsOf(n.value));
        else for (const f of fnsOf(n.value)) unnamed.add(f);
      } else if (n.type === 'AssignmentExpression' && n.left.type === 'MemberExpression') {
        const names = propName(n.left);
        for (const p of names) put(p, fnsOf(n.right));
        if (!names.length) for (const f of fnsOf(n.right)) unnamed.add(f);
      } else if (n.type === 'ArrayExpression') for (const e of n.elements) if (isFn(e)) unnamed.add(e);
    }
    const todo: (Node | null)[] = [null];
    const run = (fns: Iterable<Node> | undefined) => { for (const f of fns ?? []) if (!atLoad.has(f)) { atLoad.add(f); todo.push(f); } };
    while (todo.length) {
      for (const n of calls.get(todo.pop()!) ?? []) {
        const c = n.callee ?? n.tag;
        run(fnsOf(c));
        if (c.type === 'MemberExpression') {
          const names = propName(c);
          for (const p of names) run(byName.get(p));
          if (!names.length) run(unnamed);
          if (names.some((p) => p === 'call' || p === 'apply' || p === 'bind')) {
            run(fnsOf(c.object));
            if (c.object.type === 'MemberExpression') { const inner = propName(c.object); for (const p of inner) run(byName.get(p)); if (!inner.length) run(unnamed); }
          }
        }
        if (n.type === 'NewExpression' && !(c.type === 'Identifier' && !lookup(c))) run(byName.get('constructor'));
        for (const a of n.arguments ?? []) run(fnsOf(a.type === 'SpreadElement' ? a.argument : a));
      }
    }
  }
  const runsAtLoad = (n: Node): boolean => { const o = ownerOf.get(n); return !o || atLoad.has(o); };

  // A second, narrower startup traversal follows resolved function values, not
  // arbitrary method-name matches or every function passed as an argument.
  // This identifies concrete startup operations without treating an uncalled
  // API method with the same name as an internal helper as a load effect.
  const startup = new Map<Node, Set<string> | null>();
  // A syntactically direct, constant simple query can be a necessary gate
  // for the callback. Aliases and complex selectors deliberately stay unknown.
  const selectorGate = (c: Node): Set<string> | null => {
    const q = c?.object;
    if (c?.type !== 'MemberExpression' || c.computed || c.property.name !== 'forEach' ||
        q?.type !== 'CallExpression' || q.callee.type !== 'MemberExpression' || q.callee.computed ||
        q.callee.property.name !== 'querySelectorAll' || q.callee.object.type !== 'Identifier' ||
        q.callee.object.name !== 'document' || lookup(q.callee.object) || q.arguments[0]?.type !== 'Literal' ||
        typeof q.arguments[0].value !== 'string' || !/^[.#][A-Za-z_][\w-]*$/.test(q.arguments[0].value)) return null;
    return new Set([q.arguments[0].value]);
  };
  {
    const calls = new Map<Node | null, Node[]>();
    for (const n of nodes) if (n.type === 'CallExpression' || n.type === 'NewExpression') {
      const owner = ownerOf.get(n) ?? null;
      if (!calls.has(owner)) calls.set(owner, []);
      calls.get(owner)!.push(n);
    }
    const todo: (Node | null)[] = [null];
    const run = (f: Node, gate: Set<string> | null) => {
      if (!startup.has(f)) { startup.set(f, gate && new Set(gate)); todo.push(f); return; }
      const old = startup.get(f);
      if (old === null) return;
      if (gate === null) { startup.set(f, null); todo.push(f); }
      else if ([...gate].some((s) => !old!.has(s))) { startup.set(f, new Set([...old!, ...gate])); todo.push(f); }
    };
    while (todo.length) {
      const owner = todo.pop()!;
      const gate = owner ? startup.get(owner)! : null;
      for (const n of calls.get(owner) ?? []) {
        const c = n.callee;
        const targets = c.type === 'MemberExpression' && propName(c).some((p) => p === 'call' || p === 'apply') ? fnsOf(c.object) : fnsOf(c);
        for (const f of targets) run(f, gate);
        if (domForEach(c)) for (const f of fnsOf(n.arguments[0])) run(f, gate ?? selectorGate(c));
      }
    }
  }
  const startupEffect = (name: string, n: Node, probe = false, ownGate: Set<string> | null = null) => {
    const owner = ownerOf.get(n);
    if (!owner || startup.has(owner)) {
      const gate = (owner ? startup.get(owner) : null) ?? ownGate;
      facts.push({ kind: 'effect', name, offset: n.start, atLoad: true, ...(probe ? { inertProbe: true } : {}), ...(gate ? { selectors: [...gate] } : {}) });
    }
  };

  // ---- pass 3: collect facts
  const facts: Fact[] = [];
  const emit = (kind: FactKind, name: string, n: Node, checked = name) => facts.push({ kind, name, offset: n.start, ...(runsAtLoad(n) ? { atLoad: true } : {}),
    ...((kind === 'write' || kind === 'patch') && isGuarded(n, checked) ? { guarded: true } : {}), ...(kind === 'patch' ? { members: [checked] } : {}) });
  const extend = (name: string, n: Node, target: string, base: Node) =>
    facts.push({ kind: 'extend', name, target, direct: exactOf(base).has(target), members: exactOf(base).has(target) ? [name] : [...viaOf(base)], offset: n.start });
  /** `if (window.X) X.go()`, `typeof X`, `window.X && ...`: works without X. */
  const isGuarded = (n: Node, name: string): boolean => {
    const says = (t: Node): boolean => {
      const todo = [t];
      for (let i = 0; todo.length && i < 200; i++) {
        const x = todo.pop();
        if ((x.type === 'Identifier' && x.name === name) || (x.type === 'MemberExpression' && propName(x).includes(name))) return true;
        todo.push(...children(x));
      }
      return false;
    };
    for (let c = n, p = parentOf.get(n); p && !isFn(p); c = p, p = parentOf.get(p)) {
      if (p.type === 'UnaryExpression' && p.operator === 'typeof') return true;
      if (p.type === 'LogicalExpression' && (c === p.left || says(p.left))) return true;
      if ((p.type === 'ConditionalExpression' || p.type === 'IfStatement') && (c === p.test || says(p.test))) return true;
    }
    return false;
  };
  const read = (name: string, n: Node) =>
    facts.push({ kind: 'read', name, offset: n.start, ...(runsAtLoad(n) ? { atLoad: true } : {}), ...(isGuarded(n, name) ? { guarded: true } : {}) });

  if (!opts.module) for (const name of root.vars.keys()) facts.push({ kind: 'write', name, offset: 0 });

  const writeTo = (left: Node, at: Node): void => {
    if (left.type === 'Identifier') { if (!lookup(left)) emit('write', left.name, at); return; }
    if (left.type !== 'MemberExpression') return;
    const props = propName(left);
    if (isGlobal(left.object) && props.some((p) => (opts.builtins.has(p) && /^on[a-z]/i.test(p)) || p === 'location'))
      startupEffect('changes browser state or an event handler', at);
    if (pageDom(left.object) || [...namesOf(left.object)].some((g) => /^(document|location|history|localStorage|sessionStorage)$/.test(g)))
      startupEffect('changes browser state', at);
    if (pageDom(left.object)) for (const p of props) if (/^(addEventListener|removeEventListener)$/.test(p)) emit('patch', 'EventTarget', at, p);
    if (isGlobal(left.object)) {
      if (props.length) for (const p of props) emit('write', p, at);
      else emit('dynamic-write', '', at);
    }
    for (const g of namesOf(left.object)) {
      if (opts.builtins.has(g)) {
        // `document.title = x` is normal; replacing methods on prototypes is not.
        if (/(^|\.)prototype$/.test(memberPath(left.object))) emit('patch', g, at, props[0] ?? g);
      } else {
        for (const p of props) extend(p, at, g, left.object);
        if (!props.length) facts.push({ kind: 'host-call', name: '[computed]', target: g, offset: at.start });
      }
    }
  };
  const memberPath = (n: Node): string =>
    n.type === 'MemberExpression' && !n.computed ? `${memberPath(n.object)}.${n.property.name}` : n.type === 'Identifier' ? n.name : '?';

  /** `JSON.parse`: a member of a built-in, so not something a plugin added. */
  const ofBuiltin = (n: Node): boolean => n.type === 'Identifier' && !lookup(n) && opts.builtins.has(n.name);

  const textOf = (value: string, n: Node) => {
    for (const m of value.matchAll(/[A-Za-z_$][\w$]*/g)) {
      const code = /^\s*[([]|^\.[A-Za-z_$]/.test(value.slice(m.index + m[0].length, m.index + m[0].length + 8)) && !/[\w/@.#-]/.test(value[m.index - 1] ?? ' ');
      facts.push({ kind: 'text', name: m[0], offset: n.start, ...(runsAtLoad(n) ? { atLoad: true } : {}), ...(code ? { code: true } : {}), ...(m[0] === value ? { whole: true } : {}), ...(isProbeCall(parentOf.get(n)) ? { inertProbe: true } : {}) });
    }
  };

  /** Reading a property through a standard reflection API or a pattern is
   * still a global read. Unknown keys (including rest patterns) can read any
   * global, so the caller must not claim that a library is unused. */
  const globalKeys = (keys: Iterable<string>, n: Node) => {
    const names = [...keys];
    if (names.length) for (const name of names) read(name, n);
    else emit('dynamic-read', '', n);
  };
  const readPattern = (pattern: Node, value: Node) => {
    if (pattern?.type !== 'ObjectPattern' || !isGlobal(value)) return;
    for (const p of pattern.properties) {
      if (p.type !== 'Property') emit('dynamic-read', '', p);
      else globalKeys(p.computed ? stringsOf(p.key) : [p.key.name ?? String(p.key.value)], p);
    }
  };

  // EventTarget's null listener is a common capability probe. Options are
  // evaluated even when no listener is installed, so only suppress this effect
  // when their evaluation is restricted to primitive values or writes to
  // private local flags (e.g. testing support for the passive option).
  const mutablePrivate = new Map<Binding, Node>();
  const optionObjects = new Map<Binding, Node>();
  for (const n of nodes) if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier') {
    const b = lookup(n.id);
    const kind = parentOf.get(n)?.kind;
    if (!b || b === root.vars.get(n.id.name)) continue;
    if ((kind === 'let' || kind === 'var') && (n.init?.type === 'Literal' ||
        (n.init?.type === 'UnaryExpression' && n.init.argument.type === 'Literal'))) mutablePrivate.set(b, n);
    if (kind === 'const' && n.init?.type === 'ObjectExpression') optionObjects.set(b, n.init);
  }
  const listenerName = (name: string) => /^(addEventListener|removeEventListener)$/.test(name);
  const nativeListener = (c: Node): boolean =>
    [...exactOf(c)].some(listenerName) || (c?.type === 'MemberExpression' && pageDom(c.object) && propName(c).some(listenerName));
  const nullArgs = (args: Node[]): boolean => args[0]?.type === 'Literal' && typeof args[0].value === 'string' &&
    args[1]?.type === 'Literal' && args[1].value === null;
  // A local const object can still be mutated or escape. Only trust an object
  // whose other references are arguments to the same kind of null probe.
  for (const ref of nodes) if (ref.type === 'Identifier' && !declared.has(ref) && !isName(ref)) {
    const b = lookup(ref);
    if (!b || !optionObjects.has(b)) continue;
    const p = parentOf.get(ref);
    if (p?.type !== 'CallExpression' || p.arguments[2] !== ref || !nativeListener(p.callee) || !nullArgs(p.arguments)) optionObjects.delete(b);
  }
  const primitive = (n: Node, optionOwner: Node = null, optionStart = 0): boolean => {
    if (!n) return false;
    if (n.type === 'Literal') return n.value === null || (typeof n.value !== 'object' && typeof n.value !== 'bigint');
    if (n.type === 'UnaryExpression' && /^(\!|void|typeof|\+|-|~)$/.test(n.operator)) return primitive(n.argument, optionOwner, optionStart);
    if (optionOwner && n.type === 'AssignmentExpression' && n.operator === '=' && n.left.type === 'Identifier') {
      const b = lookup(n.left);
      const decl = b && mutablePrivate.get(b);
      return !!decl && ownerOf.get(decl) === optionOwner && decl.start < optionStart && primitive(n.right, optionOwner, optionStart);
    }
    if (n.type === 'SequenceExpression') return n.expressions.every((e: Node) => primitive(e, optionOwner, optionStart));
    return false;
  };
  const safeOptions = (n: Node): boolean => {
    if (!n || (n.type === 'Literal' && typeof n.value === 'boolean')) return true;
    const b = n.type === 'Identifier' ? lookup(n) : null;
    const obj = b ? optionObjects.get(b) : n;
    return obj?.type === 'ObjectExpression' && obj.properties.every((p: Node) => {
      if (p.type !== 'Property' || p.computed || !/^(capture|once|passive)$/.test(p.key.name ?? p.key.value)) return false;
      if (p.kind === 'init') return primitive(p.value);
      if (p.kind !== 'get' || !isFn(p.value) || p.value.body.type !== 'BlockStatement') return false;
      return p.value.body.body.every((stmt: Node) =>
        (stmt.type === 'ReturnStatement' && primitive(stmt.argument, ownerOf.get(obj), obj.start)) ||
        (stmt.type === 'ExpressionStatement' && primitive(stmt.expression, ownerOf.get(obj), obj.start)));
    });
  };
  const nullListenerProbe = (args: Node[], unknownArgs = false): boolean =>
    !unknownArgs && nullArgs(args) && args.length <= 3 && safeOptions(args[2]);
  const isProbeCall = (n: Node): boolean => n?.type === 'CallExpression' && nativeListener(n.callee) && nullListenerProbe(n.arguments);
  const writeOnly = new Set<Node>();
  for (const n of nodes) {
    if (n.type === 'AssignmentExpression') {
      if (n.operator === '=') writeOnly.add(n.left);
      writeTo(n.left, n);
    }
  }
  // A private function declaration creates a fresh ordinary function object
  // each time its enclosing function runs. Before it escapes, assigning a
  // member on it defines an API; it does not call the member. Restrict this
  // proof to unconditional writes in the declaring function's own body, with
  // no previous non-definition reference or nested reference to the binding.
  // In particular, a write on a parameter, a global or an arbitrary receiver
  // remains uncertain (it could invoke a setter).
  const references = new Map<Binding, Node[]>();
  for (const n of nodes) if (n.type === 'Identifier' && !declared.has(n) && !isName(n)) {
    const b = lookup(n);
    if (b?.fns.size === 1 && [...b.fns][0]?.type === 'FunctionDeclaration' && b !== root.vars.get(n.name)) {
      if (!references.has(b)) references.set(b, []);
      references.get(b)!.push(n);
    }
  }
  const bodyMemberWrite = (member: Node, owner: Node): boolean => {
    const assignment = parentOf.get(member);
    if (!assignment || assignment.type !== 'AssignmentExpression' || assignment.operator !== '=' || assignment.left !== member) return false;
    if (member.computed && !(member.property.type === 'Literal' && typeof member.property.value === 'string')) return false;
    if (propName(member).some((name) => name === '__proto__' || name === 'prototype')) return false;
    const value = assignment.right;
    // Evaluating the value itself must not invoke a helper or an accessor.
    if (!isFn(value) && value.type !== 'Literal') {
      const binding = value.type === 'Identifier' ? lookup(value) : null;
      const fn = binding?.fns.size === 1 ? [...binding.fns][0] : null;
      if (!fn || fn.type !== 'FunctionDeclaration' || parentOf.get(fn) !== owner.body) return false;
    }
    let expression = assignment;
    while (parentOf.get(expression)?.type === 'SequenceExpression') expression = parentOf.get(expression);
    const stmt = parentOf.get(expression);
    return stmt?.type === 'ExpressionStatement' && parentOf.get(stmt) === owner.body;
  };
  const localDefinition = (member: Node): boolean => {
    if (!writeOnly.has(member) || member.object.type !== 'Identifier') return false;
    const b = lookup(member.object);
    if (!b || b === root.vars.get(member.object.name) || b.fns.size !== 1 || b.global || b.names.size || b.exact.size || b.strings.size) return false;
    const fn = [...b.fns][0]!;
    const owner = ownerOf.get(fn);
    if (!owner || fn.type !== 'FunctionDeclaration' || parentOf.get(fn) !== owner.body || !bodyMemberWrite(member, owner)) return false;
    // Before the definition, this function body may only perform inert
    // declarations and other own-member definitions on the same binding.
    // A prior arbitrary call could have installed a prototype setter.
    const assignment = parentOf.get(member);
    const ownWrite = (expression: Node) => expression.type === 'AssignmentExpression' && expression.left.type === 'MemberExpression' &&
      expression.left.object.type === 'Identifier' && lookup(expression.left.object) === b && bodyMemberWrite(expression.left, owner);
    const prefix = (expression: Node): boolean => {
      if (expression === assignment) return true;
      if (expression.type === 'SequenceExpression') {
        for (const x of expression.expressions) {
          if (x === assignment || (x.type === 'SequenceExpression' && x.start <= assignment.start && assignment.end <= x.end)) return prefix(x);
          if (!ownWrite(x)) return false;
        }
        return true;
      }
      return ownWrite(expression);
    };
    for (const stmt of owner.body.body) {
      if (stmt.start > member.start) break;
      if (stmt.type === 'FunctionDeclaration' || stmt.type === 'EmptyStatement') continue;
      if (stmt.type === 'VariableDeclaration' && stmt.declarations.every((d: Node) =>
        d.id.type === 'Identifier' && (!d.init || isFn(d.init) || d.init.type === 'Literal'))) continue;
      if (stmt.type !== 'ExpressionStatement' || !prefix(stmt.expression)) return false;
      if (stmt.start <= member.start && member.end <= stmt.end) break;
    }
    return (references.get(b) ?? []).every((ref) => {
      if (ownerOf.get(ref) !== owner) return false;
      if (ref.start >= member.start) return true;
      const p = parentOf.get(ref);
      return p?.type === 'MemberExpression' && p.object === ref && bodyMemberWrite(p, owner);
    });
  };
  for (const n of nodes) {
    switch (n.type) {
      case 'Identifier':
        if (declared.has(n) || isName(n)) break;
        // Top-level names are shared between scripts, so using one counts as a global read.
        if (!writeOnly.has(n)) { const b = lookup(n); if (!b || (!opts.module && b === root.vars.get(n.name))) read(n.name, n); }
        break;
      case 'MemberExpression': {
        const props = propName(n);
        if (isGlobal(n.object)) {
          if (writeOnly.has(n)) break;
          if (props.length) for (const p of props) read(p, n);
          else emit('dynamic-read', '', n);
        } else for (const p of props) facts.push({ kind: 'prop', name: p, offset: n.start, ...(runsAtLoad(n) ? { atLoad: true } : {}), ...(ofBuiltin(n.object) ? { direct: false } : {}), ...(parentOf.get(n)?.callee === n ? { call: true } : {}), ...(localDefinition(n) ? { localDefinition: true } : {}), ...(isProbeCall(parentOf.get(n)) ? { inertProbe: true } : {}) });
        break;
      }
      case 'VariableDeclarator': readPattern(n.id, n.init); break;
      case 'AssignmentExpression': readPattern(n.left, n.right); break;
      case 'Literal': if (typeof n.value === 'string') textOf(n.value, n); break;
      case 'TemplateElement': textOf(n.value.raw, n); break;
      case 'Property':
        if (!n.computed && parentOf.get(n)?.type === 'ObjectExpression') facts.push({ kind: 'key', name: n.key.name ?? String(n.key.value), offset: n.start });
        break;
      case 'ImportExpression': emit('loads-script', 'import()', n); break;
      case 'ImportDeclaration': emit('loads-script', 'import', n); break;
      case 'NewExpression':
      case 'CallExpression': {
        const c = n.callee;
        if (runsAtLoad(n)) {
          const method = c.type === 'MemberExpression' ? propName(c)[0] ?? '' : '';
          const hosts = c.type === 'MemberExpression' ? (isGlobal(c.object) ? exactOf(c) : namesOf(c.object)) : exactOf(c);
          if (method !== 'extend') for (const g of hosts) if (!opts.builtins.has(g)) facts.push({
            kind: 'host-call', name: n.type === 'NewExpression' ? 'new' : method, target: g, offset: n.start,
            members: c.type === 'MemberExpression' ? [...viaOf(c.object)] : [],
            strings: n.arguments.flatMap((a: Node) => [...stringsOf(a)]).filter((s: string) => s.length < 60),
            keys: n.arguments.flatMap((a: Node) => (a.type === 'ObjectExpression' ? a.properties : [])).filter((p: Node) => p.type === 'Property' && !p.computed).map((p: Node) => p.key.name ?? String(p.key.value)),
          });
        }
        // Standard browser operations, not names of third-party libraries.
        const browserCall = (name: string, args: Node[] = n.arguments, unknownArgs = false) => {
          if (/^(setTimeout|setInterval|requestAnimationFrame|requestIdleCallback|queueMicrotask)$/.test(name)) startupEffect('schedules work', n);
          if (/^(fetch|XMLHttpRequest|WebSocket|EventSource|Worker|SharedWorker)$/.test(name)) startupEffect('starts network or background work', n);
          if (/^(scroll|scrollTo|scrollBy|focus|blur|open|close|moveTo|moveBy|resizeTo|resizeBy|alert|confirm|prompt|print)$/.test(name)) startupEffect('changes browser UI', n);
          if (listenerName(name) && nullListenerProbe(args, unknownArgs)) {
            startupEffect('may invoke a replaced event API', n, true);
            return;
          }
          if (/^(addEventListener|removeEventListener|dispatchEvent|postMessage)$/.test(name)) startupEffect('changes or dispatches browser events', n);
        };
        // Dynamic execution is a property of a callable value, not just the
        // syntax of its name: window.eval, a local alias, and eval.call can
        // all execute code that names any loaded library.
        const globalCall = (targets: Iterable<string>, args: Node[], unknownArgs = false) => {
          const source = args[0];
          for (const target of targets) {
            browserCall(target, args, unknownArgs);
            if (target === 'eval' || target === 'Function') emit('dynamic-read', target, n);
            if (target === 'importScripts') emit('loads-script', target, n);
            if ((target === 'setTimeout' || target === 'setInterval') &&
                (unknownArgs || stringsOf(source).size || source?.type === 'TemplateLiteral' ||
                  (source?.type === 'BinaryExpression' && source.operator === '+' &&
                    (stringsOf(source.left).size || stringsOf(source.right).size)))) emit('dynamic-read', target, n);
          }
        };
        globalCall(exactOf(c), n.arguments);
        if (c.type === 'MemberExpression') {
          const receiver = exactOf(c.object);
          const withArrayArgs = (targets: Iterable<string>, list: Node) => {
            // The code argument may be supplied by a computed array.
            const known = list?.type === 'ArrayExpression';
            globalCall(targets, known ? list.elements : [], !known);
          };
          for (const method of propName(c)) {
            if (method === 'call') globalCall(receiver, n.arguments.slice(1));
            if (method === 'apply') {
              withArrayArgs(receiver, n.arguments[1]);
              if (receiver.has('Reflect')) withArrayArgs(exactOf(n.arguments[0]), n.arguments[2]);
            }
          }
        }
        if (c.type !== 'MemberExpression') break;
        if (subscribes(c) ||
            (propName(c).some((p) => p === 'call' || p === 'apply') && subscribes(c.object)) ||
            (exactOf(c.object).has('Reflect') && propName(c).includes('apply') && subscribes(n.arguments[0]))) {
          startupEffect('subscribes to browser changes', n);
        }
        if (pageUiCall(c) ||
            (propName(c).some((p) => p === 'call' || p === 'apply') && pageUiCall(c.object)) ||
            (exactOf(c.object).has('Reflect') && propName(c).includes('apply') && pageUiCall(n.arguments[0]))) {
          startupEffect('changes browser UI', n);
        }
        const receiverNames = namesOf(c.object);
        const dom = pageDom(c.object);
        if (domForEach(c) && !fnsOf(n.arguments[0]).size) startupEffect('passes page elements to an unresolved callback', n, false, selectorGate(c));
        for (const method of propName(c)) {
          if ((dom || receiverNames.has('document')) && /^(addEventListener|removeEventListener|dispatchEvent)$/.test(method)) browserCall(method);
          if ((dom || receiverNames.has('document')) && /^(append|appendChild|prepend|insertBefore|insertAdjacentHTML|insertAdjacentElement|insertAdjacentText|replaceChild|replaceChildren|replaceWith|removeChild|remove|setAttribute|removeAttribute|toggleAttribute|write|writeln|add|remove|toggle)$/.test(method)) startupEffect('changes the document', n);
          if ((receiverNames.has('localStorage') || receiverNames.has('sessionStorage')) && /^(setItem|removeItem|clear)$/.test(method)) startupEffect('changes browser storage', n);
          if (receiverNames.has('navigator') && method === 'sendBeacon') startupEffect('sends a network request', n);
          if ((receiverNames.has('history') || receiverNames.has('location')) && /^(pushState|replaceState|back|forward|go|assign|replace|reload)$/.test(method)) startupEffect('changes navigation', n);
        }
        const [a0, a1] = n.arguments;
        // Recognize the standard APIs only when the receiver is not shadowed.
        const receiver = c.object;
        if (isGlobal(a0) && receiver.type === 'Identifier' && !lookup(receiver)) {
          for (const method of propName(c)) {
            if ((receiver.name === 'Reflect' && (method === 'get' || method === 'getOwnPropertyDescriptor' || method === 'has')) ||
                (receiver.name === 'Object' && (method === 'getOwnPropertyDescriptor' || method === 'hasOwn'))) globalKeys(stringsOf(a1), n);
            if ((receiver.name === 'Reflect' && method === 'ownKeys') ||
                (receiver.name === 'Object' && /^(keys|values|entries|getOwnPropertyNames|getOwnPropertySymbols|getOwnPropertyDescriptors)$/.test(method))) emit('dynamic-read', method, n);
          }
        }
        if (c.computed) break;
        const method = c.property.name;
        if (method === 'createElement' && [...stringsOf(a0)].some((s) => s.toLowerCase() === 'script')) emit('loads-script', 'createElement', n);
        if (method === 'define') for (const s of stringsOf(a0)) if (/^[a-z][\w.]*-[\w.-]*$/.test(s)) emit('element', s, n);
        const finds = /^(querySelector|querySelectorAll|getElementById|getElementsByClassName|getElementsByTagName)$/.test(method);
        if (finds && runsAtLoad(n)) {
          const prefix = method === 'getElementById' ? '#' : method === 'getElementsByClassName' ? '.' : '';
          const found = [...stringsOf(a0)];
          for (const s of found.length ? found : ['']) emit('query', s && prefix + s, n);
        }
        if (method === 'getScript') emit('loads-script', method, n);
        if ((method === 'write' || method === 'writeln') && namesOf(c.object).has('document')) emit('loads-script', 'document.write', n);
        if (method === 'defineProperty' && c.object.type === 'Identifier' && c.object.name === 'Object' && a0) {
          const names = stringsOf(a1);
          if (pageDom(a0)) for (const s of names) if (/^(addEventListener|removeEventListener)$/.test(s)) emit('patch', 'EventTarget', n, s);
          if (isGlobal(a0)) { if (names.size) for (const s of names) emit('write', s, n); else emit('dynamic-write', '', n); }
          for (const g of namesOf(a0)) {
            if (opts.builtins.has(g)) { if (/(^|\.)prototype$/.test(memberPath(a0))) emit('patch', g, n); }
            else for (const s of names) extend(s, n, g, a0);
          }
        }
        if (method === 'extend' || method === 'assign') {
          // $.fn.extend({ plugin() {} }), Object.assign(L, {...})
          // `$.extend(a)` adds to $ itself, `$.extend(a, b)` adds to a.
          const list = a0?.type === 'Literal' && a0.value === true ? n.arguments.slice(1) : n.arguments;
          const onto = method === 'assign' || list.length > 1;
          const base = onto ? list[0] : c.object;
          // `L.Layer.extend({...})` makes a new class and leaves L.Layer alone.
          if (!onto && base.type === 'MemberExpression' && /^[A-Z]/.test(propName(base)[0] ?? '')) break;
          const obj = onto ? list.slice(1) : list;
          if (method === 'assign' && a0 && isGlobal(a0)) emit('dynamic-write', '', n);
          for (const g of base ? namesOf(base) : []) if (opts.builtins.has(g)) {
            if (method === 'assign' && /(^|\.)prototype$/.test(memberPath(base))) emit('patch', g, n);
          } else
            for (const o of obj) if (o.type === 'ObjectExpression')
              for (const p of o.properties) if (p.type === 'Property' && !p.computed) extend(p.key.name ?? String(p.key.value), p, g, base);
        }
        break;
      }
    }
  }

  const functions: TopLevelFunction[] = [];
  for (const s of program.body) {
    if (s.type === 'FunctionDeclaration' && s.id) functions.push({ name: s.id.name, start: s.start, end: s.end });
    else if (s.type === 'VariableDeclaration')
      for (const d of s.declarations) if (d.id.type === 'Identifier' && isFn(d.init)) functions.push({ name: d.id.name, start: d.start, end: d.end });
  }
  return { facts, functions, incomplete };
}
