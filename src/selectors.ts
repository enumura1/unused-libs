/** Patterns that find the markup a library looks for. */

export interface Selector {
  /** One list for each alternative in `a, b`. Everything in a list has to be in the page. */
  any: RegExp[][];
  /** Names a class, an id, a data attribute or a custom tag, so finding it means something. */
  telling: boolean;
}

/** Reads a selector, or returns null if it is not simple enough to judge. */
export function readSelector(selector: string): Selector | null {
  const any: RegExp[][] = [];
  let telling = true;
  for (const part of selector.split(/,(?![^[(]*[\])])/).map((s) => s.trim()).filter(Boolean)) {
    const all: RegExp[] = [];
    let special = false;
    for (const step of part.split(/\s*[>+~]\s*|\s+(?![^[]*\])/).filter(Boolean)) {
      const plain = step.replace(/:{1,2}[\w-]+(\((?:[^()]|\([^)]*\))*\))?/g, '');
      if (!/^(?:[a-z][\w-]*|\*)?(?:[.#][\w-]+|\[[^\]]*\])*$/i.test(plain)) return null;
      const tag = /^[a-z][\w-]*/i.exec(plain)?.[0];
      if (tag) { all.push(tagPattern(tag)); special ||= tag.includes('-'); }
      for (const m of plain.matchAll(/\[\s*([\w:-]+)/g)) { all.push(new RegExp(`\\s${escape(m[1]!)}(?=[\\s=>/])`, 'i')); special ||= /^data-/.test(m[1]!); }
      for (const m of plain.replace(/\[[^\]]*\]/g, '').matchAll(/([.#])([\w-]+)/g)) {
        special = true;
        all.push(m[1] === '#' ? new RegExp(`\\sid\\s*=\\s*["']?${escape(m[2]!)}(?![\\w-])`) : new RegExp(`\\sclass\\s*=\\s*(?:"[^"]*|'[^']*|)(?<![\\w-])${escape(m[2]!)}(?![\\w-])`));
      }
    }
    any.push(all);
    telling &&= special;
  }
  return any.length && any.every((a) => a.length) ? { any, telling } : null;
}

export const tagPattern = (name: string): RegExp => new RegExp(`<${escape(name)}(?=[\\s>/])`, 'i');

const escape = (s: string): string => s.replace(/[^\w-]/g, '\\$&');
