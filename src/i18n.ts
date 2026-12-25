// Only a normalized language tag is passed from the extension host to webviews.
export function displayLocale(language: string) {
  return /^zh(?:[-_]|$)/i.test(language) ? 'zh-CN' : 'en'
}

// Standalone Git modules retain their original Chinese messages outside VS Code.
export let locale = typeof document === 'undefined' ? 'zh-CN' as const : displayLocale(document.documentElement.lang)

export function setHostLanguage(language: string) {
  locale = displayLocale(language)
}

// Substitute once so names, paths and Git output containing {0} or $& remain literal.
export function t(zh: string, en: string, ...values: unknown[]): string {
  const message = locale === 'zh-CN' ? zh : en
  if (!values.length) return message
  return message.replace(/\{(\d+)\}/g, (_, index) => String(values[Number(index)]))
}
