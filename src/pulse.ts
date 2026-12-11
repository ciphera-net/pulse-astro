// Pure logic for the Pulse Astro integration: what to inject, and what domain
// to inject it with. No Astro API in this file, so all of it is unit-tested.
//
// The decisions here deliberately mirror `pulse-framer/src/pulse.ts`. Two Pulse
// install surfaces disagreeing about what the tag looks like is a drift bug
// waiting to happen, so the URL and the domain grammar are copied, not
// re-derived. The core script loads the interactions script by itself when the
// site's settings in Pulse switch it on, so the integration emits one tag only.

export const SCRIPT_URL = "https://js.ciphera.net/script.js"
/** @deprecated The integration no longer loads this script; the core script
 *  does when the site's settings in Pulse switch it on. Kept so the public
 *  exports do not change. */
export const COMPANION_URL = "https://js.ciphera.net/script.interactions.js"

/** A registrable hostname: labels of letters, digits and hyphens, at least one
 *  dot, a letter-only TLD. Deliberately strict — the value is interpolated into
 *  injected JavaScript, and this shape cannot carry a quote, a backslash or a
 *  line terminator. */
const DOMAIN_RE =
  /^(?=.{1,253}$)(?!-)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,63}$/

/** Lower-case, drop a scheme, path, port and trailing dot. Keeps `www.` — the
 *  Pulse site may be registered either way and the user can override it. */
