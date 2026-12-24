export interface GoogleTranslateOptions {
  targetId: string
  pageLanguage?: string
  includedLanguages?: string
  scriptUrl?: string
  timeoutMs?: number
  /** `false` when the host loads and initializes Google: only wait for its combo. */
  loadScript?: boolean
}

export type TranslateResult = 'applied' | 'failed' | 'superseded'

type TranslateElementConstructor = new (
  options: {
    pageLanguage: string
    includedLanguages?: string
    autoDisplay: boolean
  },
  targetId: string,
) => unknown

interface GoogleTranslateWindow extends Window {
  google?: {
    translate?: {
      TranslateElement?: TranslateElementConstructor & {
        InlineLayout?: { SIMPLE?: unknown }
      }
    }
  }
  componentLanguageSwitcherGoogleTranslateInit?: () => void
  gt_translate_script?: HTMLScriptElement
}

const DEFAULT_SCRIPT_URL = 'https://translate.google.com/translate_a/element.js'
const DEFAULT_PAGE_LANGUAGE = 'pt'
// Empty by default: Google must load its complete native catalog. Consumers may
// still pass `includedLanguages` explicitly when they knowingly need a subset.
const DEFAULT_INCLUDED_LANGUAGES = ''
const CALLBACK_NAME = 'componentLanguageSwitcherGoogleTranslateInit'
const SCRIPT_ATTRIBUTE = 'data-component-language-switcher-google-translate'
const INITIALIZATION_ATTRIBUTE = 'data-component-language-switcher-google-translate-initialization'
const INITIALIZATION_STARTED_ATTRIBUTE = `${INITIALIZATION_ATTRIBUTE}-at`
const INITIALIZATION_STALE_MS = 1000
const COOKIE_NAME = 'googtrans'
const APPLY_TIMEOUT_MS = 10000

let currentSwitch = 0
let cancelWait: (() => void) | null = null
let pendingRequest = ''
let lateObserver: MutationObserver | null = null
let originalLang = ''
let loaderFailed = false
let pageTitle = ''
let titleMirror: HTMLElement | null = null
let titleObserver: MutationObserver | null = null

function getWindow(): GoogleTranslateWindow | null {
  return typeof window === 'undefined' ? null : (window as GoogleTranslateWindow)
}

function getTranslateConstructor(): TranslateElementConstructor | null {
  const currentWindow = getWindow()
  const constructor = currentWindow?.google?.translate?.TranslateElement
  return typeof constructor === 'function' ? constructor : null
}

function getTarget(targetId: string): HTMLElement | null {
  if (typeof document === 'undefined') return null
  return document.getElementById(targetId)
}

function clearInitializationMarker(target: HTMLElement): void {
  target.removeAttribute(INITIALIZATION_ATTRIBUTE)
  target.removeAttribute(INITIALIZATION_STARTED_ATTRIBUTE)
}

/**
 * Reads the language selected by Google's own `googtrans` cookie.
 * This is intentionally the only persisted language state used by the adapter.
 */
export function readGoogleTranslateLanguage(defaultLanguage = DEFAULT_PAGE_LANGUAGE): string {
  if (typeof document === 'undefined') return defaultLanguage

  try {
    const match = document.cookie.match(/(?:^|;\s*)googtrans=([^;]+)/)
    if (!match?.[1]) return defaultLanguage
    const value = decodeURIComponent(match[1])
    const language = value.match(/^\/[^/]+\/([^/]+)$/)?.[1]
    return language || defaultLanguage
  } catch {
    return defaultLanguage
  }
}

/**
 * Writes Google's standard translation cookie at the site root.
 * No query parameter, pathname, post identifier or content state is changed.
 */
export function writeGoogleTranslateLanguage(language: string, pageLanguage = DEFAULT_PAGE_LANGUAGE): void {
  if (typeof document === 'undefined') return

  try {
    const value = `/${pageLanguage}/${language}`
    const expires = 'expires=Thu, 31 Dec 2099 23:59:59 UTC;path=/;SameSite=Lax'
    document.cookie = `${COOKIE_NAME}=${encodeURIComponent(value)};${expires}`
  } catch {
    // SafeWidget: cookie restrictions must never break the page.
  }
}

