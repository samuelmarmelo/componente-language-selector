import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import brFlag from './assets/flags/br.svg'
import ptFlag from './assets/flags/pt.svg'
import gbFlag from './assets/flags/gb.svg'
import esFlag from './assets/flags/es.svg'
import frFlag from './assets/flags/fr.svg'
import itFlag from './assets/flags/it.svg'
import cnFlag from './assets/flags/cn.svg'
import jpFlag from './assets/flags/jp.svg'
import {
  ensureGoogleTranslate,
  findGoogleTranslateCombo,
  GOOGLE_TRANSLATE_DEFAULTS,
  readAppliedLanguage,
  readGoogleTranslateLanguage,
  setGoogleTranslatePageTitle,
  translatePage,
  writeGoogleTranslateLanguage,
  clearGoogleTranslateLanguage,
} from './googleTranslate'

export interface LanguageOption {
  code: string
  label: string
  flag: string
}

export interface LanguageSwitcherProps {
  /** The language used by the host page and Google Translate's source language. */
  pageLanguage?: string
  /** Comma-separated Google Translate language codes. */
  includedLanguages?: string
  /** Let the component load Google's script, or let the host page manage it. */
  loadGoogleTranslate?: boolean
  /** Public script URL, useful for a proxy or a pinned host integration. */
  googleTranslateScriptUrl?: string
  /** Stable target ID for hosts that initialize Google Translate themselves. */
  translateTargetId?: string
  /** Initial label shown before Google's cookie becomes available. */
  defaultLanguage?: string
  /** Optional class name for the host layout. */
  className?: string
  /** Original title of the current route. In SPAs, keeps the translated `<title>` in step with it. */
  pageTitle?: string
  /** Optional callback after Google has really translated the page. */
  onLanguageChange?: (languageCode: string) => void
  /** Language list override; codes are passed through to Google Translate only. */
  languages?: LanguageOption[]
}

export const DEFAULT_LANGUAGES: LanguageOption[] = [
  { code: 'pt', label: 'Português BR', flag: brFlag },
  { code: 'pt-PT', label: 'Português PT', flag: ptFlag },
  { code: 'en', label: 'English', flag: gbFlag },
  { code: 'es', label: 'Español', flag: esFlag },
  { code: 'fr', label: 'Français', flag: frFlag },
  { code: 'it', label: 'Italiano', flag: itFlag },
  { code: 'zh-CN', label: '中文', flag: cnFlag },
  { code: 'ja', label: '日本語', flag: jpFlag },
]

/*
 * Estado compartilhado entre instâncias na mesma página (header, drawer...).
 * Fica em memória do módulo: não é evento global nem estado de conteúdo.
 */
type LanguageListener = (languageCode: string) => void
const languageListeners = new Set<LanguageListener>()
const SHARED_TARGET_ID = 'ls-google-translate-shared-target'
let savedLanguageRestoreStarted = false

function notifyLanguageApplied(languageCode: string): void {
  languageListeners.forEach((listener) => listener(languageCode))
}

/** Títulos das instâncias montadas; vale o mais recente, e sair não apaga o das outras. */
const pageTitles: string[] = []

/**
 * Sem `translateTargetId`, o alvo do Google é um só por página e fica no <body>:
 * dentro de uma instância, ele sumiria com ela ao desmontar.
 */
function resolveTargetId(hostTargetId?: string): string {
  if (hostTargetId) return hostTargetId
  if (!document.getElementById(SHARED_TARGET_ID)) {
    const target = document.createElement('div')
    target.id = SHARED_TARGET_ID
    target.className = 'ls-google-translate-target'
    target.setAttribute('aria-hidden', 'true')
    document.body.appendChild(target)
  }
  return SHARED_TARGET_ID
}

const FLAG_STYLE = {
  width: '20px',
  height: '14px',
  objectFit: 'cover' as const,
  borderRadius: '2px',
  flexShrink: 0,
  display: 'block',
}

