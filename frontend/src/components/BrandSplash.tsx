import { Ionicons } from '@expo/vector-icons';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { FadeIn } from '@/components/animations';
import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';

/** Branded splash shown while the stored session is restored. */
export function BrandSplash() {
  const { colors } = useTheme();
  const { t } = useI18n();

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <FadeIn style={styles.stack}>
        <View style={[styles.badge, { backgroundColor: colors.accentSoft }]}>
          <Ionicons name="flash" size={40} color={colors.accent} />
        </View>
        <Text style={[styles.title, { color: colors.text }]}>{t('auth.brand')}</Text>
        <Text style={[styles.tagline, { color: colors.muted }]}>{t('auth.brandTagline')}</Text>
        <ActivityIndicator size="small" color={colors.accent} style={styles.spinner} />
      </FadeIn>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  stack: {
    alignItems: 'center',
  },
  badge: {
    width: 88,
    height: 88,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 20,
  },
  title: {
    fontSize: 22,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  tagline: {
    fontSize: 13,
    marginTop: 4,
  },
  spinner: {
    marginTop: 24,
  },
});