export function clearGoogleTranslateLanguage(): void {
  if (typeof document === 'undefined') return

  try {
    const expired = `${COOKIE_NAME}=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/`
    document.cookie = expired
    // Google also stores it on the parent domain (on www.site.com, .site.com).
    for (let domain = document.location.hostname; domain; domain = domain.split('.').slice(1).join('.')) {
      document.cookie = `${expired};domain=${domain}`
    }
  } catch {
    // SafeWidget: cookie restrictions must never break the page.
  }
}

export function findGoogleTranslateCombo(targetId: string): HTMLSelectElement | null {
  const target = getTarget(targetId)
  return target?.querySelector<HTMLSelectElement>('.goog-te-combo') || null
}

/**
 * Applies a language through Google's native select element.
 * The lookup is scoped to this component's hidden target to avoid touching
 * arbitrary selects from the host application, including post filters.
 */
export function applyGoogleTranslateLanguage(language: string, targetId: string): boolean {
  const combo = findGoogleTranslateCombo(targetId)
  if (!combo || combo.options.length === 0) return false

  try {
    combo.value = language
    // GTranslate's widget fires the native event twice for compatibility
    // across browsers and versions of the Website Translator runtime.
    combo.dispatchEvent(new Event('change', { bubbles: true }))
    combo.dispatchEvent(new Event('change', { bubbles: true }))
    return true
  } catch {
    return false
  }
}

function initializeGoogleTranslate(options: {
  targetId: string
  pageLanguage: string
  includedLanguages?: string
}): boolean {
  const constructor = getTranslateConstructor()
  const target = getTarget(options.targetId)
  if (!constructor || !target) return false

  const combo = target.querySelector<HTMLSelectElement>('.goog-te-combo')
  if (combo && combo.options.length > 0) {
    clearInitializationMarker(target)
    return true
  }

  if (target.getAttribute(INITIALIZATION_ATTRIBUTE) === 'pending') {
    const startedAt = Number(target.getAttribute(INITIALIZATION_STARTED_ATTRIBUTE))
    const isRecent = Number.isFinite(startedAt) && Date.now() - startedAt < INITIALIZATION_STALE_MS
    if (isRecent) return false
    // A host callback may have created an empty widget before this adapter was
    // mounted. Let the adapter recover instead of remaining stuck forever.
    clearInitializationMarker(target)
  }

  target.setAttribute(INITIALIZATION_ATTRIBUTE, 'pending')
  target.setAttribute(INITIALIZATION_STARTED_ATTRIBUTE, String(Date.now()))
  try {
    const translateOptions: {
      pageLanguage: string
      includedLanguages?: string
      autoDisplay: boolean
    } = {
      pageLanguage: options.pageLanguage,
      autoDisplay: false,
    }
    if (options.includedLanguages) translateOptions.includedLanguages = options.includedLanguages

    new constructor(translateOptions, options.targetId)
    const initializedCombo = target.querySelector<HTMLSelectElement>('.goog-te-combo')
    const initialized = Boolean(initializedCombo && initializedCombo.options.length > 0)
    if (initialized) clearInitializationMarker(target)
    return initialized
  } catch {
    clearInitializationMarker(target)
    return false
  }
}

function getOrCreateScript(scriptUrl: string): HTMLScriptElement | null {
  if (typeof document === 'undefined') return null

  const currentWindow = getWindow()
  const trackedScript = currentWindow?.gt_translate_script
  if (trackedScript) return trackedScript

  const existing = document.querySelector<HTMLScriptElement>(
    `script[${SCRIPT_ATTRIBUTE}], script[src*="translate.google.com/translate_a/element.js"]`,
  )
  if (existing) {
    if (currentWindow) currentWindow.gt_translate_script = existing
    return existing
  }

  try {
    const script = document.createElement('script')
    // GTranslate 3.1.1 appends this script without async. Keep the same
    // ordered bootstrap so the callback is installed before script execution.
    script.async = false
    script.src = `${scriptUrl}${scriptUrl.includes('?') ? '&' : '?'}cb=${CALLBACK_NAME}`
    script.setAttribute(SCRIPT_ATTRIBUTE, 'true')
    loaderFailed = false
    script.onerror = () => {
      // Otherwise the next attempt would reuse the tag that already failed.
      loaderFailed = true
      script.remove()
      if (currentWindow) delete currentWindow.gt_translate_script
    }
    ;(document.body || document.head).appendChild(script)
    if (currentWindow) currentWindow.gt_translate_script = script
    return script
  } catch {
    return null
  }
}

