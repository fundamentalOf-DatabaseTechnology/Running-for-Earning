import { Link, router } from 'expo-router';
import { useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';

import { authStyles } from '@/components/authStyles';
import { postJson, type AuthResponse, type Role } from '@/services/api';

const ROLE_OPTIONS: { value: Role; label: string }[] = [
  { value: 'runner', label: 'Runner' },
  { value: 'admin', label: 'Admin' },
  { value: 'third_party', label: 'Third party' },
];

export default function RegisterScreen() {
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>('runner');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async () => {
    if (isSubmitting) {
      return;
    }

    const trimmedUsername = username.trim();
    const trimmedEmail = email.trim();

    if (!trimmedUsername || !trimmedEmail || !password) {
      setError('Username, email and password are required.');
      return;
    }

    setError(null);
    setIsSubmitting(true);

    try {
      await postJson<AuthResponse>('/api/auth/register', {
        username: trimmedUsername,
        email: trimmedEmail,
        password,
        role,
      });

      router.replace('/(auth)/login');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Registration failed. Please try again.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={authStyles.flex}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        contentContainerStyle={authStyles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={authStyles.title}>Create account</Text>
        <Text style={authStyles.subtitle}>Join the running community.</Text>

        <Text style={authStyles.label}>Username</Text>
        <TextInput
          style={authStyles.input}
          value={username}
          onChangeText={setUsername}
          placeholder="Your name"
          autoCapitalize="words"
          autoComplete="username"
          editable={!isSubmitting}
        />

        <Text style={authStyles.label}>Email</Text>
        <TextInput
          style={authStyles.input}
          value={email}
          onChangeText={setEmail}
          placeholder="you@example.com"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="email"
          keyboardType="email-address"
          editable={!isSubmitting}
        />

        <Text style={authStyles.label}>Password</Text>
        <TextInput
          style={authStyles.input}
          value={password}
          onChangeText={setPassword}
          placeholder="Choose a password"
          secureTextEntry
          autoCapitalize="none"
          autoComplete="new-password"
          editable={!isSubmitting}
        />

        <Text style={authStyles.label}>Role</Text>
        <View style={authStyles.roleRow}>
          {ROLE_OPTIONS.map((option) => {
            const isSelected = role === option.value;

            return (
              <Pressable
                key={option.value}
                style={[
                  authStyles.roleOption,
                  isSelected && authStyles.roleOptionSelected,
                ]}
                onPress={() => setRole(option.value)}
                disabled={isSubmitting}
                accessibilityRole="radio"
                accessibilityState={{ selected: isSelected }}
              >
                <Text
                  style={[
                    authStyles.roleLabel,
                    isSelected && authStyles.roleLabelSelected,
                  ]}
                >
                  {option.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {error ? <Text style={authStyles.error}>{error}</Text> : null}

        <Pressable
          style={({ pressed }) => [
            authStyles.button,
            pressed && authStyles.buttonPressed,
            isSubmitting && authStyles.buttonDisabled,
          ]}
          onPress={handleSubmit}
          disabled={isSubmitting}
          accessibilityRole="button"
        >
          <Text style={authStyles.buttonText}>
            {isSubmitting ? 'Creating account…' : 'Create account'}
          </Text>
        </Pressable>

        <View style={authStyles.linkRow}>
          <Text style={authStyles.linkText}>Already have an account? </Text>
          <Link href="/(auth)/login" style={authStyles.linkAction}>
            Sign in
          </Link>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
