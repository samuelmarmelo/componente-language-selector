// @vitest-environment jsdom
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import LanguageSwitcher from './LanguageSwitcher'
import { setGoogleTranslatePageTitle } from './googleTranslate'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let container: HTMLDivElement | null = null

/** Mimics Google: a combo change marks <html>; back to the source it goes
 * through `translated-ltr` + lang="pt" and ends without the class, with lang="auto". */
function appendGoogleCombo(targetId: string, { responds = true } = {}) {
  document.getElementById(targetId)?.insertAdjacentHTML(
    'beforeend',
    '<select class="goog-te-combo"><option value=""></option><option value="en">English</option><option value="es">Español</option></select>',
  )
  const combo = document.querySelector<HTMLSelectElement>(`#${targetId} .goog-te-combo`) as HTMLSelectElement
  combo.addEventListener('change', () => {
    if (!responds) return
    const html = document.documentElement
    if (combo.value) {
      html.className = 'translated-ltr'
      html.lang = combo.value
      return
    }
    html.lang = 'pt'
    queueMicrotask(() => queueMicrotask(() => {
      html.className = ''
      html.lang = 'auto'
    }))
  })
  return combo
}

async function pick(scope: HTMLElement, label: string) {
  await act(async () => scope.querySelector<HTMLButtonElement>('.ls-trigger')?.click())
  await act(async () => {
    Array.from(scope.querySelectorAll<HTMLButtonElement>('.ls-option'))
      .find((button) => button.textContent?.includes(label))?.click()
  })
}

function render(element: ReactElement) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root?.render(element))
  return container
}

const triggerText = (scope: Document | HTMLElement = document) => scope.querySelector('.ls-trigger')?.textContent

afterEach(() => {
  vi.useRealTimers()
  document.documentElement.className = ''
  document.documentElement.lang = ''
  delete (navigator as Navigator & { brave?: unknown }).brave
  if (root) {
    act(() => root?.unmount())
  }
  root = null
  container?.remove()
  container = null
  document.body.innerHTML = ''
  document.cookie = 'googtrans=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/'
})

describe('LanguageSwitcher', () => {
  it('renders an isolated accessible Google Translate enabler', () => {
    const markup = renderMarkup()

    expect(markup).toContain('aria-haspopup="listbox"')
    expect(markup).toContain('aria-controls="')
    expect(markup).toContain('ls-google-translate-target')
    expect(markup).toContain('apogeo-google-translate')
    expect(markup).toContain('aria-expanded="false"')
    expect(markup).not.toMatch(/post|filter|navigate|URLSearchParams/i)
  })

  it('does not show an unapplied language when the Google combo is absent', async () => {
    const scope = render(<LanguageSwitcher loadGoogleTranslate={false} translateTargetId="missing-google-target" />)
    await pick(scope, 'English')

    expect(triggerText()).toContain('Português BR')
    expect(document.cookie).not.toContain('googtrans')
    expect(scope.querySelector('[role="alert"]')).not.toBeNull()
    expect(scope.textContent).not.toContain('Brave')
  })

  it('confirms only when Google marks <html>, and changes nothing but the Google combo', async () => {
    const onLanguageChange = vi.fn()
    const scope = render(
      <LanguageSwitcher loadGoogleTranslate={false} translateTargetId="test-google-target" onLanguageChange={onLanguageChange} />,
    )
    const combo = appendGoogleCombo('test-google-target', { responds: false })
    const change = vi.fn()
    combo.addEventListener('change', change)
    await pick(scope, 'English')

    expect(combo.value).toBe('en')
    expect(change).toHaveBeenCalledTimes(2)
    expect(triggerText()).toContain('Português BR')
    expect(onLanguageChange).not.toHaveBeenCalled()

    await act(async () => {
      document.documentElement.className = 'translated-ltr'
      document.documentElement.lang = 'en'
    })
    expect(triggerText()).toContain('English')
    expect(onLanguageChange).toHaveBeenCalledExactlyOnceWith('en')
    expect(document.activeElement).toBe(scope.querySelector('.ls-trigger'))
    expect(window.location.pathname).toBe('/')
    expect(window.location.search).toBe('')
    expect(document.cookie).toContain('googtrans=%2Fpt%2Fen')
  })

  it('goes back to the language on the page when Google never translates (CSP)', async () => {
    vi.useFakeTimers()
    Object.defineProperty(navigator, 'brave', { value: {}, configurable: true })
    const scope = render(<LanguageSwitcher loadGoogleTranslate={false} translateTargetId="silent-target" />)
    appendGoogleCombo('silent-target', { responds: false })
    await pick(scope, 'English')
    await pick(scope, 'Español')
    await act(async () => { await vi.advanceTimersByTimeAsync(10000) })

    expect(triggerText()).toContain('Português BR')
    expect(document.cookie).not.toContain('googtrans')
    expect(scope.querySelector<HTMLAnchorElement>('a[href*="support.brave.com"]')).not.toBeNull()
  })

  it('does not count the deadline while the tab is hidden', async () => {
    vi.useFakeTimers()
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    const scope = render(<LanguageSwitcher loadGoogleTranslate={false} translateTargetId="hidden-target" />)
    appendGoogleCombo('hidden-target', { responds: false })
    await pick(scope, 'English')
    await act(async () => { await vi.advanceTimersByTimeAsync(60000) })
    expect(scope.querySelector('[role="alert"]')).toBeNull()

    hidden.mockRestore()
    await act(async () => { await vi.advanceTimersByTimeAsync(10000) })
    expect(scope.querySelector('[role="alert"]')).not.toBeNull()
  })

  it('refuses a language Google does not list instead of restoring the page', async () => {
    const scope = render(<LanguageSwitcher loadGoogleTranslate={false} translateTargetId="partial-target" />)
    appendGoogleCombo('partial-target')
    await pick(scope, 'English')
    await pick(scope, 'Italiano')
    expect(document.documentElement.lang).toBe('en')
    expect(triggerText()).toContain('English')
    expect(scope.querySelector('[role="alert"]')).not.toBeNull()
  })

  it('keeps <title> on the current route and restores the original lang', async () => {
    document.documentElement.lang = 'pt-BR'
    const switcher = (title: string) => (
      <LanguageSwitcher loadGoogleTranslate={false} translateTargetId="title-target" pageTitle={title} />
    )
    const scope = render(switcher('Sobre'))
    appendGoogleCombo('title-target')
    await pick(scope, 'English')
    await act(async () => root?.render(switcher('Contato')))
    const mirror = document.querySelector('.ls-title-mirror') as HTMLElement
    expect(mirror.textContent).toBe('Contato')

    await act(async () => { mirror.innerHTML = '<font>Contact  — Site</font>' })
    expect(document.title).toBe('Contact — Site')
    await act(async () => { document.title = 'About' })
    expect(document.title).toBe('Contact — Site')

    await pick(scope, 'Português BR')
    expect(document.title).toBe('Contato')
    expect(document.documentElement.lang).toBe('pt-BR')
    expect(document.querySelector('.ls-title-mirror')).toBeNull()
    expect(document.cookie).not.toContain('googtrans')
    setGoogleTranslatePageTitle('')
  })
})