export function normalizeDomain(input: string): string {
  let s = input.trim().toLowerCase()
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
  // Same cuts as pulse-framer's `split("/")[0].split("?")[0].split("#")[0]`
  // then `split(":")[0]`, written without index access so the strict
  // `noUncheckedIndexedAccess` setting holds. Keep the two in step.
  s = s.replace(/[/?#].*$/, "")
  s = s.replace(/:.*$/, "")
  s = s.replace(/\.$/, "")
  return s
}

export function isValidDomain(domain: string): boolean {
  return DOMAIN_RE.test(domain)
}

/** The hostname of Astro's `site` config value, or null when it is unset or
 *  does not parse. This is the Astro equivalent of the Framer plugin reading
 *  `getPublishInfo()` — the deployed URL the user already told us about. */
export function hostnameFromSite(site: string | URL | undefined | null): string | null {
  if (!site) return null
  try {
    const host = new URL(String(site)).hostname.toLowerCase().replace(/\.$/, "")
    return isValidDomain(host) ? host : null
  } catch {
    return null
  }
}

/** Lower-case, trim, and drop ONE trailing slash. Nothing else is cut: a path,
 *  a query or a fragment stays in the value so that `isValidServer` refuses
 *  it, rather than quietly sending events somewhere the user did not write. */
export function normalizeServer(input: string): string {
  return input.trim().toLowerCase().replace(/\/$/, "")
}

/** An https origin and nothing else: `https://`, a hostname of the same
 *  grammar as `isValidDomain`, an optional port from 1 to 65535. No path, no
 *  query, no fragment, no user name. Like the domain, this shape cannot carry
 *  a quote, a backslash or a line terminator into the injected JavaScript. */
export function isValidServer(server: string): boolean {
  const m = /^https:\/\/([^/?#:@\s]+)(?::([0-9]+))?$/.exec(server)
  if (!m || m[1] === undefined || !isValidDomain(m[1])) return false
  if (m[2] === undefined) return true
  return /^[1-9][0-9]{0,4}$/.test(m[2]) && Number(m[2]) <= 65535
}

/** The `server` option as an origin, or null for Pulse Cloud. Unset and empty
 *  both mean Pulse Cloud. Anything else that is not an https origin THROWS: a
 *  mistyped server is a build error, never a silent fall back to Pulse Cloud,
 *  which would send a self-hosted site's visits to a service its owner chose
 *  not to use. */
export function resolveServer(server: string | undefined | null): string | null {
  if (server === undefined || server === null) return null
  const s = normalizeServer(String(server))
  if (s === "") return null
  if (!isValidServer(s)) {
    throw new Error(
      `[pulse-astro] "${String(server)}" is not a valid server address. Enter your server's https address with no path, such as server: "https://analytics.example.com".`,
    )
  }
  return s
}

export interface PulseOptions {
  /** The domain the site is registered under in Pulse. Defaults to the
   *  hostname of Astro's `site` config. If neither is available the tag is
   *  injected without `data-domain` and the tracker falls back to the browser's
   *  own hostname — which is correct for a single-domain site. */
  domain?: string
  /** Self-hosted server. Leave this empty to use Pulse Cloud. If you run Pulse
   *  Community Edition, enter your server's address, such as
   *  https://analytics.example.com. */
  server?: string
  /** @deprecated Ignored since 1.1.0. Switch clicks, copies and form submits
   *  in your site's settings in Pulse (Settings > General). */
  companion?: boolean
  /** Route events through your own proxy origin. The tracker appends its own
   *  path, so this is a bare origin (`https://example.com`), not a full URL. */
  api?: string
  /** Inject during `astro dev` as well. Off by default: the tracker has no
   *  localhost guard, so a dev server would send real pageviews at production. */
  injectInDev?: boolean
}

export type DomainSource = "option" | "site" | "browser"

export interface Resolution {
  domain: string | null
  source: DomainSource
}

/** Resolve the domain, saying WHERE it came from so the caller can log it.
 *  Never throws for a missing domain — a null domain is a working install that
 *  auto-detects — but an explicitly supplied domain that cannot be a hostname
 *  is a typo, and that does throw rather than silently auto-detect something
 *  the user did not ask for. */
export function resolveDomain(
  options: PulseOptions,
  site: string | URL | undefined | null,
): Resolution {
  if (options.domain !== undefined) {
    const d = normalizeDomain(options.domain)
    if (!isValidDomain(d)) {
      throw new Error(
        `[pulse-astro] "${options.domain}" is not a valid domain. Pass the hostname your site is registered under in Pulse, e.g. domain: "example.com".`,
      )
    }
    return { domain: d, source: "option" }
  }
  const fromSite = hostnameFromSite(site)
  if (fromSite) return { domain: fromSite, source: "site" }
  return { domain: null, source: "browser" }
}

/** `injectScript` takes JavaScript source, never HTML — there is no parameter
 *  for `src`, `defer` or `data-*`, so the literal Pulse tag is not expressible
 *  and the element has to be built in the DOM. Astro's own `@astrojs/vercel`
 *  injects its analytics exactly this way.
 *
 *  Three details are load-bearing:
 *  - `async = false` keeps scripts in insertion order, which keeps
 *    the output stable if a second script is ever added.
 *  - `data-domain` is set BEFORE the element is appended, so it is already on
 *    the element when the tracker reads `document.currentScript`. A classic
 *    script inserted this way does still set `currentScript`; a module script
 *    would not, which is why this is not `type="module"`.
 *  - `window.pulseConfig` is assigned before either script is appended, because
 *    the tracker reads it during its own execution.
 *
 *  With a self-hosted `server`, the script loads from `<server>/script.js` and
 *  the element carries `data-api="<server>"`, set before the append like
 *  `data-domain`. An `api` option, when also set, still decides where events
 *  go: it reaches the tracker through `window.pulseConfig` as before, and no
 *  `data-api` is written, because the tracker reads the attribute first.
 *  Without a server, the output is byte for byte what 1.1.0 emitted.
 */
export function buildBootstrap(domain: string | null, options: PulseOptions = {}): string {
  if (domain !== null && !isValidDomain(domain)) {
    throw new Error(`[pulse-astro] refusing to inject an invalid domain: ${domain}`)
  }
  // Throws on a server that is not an https origin, so nothing else can be
  // interpolated below.
  const server = resolveServer(options.server)
  const lines: string[] = ["(function(){", "var d=document,h=d.head||d.documentElement;if(!h)return;"]

  if (options.api) {
    const api = String(options.api).replace(/\/+$/, "")
    lines.push(`window.pulseConfig=Object.assign({},window.pulseConfig,{api:${JSON.stringify(api)}});`)
  }

  lines.push("function add(src,domain){")
  lines.push("var s=d.createElement('script');s.async=false;s.defer=true;")
  lines.push("if(domain)s.setAttribute('data-domain',domain);")
  if (server !== null && !options.api) {
    lines.push(`s.setAttribute('data-api',${JSON.stringify(server)});`)
  }
  lines.push("s.src=src;h.appendChild(s);}")

  const src = server === null ? SCRIPT_URL : `${server}/script.js`
  lines.push(`add(${JSON.stringify(src)},${domain === null ? "null" : JSON.stringify(domain)});`)

  lines.push("})();")
  return lines.join("")
}
