import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useColorScheme } from 'react-native';

import { storage } from '@/lib/storage';
import { getColors, type ThemeColors, type ThemeMode } from '@/lib/theme';

const THEME_KEY = 'appearance_mode';

type ThemeContextValue = {
  mode: ThemeMode;
  isDark: boolean;
  colors: ThemeColors;
  setMode: (mode: ThemeMode) => Promise<void>;
  toggleMode: () => Promise<void>;
};

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const systemScheme = useColorScheme();

  // null until the user picks a theme explicitly; until then we follow the system.
  const [preference, setPreference] = useState<ThemeMode | null>(null);

  useEffect(() => {
    let isMounted = true;

    (async () => {
      try {
        const stored = await storage.getItem(THEME_KEY);
        if (isMounted && (stored === 'light' || stored === 'dark')) {
          setPreference(stored);
        }
      } catch (err) {
        console.warn('Failed to restore theme preference:', err);
      }
    })();

    return () => {
      isMounted = false;
    };
  }, []);

  const mode: ThemeMode = preference ?? (systemScheme === 'dark' ? 'dark' : 'light');

  const setMode = useCallback(async (nextMode: ThemeMode) => {
    setPreference(nextMode);
    await storage.setItem(THEME_KEY, nextMode);
  }, []);

  const toggleMode = useCallback(async () => {
    await setMode(mode === 'dark' ? 'light' : 'dark');
  }, [mode, setMode]);

  const value = useMemo<ThemeContextValue>(
    () => ({
      mode,
      isDark: mode === 'dark',
      colors: getColors(mode),
      setMode,
      toggleMode,
    }),
    [mode, setMode, toggleMode]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used inside a ThemeProvider');
  }
  return context;
}
