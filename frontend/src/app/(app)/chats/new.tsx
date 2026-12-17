import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import AddByQr from '@/components/AddByQr';
import { FadeIn, PressableScale } from '@/components/animations';
import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { useAuth } from '@/lib/auth';
import type { ThemeColors } from '@/lib/theme';
import {
  createGroupChat,
  fetchChatContacts,
  fetchChatOrganizations,
  openChat,
  openOrganizationChat,
  type ChatContact,
  type ChatOrganization,
} from '@/services/api';

const MAX_NAME_LENGTH = 60;

export default function NewChatScreen() {
  const { token } = useAuth();
  const { colors } = useTheme();
  const { t } = useI18n();

  const [contacts, setContacts] = useState<ChatContact[]>([]);
  const [organizations, setOrganizations] = useState<ChatOrganization[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [groupName, setGroupName] = useState('');
  const [selected, setSelected] = useState<string[]>([]);

  useEffect(() => {
    let active = true;

    Promise.all([fetchChatContacts(token), fetchChatOrganizations(token)])
      .then(([nextContacts, nextOrganizations]) => {
        if (!active) return;
        setContacts(nextContacts);
        setOrganizations(nextOrganizations);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error && err.message ? err.message : t('chats.errorBody'));
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });

    return () => {
      active = false;
    };
  }, [token, t]);

  const refreshContacts = useCallback(async () => {
    try {
      setContacts(await fetchChatContacts(token));
    } catch {
      // The follow itself succeeded; keep the current friends list.
    }
  }, [token]);

  const openRoom = useCallback((chatId: string) => {
    router.replace(`/(app)/chats/${chatId}`);
  }, []);

  const startDirect = async (contact: ChatContact) => {
    if (busyKey) return;
    setBusyKey(contact.id);
    setError(null);

    try {
      const chat = await openChat(token, contact.id);
      openRoom(chat.id);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t('chats.errorBody'));
    } finally {
      setBusyKey(null);
    }
  };

  const toggleMember = (id: string) =>
    setSelected((current) =>
      current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]
    );

  const createGroup = async () => {
    const name = groupName.trim();
    if (!name || selected.length === 0 || busyKey) return;

    setBusyKey('group');
    setError(null);

    try {
      const chat = await createGroupChat(token, name, selected);
      openRoom(chat.id);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t('chats.groupError'));
    } finally {
      setBusyKey(null);
    }
  };

  const startClubChat = async (organization: ChatOrganization) => {
    if (busyKey) return;

    if (organization.chatId) {
      openRoom(organization.chatId);
      return;
    }

    setBusyKey(organization.id);
    setError(null);

    try {
      const chat = await openOrganizationChat(token, organization.id);
      openRoom(chat.id);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t('chats.clubChatError'));
    } finally {
      setBusyKey(null);
    }
  };

  const canCreateGroup = groupName.trim().length > 0 && selected.length > 0 && !busyKey;

  if (isLoading) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <ActivityIndicator size="large" color={colors.accent} />
        <Text style={[styles.centeredText, { color: colors.muted }]}>{t('chats.loading')}</Text>
      </View>
    );
  }

  return (
    <ScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      {error ? (
        <View style={[styles.notice, { backgroundColor: colors.dangerSoft }]}>
          <Ionicons name="alert-circle" size={16} color={colors.danger} />
          <Text style={[styles.noticeText, { color: colors.danger }]}>{error}</Text>
        </View>
      ) : null}

      <AddByQr onFollowed={refreshContacts} />

      <Text style={[styles.sectionTitle, { color: colors.text }]}>{t('chats.friends')}</Text>
      <Text style={[styles.sectionHint, { color: colors.muted }]}>{t('chats.friendsHint')}</Text>

      {contacts.length === 0 ? (
        <View style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Ionicons name="people-outline" size={22} color={colors.muted} />
          <Text style={[styles.emptyText, { color: colors.muted }]}>{t('chats.noFriends')}</Text>
        </View>
      ) : (
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          {contacts.map((contact, index) => (
            <FadeIn key={contact.id} delay={Math.min(index, 8) * 35}>
              <PressableScale
                scaleTo={0.98}
                style={({ pressed }) => [
                  styles.row,
                  index > 0 && {
                    borderTopWidth: StyleSheet.hairlineWidth,
                    borderTopColor: colors.border,
                  },
                  pressed && styles.pressed,
                ]}
                onPress={() => startDirect(contact)}
                accessibilityRole="button"
                accessibilityLabel={contact.username}
              >
                <ContactAvatar contact={contact} colors={colors} />
                <View style={styles.rowBody}>
                  <Text style={[styles.rowName, { color: colors.text }]} numberOfLines={1}>
                    {contact.username}
                  </Text>
                  <Text style={[styles.rowHint, { color: colors.muted }]}>
                    {contact.chatId ? t('chats.continueChat') : t('chats.startChatting')}
                  </Text>
                </View>
                {busyKey === contact.id ? (
                  <ActivityIndicator size="small" color={colors.accent} />
                ) : (
                  <Ionicons name="chevron-forward" size={16} color={colors.muted} />
                )}
              </PressableScale>
            </FadeIn>
          ))}
        </View>
      )}

      <Text style={[styles.sectionTitle, { color: colors.text }]}>{t('chats.newGroup')}</Text>
      <Text style={[styles.sectionHint, { color: colors.muted }]}>{t('chats.selectMembers')}</Text>

      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <View style={styles.groupForm}>
          <TextInput
            value={groupName}
            onChangeText={setGroupName}
            placeholder={t('chats.groupNamePlaceholder')}
            placeholderTextColor={colors.muted}
            maxLength={MAX_NAME_LENGTH}
            style={[
              styles.input,
              { backgroundColor: colors.cardMuted, borderColor: colors.border, color: colors.text },
            ]}
            accessibilityLabel={t('chats.groupName')}
          />

          {contacts.length === 0 ? (
            <Text style={[styles.rowHint, { color: colors.muted }]}>{t('chats.groupNoFriends')}</Text>
          ) : (
            contacts.map((contact) => {
              const isSelected = selected.includes(contact.id);

              return (
                <Pressable
                  key={contact.id}
                  style={({ pressed }) => [styles.selectRow, pressed && styles.pressed]}
                  onPress={() => toggleMember(contact.id)}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: isSelected }}
                  accessibilityLabel={contact.username}
                >
                  <ContactAvatar contact={contact} colors={colors} />
                  <Text style={[styles.rowName, { color: colors.text }]} numberOfLines={1}>
                    {contact.username}
                  </Text>
                  <Ionicons
                    name={isSelected ? 'checkmark-circle' : 'ellipse-outline'}
                    size={22}
                    color={isSelected ? colors.accent : colors.muted}
                  />
                </Pressable>
              );
            })
          )}

          <Pressable
            style={({ pressed }) => [
              styles.primaryButton,
              { backgroundColor: colors.accent },
              !canCreateGroup && styles.disabled,
              pressed && styles.pressed,
            ]}
            onPress={createGroup}
            disabled={!canCreateGroup}
            accessibilityRole="button"
          >
            {busyKey === 'group' ? (
              <ActivityIndicator size="small" color={colors.onAccent} />
            ) : (
              <Ionicons name="people" size={17} color={colors.onAccent} />
            )}
            <Text style={[styles.primaryText, { color: colors.onAccent }]}>
              {busyKey === 'group' ? t('chats.creating') : t('chats.createGroup')}
            </Text>
          </Pressable>
        </View>
      </View>

      <Text style={[styles.sectionTitle, { color: colors.text }]}>{t('chats.clubChats')}</Text>
      <Text style={[styles.sectionHint, { color: colors.muted }]}>{t('chats.clubChatsHint')}</Text>

      {organizations.length === 0 ? (
        <View style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Ionicons name="ribbon-outline" size={22} color={colors.muted} />
          <Text style={[styles.emptyText, { color: colors.muted }]}>
            {t('chats.noManagedClubs')}
          </Text>
        </View>
      ) : (
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          {organizations.map((organization, index) => (
            <PressableScale
              key={organization.id}
              scaleTo={0.98}
              style={({ pressed }) => [
                styles.row,
                index > 0 && {
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderTopColor: colors.border,
                },
                pressed && styles.pressed,
              ]}
              onPress={() => startClubChat(organization)}
              accessibilityRole="button"
              accessibilityLabel={organization.name}
            >
              <View style={[styles.avatar, styles.avatarPlaceholder, { backgroundColor: colors.accentSoft }]}>
                <Ionicons name="people" size={19} color={colors.accent} />
              </View>
              <View style={styles.rowBody}>
                <Text style={[styles.rowName, { color: colors.text }]} numberOfLines={1}>
                  {organization.name}
                </Text>
                <Text style={[styles.rowHint, { color: colors.muted }]}>
                  {organization.chatId ? t('chats.openClubChat') : t('chats.startClubChat')}
                </Text>
              </View>
              {busyKey === organization.id ? (
                <ActivityIndicator size="small" color={colors.accent} />
              ) : (
                <Ionicons name="chevron-forward" size={16} color={colors.muted} />
              )}
            </PressableScale>
          ))}
        </View>
      )}
    </ScrollView>
  );
}

