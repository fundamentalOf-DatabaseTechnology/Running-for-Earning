import { Ionicons } from '@expo/vector-icons';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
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
import { PageFadeIn } from '@/components/animations';
import { useAuth } from '@/lib/auth';
import type { ThemeColors } from '@/lib/theme';
import {
  deleteAdminUser,
  fetchAdminUsers,
  setUserBanned,
  updateUserRole,
  type AdminUser,
  type Role,
} from '@/services/api';

const PAGE_SIZE = 20;
const ROLE_FILTERS: (Role | 'all')[] = ['all', 'admin', 'runner', 'third_party'];
const ROLE_LABEL_KEYS: Record<Role | 'all', string> = {
  all: 'admin.filterAll',
  admin: 'admin.roleAdmin',
  runner: 'admin.roleRunner',
  third_party: 'admin.roleThirdParty',
};

type Confirm = { userId: string; kind: 'ban' | 'unban' | 'delete'; username: string };
type Banner = { type: 'success' | 'error'; message: string };

export default function AdminUsersScreen() {
  const { user, token } = useAuth();
  const { colors } = useTheme();
  const { t } = useI18n();

  const [users, setUsers] = useState<AdminUser[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [roleFilter, setRoleFilter] = useState<Role | 'all'>('all');
  const [search, setSearch] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rolePickerId, setRolePickerId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [banner, setBanner] = useState<Banner | null>(null);

  const load = useCallback(
    async (targetPage = page) => {
      try {
        const result = await fetchAdminUsers(token, {
          page: targetPage,
          limit: PAGE_SIZE,
          role: roleFilter,
          search,
        });
        setUsers(result.users);
        setPage(result.page);
        setTotalPages(result.totalPages);
        setError(null);
      } catch (err) {
        setError(err instanceof Error && err.message ? err.message : 'Request failed');
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
        setBusyId(null);
      }
    },
    [token, page, roleFilter, search]
  );

  useEffect(() => {
    let active = true;

    fetchAdminUsers(token, { page: 1, limit: PAGE_SIZE, role: roleFilter, search })
      .then((result) => {
        if (!active) return;
        setUsers(result.users);
        setPage(result.page);
        setTotalPages(result.totalPages);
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
  }, [token, roleFilter, search]);

  const myId = user?._id ?? user?.id ?? '';

  const handleRole = async (target: AdminUser, role: Role) => {
    if (busyId) return;

    setBusyId(target.id);
    setRolePickerId(null);
    setBanner(null);

    try {
      await updateUserRole(token, target.id, role);
      await load();
      setBanner({ type: 'success', message: t('admin.roleUpdated') });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error && err.message ? err.message : t('admin.errorTitle'),
      });
      setBusyId(null);
    }
  };

  const handleConfirm = async () => {
    if (!confirm || busyId) return;

    const { userId, kind } = confirm;
    setBusyId(userId);
    setConfirm(null);
    setBanner(null);

    try {
      if (kind === 'delete') {
        await deleteAdminUser(token, userId);
        await load();
        setBanner({ type: 'success', message: t('admin.deletedMessage') });
      } else {
        await setUserBanned(token, userId, kind === 'ban');
        await load();
        setBanner({
          type: 'success',
          message: t(kind === 'ban' ? 'admin.bannedMessage' : 'admin.unbannedMessage'),
        });
      }
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error && err.message ? err.message : t('admin.errorTitle'),
      });
      setBusyId(null);
    }
  };

  return (
    <PageFadeIn>
      <ScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      refreshControl={
        <RefreshControl
          refreshing={isRefreshing}
          onRefresh={() => {
            setIsRefreshing(true);
            load();
          }}
          tintColor={colors.accent}
          colors={[colors.accent]}
        />
      }
    >
      <View style={styles.searchRow}>
        <Ionicons name="search" size={17} color={colors.muted} />
        <TextInput
          value={search}
          onChangeText={(value) => {
            setIsLoading(true);
            setSearch(value);
          }}
          placeholder={t('admin.searchPlaceholder')}
          placeholderTextColor={colors.muted}
          autoCapitalize="none"
          style={[styles.searchInput, { color: colors.text }]}
        />
        {search ? (
          <Pressable onPress={() => { setIsLoading(true); setSearch(''); }} accessibilityRole="button">
            <Ionicons name="close-circle" size={17} color={colors.muted} />
          </Pressable>
        ) : null}
      </View>

      <View style={styles.filterRow}>
        {ROLE_FILTERS.map((filter) => {
          const selected = roleFilter === filter;

          return (
            <Pressable
              key={filter}
              style={({ pressed }) => [
                styles.filterChip,
                {
                  borderColor: selected ? colors.accent : colors.border,
                  backgroundColor: selected ? colors.accentSoft : 'transparent',
                },
                pressed && styles.pressed,
              ]}
              onPress={() => {
                setIsLoading(true);
                setRoleFilter(filter);
              }}
              accessibilityRole="button"
            >
              <Text
                style={[styles.filterText, { color: selected ? colors.accent : colors.muted }]}
              >
                {t(ROLE_LABEL_KEYS[filter])}
              </Text>
            </Pressable>
          );
        })}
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

      {isLoading ? (
        <View style={styles.loadingRow}>
          <ActivityIndicator color={colors.accent} />
          <Text style={[styles.loadingText, { color: colors.muted }]}>{t('admin.loading')}</Text>
        </View>
      ) : error ? (
        <Text style={[styles.errorText, { color: colors.danger }]}>{error}</Text>
      ) : users.length === 0 ? (
        <Text style={[styles.emptyText, { color: colors.muted }]}>{t('admin.empty')}</Text>
      ) : (
        users.map((item) => {
          const isSelf = item.id === myId;

          return (
            <UserRow
              key={item.id}
              user={item}
              colors={colors}
              isSelf={isSelf}
              isBusy={busyId === item.id}
              showRolePicker={rolePickerId === item.id}
              onToggleRolePicker={() =>
                setRolePickerId((current) => (current === item.id ? null : item.id))
              }
              onPickRole={(role) => handleRole(item, role)}
              onAskBan={() =>
                setConfirm({ userId: item.id, kind: item.isBanned ? 'unban' : 'ban', username: item.username })
              }
              onAskDelete={() =>
                setConfirm({ userId: item.id, kind: 'delete', username: item.username })
              }
            />
          );
        })
      )}

      <View style={styles.pagination}>
        <Pressable
          style={({ pressed }) => [
            styles.pageButton,
            { borderColor: colors.border },
            (page <= 1 || isLoading) && styles.disabled,
            pressed && styles.pressed,
          ]}
          onPress={() => load(page - 1)}
          disabled={page <= 1 || isLoading}
          accessibilityRole="button"
        >
          <Text style={[styles.pageText, { color: colors.text }]}>{t('admin.prev')}</Text>
        </Pressable>

        <Text style={[styles.pageLabel, { color: colors.muted }]}>
          {t('admin.pageOf', { page, total: totalPages })}
        </Text>

        <Pressable
          style={({ pressed }) => [
            styles.pageButton,
            { borderColor: colors.border },
            (page >= totalPages || isLoading) && styles.disabled,
            pressed && styles.pressed,
          ]}
          onPress={() => load(page + 1)}
          disabled={page >= totalPages || isLoading}
          accessibilityRole="button"
        >
          <Text style={[styles.pageText, { color: colors.text }]}>{t('admin.next')}</Text>
        </Pressable>
      </View>

      {confirm ? (
        <View style={[styles.confirmCard, { backgroundColor: colors.card, borderColor: colors.danger }]}>
          <Text style={[styles.confirmTitle, { color: colors.text }]}>
            {t(
              confirm.kind === 'delete'
                ? 'admin.deleteTitle'
                : confirm.kind === 'ban'
                  ? 'admin.banTitle'
                  : 'admin.unbanTitle'
            )}
          </Text>
          <Text style={[styles.confirmBody, { color: colors.muted }]}>
            {t(
              confirm.kind === 'delete'
                ? 'admin.deleteBody'
                : confirm.kind === 'ban'
                  ? 'admin.banBody'
                  : 'admin.unbanBody',
              { name: confirm.username }
            )}
          </Text>
          <View style={styles.confirmActions}>
            <Pressable
              style={({ pressed }) => [
                styles.confirmCancel,
                { borderColor: colors.border },
                pressed && styles.pressed,
              ]}
              onPress={() => setConfirm(null)}
              accessibilityRole="button"
            >
              <Text style={[styles.confirmCancelText, { color: colors.text }]}>
                {t('admin.cancel')}
              </Text>
            </Pressable>
            <Pressable
              style={({ pressed }) => [
                styles.confirmOk,
                { backgroundColor: colors.danger },
                pressed && styles.pressed,
              ]}
              onPress={handleConfirm}
              accessibilityRole="button"
            >
              <Text style={styles.confirmOkText}>
                {t(confirm.kind === 'delete' ? 'admin.delete' : 'admin.confirm')}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}
    </ScrollView>
      </PageFadeIn>
  );
}

