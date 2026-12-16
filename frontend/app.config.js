/**
 * Dynamic config layered over app.json.
 *
 * Expo passes the parsed `app.json` in as `config`, so everything declared there
 * still applies; this file only fills in the values that should not live in git.
 *
 * The Google Maps key is read from `GOOGLE_MAPS_API_KEY` because it differs per
 * environment and is restricted to a package name + signing certificate. Without
 * the env var the placeholder from app.json is left untouched, so a missing key
 * is visible as a blank map rather than a silent wrong value.
 *
 * Set it locally:
 *   $env:GOOGLE_MAPS_API_KEY = "AIza..."
 * and for builds, store it as an EAS environment variable (eas env:create) or in
 * the build profile's `env` block so it is present where the build runs.
 */
module.exports = ({ config }) => {
  const apiKey = process.env.GOOGLE_MAPS_API_KEY?.trim();

  if (!apiKey) {
    return config;
  }

  return {
    ...config,
    android: {
      ...config.android,
      config: {
        ...config.android?.config,
        googleMaps: {
          ...config.android?.config?.googleMaps,
          apiKey
        }
      }
    }
  };
};
