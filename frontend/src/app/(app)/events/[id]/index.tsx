import { Ionicons } from '@expo/vector-icons';
import { Stack, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { PageFadeIn, PressableScale } from '@/components/animations';
import EventMap from '@/components/EventMap';
import { useAuth } from '@/lib/auth';
import { pickImageFromLibrary, uploadEventPhoto } from '@/lib/media';
import { formatRunDate } from '@/lib/format';
import type { ThemeColors } from '@/lib/theme';
import {
  ApiError,
  cancelEventRegistration,
  deleteEventPhoto,
  fetchEvent,
  registerForEvent,
  type EventDetail,
  type EventParticipantInfo,
} from '@/services/api';

type Banner = { type: 'success' | 'error'; message: string };

export default function EventDetailScreen() {
  const params = useLocalSearchParams<{ id: string; notice?: string }>();
  const eventId = Array.isArray(params.id) ? params.id[0] : params.id;

  const { user, token } = useAuth();
  const { colors, isDark } = useTheme();
  const { t, language } = useI18n();

  const [detail, setDetail] = useState<EventDetail | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isActing, setIsActing] = useState(false);
  const [banner, setBanner] = useState<Banner | null>(() =>
    params.notice === 'mediaFailed'
      ? { type: 'error', message: t('events.mediaFailed') }
      : null
  );
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [photoViewer, setPhotoViewer] = useState<string | null>(null);
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);
  const [isDeletingPhoto, setIsDeletingPhoto] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);

  const reload = useCallback(async () => {
    const next = await fetchEvent(token, eventId);
    setDetail(next);
    setError(null);
  }, [token, eventId]);

  useFocusEffect(
    useCallback(() => {
      let active = true;

      fetchEvent(token, eventId)
        .then((next) => {
          if (!active) return;
          setDetail(next);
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
    }, [token, eventId])
  );

  const describeError = (err: unknown) => {
    if (err instanceof ApiError) {
      if (err.status === 409) return t('events.full');
      if (err.status === 400) return t('events.past');
    }
    return err instanceof Error && err.message ? err.message : t('events.genericError');
  };

  const handleRegister = async () => {
    if (isActing) return;

    setIsActing(true);
    setBanner(null);

    try {
      await registerForEvent(token, eventId);
      await reload();
      setBanner({ type: 'success', message: t('events.registerSuccess') });
    } catch (err) {
      setBanner({ type: 'error', message: describeError(err) });
      await reload().catch(() => {});
    } finally {
      setIsActing(false);
    }
  };

  const handleCancel = async () => {
    if (isActing) return;

    setIsActing(true);
    setBanner(null);

    try {
      await cancelEventRegistration(token, eventId);
      await reload();
      setConfirmCancel(false);
      setBanner({ type: 'success', message: t('events.cancelSuccess') });
    } catch (err) {
      setConfirmCancel(false);
      setBanner({ type: 'error', message: describeError(err) });
    } finally {
      setIsActing(false);
    }
  };

  const handleAddPhoto = async () => {
    if (isUploadingPhoto) return;

    setBanner(null);

    try {
      const picked = await pickImageFromLibrary();

      if (picked.status === 'cancelled') return;
      if (picked.status === 'denied') {
        setBanner({ type: 'error', message: t('events.photoPermission') });
        return;
      }

      setIsUploadingPhoto(true);
      setUploadProgress(0);

      await uploadEventPhoto(token, eventId, picked.image, setUploadProgress);
      await reload();
      setBanner({ type: 'success', message: t('events.photoAdded') });
    } catch (err) {
      const message =
        err instanceof ApiError && err.status === 503
          ? t('events.photoUnavailable')
          : err instanceof ApiError && err.status === 409
            ? t('events.photoLimit')
            : err instanceof Error && err.message
              ? err.message
              : t('events.photoFailed');
      setBanner({ type: 'error', message });
    } finally {
      setIsUploadingPhoto(false);
      setUploadProgress(0);
    }
  };

  const handleDeletePhoto = async (url: string) => {
    if (isDeletingPhoto) return;

    setIsDeletingPhoto(true);
    setBanner(null);

    try {
      await deleteEventPhoto(token, eventId, url);
      setPhotoViewer(null);
      await reload();
      setBanner({ type: 'success', message: t('events.photoDeleted') });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error && err.message ? err.message : t('events.photoFailed'),
      });
    } finally {
      setIsDeletingPhoto(false);
    }
  };

  if (isLoading) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <ActivityIndicator size="large" color={colors.accent} />
        <Text style={[styles.centeredText, { color: colors.muted }]}>{t('events.loading')}</Text>
      </View>
    );
  }

  if (!detail) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <Text style={[styles.errorTitle, { color: colors.text }]}>{t('events.errorTitle')}</Text>
        <Text style={[styles.centeredText, { color: colors.muted }]}>{error ?? ''}</Text>
        <Pressable
          style={({ pressed }) => [
            styles.retryButton,
            { backgroundColor: colors.accent },
            pressed && styles.pressed,
          ]}
          onPress={() => {
            setIsLoading(true);
            reload()
              .catch((err: unknown) =>
                setError(err instanceof Error ? err.message : 'Request failed')
              )
              .finally(() => setIsLoading(false));
          }}
          accessibilityRole="button"
        >
          <Text style={[styles.retryText, { color: colors.onAccent }]}>{t('events.retry')}</Text>
        </Pressable>
      </View>
    );
  }

  const { event, participants, myStatus } = detail;
  const isRegistered = myStatus === 'registered';
  const isRunner = user?.role === 'runner';
  const isCreator = event.creatorUsername === user?.username;
  const canManage = user?.role === 'admin' || isCreator;
  const isFull = event.maxParticipants > 0 && event.participantCount >= event.maxParticipants;
  const canRegister = isRunner && !isRegistered && !isFull;

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <Stack.Screen options={{ title: event.title }} />

      <PageFadeIn>
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={async () => {
              setIsRefreshing(true);
              await reload().catch(() => {});
              setIsRefreshing(false);
            }}
            tintColor={colors.accent}
            colors={[colors.accent]}
          />
        }
      >
        <View style={[styles.headerCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.title, { color: colors.text }]}>{event.title}</Text>
          {event.description ? (
            <Text style={[styles.description, { color: colors.muted }]}>{event.description}</Text>
          ) : null}

          <View style={styles.infoRow}>
            <Ionicons name="calendar-outline" size={14} color={colors.muted} />
            <Text style={[styles.infoText, { color: colors.muted }]}>
              {formatRunDate(event.date, language)}
            </Text>
          </View>
          <View style={styles.infoRow}>
            <Ionicons name="location-outline" size={14} color={colors.muted} />
            <Text style={[styles.infoText, { color: colors.muted }]}>{event.location}</Text>
          </View>
          <View style={styles.infoRow}>
            <Ionicons name="trail-sign-outline" size={14} color={colors.muted} />
            <Text style={[styles.infoText, { color: colors.muted }]}>
              {event.distanceKm} {t('dashboard.units.km')}
            </Text>
          </View>
          {event.organizationName ? (
            <PressableScale
              style={[styles.infoRow, { opacity: event.organizationId ? 1 : 0.8 }]}
              disabled={!event.organizationId}
              onPress={() => router.push(`/(app)/clubs/${event.organizationId}`)}
              accessibilityRole="button"
            >
              <Ionicons name="people-outline" size={14} color={colors.accent} />
              <Text style={[styles.infoText, { color: colors.accent }]}>
                {event.organizationName}
              </Text>
              {event.organizationId ? (
                <Ionicons name="chevron-forward" size={14} color={colors.accent} />
              ) : null}
            </PressableScale>
          ) : null}
          <View style={styles.infoRow}>
            <Ionicons name="person-add-outline" size={14} color={colors.muted} />
            <Text style={[styles.infoText, { color: colors.muted }]}>
              {event.maxParticipants > 0
                ? t('events.participantsOf', {
                    count: event.participantCount,
                    max: event.maxParticipants,
                  })
                : t('events.unlimited', { count: event.participantCount })}
            </Text>
          </View>

          {canManage ? (
            <View style={[styles.creatorBadge, { backgroundColor: colors.accentSoft }]}>
              <Ionicons name="shield-checkmark-outline" size={14} color={colors.accent} />
              <Text style={[styles.creatorText, { color: colors.accent }]}>
                {t('events.creatorBadge')}
              </Text>
            </View>
          ) : null}
        </View>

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

        {isRegistered ? (
          <Pressable
            style={({ pressed }) => [
              styles.dangerButton,
              { borderColor: colors.danger },
              pressed && styles.pressed,
            ]}
            onPress={() => setConfirmCancel(true)}
            accessibilityRole="button"
          >
            <Ionicons name="close-circle-outline" size={18} color={colors.danger} />
            <Text style={[styles.dangerText, { color: colors.danger }]}>
              {t('events.cancelRegistration')}
            </Text>
          </Pressable>
        ) : null}

        {canRegister ? (
          <Pressable
            style={({ pressed }) => [
              styles.primaryButton,
              { backgroundColor: colors.accent },
              (pressed || isActing) && styles.pressed,
              isActing && styles.disabled,
            ]}
            onPress={handleRegister}
            disabled={isActing}
            accessibilityRole="button"
          >
            {isActing ? (
              <ActivityIndicator size="small" color={colors.onAccent} />
            ) : (
              <Ionicons name="add-circle-outline" size={18} color={colors.onAccent} />
            )}
            <Text style={[styles.primaryText, { color: colors.onAccent }]}>
              {isActing ? t('events.registering') : t('events.register')}
            </Text>
          </Pressable>
        ) : null}

        {isRunner && !isRegistered && isFull ? (
          <View style={[styles.disabledButton, { backgroundColor: colors.cardMuted, borderColor: colors.border }]}>
            <Ionicons name="lock-closed-outline" size={16} color={colors.muted} />
            <Text style={[styles.disabledText, { color: colors.muted }]}>{t('events.full')}</Text>
          </View>
        ) : null}

        {confirmCancel ? (
          <View style={[styles.confirmCard, { backgroundColor: colors.card, borderColor: colors.danger }]}>
            <Text style={[styles.confirmTitle, { color: colors.text }]}>
              {t('events.cancelConfirmTitle')}
            </Text>
            <Text style={[styles.confirmBody, { color: colors.muted }]}>
              {t('events.cancelConfirmBody')}
            </Text>
            <View style={styles.confirmActions}>
              <Pressable
                style={({ pressed }) => [
                  styles.confirmCancel,
                  { borderColor: colors.border },
                  pressed && styles.pressed,
                ]}
                onPress={() => setConfirmCancel(false)}
                disabled={isActing}
                accessibilityRole="button"
              >
                <Text style={[styles.confirmCancelText, { color: colors.text }]}>
                  {t('events.cancel')}
                </Text>
              </Pressable>
              <Pressable
                style={({ pressed }) => [
                  styles.confirmLeave,
                  { backgroundColor: colors.danger },
                  (pressed || isActing) && styles.pressed,
                ]}
                onPress={handleCancel}
                disabled={isActing}
                accessibilityRole="button"
              >
                {isActing ? (
                  <ActivityIndicator size="small" color="#ffffff" />
                ) : (
                  <Text style={styles.confirmLeaveText}>{t('events.cancelRegistration')}</Text>
                )}
              </Pressable>
            </View>
          </View>
        ) : null}

        {event.locationCoordinates ? (
          <>
            <Text style={[styles.sectionTitle, { color: colors.text }]}>
              {t('events.locationTitle')}
            </Text>
            <EventMap
              coordinates={event.locationCoordinates}
              accentColor={colors.accent}
              isDark={isDark}
              title={event.location}
              label={event.location}
              sublabel={event.title}
              openLabel={t('events.openInMaps')}
            />
          </>
        ) : null}

        <View style={styles.galleryHeader}>
          <Text style={[styles.sectionTitle, styles.galleryTitle, { color: colors.text }]}>
            {t('events.galleryTitle')}
          </Text>
          <PressableScale
            scaleTo={0.94}
            style={[
              styles.addPhotoButton,
              { backgroundColor: colors.accentSoft, borderColor: colors.accent },
              isUploadingPhoto && styles.disabled,
            ]}
            onPress={handleAddPhoto}
            disabled={isUploadingPhoto}
            accessibilityRole="button"
            accessibilityLabel={t('events.addPhoto')}
          >
            {isUploadingPhoto ? (
              <ActivityIndicator size="small" color={colors.accent} />
            ) : (
              <Ionicons name="camera-outline" size={16} color={colors.accent} />
            )}
            <Text style={[styles.addPhotoText, { color: colors.accent }]}>
              {isUploadingPhoto
                ? t('events.photoUploading', {
                    percent: Math.round(uploadProgress * 100),
                  })
                : t('events.addPhoto')}
            </Text>
          </PressableScale>
        </View>

        {event.photos.length === 0 ? (
          <View style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Ionicons name="images-outline" size={22} color={colors.muted} />
            <Text style={[styles.emptyText, { color: colors.muted }]}>
              {t('events.galleryEmpty')}
            </Text>
          </View>
        ) : (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.galleryRow}
          >
            {event.photos.map((photo) => (
              <PressableScale
                key={photo.url}
                scaleTo={0.96}
                style={styles.photoCard}
                onPress={() => setPhotoViewer(photo.url)}
                accessibilityRole="imagebutton"
                accessibilityLabel={t('events.viewGallery')}
              >
                <Image source={{ uri: photo.url }} style={styles.photo} resizeMode="cover" />
              </PressableScale>
            ))}
          </ScrollView>
        )}

        <Text style={[styles.sectionTitle, { color: colors.text }]}>
          {t('events.participantsTitle')}
        </Text>

        {participants.length === 0 ? (
          <View style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.emptyText, { color: colors.muted }]}>
              {t('events.participantsEmpty')}
            </Text>
          </View>
        ) : (
          participants.map((participant) => (
            <ParticipantRow key={participant.id} participant={participant} colors={colors} />
          ))
        )}
      </ScrollView>
      </PageFadeIn>

      <Modal
        visible={photoViewer !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setPhotoViewer(null)}
      >
        <View style={styles.viewerBackdrop}>
          <Pressable
            style={({ pressed }) => [styles.viewerClose, pressed && styles.pressed]}
            onPress={() => setPhotoViewer(null)}
            accessibilityRole="button"
            accessibilityLabel={t('events.closeGallery')}
          >
            <Ionicons name="close" size={22} color="#ffffff" />
          </Pressable>

          {photoViewer ? (
            <Image source={{ uri: photoViewer }} style={styles.viewerImage} resizeMode="contain" />
          ) : null}

          {photoViewer && canManage ? (
            <Pressable
              style={({ pressed }) => [
                styles.viewerDelete,
                { backgroundColor: colors.danger },
                (pressed || isDeletingPhoto) && styles.pressed,
              ]}
              onPress={() => handleDeletePhoto(photoViewer)}
              disabled={isDeletingPhoto}
              accessibilityRole="button"
              accessibilityLabel={t('events.deletePhoto')}
            >
              {isDeletingPhoto ? (
                <ActivityIndicator size="small" color={colors.onAccent} />
              ) : (
                <Ionicons name="trash-outline" size={17} color={colors.onAccent} />
              )}
              <Text style={[styles.viewerDeleteText, { color: colors.onAccent }]}>
                {isDeletingPhoto ? t('events.deletingPhoto') : t('events.deletePhoto')}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </Modal>
    </View>
  );
}

