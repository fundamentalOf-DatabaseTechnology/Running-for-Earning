import { getLocales } from 'expo-localization';
import { I18n } from 'i18n-js';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

import { storage } from '@/lib/storage';
import de from './locales/de.json';
import en from './locales/en.json';

const LANGUAGE_KEY = 'app_language';

export const SUPPORTED_LANGUAGES = ['en', 'de'] as const;
export type Language = (typeof SUPPORTED_LANGUAGES)[number];

const i18n = new I18n({ en, de });
i18n.enableFallback = true;
i18n.defaultLocale = 'en';

export function detectDeviceLanguage(): Language {
  const code = getLocales()[0]?.languageCode ?? 'en';
  return SUPPORTED_LANGUAGES.includes(code as Language) ? (code as Language) : 'en';
}

type TranslateOptions = Record<string, string | number>;

type I18nContextValue = {
  language: Language;
  setLanguage: (language: Language) => Promise<void>;
  t: (key: string, options?: TranslateOptions) => string;
};

const I18nContext = createContext<I18nContextValue | undefined>(undefined);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [language, setLanguageState] = useState<Language>(detectDeviceLanguage);

  useEffect(() => {
    let isMounted = true;

    (async () => {
      try {
        const stored = await storage.getItem(LANGUAGE_KEY);
        if (isMounted && SUPPORTED_LANGUAGES.includes(stored as Language)) {
          setLanguageState(stored as Language);
        }
      } catch (err) {
        console.warn('Failed to restore language preference:', err);
      }
    })();

    return () => {
      isMounted = false;
    };
  }, []);

  const setLanguage = useCallback(async (nextLanguage: Language) => {
    setLanguageState(nextLanguage);
    i18n.locale = nextLanguage;
    await storage.setItem(LANGUAGE_KEY, nextLanguage);
  }, []);

  // Keeping the locale assignment inside `t` guarantees the first render after
  // a language change already returns strings in the new language.
  const t = useCallback(
    (key: string, options?: TranslateOptions) => {
      i18n.locale = language;
      return i18n.t(key, options) as string;
    },
    [language]
  );

  const value = useMemo<I18nContextValue>(
    () => ({ language, setLanguage, t }),
    [language, setLanguage, t]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const context = useContext(I18nContext);
  if (!context) {
    throw new Error('useI18n must be used inside an I18nProvider');
  }
  return context;
}
