import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { PageFadeIn } from '@/components/animations';
import { useAuth } from '@/lib/auth';
import { newIdempotencyKey } from '@/lib/idempotency';
import type { ThemeColors } from '@/lib/theme';
import {
  ApiError,
  fetchProducts,
  fetchRunnerStats,
  redeemProduct,
  type Product,
} from '@/services/api';

type Banner = { type: 'success' | 'error'; message: string };

export default function RedeemScreen() {
  const { token } = useAuth();
  const { colors } = useTheme();
  const { t } = useI18n();

  const [products, setProducts] = useState<Product[]>([]);
  const [points, setPoints] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [redeemingId, setRedeemingId] = useState<string | null>(null);
  const [banner, setBanner] = useState<Banner | null>(null);
  // State updates are async, so a fast double-tap could slip past a state check.
  const redeemLock = useRef(false);
  // One retry token per product, kept until the outcome is known: retrying after
  // a timeout reuses it so the server replays the original redemption instead of
  // spending the points twice. Rejections (4xx) are final, so the key is dropped.
  const pendingKeys = useRef(new Map<string, string>());

  const fetchData = useCallback(
    () => Promise.all([fetchProducts(token), fetchRunnerStats(token)]),
    [token]
  );

  useEffect(() => {
    let active = true;

    fetchData()
      .then(([nextProducts, stats]) => {
        if (!active) return;
        setProducts(nextProducts);
        setPoints(stats.points);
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
  }, [fetchData]);

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (mode === 'refresh') {
        setIsRefreshing(true);
      } else {
        setIsLoading(true);
      }

      setError(null);

      try {
        const [nextProducts, stats] = await fetchData();
        setProducts(nextProducts);
        setPoints(stats.points);
      } catch (err) {
        setError(err instanceof Error && err.message ? err.message : 'Request failed');
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [fetchData]
  );

  const describeRedeemError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError) {
        if (err.status === 400) return t('redeem.insufficientPoints');
        if (err.status === 401) return t('redeem.sessionExpired');
        if (err.status === 404) return t('redeem.productGone');
        if (err.status === 409) return t('redeem.outOfStockError');
      }

      return err instanceof Error && err.message ? err.message : t('redeem.genericError');
    },
    [t]
  );

  const handleRedeem = async (product: Product) => {
    if (redeemLock.current) {
      return;
    }

    redeemLock.current = true;
    setRedeemingId(product._id);
    setBanner(null);

    const idempotencyKey =
      pendingKeys.current.get(product._id) ?? newIdempotencyKey();
    pendingKeys.current.set(product._id, idempotencyKey);

    try {
      const result = await redeemProduct(token, product._id, idempotencyKey);
      pendingKeys.current.delete(product._id);
      setPoints(result.remainingPoints);
      setBanner({
        type: 'success',
        message: `${t('redeem.successTitle')} ${t('redeem.successBody', {
          points: result.remainingPoints,
        })} ${t('redeem.successVoucher', {
          code: result.redemption.voucherCode,
        })}`,
      });

      // The balance and the stock both changed server-side, so re-read them.
      const [nextProducts, stats] = await fetchData();
      setProducts(nextProducts);
      setPoints(stats.points);
    } catch (err) {
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        pendingKeys.current.delete(product._id);
      }

      setBanner({ type: 'error', message: describeRedeemError(err) });

      if (err instanceof ApiError && (err.status === 409 || err.status === 400)) {
        const [nextProducts] = await fetchData();
        setProducts(nextProducts);
      }
    } finally {
      redeemLock.current = false;
      setRedeemingId(null);
    }
  };

  if (isLoading) {
    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={colors.accent} />
          <Text style={[styles.centeredText, { color: colors.muted }]}>{t('redeem.loading')}</Text>
        </View>
      </SafeAreaView>
    );
  }

  if (error && products.length === 0) {
    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
        <View style={styles.centered}>
          <View style={[styles.errorIcon, { backgroundColor: colors.dangerSoft }]}>
            <Ionicons name="cloud-offline-outline" size={28} color={colors.danger} />
          </View>
          <Text style={[styles.errorTitle, { color: colors.text }]}>{t('redeem.errorTitle')}</Text>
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
            <Text style={[styles.retryText, { color: colors.onAccent }]}>{t('redeem.retry')}</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
      <PageFadeIn>
      <ScrollView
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
        <View style={styles.headerRow}>
          <Text style={[styles.screenTitle, { color: colors.text }]}>{t('redeem.title')}</Text>
          <Pressable
            style={({ pressed }) => [styles.historyButton, pressed && styles.pressed]}
            onPress={() => router.push('/(app)/redemptions')}
            accessibilityRole="button"
          >
            <Ionicons name="receipt-outline" size={16} color={colors.accent} />
            <Text style={[styles.historyText, { color: colors.accent }]}>
              {t('redeem.history')}
            </Text>
          </Pressable>
        </View>

        <View style={[styles.balanceCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={[styles.balanceIcon, { backgroundColor: colors.accentSoft }]}>
            <Ionicons name="star" size={22} color={colors.accent} />
          </View>
          <View style={styles.balanceText}>
            <Text style={[styles.balanceValue, { color: colors.text }]}>{points ?? 0}</Text>
            <Text style={[styles.balanceLabel, { color: colors.muted }]}>
              {t('redeem.balance')}
            </Text>
          </View>
        </View>
        <Text style={[styles.balanceHint, { color: colors.muted }]}>{t('redeem.balanceHint')}</Text>

        {banner ? (
          <View
            style={[
              styles.banner,
              {
                backgroundColor: banner.type === 'success' ? colors.accentSoft : colors.dangerSoft,
              },
            ]}
          >
            <Ionicons
              name={banner.type === 'success' ? 'checkmark-circle' : 'alert-circle'}
              size={18}
              color={banner.type === 'success' ? colors.accent : colors.danger}
            />
            <Text
              style={[
                styles.bannerText,
                { color: banner.type === 'success' ? colors.accent : colors.danger },
              ]}
            >
              {banner.message}
            </Text>
          </View>
        ) : null}

        <Text style={[styles.sectionTitle, { color: colors.text }]}>{t('redeem.rewards')}</Text>

        {products.length === 0 ? (
          <View style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Ionicons name="gift-outline" size={26} color={colors.muted} />
            <Text style={[styles.emptyTitle, { color: colors.text }]}>{t('redeem.emptyTitle')}</Text>
            <Text style={[styles.emptyBody, { color: colors.muted }]}>{t('redeem.emptyBody')}</Text>
          </View>
        ) : (
          products.map((product) => (
            <ProductCard
              key={product._id}
              product={product}
              colors={colors}
              isRedeeming={redeemingId === product._id}
              isBusy={redeemingId !== null}
              onRedeem={() => handleRedeem(product)}
            />
          ))
        )}
      </ScrollView>
      </PageFadeIn>
    </SafeAreaView>
  );
}

type ProductCardProps = {
  product: Product;
  colors: ThemeColors;
  isRedeeming: boolean;
  isBusy: boolean;
  onRedeem: () => void;
};

function ProductCard({ product, colors, isRedeeming, isBusy, onRedeem }: ProductCardProps) {
  const { t } = useI18n();

  return (
    <View style={[styles.productCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <View style={styles.productTop}>
        {product.imageUrl ? (
          <Image source={{ uri: product.imageUrl }} style={styles.productImage} resizeMode="cover" />
        ) : (
          <View style={[styles.productImage, styles.imagePlaceholder, { backgroundColor: colors.accentSoft }]}>
            <Ionicons name="gift-outline" size={26} color={colors.accent} />
          </View>
        )}

        <View style={styles.productInfo}>
          <Text style={[styles.productName, { color: colors.text }]} numberOfLines={2}>
            {product.name}
          </Text>
          {product.description ? (
            <Text style={[styles.productDescription, { color: colors.muted }]} numberOfLines={2}>
              {product.description}
            </Text>
          ) : null}
        </View>
      </View>

      <View style={styles.productFooter}>
        <View style={styles.productMeta}>
          <View style={[styles.costChip, { backgroundColor: colors.accentSoft }]}>
            <Ionicons name="star" size={12} color={colors.accent} />
            <Text style={[styles.costText, { color: colors.accent }]}>
              {t('redeem.pointsCost', { count: product.pointsCost })}
            </Text>
          </View>
          <Text style={[styles.stockText, { color: colors.muted }]}>
            {t('redeem.stock', { count: product.stock })}
          </Text>
        </View>

        <Pressable
          style={({ pressed }) => [
            styles.redeemButton,
            { backgroundColor: colors.accent },
            (pressed || isBusy) && styles.pressed,
            isBusy && styles.disabled,
          ]}
          onPress={onRedeem}
          disabled={isBusy}
          accessibilityRole="button"
          accessibilityLabel={`${t('redeem.redeemButton')} ${product.name}`}
        >
          {isRedeeming ? (
            <>
              <ActivityIndicator size="small" color={colors.onAccent} />
              <Text style={[styles.redeemText, { color: colors.onAccent }]}>
                {t('redeem.redeeming')}
              </Text>
            </>
          ) : (
            <Text style={[styles.redeemText, { color: colors.onAccent }]}>
              {t('redeem.redeemButton')}
            </Text>
          )}
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
  },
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
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  screenTitle: {
    fontSize: 26,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  historyButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 6,
    paddingHorizontal: 10,
  },
  historyText: {
    fontSize: 14,
    fontWeight: '600',
  },
  balanceCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    borderRadius: 18,
    borderWidth: 1,
    padding: 18,
    marginTop: 16,
  },
  balanceIcon: {
    width: 46,
    height: 46,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  balanceText: {
    flex: 1,
  },
  balanceValue: {
    fontSize: 26,
    fontWeight: '700',
  },
  balanceLabel: {
    fontSize: 13,
    marginTop: 2,
  },
  balanceHint: {
    fontSize: 13,
    marginTop: 10,
    lineHeight: 18,
  },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    padding: 12,
    marginTop: 16,
  },
  bannerText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: '700',
    marginTop: 26,
    marginBottom: 12,
  },
  emptyCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 24,
    alignItems: 'center',
    gap: 8,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '600',
  },
  emptyBody: {
    fontSize: 13,
    textAlign: 'center',
  },
  productCard: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 14,
    marginBottom: 12,
  },
  productTop: {
    flexDirection: 'row',
    gap: 12,
  },
  productImage: {
    width: 72,
    height: 72,
    borderRadius: 14,
  },
  imagePlaceholder: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  productInfo: {
    flex: 1,
    justifyContent: 'center',
  },
  productName: {
    fontSize: 16,
    fontWeight: '700',
  },
  productDescription: {
    fontSize: 13,
    marginTop: 4,
    lineHeight: 18,
  },
  productFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 14,
    gap: 12,
  },
  productMeta: {
    flex: 1,
    gap: 4,
  },
  costChip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 4,
    borderRadius: 999,
    paddingVertical: 4,
    paddingHorizontal: 10,
  },
  costText: {
    fontSize: 12,
    fontWeight: '700',
  },
  stockText: {
    fontSize: 12,
  },
  redeemButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 16,
    minWidth: 96,
  },
  redeemText: {
    fontSize: 14,
    fontWeight: '600',
  },
  pressed: {
    opacity: 0.8,
  },
  disabled: {
    opacity: 0.6,
  },
});
