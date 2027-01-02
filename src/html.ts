import { parse } from 'parse5';
import { maskForHtml, type Dialect } from './template.js';

export interface ScriptTag {
  /** Raw value, may still contain template actions. */
  src?: string;
  code?: string;
  module: boolean;
  /** Offset of the tag (external) or of the code (inline) in the file. */
  offset: number;
}

/** Where a template prints a value: page text, inside a tag, or in a script. */
export type Place = 'text' | 'tag' | 'script';

export interface Page {
  /** Null where inserted text cannot become an element, such as in <title>. */
  placeAt: (offset: number) => Place | null;
  scripts: ScriptTag[];
  /** Code in on* attributes and javascript: links. */
  handlers: string[];
  /** Attribute values read by frameworks (data-*, x-*, hx-*, @click...). */
  attributes: string[];
  /** Decoded static IDs and class tokens, including inert template content. */
  ids: Set<string>;
  classes: Set<string>;
}

const JS_TYPE = /^(|module|text\/babel|(text|application)\/(x-)?(java|ecma)script)$/i;
const FRAMEWORK_ATTR = /^(data-|x-|hx-|ng-|v-|@|:|_$|script$)/;

export function parsePage(source: string, dialect: Dialect = 'go'): Page {
  const page: Page = { placeAt: (at) => { const a = areas.findLast((x) => at >= x.start && at < x.end); return a ? a.place : 'text'; }, scripts: [], handlers: [], attributes: [], ids: new Set(), classes: new Set() };
  const areas: { start: number; end: number; place: Place | null }[] = [];
  const visit = (node: any): void => {
    const attrs: { name: string; value: string }[] = node.attrs ?? [];
    const loc = node.sourceCodeLocation;
    if (node.nodeName === '#comment' && loc) areas.push({ start: loc.startOffset, end: loc.endOffset, place: null });
    if (loc?.startTag) {
      const { startOffset: start, endOffset: end } = loc.startTag;
      areas.push({ start, end, place: 'tag' });
      // Nothing inserted here can become an element.
      if (['title', 'textarea', 'style', 'script'].includes(node.tagName))
        areas.push({ start: end, end: loc.endTag?.startOffset ?? loc.endOffset, place: null });
    } else if (loc && node.tagName) areas.push({ start: loc.startOffset, end: loc.endOffset, place: 'tag' }); // <img>, <br>...
    const raw = (name: string, fallback: string): string => {
      const a = loc?.attrs?.[name] ?? loc?.startTag?.attrs?.[name];
      if (!a) return fallback;
      const text = source.slice(a.startOffset, a.endOffset);
      return /\{[{%]/.test(text) ? text.slice(text.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '') : fallback;
    };
    for (const a of attrs) {
      if (a.name === 'id') page.ids.add(a.value);
      if (a.name === 'class') for (const name of a.value.split(/[\t\n\f\r ]+/)) if (name) page.classes.add(name);
      if (/^on/.test(a.name)) page.handlers.push(raw(a.name, a.value));
      else if (/^\s*javascript:/i.test(a.value)) page.handlers.push(a.value.replace(/^\s*javascript:/i, ''));
      else if (FRAMEWORK_ATTR.test(a.name)) page.attributes.push(raw(a.name, a.value));
    }
    if (node.tagName === 'script') {
      const type = attrs.find((a) => a.name === 'type')?.value.split(';')[0]!.trim() ?? '';
      if (JS_TYPE.test(type)) {
        const src = attrs.find((a) => a.name === 'src');
        const module = /^module$/i.test(type);
        if (src) page.scripts.push({ src: raw('src', src.value).trim(), module, offset: loc?.startOffset ?? 0 });
        else if (loc?.startTag) {
          const start = loc.startTag.endOffset;
          const end = loc.endTag?.startOffset ?? loc.endOffset;
          page.scripts.push({ code: source.slice(start, end), module, offset: start });
          areas.push({ start, end, place: 'script' });
        }
      }
    }
    for (const c of node.childNodes ?? []) visit(c);
    if (node.content) visit(node.content);
  };
  visit(parse(maskForHtml(source, dialect), { sourceCodeLocationInfo: true }));
  return page;
}
