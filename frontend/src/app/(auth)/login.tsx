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
import { postJson, type AuthResponse } from '@/services/api';
import { ROLE_HOME, useAuth } from '@/lib/auth';

export default function LoginScreen() {
  const { signIn } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async () => {
    if (isSubmitting) {
      return;
    }

    const trimmedEmail = email.trim();

    if (!trimmedEmail || !password) {
      setError('Email and password are required.');
      return;
    }

    setError(null);
    setIsSubmitting(true);

    try {
      const data = await postJson<AuthResponse>('/api/auth/login', {
        email: trimmedEmail,
        password,
      });

      const role = data.user?.role ?? data.role;

      if (!role || !ROLE_HOME[role]) {
        throw new Error('Login response did not include a valid role.');
      }

      await signIn(data.token, data.user);
      router.replace(ROLE_HOME[role]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed. Please try again.');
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
        <Text style={authStyles.title}>Welcome back</Text>
        <Text style={authStyles.subtitle}>Sign in to continue running.</Text>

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
          returnKeyType="next"
        />

        <Text style={authStyles.label}>Password</Text>
        <TextInput
          style={authStyles.input}
          value={password}
          onChangeText={setPassword}
          placeholder="Your password"
          secureTextEntry
          autoCapitalize="none"
          autoComplete="current-password"
          editable={!isSubmitting}
          returnKeyType="go"
          onSubmitEditing={handleSubmit}
        />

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
            {isSubmitting ? 'Signing in…' : 'Sign in'}
          </Text>
        </Pressable>

        <View style={authStyles.linkRow}>
          <Text style={authStyles.linkText}>New here? </Text>
          <Link href="/(auth)/register" style={authStyles.linkAction}>
            Create an account
          </Link>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