function ContactAvatar({ contact, colors }: { contact: ChatContact; colors: ThemeColors }) {
  if (contact.avatarUrl) {
    return <Image source={{ uri: contact.avatarUrl }} style={styles.avatar} resizeMode="cover" />;
  }

  return (
    <View style={[styles.avatar, styles.avatarPlaceholder, { backgroundColor: colors.accentSoft }]}>
      <Text style={[styles.avatarInitial, { color: colors.accent }]}>
        {contact.username.slice(0, 1).toUpperCase()}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  centeredText: { fontSize: 14, marginTop: 12 },
  content: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 40 },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    padding: 12,
    marginBottom: 14,
  },
  noticeText: { flex: 1, fontSize: 13, lineHeight: 18 },
  sectionTitle: { fontSize: 18, fontWeight: '700', marginTop: 12 },
  sectionHint: { fontSize: 12, marginTop: 4, marginBottom: 10, lineHeight: 17 },
  card: { borderRadius: 18, borderWidth: 1, overflow: 'hidden' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    minHeight: 60,
  },
  rowBody: { flex: 1, gap: 2 },
  rowName: { flex: 1, fontSize: 15, fontWeight: '700' },
  rowHint: { fontSize: 12 },
  avatar: { width: 40, height: 40, borderRadius: 20 },
  avatarPlaceholder: { alignItems: 'center', justifyContent: 'center' },
  avatarInitial: { fontSize: 16, fontWeight: '700' },
  emptyCard: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 20,
    alignItems: 'center',
    gap: 8,
  },
  emptyText: { fontSize: 13, lineHeight: 18, textAlign: 'center' },
  groupForm: { padding: 14, gap: 10 },
  input: {
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 11,
    fontSize: 15,
  },
  selectRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 8,
  },
  primaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 13,
    paddingVertical: 13,
    marginTop: 4,
  },
  primaryText: { fontSize: 15, fontWeight: '700' },
  pressed: { opacity: 0.85 },
  disabled: { opacity: 0.5 },
});