function renderMarkup() {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)

  act(() => {
    root?.render(
      <LanguageSwitcher
        loadGoogleTranslate={false}
        translateTargetId="apogeo-google-translate"
      />,
    )
  })

  return container.innerHTML
}

describe('LanguageSwitcher com várias instâncias', () => {
  afterEach(() => {
    delete (window as Window & { google?: unknown }).google
    delete (window as Window & { componentLanguageSwitcherGoogleTranslateInit?: unknown }).componentLanguageSwitcherGoogleTranslateInit
    delete (window as Window & { gt_translate_script?: unknown }).gt_translate_script
  })

  it('marca a raiz como notranslate para o Google não traduzir os nomes dos idiomas', () => {
    renderMarkup()
    const rootElement = container?.querySelector('.ls-root')
    expect(rootElement?.classList.contains('notranslate')).toBe(true)
    expect(rootElement?.getAttribute('translate')).toBe('no')
  })

  it('sincroniza o rótulo de todas as instâncias após uma troca confirmada', async () => {
    const scope = render(
      <>
        <div className="header"><LanguageSwitcher loadGoogleTranslate={false} translateTargetId="shared-target" /></div>
        <div className="drawer"><LanguageSwitcher loadGoogleTranslate={false} translateTargetId="shared-target" /></div>
      </>,
    )
    appendGoogleCombo('shared-target')
    const header = scope.querySelector('.header') as HTMLElement
    await pick(header, 'Español')
    expect(triggerText(header)).toContain('Español')
    expect(triggerText(scope.querySelector('.drawer') as HTMLElement)).toContain('Español')
  })

  it('inicializa o Google uma única vez por página e todas as instâncias usam o mesmo alvo', async () => {
    const constructor = vi.fn(function (_options: unknown, targetId: string) { appendGoogleCombo(targetId) })
    ;(window as Window & { google?: unknown }).google = { translate: { TranslateElement: constructor } }

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)

    await act(async () => {
      root?.render(
        <>
          <div className="header"><LanguageSwitcher /></div>
          <div className="drawer"><LanguageSwitcher /></div>
        </>,
      )
    })

    expect(constructor).toHaveBeenCalledTimes(1)
    expect(document.querySelectorAll('.goog-te-combo')).toHaveLength(1)
    expect(document.querySelectorAll('script[src*="translate.google.com"]')).toHaveLength(1)

    const drawer = container.querySelector('.drawer') as HTMLElement
    await pick(drawer, 'English')

    expect(document.querySelector<HTMLSelectElement>('.goog-te-combo')?.value).toBe('en')
    expect(container.querySelector('.header .ls-trigger')?.textContent).toContain('English')
    expect(drawer.querySelector('[role="alert"]')).toBeNull()
  })

  it('idioma salvo que o Google não consegue aplicar volta ao original, com aviso', async () => {
    vi.useFakeTimers()
    document.cookie = 'googtrans=/pt/en;path=/'
    const constructor = vi.fn(function (_options: unknown, targetId: string) { appendGoogleCombo(targetId, { responds: false }) })
    ;(window as Window & { google?: unknown }).google = { translate: { TranslateElement: constructor } }
    const scope = render(<LanguageSwitcher />)
    expect(triggerText()).toContain('English')
    await act(async () => { await vi.advanceTimersByTimeAsync(10100) })
    expect(triggerText()).toContain('Português BR')
    expect(document.cookie).not.toContain('googtrans')
    expect(scope.querySelector('[role="alert"]')).not.toBeNull()
  })
})
