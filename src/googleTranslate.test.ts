// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  applyGoogleTranslateLanguage,
  ensureGoogleTranslate,
  findGoogleTranslateCombo,
  readGoogleTranslateLanguage,
  translatePage,
  writeGoogleTranslateLanguage,
} from './googleTranslate'

afterEach(() => {
  document.body.innerHTML = ''
  document.head.innerHTML = ''
  document.cookie = 'googtrans=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/'
  delete (window as Window & { google?: unknown }).google
  delete (window as Window & { componentLanguageSwitcherGoogleTranslateInit?: unknown }).componentLanguageSwitcherGoogleTranslateInit
  delete (window as Window & { gt_translate_script?: unknown }).gt_translate_script
  vi.restoreAllMocks()
})

describe('Google Translate adapter', () => {
  it('uses only the googtrans cookie for the selected language', () => {
    writeGoogleTranslateLanguage('es')
    expect(document.cookie).toContain('googtrans=%2Fpt%2Fes')
    expect(readGoogleTranslateLanguage()).toBe('es')
  })

  it('scopes the native combo lookup to the component target', () => {
    document.body.innerHTML = `
      <div id="other-widget"><select class="goog-te-combo"><option value="en">English</option></select></div>
      <div id="language-target"><select class="goog-te-combo"><option value="pt">Português</option><option value="fr">Français</option></select></div>
    `

    const targetCombo = findGoogleTranslateCombo('language-target')
    expect(targetCombo).not.toBeNull()
    expect(findGoogleTranslateCombo('missing-target')).toBeNull()

    const otherCombo = document.querySelector('#other-widget .goog-te-combo') as HTMLSelectElement
    const otherChange = vi.fn()
    otherCombo.addEventListener('change', otherChange)

    expect(applyGoogleTranslateLanguage('fr', 'language-target')).toBe(true)
    expect(targetCombo?.value).toBe('fr')
    expect(otherChange).not.toHaveBeenCalled()
  })

  it('dispatches a native change event and never writes post or route state', () => {
    document.body.innerHTML = `
      <div id="language-target">
        <select class="goog-te-combo"><option value="pt">Português</option><option value="en">English</option></select>
      </div>
    `
    const combo = document.querySelector('#language-target .goog-te-combo') as HTMLSelectElement
    const change = vi.fn()
    combo.addEventListener('change', change)
    expect(applyGoogleTranslateLanguage('en', 'language-target')).toBe(true)
    expect(change).toHaveBeenCalledTimes(2)
    expect(window.location.pathname).toBe('/')
    expect(window.location.search).toBe('')
  })

  it('waits for the populated combo before resolving and applies the plugin double-change sequence', async () => {
    document.body.innerHTML = '<div id="language-target"></div>'
    const TranslateElement = vi.fn(function (this: unknown, _options: unknown, targetId: string) {
      window.setTimeout(() => {
        const target = document.getElementById(targetId)
        target?.insertAdjacentHTML('beforeend', '<select class="goog-te-combo"><option value="pt">Português</option><option value="en">English</option></select>')
      }, 20)
    }) as unknown as new (...args: unknown[]) => unknown

    ;(window as Window & { google?: unknown }).google = {
      translate: { TranslateElement },
    }

    const startedAt = Date.now()
    const initialized = await ensureGoogleTranslate({ targetId: 'language-target', timeoutMs: 500 })
    expect(initialized).toBe(true)
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(20)
    expect(TranslateElement).toHaveBeenCalledTimes(1)

    const combo = findGoogleTranslateCombo('language-target') as HTMLSelectElement
    const change = vi.fn()
    combo.addEventListener('change', change)
    expect(applyGoogleTranslateLanguage('en', 'language-target')).toBe(true)
    expect(combo.value).toBe('en')
    expect(change).toHaveBeenCalledTimes(2)
  })

  it('does not restrict the native catalog unless includedLanguages is explicit', async () => {
    const TranslateElement = vi.fn((options: { pageLanguage: string; includedLanguages?: string; autoDisplay: boolean }, targetId: string) => {
      document.getElementById(targetId)?.insertAdjacentHTML('beforeend', '<select class="goog-te-combo"><option value="pt">Português</option><option value="en">English</option></select>')
      return options
    }) as unknown as new (...args: unknown[]) => unknown

    ;(window as Window & { google?: unknown }).google = {
      translate: { TranslateElement },
    }

    document.body.innerHTML = '<div id="language-target"></div>'
    expect(await ensureGoogleTranslate({ targetId: 'language-target' })).toBe(true)
    expect(TranslateElement).toHaveBeenLastCalledWith({ pageLanguage: 'pt', autoDisplay: false }, 'language-target')

    document.body.innerHTML = '<div id="language-target-explicit"></div>'
    expect(await ensureGoogleTranslate({
      targetId: 'language-target-explicit',
      includedLanguages: 'en,es',
    })).toBe(true)
    expect(TranslateElement).toHaveBeenLastCalledWith(
      { pageLanguage: 'pt', includedLanguages: 'en,es', autoDisplay: false },
      'language-target-explicit',
    )
  })

  it('recovers when a host callback left an empty combo pending', async () => {
    const target = document.createElement('div')
    target.id = 'language-target'
    target.innerHTML = '<select class="goog-te-combo"></select>'
    target.setAttribute('data-component-language-switcher-google-translate-initialization', 'pending')
    target.setAttribute('data-component-language-switcher-google-translate-initialization-at', String(Date.now() - 2000))
    document.body.appendChild(target)

    const TranslateElement = vi.fn((_options: unknown, targetId: string) => {
      const currentTarget = document.getElementById(targetId)
      if (currentTarget) {
        currentTarget.innerHTML = '<select class="goog-te-combo"><option value="pt">Português</option><option value="en">English</option></select>'
      }
    }) as unknown as new (...args: unknown[]) => unknown
    ;(window as Window & { google?: unknown }).google = {
      translate: { TranslateElement },
    }

    expect(await ensureGoogleTranslate({ targetId: 'language-target', timeoutMs: 100 })).toBe(true)
    expect(TranslateElement).toHaveBeenCalledTimes(1)
    expect(target.querySelector<HTMLSelectElement>('.goog-te-combo')?.options.length).toBe(2)
    expect(target.hasAttribute('data-component-language-switcher-google-translate-initialization')).toBe(false)
  })

  it('creates the plugin-compatible loader before waiting for Google', async () => {
    document.body.innerHTML = '<div id="language-target"></div>'

    const pending = ensureGoogleTranslate({ targetId: 'language-target', timeoutMs: 20 })
    const script = document.querySelector<HTMLScriptElement>('script[data-component-language-switcher-google-translate]')

    expect(script).not.toBeNull()
    expect(script?.async).toBe(false)
    expect(script?.src).toContain('cb=componentLanguageSwitcherGoogleTranslateInit')
    expect((window as Window & { gt_translate_script?: HTMLScriptElement }).gt_translate_script).toBe(script)
    expect(await pending).toBe(false)
  })

  it('retries initialization when a host script exposes Google after the first poll', async () => {
    document.body.innerHTML = '<div id="language-target"></div>'
    const hostScript = document.createElement('script')
    hostScript.src = 'https://translate.google.com/translate_a/element.js?cb=hostCallback'
    document.head.appendChild(hostScript)

    const TranslateElement = vi.fn(function (this: unknown, _options: unknown, targetId: string) {
      const target = document.getElementById(targetId)
      target?.insertAdjacentHTML('beforeend', '<select class="goog-te-combo"><option value="pt">Português</option><option value="en">English</option></select>')
    }) as unknown as new (...args: unknown[]) => unknown

    const pending = ensureGoogleTranslate({ targetId: 'language-target', timeoutMs: 500 })
    await new Promise((resolve) => window.setTimeout(resolve, 20))
    ;(window as Window & { google?: unknown }).google = {
      translate: { TranslateElement },
    }

    expect(await pending).toBe(true)
    expect(TranslateElement).toHaveBeenCalledTimes(1)
    expect(findGoogleTranslateCombo('language-target')).not.toBeNull()
  })

  it('reuses a host Google Translate script and initializes the scoped target', async () => {
    document.body.innerHTML = '<div id="language-target"></div>'
    const hostScript = document.createElement('script')
    hostScript.src = 'https://translate.google.com/translate_a/element.js?cb=hostCallback'
    document.head.appendChild(hostScript)

    const TranslateElement = vi.fn(function (this: unknown, _options: unknown, targetId: string) {
      const target = document.getElementById(targetId)
      target?.insertAdjacentHTML('beforeend', '<select class="goog-te-combo"><option value="pt">Português</option></select>')
    }) as unknown as new (...args: unknown[]) => unknown

    ;(window as Window & { google?: unknown }).google = {
      translate: { TranslateElement },
    }

    const initialized = await ensureGoogleTranslate({ targetId: 'language-target' })
    expect(initialized).toBe(true)
    expect(TranslateElement).toHaveBeenCalledTimes(1)
    expect(document.querySelectorAll('script[src*="translate.google.com/translate_a/element.js"]').length).toBe(1)
    expect(document.querySelectorAll('script[data-component-language-switcher-google-translate]').length).toBe(0)
    expect(findGoogleTranslateCombo('language-target')).not.toBeNull()
  })

  it('downloads the script again after a failure, without waiting for the timeout', async () => {
    document.body.innerHTML = '<div id="language-target"></div>'
    const script = () => document.querySelector<HTMLScriptElement>('script[data-component-language-switcher-google-translate]')
    const pending = ensureGoogleTranslate({ targetId: 'language-target' })
    const first = script()
    first?.dispatchEvent(new Event('error'))
    expect(await pending).toBe(false)
    void ensureGoogleTranslate({ targetId: 'language-target', timeoutMs: 20 })
    expect(script()).not.toBeNull()
    expect(script()).not.toBe(first)
  })

  it('lets the last request win when Google is still loading', async () => {
    document.body.innerHTML = '<div id="language-target"></div>'
    const applied: string[] = []
    const first = translatePage('en', { targetId: 'language-target' })
    const second = translatePage('es', { targetId: 'language-target' })
    const target = document.getElementById('language-target') as HTMLElement
    target.innerHTML = '<select class="goog-te-combo"><option value="en">English</option><option value="es">Español</option></select>'
    const combo = target.querySelector('select') as HTMLSelectElement
    combo.addEventListener('change', () => {
      applied.push(combo.value)
      document.documentElement.className = 'translated-ltr'
      document.documentElement.lang = combo.value
    })
    expect(await first).toBe('superseded')
    expect(await second).toBe('applied')
    expect(new Set(applied)).toEqual(new Set(['es']))
    document.documentElement.className = ''
    document.documentElement.lang = ''
  })
})
