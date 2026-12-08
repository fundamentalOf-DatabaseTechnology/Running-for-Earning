import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Running & Earning Android shell. The web bundle is the regular Vite client, built in `mobile` mode
 * (`npm run build:mobile`) so that VITE_API_BASE points at the production Render API (.env.mobile).
 */
const config: CapacitorConfig = {
  appId: 'com.striderewards.app',
  appName: 'Running & Earning',
  webDir: 'dist/client',
  server: {
    // WebView origin is https://localhost: a secure context, so the Secure rr_session cookie is accepted.
    androidScheme: 'https',
    cleartext: false,
  },
  plugins: {
    // The WebView origin (https://localhost) is cross-site to *.onrender.com, so the SameSite=Lax
    // rr_session cookie would never be sent by a WebView fetch. CapacitorHttp routes fetch/XHR through
    // the native HTTP stack (no CORS, no SameSite) and CapacitorCookies keeps the httpOnly session
    // cookie in the native cookie store, out of reach of page JavaScript.
    CapacitorHttp: { enabled: true },
    CapacitorCookies: { enabled: true },
  },
};

export default config;