type ParticipantRowProps = { participant: EventParticipantInfo; colors: ThemeColors };

function ParticipantRow({ participant, colors }: ParticipantRowProps) {
  return (
    <PressableScale
      scaleTo={0.98}
      style={styles.participantRow}
      onPress={() => router.push(`/(app)/profile/${participant.userId}`)}
      disabled={!participant.userId}
      accessibilityRole="button"
      accessibilityLabel={participant.username}
    >
      {participant.avatarUrl ? (
        <Image source={{ uri: participant.avatarUrl }} style={styles.avatar} resizeMode="cover" />
      ) : (
        <View style={[styles.avatar, styles.avatarPlaceholder, { backgroundColor: colors.accentSoft }]}>
          <Text style={[styles.avatarInitial, { color: colors.accent }]}>
            {participant.username.slice(0, 1).toUpperCase()}
          </Text>
        </View>
      )}
      <Text style={[styles.participantName, { color: colors.text }]} numberOfLines={1}>
        {participant.username}
      </Text>
      <Ionicons name="chevron-forward" size={16} color={colors.muted} />
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32 },
  centeredText: { fontSize: 14, textAlign: 'center', marginTop: 12, lineHeight: 20 },
  errorTitle: { fontSize: 20, fontWeight: '700', textAlign: 'center' },
  retryButton: { borderRadius: 10, paddingVertical: 12, paddingHorizontal: 28, marginTop: 20 },
  retryText: { fontSize: 15, fontWeight: '600' },
  content: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 40 },
  headerCard: { borderRadius: 18, borderWidth: 1, padding: 18 },
  title: { fontSize: 22, fontWeight: '700' },
  description: { fontSize: 14, marginTop: 6, lineHeight: 20 },
  infoRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 },
  infoText: { fontSize: 13, flexShrink: 1 },
  creatorBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    borderRadius: 999,
    paddingVertical: 5,
    paddingHorizontal: 10,
    marginTop: 14,
  },
  creatorText: { fontSize: 12, fontWeight: '700' },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    padding: 12,
    marginTop: 16,
  },
  bannerText: { flex: 1, fontSize: 13, lineHeight: 18 },
  primaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 12,
    paddingVertical: 14,
    marginTop: 16,
  },
  primaryText: { fontSize: 15, fontWeight: '700' },
  dangerButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    paddingVertical: 13,
    marginTop: 16,
  },
  dangerText: { fontSize: 15, fontWeight: '600' },
  disabledButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    paddingVertical: 14,
    marginTop: 16,
  },
  disabledText: { fontSize: 14, fontWeight: '600' },
  confirmCard: { borderRadius: 16, borderWidth: 1, padding: 16, marginTop: 12 },
  confirmTitle: { fontSize: 15, fontWeight: '700' },
  confirmBody: { fontSize: 13, marginTop: 4, lineHeight: 18 },
  confirmActions: { flexDirection: 'row', gap: 10, marginTop: 14 },
  confirmCancel: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    borderWidth: 1,
    paddingVertical: 11,
  },
  confirmCancelText: { fontSize: 14, fontWeight: '600' },
  confirmLeave: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    paddingVertical: 11,
  },
  confirmLeaveText: { fontSize: 14, fontWeight: '700', color: '#ffffff' },
  pressed: { opacity: 0.8 },
  disabled: { opacity: 0.6 },
  sectionTitle: { fontSize: 18, fontWeight: '700', marginTop: 28, marginBottom: 12 },
  galleryHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    marginTop: 28,
    marginBottom: 12,
  },
  galleryTitle: { marginTop: 0, marginBottom: 0 },
  addPhotoButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 999,
    borderWidth: 1,
    paddingVertical: 8,
    paddingHorizontal: 12,
    minHeight: 36,
  },
  addPhotoText: { fontSize: 12, fontWeight: '700' },
  galleryRow: { gap: 12, paddingBottom: 4 },
  photoCard: { borderRadius: 16, overflow: 'hidden' },
  photo: { width: 148, height: 148, borderRadius: 16 },
  viewerBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.92)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  viewerClose: {
    position: 'absolute',
    top: 48,
    right: 20,
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(255,255,255,0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  viewerImage: { width: '100%', height: '80%' },
  viewerDelete: {
    position: 'absolute',
    bottom: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 13,
    paddingVertical: 12,
    paddingHorizontal: 20,
  },
  viewerDeleteText: { fontSize: 14, fontWeight: '700' },
  emptyCard: { borderRadius: 16, borderWidth: 1, padding: 20, alignItems: 'center', gap: 8 },
  emptyText: { fontSize: 13 },
  participantRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8 },
  avatar: { width: 38, height: 38, borderRadius: 19 },
  avatarPlaceholder: { alignItems: 'center', justifyContent: 'center' },
  avatarInitial: { fontSize: 15, fontWeight: '700' },
  participantName: { flex: 1, fontSize: 15, fontWeight: '600' },
});
