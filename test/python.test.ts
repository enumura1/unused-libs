import { describe, expect, test } from 'vitest';
import { CHART, run, tag } from './helpers.js';

const PY = { 'manage.py': '', 'app/views.py': 'def home(request):\n    return render(request, "a.html", {"title": title})\n' };
const base = (head: string, body = '{% block content %}{% endblock %}') => `<!doctype html><html>${head}<body>${body}</body></html>`;
const chart = async (files: Record<string, string>) => (await run({ ...PY, ...files })).of('chart.js');
const reason = async (files: Record<string, string>) => {
  const l = await chart(files);
  expect(l.verdict).toBe('likely');
  return l.reasons.join();
};

test('an unused library in a layout with ordinary pages', async () => {
  const l = await chart({
    't/base.html': base(tag(CHART), '{% block content %}{% endblock %}{% csrf_token %}'),
    't/a.html': `{% extends "base.html" %}{% load static %}{% block content %}
      <h1 class="{{ c }}">{{ title|upper }}</h1>{% if user %}<p>{% trans "Hi" %}</p>{% else %}<a href="{% url 'x' %}">x</a>{% endif %}
      <script>const u = "{% url 'x' %}", n = [{% for i in xs %}{{ i }}{% if not forloop.last %},{% endif %}{% endfor %}]; fetch(u + n);</script>
    {% endblock %}`,
  });
  expect(l.reasons.join()).toContain('nothing uses `Chart`');
  expect(l.verdict).toBe('unused');
});

describe('found across templates', () => {
  const child = (block: string, code: string) => ({ 't/a.html': `{% extends "base.html" %}{% block ${block} %}${code}{% endblock %}` });
  test('in a child page', async () => {
    expect((await chart({ 't/base.html': base(tag(CHART)), ...child('content', '<script>new Chart()</script>') })).verdict).toBe('used');
  });
  test('in a block that the layout puts inside a script', async () => {
    const layout = { 't/base.html': base(tag(CHART), '<script>{% block js %}{% endblock %}</script>') };
    expect((await chart({ ...layout, ...child('js', 'new Chart()') })).verdict).toBe('used');
    expect((await chart({ ...layout, ...child('js', 'alert(1)') })).verdict).toBe('unused');
  });
  test('in a block that the layout puts inside a tag', async () => {
    const layout = { 't/base.html': `<html>${tag(CHART)}<body {% block attrs %}{% endblock %}><script>function draw() { new Chart() }</script></body></html>` };
    expect((await chart({ ...layout, ...child('attrs', 'onload="draw()"') })).verdict).toBe('used');
  });
  test('in an else branch or an included file', async () => {
    expect((await chart({ 't/a.html': base(tag(CHART), '<script>{% if a %}var b{% else %}new Chart(){% endif %}</script>') })).verdict).toBe('used');
    expect((await chart({ 't/a.html': base(tag(CHART), '{% include "p/b.html" %}'), 't/p/b.html': '<script>new Chart()</script>' })).verdict).toBe('used');
  });
  test('but not in a page with another layout', async () => {
    expect((await chart({ 't/one.html': base(tag(CHART)), 't/two.html': base('', '<script>new Chart()</script>') })).verdict).toBe('unused');
  });
});

describe('must be reviewed', () => {
  test('missing and computed templates', async () => {
    expect(await reason({ 't/a.html': base(tag(CHART), '{% include "gone.html" %}') })).toContain('"gone.html" is not in the scanned files');
    expect(await reason({ 't/a.html': base(tag(CHART), '{% include name %}') })).toContain('computed name');
  });
  test.each([
    ['{{ body|safe }}', 'prints unescaped content'],
    ['{% autoescape off %}{{ body }}{% endautoescape %}', 'escaping is turned off'],
    ['{{ form.media }}', 'may print script tags'],
    ['{% render_bundle "main" %}', '{% render_bundle %}'],
  ])('unescaped output in a template: %s', async (body, why) => {
    expect(await reason({ 't/a.html': base(tag(CHART), body) })).toContain(why);
  });
  test.each([
    'x = mark_safe(body)',
    'x = Markup(f"<b>{y}</b>")',
    'from django.utils.safestring import mark_safe as ok',
    'x = map(mark_safe, rows)',
    'x = format_html(fmt, a)',
    '@mark_safe\ndef f(): ...',
    'class A:\n    def __html__(self): ...',
    'T = [{"OPTIONS": {"autoescape": False}}]',
    'from jinja2 import Environment\nenv = Environment(loader=x)',
  ])('unescaped output in Python: %s', async (code) => {
    expect(await reason({ 't/a.html': base(tag(CHART), '{{ body }}'), 'app/x.py': code })).toContain('x.py:');
  });
  test('a call written in a Python string', async () => {
    const l = await chart({ 't/a.html': base(tag(CHART)), 'app/x.py': 'HTML = """<script>new Chart(x)</script>"""' });
    expect(l.verdict).toBe('used');
    expect(l.reasons.join()).toContain('server code writes a call to it');
  });
  test('no Python code, or a file type that is not escaped', async () => {
    expect((await run({ 't/a.html': base(tag(CHART), '{% if a %}{{ b }}{% endif %}') })).of('chart.js').reasons.join()).toContain('no Python code');
    expect(await reason({ 't/a.jinja': base(tag(CHART), '{{ b }}') })).toContain('not escaped by default');
  });
});

