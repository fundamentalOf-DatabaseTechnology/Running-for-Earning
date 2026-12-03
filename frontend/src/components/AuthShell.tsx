import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import type { ReactNode } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { FadeIn, PressableScale } from '@/components/animations';

/** Gradient header + card, shared by the login and registration screens. */
export function AuthShell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
}) {
  const { colors, isDark } = useTheme();
  const { t } = useI18n();

  const gradient: [string, string] = isDark ? ['#1c2942', '#0f1522'] : ['#4f7df9', '#7aa2ff'];

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <LinearGradient
            colors={gradient}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.hero}
          >
            <View style={[styles.heroBadge, { backgroundColor: 'rgba(255,255,255,0.18)' }]}>
              <Ionicons name="footsteps" size={22} color="#ffffff" />
            </View>
            <Text style={styles.brand}>{t('auth.brand')}</Text>
            <Text style={styles.brandTagline}>{t('auth.brandTagline')}</Text>
          </LinearGradient>

          <FadeIn delay={90}>
            <View
              style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}
            >
              <Text style={[styles.title, { color: colors.text }]}>{title}</Text>
              <Text style={[styles.subtitle, { color: colors.muted }]}>{subtitle}</Text>
              {children}
            </View>
          </FadeIn>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

type FieldProps = TextInputProps & {
  label: string;
  error?: string | null;
  secure?: boolean;
  secureVisible?: boolean;
  onToggleSecure?: () => void;
};

export function Field({
  label,
  error,
  secure = false,
  secureVisible = false,
  onToggleSecure,
  style,
  ...inputProps
}: FieldProps) {
  const { colors } = useTheme();
  const { t } = useI18n();

  return (
    <View style={styles.field}>
      <Text style={[styles.label, { color: colors.muted }]}>{label}</Text>

      <View
        style={[
          styles.inputWrap,
          {
            backgroundColor: colors.cardMuted,
            borderColor: error ? colors.danger : colors.border,
          },
        ]}
      >
        <TextInput
          style={[styles.input, { color: colors.text }, style]}
          placeholderTextColor={colors.muted}
          secureTextEntry={secure && !secureVisible}
          {...inputProps}
        />

        {secure ? (
          <Pressable
            onPress={onToggleSecure}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t(secureVisible ? 'auth.hidePassword' : 'auth.showPassword')}
          >
            <Ionicons
              name={secureVisible ? 'eye-off-outline' : 'eye-outline'}
              size={19}
              color={colors.muted}
            />
          </Pressable>
        ) : null}
      </View>

      {error ? (
        <View style={styles.errorRow}>
          <Ionicons name="alert-circle" size={13} color={colors.danger} />
          <Text style={[styles.errorText, { color: colors.danger }]}>{error}</Text>
        </View>
      ) : null}
    </View>
  );
}

export function PrimaryButton({
  label,
  busyLabel,
  isBusy,
  onPress,
}: {
  label: string;
  busyLabel: string;
  isBusy: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();

  return (
    <PressableScale
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: colors.accent },
        (pressed || isBusy) && styles.pressed,
        isBusy && styles.disabled,
      ]}
      onPress={onPress}
      disabled={isBusy}
      accessibilityRole="button"
    >
      {isBusy ? <ActivityIndicator size="small" color={colors.onAccent} /> : null}
      <Text style={[styles.buttonText, { color: colors.onAccent }]}>
        {isBusy ? busyLabel : label}
      </Text>
    </PressableScale>
  );
}

export function FormBanner({ message, type }: { message: string; type: 'error' | 'success' }) {
  const { colors } = useTheme();
  const isSuccess = type === 'success';

  return (
    <View
      style={[
        styles.banner,
        { backgroundColor: isSuccess ? colors.accentSoft : colors.dangerSoft },
      ]}
    >
      <Ionicons
        name={isSuccess ? 'checkmark-circle' : 'alert-circle'}
        size={16}
        color={isSuccess ? colors.accent : colors.danger}
      />
      <Text style={[styles.bannerText, { color: isSuccess ? colors.accent : colors.danger }]}>
        {message}
      </Text>
    </View>
  );
}

export function FooterLink({
  prompt,
  action,
  onPress,
}: {
  prompt: string;
  action: string;
  onPress: () => void;
}) {
  const { colors } = useTheme();

  return (
    <View style={styles.footer}>
      <Text style={[styles.footerText, { color: colors.muted }]}>{prompt} </Text>
      <Pressable onPress={onPress} accessibilityRole="link">
        <Text style={[styles.footerAction, { color: colors.accent }]}>{action}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  flex: { flex: 1 },
  scroll: { flexGrow: 1, paddingBottom: 32 },
  hero: {
    paddingHorizontal: 24,
    paddingTop: 34,
    paddingBottom: 46,
    borderBottomLeftRadius: 28,
    borderBottomRightRadius: 28,
  },
  heroBadge: {
    width: 42,
    height: 42,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  brand: { color: '#ffffff', fontSize: 22, fontWeight: '800', letterSpacing: -0.3 },
  brandTagline: { color: 'rgba(255,255,255,0.85)', fontSize: 13, marginTop: 4 },
  card: {
    marginHorizontal: 20,
    marginTop: -26,
    borderRadius: 22,
    borderWidth: 1,
    padding: 22,
    shadowColor: '#0b1220',
    shadowOpacity: 0.12,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 6,
  },
  title: { fontSize: 24, fontWeight: '700', letterSpacing: -0.3 },
  subtitle: { fontSize: 14, marginTop: 6, marginBottom: 22, lineHeight: 20 },
  field: { marginBottom: 16 },
  label: { fontSize: 12, fontWeight: '600', marginBottom: 6 },
  inputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
  },
  input: { flex: 1, fontSize: 16, paddingVertical: 13 },
  errorRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 6 },
  errorText: { fontSize: 12, flex: 1 },
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 13,
    paddingVertical: 15,
    marginTop: 6,
  },
  buttonText: { fontSize: 16, fontWeight: '700' },
  pressed: { opacity: 0.85 },
  disabled: { opacity: 0.6 },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 11,
    padding: 11,
    marginBottom: 16,
  },
  bannerText: { flex: 1, fontSize: 13, lineHeight: 18 },
  footer: { flexDirection: 'row', justifyContent: 'center', marginTop: 22, flexWrap: 'wrap' },
  footerText: { fontSize: 14 },
  footerAction: { fontSize: 14, fontWeight: '700' },
});