/**
 * Ensures Google's widget exists inside this component's target.
 * Existing host scripts are reused; a second Google script is never inserted.
 */
export function ensureGoogleTranslate(options: GoogleTranslateOptions): Promise<boolean> {
  const normalized = {
    targetId: options.targetId,
    pageLanguage: options.pageLanguage || DEFAULT_PAGE_LANGUAGE,
    includedLanguages: options.includedLanguages || DEFAULT_INCLUDED_LANGUAGES,
    scriptUrl: options.scriptUrl || DEFAULT_SCRIPT_URL,
    timeoutMs: options.timeoutMs || 10000,
  }

  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve(false)
  }

  const existingCombo = findGoogleTranslateCombo(normalized.targetId)
  if (existingCombo && existingCombo.options.length > 0) return Promise.resolve(true)

  const hostManaged = options.loadScript === false
  const currentWindow = getWindow()
  const previousCallback = currentWindow?.[CALLBACK_NAME]
  if (currentWindow && !hostManaged) {
    currentWindow[CALLBACK_NAME] = () => {
      if (typeof previousCallback === 'function') previousCallback()
      initializeGoogleTranslate(normalized)
    }
  }

  if (!hostManaged) {
    getOrCreateScript(normalized.scriptUrl)
    initializeGoogleTranslate(normalized)
  }

  return new Promise((resolve) => {
    let startedAt = Date.now()
    const poll = () => {
      // Browsers hold Google back in background tabs, so that time does not count.
      if (document.hidden) startedAt = Date.now()
      const combo = findGoogleTranslateCombo(normalized.targetId)
      if (combo && combo.options.length > 0) {
        resolve(true)
        return
      }
      if ((loaderFailed && !hostManaged) || Date.now() - startedAt >= normalized.timeoutMs) {
        const target = getTarget(normalized.targetId)
        if (target) clearInitializationMarker(target)
        resolve(false)
        return
      }
      // A host script may finish loading after the first call. Re-enter the
      // initializer on every poll; the pending guard prevents duplicate
      // constructors while still allowing a late Google API to bootstrap.
      if (!hostManaged) initializeGoogleTranslate(normalized)
      window.setTimeout(poll, 50)
    }
    poll()
  })
}

function isPageTranslated(): boolean {
  return /\btranslated-(ltr|rtl)\b/.test(document.documentElement.className)
}

/**
 * Language Google is really showing. It marks `<html>` (never `<body>`) with
 * `translated-ltr|rtl` and the exact requested code in `lang`; the combo value
 * only proves that the request was made.
 */
export function readAppliedLanguage(pageLanguage = DEFAULT_PAGE_LANGUAGE): string {
  return (isPageTranslated() && document.documentElement.getAttribute('lang')) || pageLanguage
}

function waitForGoogleMark(language: string, pageLanguage: string): Promise<TranslateResult> {
  return new Promise((resolve) => {
    let timer = 0
    const finish = (result: TranslateResult) => {
      observer.disconnect()
      window.clearTimeout(timer)
      cancelWait = null
      resolve(result)
    }
    const check = () => {
      // While restoring, Google briefly keeps the class with lang already set to
      // the page language; only losing the class means it has finished.
      const applied = language === pageLanguage
        ? !isPageTranslated()
        : isPageTranslated() && readAppliedLanguage(pageLanguage) === language
      if (applied) finish('applied')
    }
    const onTimeout = () => {
      if (document.hidden) timer = window.setTimeout(onTimeout, APPLY_TIMEOUT_MS)
      else finish('failed')
    }
    const observer = new MutationObserver(check)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'lang'] })
    timer = window.setTimeout(onTimeout, APPLY_TIMEOUT_MS)
    cancelWait = () => finish('superseded')
    check()
  })
}

function isListed(language: string, targetId: string): boolean {
  return Array.from(findGoogleTranslateCombo(targetId)?.options || []).some((option) => option.value === language)
}

/**
 * Google cannot cancel a request in progress. Without this, a late answer would
 * translate the page after the switcher had already gone back.
 */
