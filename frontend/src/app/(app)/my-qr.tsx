import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';

import { FadeIn, PressableScale } from '@/components/animations';
import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { useAuth } from '@/lib/auth';

export default function MyQrScreen() {
  const { user } = useAuth();
  const { colors } = useTheme();
  const { t } = useI18n();

  // The QR encodes the user id: that is what POST /organizer/scan-user expects.
  const userId = user?.id ?? user?._id ?? '';

  return (
    <ScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
    >
      <FadeIn style={styles.stack}>
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.name, { color: colors.text }]}>{user?.username ?? ''}</Text>
          <Text style={[styles.hint, { color: colors.muted }]}>{t('myQr.hint')}</Text>

          {/* White plate keeps the code scannable in dark mode. */}
          <View style={styles.qrPlate}>
            {userId ? (
              <QRCode value={userId} size={208} color="#0f1522" backgroundColor="#ffffff" />
            ) : (
              <View style={styles.qrFallback}>
                <Ionicons name="qr-code-outline" size={40} color={colors.muted} />
                <Text style={[styles.qrFallbackText, { color: colors.muted }]}>
                  {t('myQr.unavailable')}
                </Text>
              </View>
            )}
          </View>

          <View style={[styles.idChip, { backgroundColor: colors.cardMuted }]}>
            <Ionicons name="finger-print-outline" size={14} color={colors.muted} />
            <Text style={[styles.idText, { color: colors.muted }]} numberOfLines={1}>
              {userId}
            </Text>
          </View>
        </View>

        <PressableScale
          scaleTo={0.97}
          style={[styles.button, { backgroundColor: colors.card, borderColor: colors.border }]}
          onPress={() => router.back()}
          accessibilityRole="button"
        >
          <Ionicons name="close" size={18} color={colors.text} />
          <Text style={[styles.buttonText, { color: colors.text }]}>{t('myQr.close')}</Text>
        </PressableScale>
      </FadeIn>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 32,
  },
  stack: {
    alignItems: 'stretch',
  },
  card: {
    borderRadius: 22,
    borderWidth: 1,
    padding: 22,
    alignItems: 'center',
  },
  name: {
    fontSize: 20,
    fontWeight: '700',
  },
  hint: {
    fontSize: 13,
    lineHeight: 18,
    textAlign: 'center',
    marginTop: 6,
    marginBottom: 20,
  },
  qrPlate: {
    backgroundColor: '#ffffff',
    borderRadius: 18,
    padding: 16,
  },
  qrFallback: {
    width: 208,
    height: 208,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  qrFallbackText: { fontSize: 12, textAlign: 'center' },
  idChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 999,
    paddingVertical: 7,
    paddingHorizontal: 12,
    marginTop: 18,
    maxWidth: '100%',
  },
  idText: {
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.3,
    flexShrink: 1,
  },
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 13,
    borderWidth: 1,
    paddingVertical: 14,
    marginTop: 16,
  },
  buttonText: { fontSize: 15, fontWeight: '700' },
});
