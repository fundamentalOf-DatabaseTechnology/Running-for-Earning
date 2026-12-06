import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { useAuth } from '@/lib/auth';
import { PageFadeIn, PressableScale } from '@/components/animations';
import { pickImageFromLibrary, uploadImage } from '@/lib/media';
import type { ThemeColors } from '@/lib/theme';
import {
  ApiError,
  createProduct,
  deleteProductImage,
  fetchMyProducts,
  type Product,
} from '@/services/api';

type Banner = { type: 'success' | 'error'; message: string };

export default function ThirdPartyHomeScreen() {
  const { token, signOut } = useAuth();
  const { colors } = useTheme();
  const { t } = useI18n();

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [pointsCost, setPointsCost] = useState('');
  const [stock, setStock] = useState('');

  const [products, setProducts] = useState<Product[]>([]);
  const [isListLoading, setIsListLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isUploadingImage, setIsUploadingImage] = useState(false);
  const [busyProductId, setBusyProductId] = useState<string | null>(null);
  const [banner, setBanner] = useState<Banner | null>(null);

  const loadProducts = useCallback(async () => {
    try {
      const nextProducts = await fetchMyProducts(token);
      setProducts(nextProducts);
      setListError(null);
    } catch (err) {
      setListError(err instanceof Error && err.message ? err.message : 'Request failed');
    } finally {
      setIsListLoading(false);
    }
  }, [token]);

  useEffect(() => {
    let active = true;

    fetchMyProducts(token)
      .then((nextProducts) => {
        if (!active) return;
        setProducts(nextProducts);
        setListError(null);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setListError(err instanceof Error && err.message ? err.message : 'Request failed');
      })
      .finally(() => {
        if (!active) return;
        setIsListLoading(false);
      });

    return () => {
      active = false;
    };
  }, [token]);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    await loadProducts();
    setIsRefreshing(false);
  };

  const handleSubmit = async () => {
    const trimmedName = name.trim();
    const parsedCost = Number(pointsCost);
    const parsedStock = stock.trim() === '' ? 0 : Number(stock);

    if (!trimmedName) {
      setBanner({ type: 'error', message: t('products.errorName') });
      return;
    }

    if (!Number.isInteger(parsedCost) || parsedCost < 1) {
      setBanner({ type: 'error', message: t('products.errorPointsCost') });
      return;
    }

    if (!Number.isInteger(parsedStock) || parsedStock < 0) {
      setBanner({ type: 'error', message: t('products.errorStock') });
      return;
    }

    setIsSubmitting(true);
    setBanner(null);

    try {
      await createProduct(token, {
        name: trimmedName,
        description: description.trim() || undefined,
        imageUrl: imageUrl.trim() || undefined,
        pointsCost: parsedCost,
        stock: parsedStock,
      });

      setName('');
      setDescription('');
      setImageUrl('');
      setPointsCost('');
      setStock('');
      setBanner({ type: 'success', message: t('products.success') });
      await loadProducts();
    } catch (err) {
      const message =
        err instanceof ApiError && err.status === 401
          ? t('redeem.sessionExpired')
          : err instanceof Error && err.message
            ? err.message
            : t('products.generalError');

      setBanner({ type: 'error', message });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleLogout = async () => {
    await signOut();
    router.replace('/(auth)/login');
  };

  const handlePickImage = async () => {
    if (isUploadingImage) return;

    setBanner(null);

    try {
      const picked = await pickImageFromLibrary();

      if (picked.status === 'cancelled') return;
      if (picked.status === 'denied') {
        setBanner({ type: 'error', message: t('products.photoPermission') });
        return;
      }

      setIsUploadingImage(true);
      const fileUrl = await uploadImage(token, 'products', picked.image);
      setImageUrl(fileUrl);
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error && err.message ? err.message : t('products.photoFailed'),
      });
    } finally {
      setIsUploadingImage(false);
    }
  };

  const handleRemoveProductImage = async (product: Product) => {
    if (busyProductId) return;

    setBusyProductId(product._id);
    setBanner(null);

    try {
      await deleteProductImage(token, product._id);
      await loadProducts();
      setBanner({ type: 'success', message: t('products.photoRemoved') });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error && err.message ? err.message : t('products.photoFailed'),
      });
    } finally {
      setBusyProductId(null);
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
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={handleRefresh}
            tintColor={colors.accent}
            colors={[colors.accent]}
          />
        }
      >
        <Text style={[styles.subtitle, { color: colors.muted }]}>{t('products.subtitle')}</Text>

        <PressableScale
          style={({ pressed }) => [
            styles.clubsCard,
            { backgroundColor: colors.card, borderColor: colors.border },
            pressed && styles.pressed,
          ]}
          onPress={() => router.push('/(app)/events')}
          accessibilityRole="button"
        >
          <View style={[styles.clubsIcon, { backgroundColor: colors.accentSoft }]}>
            <Ionicons name="calendar-outline" size={20} color={colors.accent} />
          </View>
          <View style={styles.clubsText}>
            <Text style={[styles.clubsTitle, { color: colors.text }]}>{t('events.title')}</Text>
            <Text style={[styles.clubsSubtitle, { color: colors.muted }]}>
              {t('events.myTitle')}
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={colors.muted} />
        </PressableScale>

        <PressableScale
          style={({ pressed }) => [
            styles.clubsCard,
            { backgroundColor: colors.card, borderColor: colors.border },
            pressed && styles.pressed,
          ]}
          onPress={() => router.push('/(app)/clubs')}
          accessibilityRole="button"
        >
          <View style={[styles.clubsIcon, { backgroundColor: colors.accentSoft }]}>
            <Ionicons name="people-outline" size={20} color={colors.accent} />
          </View>
          <View style={styles.clubsText}>
            <Text style={[styles.clubsTitle, { color: colors.text }]}>{t('clubs.title')}</Text>
            <Text style={[styles.clubsSubtitle, { color: colors.muted }]}>
              {t('clubs.discover')}
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={colors.muted} />
        </PressableScale>

        <PressableScale
          style={({ pressed }) => [
            styles.clubsCard,
            { backgroundColor: colors.card, borderColor: colors.border },
            pressed && styles.pressed,
          ]}
          onPress={() => router.push('/(app)/scanner')}
          accessibilityRole="button"
        >
          <View style={[styles.clubsIcon, { backgroundColor: colors.accentSoft }]}>
            <Ionicons name="qr-code-outline" size={20} color={colors.accent} />
          </View>
          <View style={styles.clubsText}>
            <Text style={[styles.clubsTitle, { color: colors.text }]}>{t('scanner.title')}</Text>
            <Text style={[styles.clubsSubtitle, { color: colors.muted }]}>{t('scanner.subtitle')}</Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={colors.muted} />
        </PressableScale>
        <PressableScale
          style={({ pressed }) => [
            styles.clubsCard,
            { backgroundColor: colors.card, borderColor: colors.border },
            pressed && styles.pressed,
          ]}
          onPress={() => router.push('/(app)/messages')}
          accessibilityRole="button"
        >
          <View style={[styles.clubsIcon, { backgroundColor: colors.accentSoft }]}>
            <Ionicons name="chatbubbles-outline" size={20} color={colors.accent} />
          </View>
          <View style={styles.clubsText}>
            <Text style={[styles.clubsTitle, { color: colors.text }]}>{t('chats.title')}</Text>
            <Text style={[styles.clubsSubtitle, { color: colors.muted }]}>
              {t('chats.subtitle')}
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={colors.muted} />
        </PressableScale>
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

        <Text style={[styles.sectionTitle, { color: colors.muted }]}>{t('products.formTitle')}</Text>

        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.label, { color: colors.muted }]}>{t('products.name')}</Text>
          <TextInput
            value={name}
            onChangeText={setName}
            placeholder={t('products.namePlaceholder')}
            placeholderTextColor={colors.muted}
            style={[
              styles.input,
              { backgroundColor: colors.cardMuted, borderColor: colors.border, color: colors.text },
            ]}
          />

          <Text style={[styles.label, { color: colors.muted }]}>{t('products.description')}</Text>
          <TextInput
            value={description}
            onChangeText={setDescription}
            placeholder={t('products.descriptionPlaceholder')}
            placeholderTextColor={colors.muted}
            multiline
            style={[
              styles.input,
              styles.multiline,
              { backgroundColor: colors.cardMuted, borderColor: colors.border, color: colors.text },
            ]}
          />

          <Text style={[styles.label, { color: colors.muted }]}>{t('products.photo')}</Text>
          <View style={styles.photoRow}>
            <View
              style={[
                styles.photoPreview,
                { backgroundColor: colors.cardMuted, borderColor: colors.border },
              ]}
            >
              {imageUrl ? (
                <Image source={{ uri: imageUrl }} style={styles.photoImage} resizeMode="cover" />
              ) : (
                <Ionicons name="image-outline" size={22} color={colors.muted} />
              )}
              {isUploadingImage ? (
                <View style={styles.photoBusy}>
                  <ActivityIndicator size="small" color={colors.accent} />
                </View>
              ) : null}
            </View>

            <View style={styles.photoActions}>
              <Pressable
                style={({ pressed }) => [
                  styles.photoButton,
                  { backgroundColor: colors.accentSoft, borderColor: colors.accent },
                  (pressed || isUploadingImage) && styles.pressed,
                ]}
                onPress={handlePickImage}
                disabled={isUploadingImage}
                accessibilityRole="button"
                accessibilityLabel={imageUrl ? t('products.changePhoto') : t('products.addPhoto')}
              >
                <Ionicons name="camera-outline" size={16} color={colors.accent} />
                <Text style={[styles.photoButtonText, { color: colors.accent }]}>
                  {imageUrl ? t('products.changePhoto') : t('products.addPhoto')}
                </Text>
              </Pressable>

              {imageUrl ? (
                <Pressable
                  onPress={() => setImageUrl('')}
                  style={({ pressed }) => [styles.removePhoto, pressed && styles.pressed]}
                  accessibilityRole="button"
                  accessibilityLabel={t('products.removePhoto')}
                >
                  <Ionicons name="close-circle-outline" size={15} color={colors.danger} />
                  <Text style={[styles.removePhotoText, { color: colors.danger }]}>
                    {t('products.removePhoto')}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>
          <View style={styles.inputRow}>
            <View style={styles.inputHalf}>
              <Text style={[styles.label, { color: colors.muted }]}>{t('products.pointsCost')}</Text>
              <TextInput
                value={pointsCost}
                onChangeText={setPointsCost}
                placeholder="100"
                placeholderTextColor={colors.muted}
                keyboardType="number-pad"
                style={[
                  styles.input,
                  {
                    backgroundColor: colors.cardMuted,
                    borderColor: colors.border,
                    color: colors.text,
                  },
                ]}
              />
            </View>
            <View style={styles.inputHalf}>
              <Text style={[styles.label, { color: colors.muted }]}>{t('products.stock')}</Text>
              <TextInput
                value={stock}
                onChangeText={setStock}
                placeholder="10"
                placeholderTextColor={colors.muted}
                keyboardType="number-pad"
                style={[
                  styles.input,
                  {
                    backgroundColor: colors.cardMuted,
                    borderColor: colors.border,
                    color: colors.text,
                  },
                ]}
              />
            </View>
          </View>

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
                  {t('products.submitting')}
                </Text>
              </>
            ) : (
              <Text style={[styles.submitText, { color: colors.onAccent }]}>
                {t('products.submit')}
              </Text>
            )}
          </Pressable>
        </View>

        <Text style={[styles.sectionTitle, { color: colors.muted }]}>
          {t('products.listTitle')}
        </Text>

        {isListLoading ? (
          <View style={styles.listLoading}>
            <ActivityIndicator color={colors.accent} />
            <Text style={[styles.listLoadingText, { color: colors.muted }]}>
              {t('products.listLoading')}
            </Text>
          </View>
        ) : listError ? (
          <View style={[styles.inlineError, { backgroundColor: colors.dangerSoft }]}>
            <Ionicons name="alert-circle-outline" size={16} color={colors.danger} />
            <Text style={[styles.inlineErrorText, { color: colors.danger }]}>{listError}</Text>
          </View>
        ) : products.length === 0 ? (
          <View
            style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}
          >
            <Text style={[styles.emptyText, { color: colors.muted }]}>{t('products.listEmpty')}</Text>
          </View>
        ) : (
          products.map((product) => (
            <ProductRow
              key={product._id}
              product={product}
              colors={colors}
              isBusy={busyProductId === product._id}
              onRemoveImage={() => handleRemoveProductImage(product)}
            />
          ))
        )}

        <Pressable
          style={({ pressed }) => [styles.logoutButton, pressed && styles.pressed]}
          onPress={handleLogout}
          accessibilityRole="button"
        >
          <Ionicons name="log-out-outline" size={18} color={colors.danger} />
          <Text style={[styles.logoutText, { color: colors.danger }]}>{t('settings.logout')}</Text>
        </Pressable>
      </ScrollView>
      </PageFadeIn>
    </KeyboardAvoidingView>
  );
}

