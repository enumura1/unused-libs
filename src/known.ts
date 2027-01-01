/**
 * Hand-kept knowledge that cannot be read reliably from the code.
 * Matched against package or file names in the URL.
 */

/** Work without being called: loading them is using them. */
const SELF_ACTIVATING = /(?!)/;

/** Do nothing visible until called, even though their code looks active. */
const PASSIVE = /(?!)/;

/** Fixes for Internet Explorer 8 and older. Newer browsers ignore them. */
const LEGACY = /(?!)/;

/** Hosted services that keep to themselves and are not libraries. */
const SERVICES =
  /^https?:\/\/(www\.googletagmanager\.com\/gtag\/|www\.google-analytics\.com\/|static\.cloudflareinsights\.com\/|plausible\.io\/|js\.stripe\.com\/|checkout\.razorpay\.com\/|cloud\.umami\.is\/|kit\.fontawesome\.com\/|browser\.sentry-cdn\.com\/|js\.sentry-cdn\.com\/|www\.google\.com\/recaptcha\/|challenges\.cloudflare\.com\/|js\.hcaptcha\.com\/|maps\.googleapis\.com\/|s\d*\.cnzz\.com\/|api\.nepcha\.com\/|hm\.baidu\.com\/|connect\.facebook\.net\/|apis\.google\.com\/|accounts\.google\.com\/|www\.googletagmanager\.com\/gtag|static\.hotjar\.com\/|www\.clarity\.ms\/|scripts\.simpleanalyticscdn\.com\/|gc\.zgo\.at\/|www\.gstatic\.com\/recaptcha\/|www\.recaptcha\.net\/|js\.sentry-cdn\.com\/|www\.paypal\.com\/sdk\/|static\.addtoany\.com\/|s7\.addthis\.com\/|cdn\.iubenda\.com\/|cdn\.usefathom\.com\/|use\.fontawesome\.com\/[0-9a-f]+\.js|pagead2\.googlesyndication\.com\/|platform-api\.sharethis\.com\/|cdn\.counter\.dev\/|api\.map\.baidu\.com\/|[\w{}.\s$-]+\.disqus\.com\/)/i;

const pathOf = (url: string): string => url.replace(/^(https?:)?\/\/[^/]+/, '').split(/[?#]/)[0]!;

export const isSelfActivating = (url: string): boolean => SELF_ACTIVATING.test(pathOf(url));
export const isPassive = (url: string): boolean => PASSIVE.test(pathOf(url)) && !/^\/combine\//.test(pathOf(url)) && !isSelfActivating(url);
export const isLegacy = (url: string): boolean => LEGACY.test(pathOf(url));
export const isService = (url: string): boolean => SERVICES.test(url);

/** Libraries that plugins hang on to, even when this page does not show where they come from. */
export const HOSTS: ReadonlySet<string> = new Set();

/** Globals of hosted services. They say nothing about libraries on the page. */
export const SERVICE_GLOBALS: ReadonlySet<string> = new Set(['grecaptcha', 'google', 'gtag', 'ga', '_gaq', 'dataLayer', 'FB', 'twttr', 'Stripe', 'paypal', 'hcaptcha', 'turnstile', '_hmt', 'plausible', 'umami', 'gapi', 'Razorpay', 'Sentry']);

/** Newer browser features that libraries add for old browsers, next to their real work. */
export const COMMON_FILL_INS: ReadonlySet<string> = new Set(['Promise', 'requestAnimationFrame', 'cancelAnimationFrame', 'setImmediate', 'clearImmediate', 'URL', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Symbol', 'performance', 'matchMedia', 'CustomEvent', 'IntersectionObserver', 'ResizeObserver', 'MutationObserver']);

/** Globals of libraries that need no other library. If one of them cannot be read, the rest of the page can still be judged. */
export const STANDALONE: ReadonlySet<string> = new Set();
