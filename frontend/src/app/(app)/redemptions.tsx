import { Ionicons } from '@expo/vector-icons';
import { useCallback, useEffect, useState, type ComponentProps } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { PageFadeIn } from '@/components/animations';
import { useAuth } from '@/lib/auth';
import { formatRunDate } from '@/lib/format';
import type { ThemeColors } from '@/lib/theme';
import { fetchMyRedemptions, type Redemption, type RedemptionStatus } from '@/services/api';

type IoniconName = ComponentProps<typeof Ionicons>['name'];

const STATUS_ICONS: Record<RedemptionStatus, IoniconName> = {
  active: 'ticket',
  used: 'checkmark-done-circle',
  expired: 'close-circle',
};

export default function RedemptionHistoryScreen() {
  const { token } = useAuth();
  const { colors } = useTheme();
  const { t } = useI18n();

  const [redemptions, setRedemptions] = useState<Redemption[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (mode === 'refresh') {
        setIsRefreshing(true);
      } else {
        setIsLoading(true);
      }

      setError(null);

      try {
        const nextRedemptions = await fetchMyRedemptions(token);
        setRedemptions(nextRedemptions);
      } catch (err) {
        setError(err instanceof Error && err.message ? err.message : 'Request failed');
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [token]
  );

  useEffect(() => {
    let active = true;

    fetchMyRedemptions(token)
      .then((nextRedemptions) => {
        if (!active) return;
        setRedemptions(nextRedemptions);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error && err.message ? err.message : 'Request failed');
      })
      .finally(() => {
        if (!active) return;
        setIsLoading(false);
      });

    return () => {
      active = false;
    };
  }, [token]);

  if (isLoading) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <ActivityIndicator size="large" color={colors.accent} />
        <Text style={[styles.centeredText, { color: colors.muted }]}>
          {t('redemptions.loading')}
        </Text>
      </View>
    );
  }

  if (error && redemptions.length === 0) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <View style={[styles.errorIcon, { backgroundColor: colors.dangerSoft }]}>
          <Ionicons name="cloud-offline-outline" size={28} color={colors.danger} />
        </View>
        <Text style={[styles.errorTitle, { color: colors.text }]}>
          {t('redemptions.errorTitle')}
        </Text>
        <Text style={[styles.centeredText, { color: colors.muted }]}>{error}</Text>
        <Pressable
          style={({ pressed }) => [
            styles.retryButton,
            { backgroundColor: colors.accent },
            pressed && styles.pressed,
          ]}
          onPress={() => load()}
          accessibilityRole="button"
        >
          <Text style={[styles.retryText, { color: colors.onAccent }]}>
            {t('redemptions.retry')}
          </Text>
        </Pressable>
      </View>
    );
  }

  return (
    <PageFadeIn>
      <ScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
      refreshControl={
        <RefreshControl
          refreshing={isRefreshing}
          onRefresh={() => load('refresh')}
          tintColor={colors.accent}
          colors={[colors.accent]}
        />
      }
    >
      {error ? (
        <View style={[styles.inlineError, { backgroundColor: colors.dangerSoft }]}>
          <Ionicons name="alert-circle-outline" size={16} color={colors.danger} />
          <Text style={[styles.inlineErrorText, { color: colors.danger }]}>{error}</Text>
        </View>
      ) : null}

      {redemptions.length === 0 ? (
        <View style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={[styles.emptyIcon, { backgroundColor: colors.accentSoft }]}>
            <Ionicons name="receipt-outline" size={26} color={colors.accent} />
          </View>
          <Text style={[styles.emptyTitle, { color: colors.text }]}>{t('redemptions.empty')}</Text>
          <Text style={[styles.emptyBody, { color: colors.muted }]}>
            {t('redemptions.emptyHint')}
          </Text>
        </View>
      ) : (
        redemptions.map((redemption) => (
          <RedemptionRow
            key={redemption._id}
            redemption={redemption}
            colors={colors}
            title={redemption.productId?.name ?? t('redemptions.unknownProduct')}
          />
        ))
      )}
    </ScrollView>
      </PageFadeIn>
  );
}

type RedemptionRowProps = {
  redemption: Redemption;
  colors: ThemeColors;
  title: string;
};

function RedemptionRow({ redemption, colors, title }: RedemptionRowProps) {
  const { t, language } = useI18n();

  const statusColor =
    redemption.status === 'active'
      ? colors.accent
      : redemption.status === 'expired'
        ? colors.danger
        : colors.muted;

  return (
    <View style={[styles.row, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <View style={[styles.rowIcon, { backgroundColor: colors.accentSoft }]}>
        <Ionicons name={STATUS_ICONS[redemption.status]} size={20} color={statusColor} />
      </View>

      <View style={styles.rowInfo}>
        <Text style={[styles.rowTitle, { color: colors.text }]} numberOfLines={2}>
          {title}
        </Text>
        <Text style={[styles.rowMeta, { color: colors.muted }]}>
          {formatRunDate(redemption.createdAt, language)} ·{' '}
          {t('redemptions.pointsSpent', { count: redemption.pointsSpent })}
        </Text>
        <View style={styles.voucherRow}>
          <Ionicons name="qr-code-outline" size={13} color={colors.muted} />
          <Text style={[styles.voucherText, { color: colors.muted }]} numberOfLines={1}>
            {t('redemptions.voucher', { code: redemption.voucherCode })}
          </Text>
        </View>
      </View>

      <Text style={[styles.statusText, { color: statusColor }]}>
        {t(`redemptions.status.${redemption.status}`)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  centeredText: {
    fontSize: 14,
    textAlign: 'center',
    marginTop: 12,
    lineHeight: 20,
  },
  errorIcon: {
    width: 64,
    height: 64,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  errorTitle: {
    fontSize: 20,
    fontWeight: '700',
    textAlign: 'center',
  },
  retryButton: {
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 28,
    marginTop: 20,
  },
  retryText: {
    fontSize: 15,
    fontWeight: '600',
  },
  content: {
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 32,
  },
  inlineError: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    padding: 12,
    marginBottom: 16,
  },
  inlineErrorText: {
    flex: 1,
    fontSize: 13,
  },
  emptyCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 28,
    alignItems: 'center',
    gap: 8,
  },
  emptyIcon: {
    width: 56,
    height: 56,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '600',
  },
  emptyBody: {
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 18,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    marginBottom: 10,
  },
  rowIcon: {
    width: 40,
    height: 40,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowInfo: {
    flex: 1,
  },
  rowTitle: {
    fontSize: 15,
    fontWeight: '600',
  },
  rowMeta: {
    fontSize: 12,
    marginTop: 3,
  },
  voucherRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 5,
  },
  voucherText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 0.4,
  },
  statusText: {
    fontSize: 12,
    fontWeight: '700',
  },
  pressed: {
    opacity: 0.8,
  },
});