type ProductRowProps = {
  product: Product;
  colors: ThemeColors;
  isBusy: boolean;
  onRemoveImage: () => void;
};

function ProductRow({ product, colors, isBusy, onRemoveImage }: ProductRowProps) {
  const { t } = useI18n();

  return (
    <View style={[styles.productRow, { backgroundColor: colors.card, borderColor: colors.border }]}>
      {product.imageUrl ? (
        <Image source={{ uri: product.imageUrl }} style={styles.productThumb} resizeMode="cover" />
      ) : (
        <View style={[styles.productIcon, { backgroundColor: colors.accentSoft }]}>
          <Ionicons name="pricetag-outline" size={18} color={colors.accent} />
        </View>
      )}

      <View style={styles.productInfo}>
        <Text style={[styles.productName, { color: colors.text }]} numberOfLines={2}>
          {product.name}
        </Text>
        <Text style={[styles.productMeta, { color: colors.muted }]}>
          {t('redeem.pointsCost', { count: product.pointsCost })} ·{' '}
          {t('products.stockCount', { count: product.stock })}
        </Text>
      </View>

      {!product.isActive ? (
        <Text style={[styles.inactiveBadge, { color: colors.danger }]}>
          {t('products.inactive')}
        </Text>
      ) : null}

      {product.imageUrl ? (
        <Pressable
          onPress={onRemoveImage}
          disabled={isBusy}
          hitSlop={8}
          style={({ pressed }) => [styles.productRemove, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel={t('products.removePhoto')}
        >
          {isBusy ? (
            <ActivityIndicator size="small" color={colors.danger} />
          ) : (
            <Ionicons name="trash-outline" size={16} color={colors.danger} />
          )}
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 40,
  },
  subtitle: {
    fontSize: 14,
    lineHeight: 20,
  },
  clubsCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    marginTop: 16,
  },
  clubsIcon: {
    width: 40,
    height: 40,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clubsText: {
    flex: 1,
  },
  clubsTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  clubsSubtitle: {
    fontSize: 12,
    marginTop: 2,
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
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    marginTop: 24,
    marginBottom: 8,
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
  photoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    marginBottom: 14,
  },
  photoPreview: {
    width: 76,
    height: 76,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  photoImage: { width: '100%', height: '100%' },
  photoBusy: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  photoActions: { flex: 1, gap: 8 },
  photoButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    borderRadius: 10,
    borderWidth: 1,
    paddingVertical: 10,
    paddingHorizontal: 12,
    alignSelf: 'flex-start',
  },
  photoButtonText: { fontSize: 13, fontWeight: '700' },
  removePhoto: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    alignSelf: 'flex-start',
  },
  removePhotoText: { fontSize: 12, fontWeight: '600' },
  productThumb: { width: 40, height: 40, borderRadius: 14 },
  productRemove: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  inputRow: {
    flexDirection: 'row',
    gap: 12,
  },
  inputHalf: {
    flex: 1,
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
  listLoading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 12,
  },
  listLoadingText: {
    fontSize: 13,
  },
  inlineError: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    padding: 12,
  },
  inlineErrorText: {
    flex: 1,
    fontSize: 13,
  },
  emptyCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 20,
    alignItems: 'center',
  },
  emptyText: {
    fontSize: 13,
  },
  productRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    marginBottom: 10,
  },
  productIcon: {
    width: 38,
    height: 38,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  productInfo: {
    flex: 1,
  },
  productName: {
    fontSize: 15,
    fontWeight: '600',
  },
  productMeta: {
    fontSize: 12,
    marginTop: 3,
  },
  inactiveBadge: {
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  logoutButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 14,
    marginTop: 20,
  },
  logoutText: {
    fontSize: 15,
    fontWeight: '600',
  },
});