export default function LanguageSwitcher({
  pageLanguage = GOOGLE_TRANSLATE_DEFAULTS.pageLanguage,
  includedLanguages = GOOGLE_TRANSLATE_DEFAULTS.includedLanguages,
  loadGoogleTranslate = true,
  googleTranslateScriptUrl = GOOGLE_TRANSLATE_DEFAULTS.scriptUrl,
  translateTargetId,
  defaultLanguage = pageLanguage,
  className = '',
  pageTitle = '',
  onLanguageChange,
  languages = DEFAULT_LANGUAGES,
}: LanguageSwitcherProps) {
  const [open, setOpen] = useState(false)
  const [currentCode, setCurrentCode] = useState(() => readGoogleTranslateLanguage(defaultLanguage))
  const [permissionNotice, setPermissionNotice] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])
  const listId = useId().replace(/:/g, '')
  const current = languages.find((language) => language.code === currentCode) ||
    languages.find((language) => language.code === defaultLanguage) ||
    languages[0]

  useEffect(() => {
    const code = readGoogleTranslateLanguage(defaultLanguage)
    if (languages.some((language) => language.code === code)) setCurrentCode(code)
  }, [defaultLanguage, languages])

  useEffect(() => {
    const listener: LanguageListener = (code) => {
      if (languages.some((language) => language.code === code)) setCurrentCode(code)
      setPermissionNotice(false)
    }
    languageListeners.add(listener)
    return () => { languageListeners.delete(listener) }
  }, [languages])

  useEffect(() => {
    if (!pageTitle) return
    pageTitles.push(pageTitle)
    setGoogleTranslatePageTitle(pageTitle)
    return () => {
      pageTitles.splice(pageTitles.lastIndexOf(pageTitle), 1)
      setGoogleTranslatePageTitle(pageTitles[pageTitles.length - 1] || '')
    }
  }, [pageTitle])

  useEffect(() => {
    const options = {
      targetId: resolveTargetId(translateTargetId),
      pageLanguage,
      includedLanguages,
      scriptUrl: googleTranslateScriptUrl,
      loadScript: loadGoogleTranslate,
    }
    const savedCode = readGoogleTranslateLanguage(pageLanguage)
    if (savedCode === pageLanguage || savedLanguageRestoreStarted) {
      if (loadGoogleTranslate) void ensureGoogleTranslate(options)
      return
    }
    // Once per page: the saved label is only true if Google can still translate.
    savedLanguageRestoreStarted = true
    void translatePage(savedCode, options).then((result) => {
      if (result !== 'failed') return
      // The host may load Google later (after consent, for instance) and still use the cookie.
      if (!loadGoogleTranslate && !findGoogleTranslateCombo(options.targetId)) return
      clearGoogleTranslateLanguage()
      notifyLanguageApplied(pageLanguage)
      setPermissionNotice(true)
    })
  }, [googleTranslateScriptUrl, includedLanguages, loadGoogleTranslate, pageLanguage, translateTargetId])

  useEffect(() => {
    const handler = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  const focusOption = useCallback((index: number) => {
    const normalizedIndex = (index + languages.length) % languages.length
    optionRefs.current[normalizedIndex]?.focus()
  }, [languages.length])

  const select = useCallback((language: LanguageOption) => {
    // From <html>, not from the label or cookie: those may hold a failed choice.
    const previousCode = readAppliedLanguage(pageLanguage)
    setOpen(false)
    setPermissionNotice(false)
    rootRef.current?.querySelector<HTMLButtonElement>('.ls-trigger')?.focus()

    void translatePage(language.code, {
      targetId: resolveTargetId(translateTargetId),
      pageLanguage,
      includedLanguages,
      scriptUrl: googleTranslateScriptUrl,
      loadScript: loadGoogleTranslate,
    }).then((result) => {
      if (result === 'superseded') return
      const code = result === 'applied' ? language.code : previousCode
      if (code === pageLanguage) clearGoogleTranslateLanguage()
      else writeGoogleTranslateLanguage(code, pageLanguage)
      notifyLanguageApplied(code)
      setPermissionNotice(result === 'failed')
      if (result === 'applied') onLanguageChange?.(code)
    })
  }, [googleTranslateScriptUrl, includedLanguages, loadGoogleTranslate, onLanguageChange, pageLanguage, translateTargetId])

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Escape') {
      setOpen(false)
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      setOpen(true)
      window.setTimeout(() => focusOption(Math.max(0, languages.findIndex((language) => language.code === currentCode))), 0)
    }
  }

  const handleOptionKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      focusOption(index + 1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      focusOption(index - 1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      focusOption(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      focusOption(languages.length - 1)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      setOpen(false)
      rootRef.current?.querySelector<HTMLButtonElement>('.ls-trigger')?.focus()
    }
  }

  if (!current) return null
  const isBrave = typeof navigator !== 'undefined' && 'brave' in navigator

  return (
    <div
      ref={rootRef}
      className={`ls-root notranslate ${className}`.trim()}
      translate="no"
      aria-label="Seletor de idioma"
    >
      <button
        type="button"
        className="ls-trigger"
        onClick={() => setOpen((value) => !value)}
        onKeyDown={handleTriggerKeyDown}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
      >
        <span className="ls-label">{current.label}</span>
        <img src={current.flag} alt="" style={FLAG_STYLE} />
        <svg
          className={`ls-chevron${open ? ' ls-chevron--open' : ''}`}
          width="10"
          height="10"
          viewBox="0 0 10 10"
          fill="none"
          aria-hidden="true"
        >
          <path d="M1.5 3.5L5 7l3.5-3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open && (
        <div id={listId} className="ls-dropdown" role="listbox" aria-label="Idiomas disponíveis">
          {languages.map((language, index) => {
            const selected = current.code === language.code
            return (
              <button
                key={language.code}
                ref={(element) => { optionRefs.current[index] = element }}
                type="button"
                className={`ls-option${selected ? ' ls-option--active' : ''}`}
                onClick={() => select(language)}
                onKeyDown={(event) => handleOptionKeyDown(event, index)}
                role="option"
                aria-selected={selected}
              >
                <img src={language.flag} alt="" style={FLAG_STYLE} />
                <span className="ls-option-label">{language.label}</span>
                {selected && (
                  <svg width="11" height="11" viewBox="0 0 11 11" fill="none" className="ls-check" aria-hidden="true">
                    <path d="M1.5 5.5l2.8 2.8 5-5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                )}
              </button>
            )
          })}
        </div>
      )}

      {translateTargetId && <div id={translateTargetId} className="ls-google-translate-target" aria-hidden="true" />}

      {permissionNotice && (
        <aside className="ls-permission-notice" role="alert" aria-live="assertive">
          <div className="ls-permission-notice__content">
            <strong className="ls-permission-notice__title">Não foi possível traduzir a página</strong>
            <p className="ls-permission-notice__message">
              {isBrave ? 'No Brave, clique no ícone do leão (Shields) ao lado da barra de endereço e permita este site. Se necessário, permita JavaScript e cookies ou desative o Shields somente para este site; depois, recarregue a página.'
                : 'O Google Tradutor não respondeu. Verifique a conexão, libere este site no bloqueador de anúncios, se usar um, e tente de novo.'}
            </p>
            {isBrave && <a
              className="ls-permission-notice__help"
              href="https://support.brave.com/hc/en-us/articles/360023646212-How-do-I-configure-global-and-site-specific-Shields-settings"
              target="_blank"
              rel="noopener noreferrer"
            >
              Como ajustar o Shields no Brave
            </a>}
          </div>
          <button
            type="button"
            className="ls-permission-notice__close"
            aria-label="Fechar aviso do Google Tradutor"
            onClick={() => setPermissionNotice(false)}
          >
            ×
          </button>
        </aside>
      )}
    </div>
  )
}
