/** Patterns that find the markup a library looks for. */

/** Turns a simple selector into a pattern for page source, or null if it is not simple enough to judge. */
export function selectorPattern(selector: string): RegExp | null {
  const parts = selector.split(',').map((s) => s.trim()).filter(Boolean);
  const patterns = parts.map((part) => {
    // The last piece of `.a > .b c` is the element that is looked for.
    const last = part.split(/\s*[>+~\s]\s*(?![^[]*\])/).at(-1)!.replace(/:{1,2}[\w-]+(\([^)]*\))?/g, '');
    const attribute = /\[\s*([\w:-]+)/.exec(last)?.[1];
    if (attribute) return `\\s${escape(attribute)}(?=[\\s=>/])`;
    const id = /#([\w-]+)/.exec(last)?.[1];
    if (id) return `\\sid\\s*=\\s*["']?${escape(id)}(?![\\w-])`;
    const className = /\.([\w-]+)/.exec(last)?.[1];
    if (className) return `\\sclass\\s*=\\s*(?:"[^"]*|'[^']*|)(?<![\\w-])${escape(className)}(?![\\w-])`;
    const tag = /^([a-z][\w-]*)$/i.exec(last)?.[1];
    return tag ? `<${escape(tag)}(?=[\\s>/])` : null;
  });
  return patterns.length && patterns.every((p) => p) ? new RegExp(patterns.join('|'), 'i') : null;
}

export const tagPattern = (name: string): RegExp => new RegExp(`<${escape(name)}(?=[\\s>/])`, 'i');

const escape = (s: string): string => s.replace(/[^\w-]/g, '\\$&');
