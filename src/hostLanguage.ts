import { env } from 'vscode'
import { setHostLanguage } from './i18n'

// Run before modules that construct localized labels and formatters at import time.
setHostLanguage(env.language)
