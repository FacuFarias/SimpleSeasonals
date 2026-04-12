import { useEffect, useMemo, useRef, useState } from 'react'

export default function LanguageSwitcher({
  locale,
  localeOptions,
  onChange,
  ariaLabel,
  className = '',
  align = 'right',
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef(null)

  const activeOption = useMemo(
    () => localeOptions.find((option) => option.value === locale) || localeOptions[0],
    [locale, localeOptions],
  )

  useEffect(() => {
    if (!open) {
      return undefined
    }

    function handlePointerDown(event) {
      if (!rootRef.current?.contains(event.target)) {
        setOpen(false)
      }
    }

    function handleEscape(event) {
      if (event.key === 'Escape') {
        setOpen(false)
      }
    }

    window.addEventListener('pointerdown', handlePointerDown)
    window.addEventListener('keydown', handleEscape)

    return () => {
      window.removeEventListener('pointerdown', handlePointerDown)
      window.removeEventListener('keydown', handleEscape)
    }
  }, [open])

  if (!activeOption) {
    return null
  }

  return (
    <div ref={rootRef} className={`locale-switcher ${className}`.trim()}>
      <button
        className={`locale-switcher-trigger ${open ? 'is-open' : ''}`}
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        title={activeOption.nativeLabel}
      >
        <span className={`locale-switcher-flag is-${activeOption.countryCode}`} aria-hidden="true" />
      </button>

      {open ? (
        <div className={`locale-switcher-menu is-${align}`} role="menu" aria-label={ariaLabel}>
          {localeOptions.map((option) => (
            <button
              key={option.value}
              className={`locale-switcher-option ${locale === option.value ? 'is-active' : ''}`}
              type="button"
              role="menuitemradio"
              aria-checked={locale === option.value}
              onClick={() => {
                onChange(option.value)
                setOpen(false)
              }}
              title={option.nativeLabel}
            >
              <span className={`locale-switcher-flag is-${option.countryCode}`} aria-hidden="true" />
              <span className="locale-switcher-option-copy">
                <strong>{option.label}</strong>
                <small>{option.nativeLabel}</small>
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}