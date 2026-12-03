import { Ionicons } from '@expo/vector-icons';
import { Redirect, router } from 'expo-router';
import { useState } from 'react';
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
} from 'react-native';

import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { PageFadeIn } from '@/components/animations';
import { useAuth } from '@/lib/auth';
import { createOrganization } from '@/services/api';

export default function CreateClubScreen() {
  const { user, token } = useAuth();
  const { colors } = useTheme();
  const { t } = useI18n();

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [logoUrl, setLogoUrl] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Only admins and third-party partners can create clubs; the backend enforces
  // this too, so a runner who lands here is simply sent back to the list.
  if (user?.role !== 'admin' && user?.role !== 'third_party') {
    return <Redirect href="/(app)/clubs" />;
  }

  const handleSubmit = async () => {
    const trimmedName = name.trim();

    if (!trimmedName) {
      setError(t('clubs.errorName'));
      return;
    }

    setIsSubmitting(true);
    setError(null);

    try {
      await createOrganization(token, {
        name: trimmedName,
        description: description.trim() || undefined,
        logoUrl: logoUrl.trim() || undefined,
      });

      router.back();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t('clubs.genericError'));
      setIsSubmitting(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={[styles.screen, { backgroundColor: colors.background }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <PageFadeIn>
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {error ? (
          <View style={[styles.errorCard, { backgroundColor: colors.dangerSoft }]}>
            <Ionicons name="alert-circle" size={18} color={colors.danger} />
            <Text style={[styles.errorText, { color: colors.danger }]}>{error}</Text>
          </View>
        ) : null}

        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.label, { color: colors.muted }]}>{t('clubs.formName')}</Text>
          <TextInput
            value={name}
            onChangeText={setName}
            placeholder={t('clubs.formNamePlaceholder')}
            placeholderTextColor={colors.muted}
            editable={!isSubmitting}
            style={[
              styles.input,
              { backgroundColor: colors.cardMuted, borderColor: colors.border, color: colors.text },
            ]}
          />

          <Text style={[styles.label, { color: colors.muted }]}>{t('clubs.formDescription')}</Text>
          <TextInput
            value={description}
            onChangeText={setDescription}
            placeholder={t('clubs.formDescriptionPlaceholder')}
            placeholderTextColor={colors.muted}
            editable={!isSubmitting}
            multiline
            style={[
              styles.input,
              styles.multiline,
              { backgroundColor: colors.cardMuted, borderColor: colors.border, color: colors.text },
            ]}
          />

          <Text style={[styles.label, { color: colors.muted }]}>{t('clubs.formLogoUrl')}</Text>
          <TextInput
            value={logoUrl}
            onChangeText={setLogoUrl}
            placeholder="https://…"
            placeholderTextColor={colors.muted}
            editable={!isSubmitting}
            autoCapitalize="none"
            keyboardType="url"
            style={[
              styles.input,
              { backgroundColor: colors.cardMuted, borderColor: colors.border, color: colors.text },
            ]}
          />

          <Pressable
            style={({ pressed }) => [
              styles.submitButton,
              { backgroundColor: colors.accent },
              (pressed || isSubmitting) && styles.pressed,
              isSubmitting && styles.disabled,
            ]}
            onPress={handleSubmit}
            disabled={isSubmitting}
            accessibilityRole="button"
          >
            {isSubmitting ? (
              <>
                <ActivityIndicator size="small" color={colors.onAccent} />
                <Text style={[styles.submitText, { color: colors.onAccent }]}>
                  {t('clubs.formSubmitting')}
                </Text>
              </>
            ) : (
              <Text style={[styles.submitText, { color: colors.onAccent }]}>
                {t('clubs.formSubmit')}
              </Text>
            )}
          </Pressable>
        </View>
      </ScrollView>
      </PageFadeIn>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 40,
  },
  errorCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    padding: 12,
    marginBottom: 16,
  },
  errorText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
  },
  label: {
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 6,
  },
  input: {
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    marginBottom: 14,
  },
  multiline: {
    minHeight: 76,
    textAlignVertical: 'top',
  },
  submitButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 12,
    paddingVertical: 14,
    marginTop: 4,
  },
  submitText: {
    fontSize: 15,
    fontWeight: '700',
  },
  pressed: {
    opacity: 0.8,
  },
  disabled: {
    opacity: 0.6,
  },
});
