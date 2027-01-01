/**
 * Hand-kept knowledge that cannot be read reliably from the code.
 * Matched against package or file names in the URL.
 */

/** Work without being called: loading them is using them. */
const SELF_ACTIVATING =
  /(^|[/@])(bootstrap|alpinejs|alpine|htmx(\.org)?|prismjs|prism|turbo|turbolinks|stimulus|unpoly|foundation|uikit|materialize|flowbite|aos|lazysizes|instant\.page|instantpage|fontawesome|font-awesome|all\.min|modernizr|polyfills?|core-js|es5-shim|es6-shim|es6-promise|webcomponentsjs|zone\.js|pace|mathjax|lightbox2?|fslightbox|swagger-ui|reveal|model-viewer|iconify|lucide|tailwindcss)([@/.-]|$)/i;

/** Do nothing visible until called, even though their code looks active. */
const PASSIVE =
  /(^|[/@])(jquery(-\d[\d.]*)?|jquery-ui|jqueryui|sortable|dat\.gui|dat-gui|jshint|highlight(\.js)?|jszip|lightweight-charts|lodash|underscore|moment|dayjs|luxon|axios|d3|chart\.js|leaflet|three|sortablejs|handlebars|mustache|hammerjs|choices(\.js)?|tippy(\.js)?|dompurify|purify|echarts|apexcharts|cytoscape|vue|gsap|quill)(@|\/|(\.slim)?(\.min)?\.js|$)/i;

/** Fixes for Internet Explorer 8 and older. Newer browsers ignore them. */
const LEGACY = /(^|[/@])(html5shiv|html5shiv-printshiv|respond(\.js)?|selectivizr|excanvas|ie8-responsive[\w-]*|css3-mediaqueries)(@|\/|(\.min)?\.js|$)/i;

/** Hosted services that keep to themselves and are not libraries. */
const SERVICES =
  /^https?:\/\/(www\.googletagmanager\.com\/gtag\/|www\.google-analytics\.com\/|static\.cloudflareinsights\.com\/|plausible\.io\/|js\.stripe\.com\/|checkout\.razorpay\.com\/|cloud\.umami\.is\/|kit\.fontawesome\.com\/|browser\.sentry-cdn\.com\/|js\.sentry-cdn\.com\/|www\.google\.com\/recaptcha\/|challenges\.cloudflare\.com\/|js\.hcaptcha\.com\/|maps\.googleapis\.com\/)/;

const pathOf = (url: string): string => url.replace(/^(https?:)?\/\/[^/]+/, '').split(/[?#]/)[0]!;

export const isSelfActivating = (url: string): boolean => SELF_ACTIVATING.test(pathOf(url));
export const isPassive = (url: string): boolean => PASSIVE.test(pathOf(url)) && !/^\/combine\//.test(pathOf(url)) && !isSelfActivating(url);
export const isLegacy = (url: string): boolean => LEGACY.test(pathOf(url));
export const isService = (url: string): boolean => SERVICES.test(url);
