/**
 * A string that matches a schema `pattern` within the length bounds, or undefined when the pattern
 * uses syntax this small builder does not handle (look-arounds, back-references, `\p{...}`) or no
 * string fits.
 * It covers the common shapes: literals, classes, escapes, groups, alternation and quantifiers. The
 * result is always checked with the real RegExp, so a wrong guess is never returned.
 */
export function patternExample(pattern: string, minLength = 0, maxLength = Infinity): string | undefined {
  let regex: RegExp;
  try {
    regex = new RegExp(pattern);
  } catch {
    return undefined;
  }
  let value: string | undefined;
  try {
    const parser = new Parser(pattern);
    const tree = parser.alternation();
    if (!parser.done()) return undefined;
    const shortest = build(tree, { extra: 0 });
    if (shortest === undefined) return undefined;
    value = build(tree, { extra: Math.max(0, minLength - shortest.length) });
  } catch {
    // Unsupported syntax, or a value too long to build.
    return undefined;
  }
  if (value === undefined || value.length < minLength || value.length > maxLength || !regex.test(value)) return undefined;
  return value;
}

type Node =
  | { kind: 'char'; value: string }
  | { kind: 'empty' }
  | { kind: 'sequence'; items: Node[] }
  | { kind: 'choice'; options: Node[] }
  | { kind: 'repeat'; node: Node; min: number; max: number };

const unsupported = (): never => { throw new Error('unsupported pattern'); };

// Characters tried, in order, for a class or an escape: a letter first keeps the value readable.
const CANDIDATES = [
  ...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
  ...' -_.@:/+#,;=!~*()[]{}$^|?&%\'"<>\\`\t\n',
];

/** The first candidate the one-character regex source accepts. */
function pick(source: string): Node {
  const single = new RegExp(`^(?:${source})$`);
  const found = CANDIDATES.find(candidate => single.test(candidate));
  if (found !== undefined) return { kind: 'char', value: found };
  const code = /^\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4}))$/.exec(source);
  return code ? { kind: 'char', value: String.fromCharCode(parseInt(code[1] || code[2], 16)) } : unsupported();
}

class Parser {
  private index = 0;

  constructor(private readonly source: string) {}

  done(): boolean {
    return this.index >= this.source.length;
  }

  alternation(): Node {
    const options = [this.sequence()];
    while (this.peek() === '|') {
      this.index++;
      options.push(this.sequence());
    }
    return options.length === 1 ? options[0] : { kind: 'choice', options };
  }

  private peek(): string | undefined {
    return this.source[this.index];
  }

  private sequence(): Node {
    const items: Node[] = [];
    while (!this.done() && this.peek() !== '|' && this.peek() !== ')') {
      const atom = this.atom();
      items.push(this.quantified(atom));
    }
    return { kind: 'sequence', items };
  }

  private atom(): Node {
    const char = this.source[this.index++];
    if (char === '^' || char === '$') return { kind: 'empty' };
    if (char === '.') return pick('.');
    if (char === '(') return this.group();
    if (char === '[') return this.characterClass();
    if (char === '\\') return this.escape();
    if (char === '*' || char === '+' || char === '?') return unsupported();
    return { kind: 'char', value: char };
  }

  private group(): Node {
    if (this.source.startsWith('?:', this.index)) this.index += 2;
    else if (this.source.startsWith('?<', this.index) && !/^\?<[=!]/.test(this.source.slice(this.index))) {
      const end = this.source.indexOf('>', this.index);
      if (end < 0) unsupported();
      this.index = end + 1;
    } else if (this.peek() === '?') unsupported();
    const inner = this.alternation();
    if (this.source[this.index++] !== ')') unsupported();
    return inner;
  }

  private characterClass(): Node {
    const start = this.index - 1;
    while (!this.done() && this.peek() !== ']') this.index += this.peek() === '\\' ? 2 : 1;
    if (this.done()) unsupported();
    this.index++;
    return pick(this.source.slice(start, this.index));
  }

  private escape(): Node {
    const char = this.source[this.index];
    // Back-references, and Unicode property escapes (a literal `p` without the `u` flag).
    if (char === undefined || /[1-9kpP]/.test(char)) return unsupported();
    if (char === 'b' || char === 'B') {
      this.index++;
      return { kind: 'empty' };
    }
    const long = /^(?:x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|c[a-zA-Z])/.exec(this.source.slice(this.index));
    const length = long ? long[0].length : 1;
    const source = this.source.slice(this.index - 1, this.index + length);
    this.index += length;
    return pick(source);
  }

  private quantified(node: Node): Node {
    const char = this.peek();
    let min: number;
    let max: number;
    if (char === '*' || char === '+' || char === '?') {
      this.index++;
      [min, max] = char === '*' ? [0, Infinity] : char === '+' ? [1, Infinity] : [0, 1];
    } else {
      const braces = /^\{(\d+)(,(\d*))?\}/.exec(this.source.slice(this.index));
      if (!braces) return node;
      this.index += braces[0].length;
      min = Number(braces[1]);
      max = braces[2] === undefined ? min : braces[3] ? Number(braces[3]) : Infinity;
    }
    if (this.peek() === '?') this.index++;
    if (min > 1000 || min > max) unsupported();
    return { kind: 'repeat', node, min, max };
  }
}

/** The shortest string of the tree; the first repeat with room takes `extra` characters more. */
function build(node: Node, state: { extra: number }): string | undefined {
  if (node.kind === 'char') return node.value;
  if (node.kind === 'empty') return '';
  if (node.kind === 'choice') return build(node.options[0], state);
  if (node.kind === 'sequence') {
    let out = '';
    for (const item of node.items) {
      const part = build(item, state);
      if (part === undefined) return undefined;
      out += part;
    }
    return out;
  }
  const unit = build(node.node, { extra: 0 });
  if (unit === undefined) return undefined;
  let out = unit.repeat(node.min);
  for (let count = node.min; state.extra > 0 && count < node.max && unit.length > 0; count++) {
    out += unit;
    state.extra -= unit.length;
  }
  return out;
}
