import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useTheme } from '@/context/ThemeContext';
import { SUPPORTED_LANGUAGES, useI18n, type Language } from '@/i18n';
import { useAuth } from '@/lib/auth';
import { PageFadeIn, PressableScale } from '@/components/animations';

const LANGUAGE_LABEL_KEYS: Record<Language, string> = {
  en: 'settings.english',
  de: 'settings.german',
};

export default function SettingsScreen() {
  const { colors, isDark, toggleMode } = useTheme();
  const { t, language, setLanguage } = useI18n();
  const { signOut } = useAuth();

  const handleLogout = async () => {
    await signOut();
    router.replace('/(auth)/login');
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
      <PageFadeIn>
        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <Text style={[styles.screenTitle, { color: colors.text }]}>{t('settings.title')}</Text>

        <Text style={[styles.sectionTitle, { color: colors.muted }]}>
          {t('settings.appearance')}
        </Text>
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={styles.row}>
            <View style={[styles.rowIcon, { backgroundColor: colors.accentSoft }]}>
              <Ionicons name={isDark ? 'moon' : 'sunny'} size={18} color={colors.accent} />
            </View>
            <View style={styles.rowText}>
              <Text style={[styles.rowLabel, { color: colors.text }]}>
                {t('settings.darkMode')}
              </Text>
              <Text style={[styles.rowHint, { color: colors.muted }]}>
                {isDark ? t('settings.darkModeOn') : t('settings.darkModeOff')}
              </Text>
            </View>
            <Switch
              value={isDark}
              onValueChange={toggleMode}
              trackColor={{ false: colors.border, true: colors.accent }}
              thumbColor={colors.card}
              ios_backgroundColor={colors.border}
            />
          </View>
        </View>

        <Text style={[styles.sectionTitle, { color: colors.muted }]}>
          {t('settings.language')}
        </Text>
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          {SUPPORTED_LANGUAGES.map((lang, index) => {
            const isSelected = language === lang;

            return (
              <Pressable
                key={lang}
                style={({ pressed }) => [
                  styles.optionRow,
                  index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
                  pressed && styles.pressed,
                ]}
                onPress={() => setLanguage(lang)}
                accessibilityRole="radio"
                accessibilityState={{ selected: isSelected }}
              >
                <Text style={[styles.rowLabel, { color: colors.text }]}>
                  {t(LANGUAGE_LABEL_KEYS[lang])}
                </Text>
                {isSelected ? (
                  <Ionicons name="checkmark-circle" size={22} color={colors.accent} />
                ) : null}
              </Pressable>
            );
          })}
        </View>

        <Text style={[styles.sectionTitle, { color: colors.muted }]}>
          {t('settings.explore')}
        </Text>
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          {[
            {
              key: 'redeem',
              icon: 'gift-outline',
              label: t('redeem.title'),
              href: '/(app)/redeem',
            },
            { key: 'clubs', icon: 'people-outline', label: t('clubs.title'), href: '/(app)/clubs' },
            { key: 'events', icon: 'calendar-outline', label: t('events.title'), href: '/(app)/events' },
            {
              key: 'history',
              icon: 'receipt-outline',
              label: t('redemptions.title'),
              href: '/(app)/redemptions',
            },
            {
              key: 'achievements',
              icon: 'ribbon-outline',
              label: t('achievements.title'),
              href: '/(app)/achievements',
            },
            {
              key: 'qr',
              icon: 'qr-code-outline',
              label: t('myQr.button'),
              href: '/(app)/my-qr',
            },
            {
              key: 'notifications',
              icon: 'notifications-outline',
              label: t('notifications.title'),
              href: '/(app)/notifications',
            },
          ].map((shortcut, index) => (
            <PressableScale
              key={shortcut.key}
              style={({ pressed }) => [
                styles.row,
                index > 0 && {
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderTopColor: colors.border,
                },
                pressed && styles.pressed,
              ]}
              onPress={() => router.push(shortcut.href as never)}
              accessibilityRole="button"
            >
              <View style={[styles.rowIcon, { backgroundColor: colors.accentSoft }]}>
                <Ionicons
                  name={shortcut.icon as 'people-outline'}
                  size={18}
                  color={colors.accent}
                />
              </View>
              <View style={styles.rowText}>
                <Text style={[styles.rowLabel, { color: colors.text }]}>{shortcut.label}</Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color={colors.muted} />
            </PressableScale>
          ))}
        </View>

        <Text style={[styles.sectionTitle, { color: colors.muted }]}>
          {t('settings.account')}
        </Text>
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Pressable
            style={({ pressed }) => [styles.row, pressed && styles.pressed]}
            onPress={handleLogout}
            accessibilityRole="button"
          >
            <View style={[styles.rowIcon, { backgroundColor: colors.dangerSoft }]}>
              <Ionicons name="log-out-outline" size={18} color={colors.danger} />
            </View>
            <View style={styles.rowText}>
              <Text style={[styles.rowLabel, { color: colors.danger }]}>{t('settings.logout')}</Text>
              <Text style={[styles.rowHint, { color: colors.muted }]}>
                {t('settings.logoutHint')}
              </Text>
            </View>
          </Pressable>
        </View>
      </ScrollView>
      </PageFadeIn>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 32,
  },
  screenTitle: {
    fontSize: 26,
    fontWeight: '700',
    letterSpacing: -0.3,
    marginBottom: 24,
  },
  sectionTitle: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    marginBottom: 8,
    marginTop: 8,
  },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    marginBottom: 20,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 14,
    gap: 12,
  },
  rowIcon: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowText: {
    flex: 1,
  },
  rowLabel: {
    fontSize: 15,
    fontWeight: '600',
  },
  rowHint: {
    fontSize: 12,
    marginTop: 2,
  },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 16,
    paddingHorizontal: 14,
  },
  pressed: {
    opacity: 0.7,
  },
});