test.each([
  'x = mark_safe("<b>ok</b>")',
  'x = format_html("<b>{}</b>", y)',
  '# mark_safe(body)',
  'from django.utils.safestring import mark_safe',
  'from jinja2 import Environment, select_autoescape\nenv = Environment(autoescape=select_autoescape())',
])('harmless Python is not a reason for doubt: %s', async (code) => {
  expect((await chart({ 't/a.html': base(tag(CHART), '{{ body }}'), 'app/x.py': code })).verdict).toBe('unused');
});

test('JSON is data only when every value comes from json.dumps', async () => {
  const html = { 't/a.html': base(tag(CHART), '<script>const rows = {{ rows|safe }};</script>') };
  const made = 'render(r, "a.html", {"rows": json.dumps(rows)})';
  expect((await chart({ ...html, 'app/x.py': made })).verdict).toBe('unused');
  expect(await reason({ ...html, 'app/x.py': `${made}\nrender(r, "a.html", {"rows": code})` })).toContain('unescaped');
  expect(await reason({ ...html, 'app/x.py': 'def f(rows):\n    render(r, "a.html", {"rows": rows})' })).toContain('unescaped');
  expect((await chart({ 't/a.html': base(tag(CHART), '<script>const rows = {{ rows|tojson|safe }};</script>') })).verdict).toBe('unused');
});

test("the project's own scripts and tags", async () => {
  const own = { 'static/js/app.js': 'new Chart()' };
  for (const src of ["{% static 'js/app.js' %}", "{{ url_for('static', filename='js/app.js') }}", '{{ STATIC_URL }}js/app.js',
    "{{ admin_static.url(filename='js/app.js', v='1.0') }}", '/static/js/app.js?v={{ version }}'])
    expect((await chart({ 't/a.html': base(`${tag(CHART)}<script src="${src}"></script>`), ...own })).verdict, src).toBe('used');
  expect((await chart({ 't/a.html': base(tag(CHART), '{% price x %}'), 'app/tags.py': '@register.simple_tag\ndef price(x): return x' })).verdict).toBe('unused');
});

test('a hosted service with an id from the template is still a service', async () => {
  const r = await run({ ...PY, 't/a.html': base(tag(CHART, 'https://www.googletagmanager.com/gtag/js?id={{ id }}')) });
  expect([r.of('gtag').verdict, r.of('chart.js').verdict]).toEqual(['service', 'unused']);
});

test('fixed text is followed through names and gettext', async () => {
  const page = { 't/a.html': base(tag(CHART), '{{ body }}') };
  const fixed = [
    'x = format_html(_("<b>{}</b>" "x"), y)',
    'def f(a):\n    t = "<b>{}</b>"\n    if a:\n        t += "<i>{}</i>"\n    return format_html(t, a)',
    'T = """<b>{}</b>"""\ndef f(a):\n    return format_html(T, a)',
  ];
  for (const code of fixed) expect((await chart({ ...page, 'app/x.py': code })).verdict, code).toBe('unused');
  const open = [
    'def f(a):\n    t = "<b>"\n    t += a\n    return mark_safe(t)',
    'def f(a, t="x"):\n    return mark_safe(t)',
    'def f(rows):\n    for t in rows:\n        yield mark_safe(t)',
    'T = "a"\ndef g(x):\n    global T\n    T = x\ndef f():\n    return mark_safe(T)',
    'def f(a):\n    t = "<b>%s</b>" % a\n    return mark_safe(t)',
    'def f(a):\n    t = "<b>{}</b>".format(a)\n    return mark_safe(t)',
    'def f(a):\n    t = f"<b>{a}</b>"\n    return mark_safe(t)',
    'def f(xs):\n    t = ""\n    for x in xs:\n        yield mark_safe(t)\n        t = x',
    'def f(a):\n    t, u = a\n    return mark_safe(t)',
  ];
  for (const code of open) expect(await reason({ ...page, 'app/x.py': code }), code).toContain('x.py:');
});

test('every place to check by hand is listed once', async () => {
  const l = await chart({
    't/a.html': base(tag(CHART), '{{ a }}{{ b }}'), 't/b.html': base('', '{{ c }}'),
    'app/x.py': 'def f(a):\n    return mark_safe(a)\ndef g(b):\n    return mark_safe(b)',
  });
  expect(l.checks).toHaveLength(2);
  expect(l.reasons).toHaveLength(3);
});