function undoLateAnswer(language: string, options: GoogleTranslateOptions): void {
  const late = pendingRequest
  if (!late || late === language) return
  lateObserver = new MutationObserver(() => {
    if (isPageTranslated() && document.documentElement.getAttribute('lang') === late) void translatePage(language, options)
  })
  lateObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'lang'] })
}

/**
 * Asks Google for a language and resolves only when the page shows it.
 * The last request always wins: an older one resolves as `superseded`.
 */
export async function translatePage(
  language: string,
  options: GoogleTranslateOptions,
): Promise<TranslateResult> {
  const pageLanguage = options.pageLanguage || DEFAULT_PAGE_LANGUAGE
  const html = document.documentElement
  const switchId = ++currentSwitch
  cancelWait?.()
  lateObserver?.disconnect()
  lateObserver = null
  const languageBefore = readAppliedLanguage(pageLanguage)

  if (!isPageTranslated()) {
    if (html.lang && html.lang !== 'auto') originalLang = html.lang
    if (language === pageLanguage) {
      undoLateAnswer(pageLanguage, options)
      return 'applied'
    }
  }

  const ready = await ensureGoogleTranslate(options)
  if (switchId !== currentSwitch) return 'superseded'
  if (!ready) {
    undoLateAnswer(languageBefore, options)
    return 'failed'
  }

  if (language === pageLanguage) {
    // Google lists the page's own language only shortly after the first
    // translation; until then it silently ignores a request to restore.
    for (let i = 0; i < 30 && !isListed(language, options.targetId); i += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 100))
      if (switchId !== currentSwitch) return 'superseded'
    }
  } else if (!isListed(language, options.targetId)) {
    // An unlisted code would clear the select instead of translating.
    undoLateAnswer(languageBefore, options)
    return 'failed'
  }

  pendingRequest = language
  if (!applyGoogleTranslateLanguage(language, options.targetId)) return 'failed'
  const result = await waitForGoogleMark(language, pageLanguage)
  if (result === 'failed') undoLateAnswer(languageBefore, options)
  if (result !== 'applied') return result
  pendingRequest = ''
  if (language === pageLanguage) {
    html.lang = originalLang || pageLanguage // Google leaves lang="auto"
    stopTitleSync()
  } else {
    startTitleSync()
  }
  return result
}

/**
 * Google translates `<title>` once and later puts that copy back, even after an
 * SPA has moved to another route. The mirror is ordinary text that Google
 * translates with the rest of the page, and `<title>` copies the mirror.
 */
function syncTitle(): void {
  if (!pageTitle || !titleMirror) return
  if (titleMirror.dataset.source !== pageTitle) {
    titleMirror.dataset.source = pageTitle
    titleMirror.textContent = pageTitle
  }
  // document.title collapses spaces; comparing raw text would loop forever.
  const title = (titleMirror.textContent || '').replace(/\s+/g, ' ').trim()
  if (title && document.title !== title) document.title = title
}

function startTitleSync(): void {
  if (titleMirror || !pageTitle) return
  titleMirror = document.createElement('div')
  titleMirror.className = 'ls-title-mirror'
  titleMirror.setAttribute('aria-hidden', 'true')
  document.body.appendChild(titleMirror)
  titleObserver = new MutationObserver(syncTitle)
  const changes = { childList: true, subtree: true, characterData: true }
  titleObserver.observe(titleMirror, changes)
  titleObserver.observe(document.head, changes)
  syncTitle()
}

function stopTitleSync(): void {
  titleObserver?.disconnect()
  titleObserver = null
  titleMirror?.remove()
  titleMirror = null
  if (pageTitle) document.title = pageTitle
}

/** Original (untranslated) title of the current route. Empty leaves `<title>` alone. */
export function setGoogleTranslatePageTitle(title: string): void {
  pageTitle = title
  if (!isPageTranslated()) return
  startTitleSync()
  syncTitle()
}

export const GOOGLE_TRANSLATE_DEFAULTS = {
  pageLanguage: DEFAULT_PAGE_LANGUAGE,
  includedLanguages: DEFAULT_INCLUDED_LANGUAGES,
  scriptUrl: DEFAULT_SCRIPT_URL,
} as const