type UserRowProps = {
  user: AdminUser;
  colors: ThemeColors;
  isSelf: boolean;
  isBusy: boolean;
  showRolePicker: boolean;
  onToggleRolePicker: () => void;
  onPickRole: (role: Role) => void;
  onAskBan: () => void;
  onAskDelete: () => void;
};

function UserRow({
  user,
  colors,
  isSelf,
  isBusy,
  showRolePicker,
  onToggleRolePicker,
  onPickRole,
  onAskBan,
  onAskDelete,
}: UserRowProps) {
  const { t } = useI18n();

  return (
    <View style={[styles.row, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <View style={styles.rowHeader}>
        <View style={styles.rowIdentity}>
          <Text style={[styles.rowName, { color: colors.text }]} numberOfLines={1}>
            {user.username}
            {isSelf ? ` (${t('admin.self')})` : ''}
          </Text>
          <Text style={[styles.rowEmail, { color: colors.muted }]} numberOfLines={1}>
            {user.email}
          </Text>
        </View>

        <View style={styles.badges}>
          <View style={[styles.roleBadge, { backgroundColor: colors.accentSoft }]}>
            <Text style={[styles.roleText, { color: colors.accent }]}>
              {t(
                user.role === 'admin'
                  ? 'admin.roleAdmin'
                  : user.role === 'runner'
                    ? 'admin.roleRunner'
                    : 'admin.roleThirdParty'
              )}
            </Text>
          </View>
          <View
            style={[
              styles.statusBadge,
              { backgroundColor: user.isBanned ? colors.dangerSoft : colors.cardMuted },
            ]}
          >
            <Text
              style={[styles.statusText, { color: user.isBanned ? colors.danger : colors.muted }]}
            >
              {t(user.isBanned ? 'admin.banned' : 'admin.active')}
            </Text>
          </View>
        </View>
      </View>

      <Text style={[styles.rowMeta, { color: colors.muted }]}>
        {user.points} {t('admin.points')} · {user.totalRuns} {t('admin.runs')}
      </Text>

      {!isSelf ? (
        <View style={styles.actions}>
          <Pressable
            style={({ pressed }) => [
              styles.actionButton,
              { borderColor: colors.border },
              pressed && styles.pressed,
            ]}
            onPress={onToggleRolePicker}
            disabled={isBusy}
            accessibilityRole="button"
          >
            <Text style={[styles.actionText, { color: colors.text }]}>{t('admin.changeRole')}</Text>
          </Pressable>

          <Pressable
            style={({ pressed }) => [
              styles.actionButton,
              { borderColor: colors.border },
              pressed && styles.pressed,
            ]}
            onPress={onAskBan}
            disabled={isBusy}
            accessibilityRole="button"
          >
            <Text style={[styles.actionText, { color: colors.text }]}>
              {t(user.isBanned ? 'admin.unban' : 'admin.ban')}
            </Text>
          </Pressable>

          <Pressable
            style={({ pressed }) => [
              styles.actionButton,
              { borderColor: colors.danger },
              pressed && styles.pressed,
            ]}
            onPress={onAskDelete}
            disabled={isBusy}
            accessibilityRole="button"
          >
            <Text style={[styles.actionText, { color: colors.danger }]}>{t('admin.delete')}</Text>
          </Pressable>
        </View>
      ) : null}

      {showRolePicker && !isSelf ? (
        <View style={[styles.rolePicker, { borderTopColor: colors.border }]}>
          <Text style={[styles.rolePickerLabel, { color: colors.muted }]}>
            {t('admin.chooseRole')}
          </Text>
          <View style={styles.roleOptions}>
            {(['admin', 'runner', 'third_party'] as Role[]).map((role) => (
              <Pressable
                key={role}
                style={({ pressed }) => [
                  styles.roleOption,
                  {
                    borderColor: user.role === role ? colors.accent : colors.border,
                    backgroundColor: user.role === role ? colors.accentSoft : 'transparent',
                  },
                  pressed && styles.pressed,
                ]}
                onPress={() => onPickRole(role)}
                disabled={isBusy}
                accessibilityRole="button"
              >
                <Text
                  style={[
                    styles.roleOptionText,
                    { color: user.role === role ? colors.accent : colors.muted },
                  ]}
                >
                  {t(
                    role === 'admin'
                      ? 'admin.roleAdmin'
                      : role === 'runner'
                        ? 'admin.roleRunner'
                        : 'admin.roleThirdParty'
                  )}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 40 },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderColor: '#2a3550',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  searchInput: { flex: 1, fontSize: 14, padding: 0 },
  filterRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12, marginBottom: 16 },
  filterChip: { borderRadius: 999, borderWidth: 1, paddingVertical: 6, paddingHorizontal: 12 },
  filterText: { fontSize: 12, fontWeight: '600' },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    padding: 12,
    marginBottom: 14,
  },
  bannerText: { flex: 1, fontSize: 13, lineHeight: 18 },
  loadingRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 16 },
  loadingText: { fontSize: 13 },
  errorText: { fontSize: 13, paddingVertical: 16 },
  emptyText: { fontSize: 13, paddingVertical: 16, textAlign: 'center' },
  row: { borderRadius: 16, borderWidth: 1, padding: 14, marginBottom: 10 },
  rowHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  rowIdentity: { flex: 1 },
  rowName: { fontSize: 15, fontWeight: '700' },
  rowEmail: { fontSize: 12, marginTop: 2 },
  badges: { flexDirection: 'row', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' },
  roleBadge: { borderRadius: 999, paddingVertical: 3, paddingHorizontal: 8 },
  roleText: { fontSize: 10, fontWeight: '700', textTransform: 'uppercase' },
  statusBadge: { borderRadius: 999, paddingVertical: 3, paddingHorizontal: 8 },
  statusText: { fontSize: 10, fontWeight: '700', textTransform: 'uppercase' },
  rowMeta: { fontSize: 12, marginTop: 8 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 12, flexWrap: 'wrap' },
  actionButton: {
    borderRadius: 9,
    borderWidth: 1,
    paddingVertical: 7,
    paddingHorizontal: 12,
  },
  actionText: { fontSize: 12, fontWeight: '600' },
  rolePicker: { borderTopWidth: 1, marginTop: 12, paddingTop: 10 },
  rolePickerLabel: { fontSize: 12, marginBottom: 8 },
  roleOptions: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  roleOption: { borderRadius: 999, borderWidth: 1, paddingVertical: 6, paddingHorizontal: 12 },
  roleOptionText: { fontSize: 12, fontWeight: '600' },
  pagination: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 14,
    gap: 10,
  },
  pageButton: { borderRadius: 9, borderWidth: 1, paddingVertical: 8, paddingHorizontal: 14 },
  pageText: { fontSize: 13, fontWeight: '600' },
  pageLabel: { fontSize: 12, flex: 1, textAlign: 'center' },
  confirmCard: { borderRadius: 16, borderWidth: 1, padding: 16, marginTop: 16 },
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
  confirmOk: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    paddingVertical: 11,
  },
  confirmOkText: { fontSize: 14, fontWeight: '700', color: '#ffffff' },
  pressed: { opacity: 0.8 },
  disabled: { opacity: 0.45 },
});
