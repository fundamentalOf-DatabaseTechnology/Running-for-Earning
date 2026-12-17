import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { AuthRequest, requireAuth } from './src/middleware/auth.ts';
import {
  DomainError,
  completeOnboarding,
  getRewardCatalog,
  getUserDashboard,
  getWalletVouchers,
  markVoucherUsed,
  redeemRewardAtomic,
  updateRunnerProfile,
} from './src/db/rewards.ts';
import {
  createStravaAuthorizeUrl,
  disconnectStravaDevice,
  exchangeStravaCodeAndSave,
  getConnectedDevicesSummary,
  getStravaRedirectUri,
  isStravaConfigured,
  syncStravaRuns,
  verifyAndConsumeStravaState,
} from './src/db/devices.ts';
import {
  GpsTrackPoint,
  parseGpxContent,
  verifyAndCreditGpsTrack,
} from './src/db/gpsVerification.ts';
import { createSafeProjectZip } from './src/lib/projectExport.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = 3000;

app.use(express.json({ limit: '3mb' }));

function handleRouteError(res: express.Response, err: unknown, fallbackMessage: string) {
  if (err instanceof DomainError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  console.error('[api-error]', err);
  res.status(500).json({ error: fallbackMessage });
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY is not configured. Please add your key in Settings > Secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.get('/api/export-project', requireAuth, (_req: AuthRequest, res) => {
  try {
    const zipBuffer = createSafeProjectZip(__dirname);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="striderewards-project.zip"');
    res.setHeader('Cache-Control', 'no-store');
    res.send(zipBuffer);
  } catch (err) {
    handleRouteError(res, err, 'Unable to package project files right now.');
  }
});

app.get('/api/me', requireAuth, async (req: AuthRequest, res) => {
  try {
    const dashboard = await getUserDashboard(req.dbUser!.id);
    res.json(dashboard);
  } catch (err) {
    handleRouteError(res, err, 'Unable to load your runner account.');
  }
});

app.post('/api/onboarding', requireAuth, async (req: AuthRequest, res) => {
  try {
    const result = await completeOnboarding(req.dbUser!.id, req.body ?? {});
    res.json(result);
  } catch (err) {
    handleRouteError(res, err, 'Unable to complete onboarding.');
  }
});

app.get('/api/profile', requireAuth, async (req: AuthRequest, res) => {
  try {
    const dashboard = await getUserDashboard(req.dbUser!.id);
    res.json(dashboard);
  } catch (err) {
    handleRouteError(res, err, 'Unable to load runner profile.');
  }
});

app.patch('/api/profile', requireAuth, async (req: AuthRequest, res) => {
  try {
    const updatedUser = await updateRunnerProfile(req.dbUser!.id, req.body ?? {});
    res.json({ user: updatedUser });
  } catch (err) {
    handleRouteError(res, err, 'Unable to update runner profile.');
  }
});

app.post('/api/runs', requireAuth, (_req: AuthRequest, res) => {
  res.status(403).json({
    error:
      'Manual run entry is disabled to prevent cheating. Use Live GPS, Watch File (.GPX), or Strava Sync.',
  });
});

app.post('/api/runs/gps', requireAuth, async (req: AuthRequest, res) => {
  try {
    const {
      sessionId,
      title,
      points,
    }: {
      sessionId?: string;
      title?: string;
      points?: GpsTrackPoint[];
    } = req.body ?? {};

    const cleanSession = (sessionId ?? '').trim();
    if (!cleanSession || cleanSession.length > 100) {
      res.status(400).json({ error: 'Missing live GPS session identifier.' });
      return;
    }

    const result = await verifyAndCreditGpsTrack(req.dbUser!.id, {
      source: 'gps_live',
      title: (title ?? '').trim() || 'Live GPS Run',
      deviceName: 'Phone / Browser Live GPS',
      externalActivityId: `${req.dbUser!.id}:${cleanSession}`,
      points: Array.isArray(points) ? points : [],
    });

    res.status(201).json(result);
  } catch (err) {
    handleRouteError(res, err, 'Unable to verify live GPS run.');
  }
});

app.post('/api/runs/gpx', requireAuth, async (req: AuthRequest, res) => {
  try {
    const {
      gpxXml,
      title,
    }: {
      gpxXml?: string;
      title?: string;
    } = req.body ?? {};

    const parsed = parseGpxContent(gpxXml ?? '', title);
    const result = await verifyAndCreditGpsTrack(req.dbUser!.id, {
      source: 'gpx_upload',
      title: parsed.title,
      deviceName: parsed.deviceName,
      externalActivityId: parsed.externalActivityId,
      points: parsed.points,
    });

    res.status(201).json(result);
  } catch (err) {
    handleRouteError(res, err, 'Unable to verify smartwatch GPX file.');
  }
});

app.get('/api/devices', requireAuth, async (req: AuthRequest, res) => {
  try {
    const devices = await getConnectedDevicesSummary(req.dbUser!.id);
    res.json({
      stravaConfigured: isStravaConfigured(),
      redirectUri: getStravaRedirectUri(),
      devices,
    });
  } catch (err) {
    handleRouteError(res, err, 'Unable to load connected smartwatch accounts.');
  }
});

app.get('/api/devices/strava/auth-url', requireAuth, (req: AuthRequest, res) => {
  try {
    const url = createStravaAuthorizeUrl(req.dbUser!.id);
    res.json({ url });
  } catch (err) {
    handleRouteError(res, err, 'Unable to start Strava authorization.');
  }
});

app.post('/api/devices/strava/sync', requireAuth, async (req: AuthRequest, res) => {
  try {
    const report = await syncStravaRuns(req.dbUser!.id);
    res.json(report);
  } catch (err) {
    handleRouteError(res, err, 'Unable to sync workouts from Strava.');
  }
});

app.delete('/api/devices/strava', requireAuth, async (req: AuthRequest, res) => {
  try {
    await disconnectStravaDevice(req.dbUser!.id);
    res.json({ disconnected: true });
  } catch (err) {
    handleRouteError(res, err, 'Unable to disconnect Strava account.');
  }
});

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderPopupCallbackHtml(
  payload: { type: 'STRAVA_OAUTH_SUCCESS' } | { type: 'STRAVA_OAUTH_ERROR'; message: string },
  displayMessage: string
): string {
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const safeText = escapeHtmlText(displayMessage);
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>StrideRewards Device Link</title>
    <style>
      body { font-family: system-ui, sans-serif; background: #f8fafc; color: #0f172a; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 24px; text-align: center; }
      .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 16px; padding: 24px 28px; max-width: 420px; }
      h1 { font-size: 18px; margin: 0 0 8px; }
      p { font-size: 14px; color: #475569; margin: 0; line-height: 1.5; }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>Strava Connection</h1>
      <p>${safeText}</p>
    </div>
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, '*');
          setTimeout(function () { window.close(); }, 350);
        } else {
          window.location.href = '/';
        }
      })();
    </script>
  </body>
</html>`;
}

app.get(['/auth/strava/callback', '/auth/strava/callback/'], async (req, res) => {
  const oauthError = typeof req.query.error === 'string' ? req.query.error : '';
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  const scope = typeof req.query.scope === 'string' ? req.query.scope : '';

  if (oauthError) {
    res
      .status(200)
      .type('html')
      .send(
        renderPopupCallbackHtml(
          { type: 'STRAVA_OAUTH_ERROR', message: 'Strava authorization was cancelled.' },
          'Strava connection was cancelled. You can close this window.'
        )
      );
    return;
  }

  if (!code || !state) {
    res
      .status(400)
      .type('html')
      .send(
        renderPopupCallbackHtml(
          { type: 'STRAVA_OAUTH_ERROR', message: 'Missing Strava authorization details.' },
          'Missing authorization parameters. Please try connecting again.'
        )
      );
    return;
  }

  try {
    const { userId } = verifyAndConsumeStravaState(state);
    await exchangeStravaCodeAndSave(userId, code, scope);
    res
      .status(200)
      .type('html')
      .send(
        renderPopupCallbackHtml(
          { type: 'STRAVA_OAUTH_SUCCESS' },
          'Your Strava smartwatch account is connected. Closing this window...'
        )
      );
  } catch (err) {
    const message =
      err instanceof DomainError ? err.message : 'Unable to link your Strava account right now.';
    res
      .status(400)
      .type('html')
      .send(
        renderPopupCallbackHtml(
          { type: 'STRAVA_OAUTH_ERROR', message },
          message
        )
      );
  }
});

app.get('/api/rewards/catalog', requireAuth, async (req: AuthRequest, res) => {
  try {
    const catalog = await getRewardCatalog(req.dbUser!.id);
    res.json(catalog);
  } catch (err) {
    handleRouteError(res, err, 'Unable to load rewards catalog.');
  }
});

app.post('/api/rewards/redeem', requireAuth, async (req: AuthRequest, res) => {
  try {
    const result = await redeemRewardAtomic(req.dbUser!.id, req.body ?? {});
    res.status(result.replayed ? 200 : 201).json(result);
  } catch (err) {
    handleRouteError(res, err, 'Unable to complete reward redemption.');
  }
});

app.get('/api/rewards/wallet', requireAuth, async (req: AuthRequest, res) => {
  try {
    const vouchers = await getWalletVouchers(req.dbUser!.id);
    res.json({ vouchers });
  } catch (err) {
    handleRouteError(res, err, 'Unable to load your reward vouchers.');
  }
});

app.post('/api/rewards/vouchers/:id/use', requireAuth, async (req: AuthRequest, res) => {
  try {
    const redemptionId = Number(req.params.id);
    const voucher = await markVoucherUsed(req.dbUser!.id, redemptionId);
    res.json({ voucher });
  } catch (err) {
    handleRouteError(res, err, 'Unable to mark voucher as used.');
  }
});

app.post('/api/generate-blueprint', requireAuth, async (req: AuthRequest, res) => {
  try {
    const {
      projectIdea,
      audience,
      selectedFeatures,
      experienceLevel,
    }: {
      projectIdea?: string;
      audience?: string;
      selectedFeatures?: string[];
      experienceLevel?: string;
    } = req.body ?? {};

    if (!projectIdea || typeof projectIdea !== 'string' || projectIdea.trim().length < 5) {
      res.status(400).json({ error: 'Please describe your app idea in a short sentence or two.' });
      return;
    }

    const ai = getGeminiClient();

    const prompt = `You are a friendly database architect helping a non-technical student taking "Fundamentals of Database Technologies" design their own relational database schema and functional roadmap.

Reference context from the student's uploaded documents:
- Core concept: Running & Rewards / Running & Earning app where runners authenticate, onboard, earn points, keep an immutable point ledger with 12-month expiration, and redeem points atomically for rewards & vouchers.
- Course requirements: Must use a relational database as single source of truth, explain concepts clearly in plain English ("Why is it like that? What does it do?"), produce Specification, Documentation, Architecture Decision Records (Problem -> Solution -> Reasoning), and a phased Functional Roadmap.

Student's own customization request:
- App Idea: ${projectIdea.trim()}
- Target Users: ${(audience || 'Casual runners & fitness beginners').trim()}
- Selected Modules: ${Array.isArray(selectedFeatures) && selectedFeatures.length > 0 ? selectedFeatures.join(', ') : 'Core Auth, Onboarding, Point Ledger, Reward Redemption'}
- Explanation Style: ${experienceLevel || 'Zero jargon, everyday analogies for a non-technical beginner'}

Generate a complete, cohesive relational database schema (4 to 7 well-normalized tables), a 4-phase functional roadmap, and 3 Architecture Decision Records tailored specifically to the student's idea.
Keep explanations warm, concrete, and jargon-free.`;

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            appTitle: { type: Type.STRING, description: 'Clear, practical project title' },
            summaryPlainEnglish: {
              type: Type.STRING,
              description: '2-3 sentence non-technical overview of how the app and database work together',
            },
            tables: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  name: { type: Type.STRING, description: 'snake_case SQL table name' },
                  friendlyTitle: { type: Type.STRING, description: 'Human-friendly table title' },
                  purpose: { type: Type.STRING, description: 'Plain-English explanation of what this table stores' },
                  analogy: { type: Type.STRING, description: 'Everyday real-world analogy (e.g., bank passbook, coat check ticket)' },
                  category: { type: Type.STRING, description: 'One of: identity, ledger, catalog, activity, security' },
                  columns: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        name: { type: Type.STRING },
                        type: { type: Type.STRING, description: 'PostgreSQL type e.g. SERIAL, VARCHAR(255), INTEGER, TIMESTAMPTZ, BOOLEAN' },
                        keyType: { type: Type.STRING, description: 'One of: PK, FK, UQ, NONE' },
                        references: { type: Type.STRING, description: 'Referenced table.column if FK, otherwise empty string' },
                        nullable: { type: Type.BOOLEAN },
                        plainMeaning: { type: Type.STRING, description: 'Short plain-English explanation of this field' },
                      },
                      required: ['name', 'type', 'keyType', 'references', 'nullable', 'plainMeaning'],
                    },
                  },
                  sampleRows: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                    description: '2 short readable summary strings representing example records',
                  },
                },
                required: ['name', 'friendlyTitle', 'purpose', 'analogy', 'category', 'columns', 'sampleRows'],
              },
            },
            relationships: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  fromTable: { type: Type.STRING },
                  toTable: { type: Type.STRING },
                  cardinality: { type: Type.STRING, description: 'e.g. 1 : Many' },
                  explanation: { type: Type.STRING, description: 'Plain-English sentence explaining how the two tables connect' },
                },
                required: ['fromTable', 'toTable', 'cardinality', 'explanation'],
              },
            },
            roadmap: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  phaseNumber: { type: Type.INTEGER },
                  phaseTitle: { type: Type.STRING },
                  timeframe: { type: Type.STRING, description: 'e.g. Week 1-2 (MVP Core)' },
                  goal: { type: Type.STRING },
                  tablesInvolved: { type: Type.ARRAY, items: { type: Type.STRING } },
                  deliverables: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        id: { type: Type.STRING },
                        title: { type: Type.STRING },
                        userStory: { type: Type.STRING },
                        acceptanceCheck: { type: Type.STRING },
                      },
                      required: ['id', 'title', 'userStory', 'acceptanceCheck'],
                    },
                  },
                },
                required: ['phaseNumber', 'phaseTitle', 'timeframe', 'goal', 'tablesInvolved', 'deliverables'],
              },
            },
            adrs: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  title: { type: Type.STRING },
                  problem: { type: Type.STRING },
                  solution: { type: Type.STRING },
                  reasoning: { type: Type.STRING },
                },
                required: ['id', 'title', 'problem', 'solution', 'reasoning'],
              },
            },
          },
          required: ['appTitle', 'summaryPlainEnglish', 'tables', 'relationships', 'roadmap', 'adrs'],
        },
      },
    });

    const rawText = (response.text ?? '').trim();
    if (!rawText) {
      res.status(502).json({ error: 'The AI returned an empty response. Please try again.' });
      return;
    }

    const parsed = JSON.parse(rawText);
    res.json({ blueprint: parsed });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected server error while generating blueprint.';
    console.error('[generate-blueprint]', err);
    res.status(500).json({ error: message });
  }
});

app.post('/api/explain-concept', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { question, currentContext }: { question?: string; currentContext?: string } = req.body ?? {};
    if (!question || typeof question !== 'string' || question.trim().length < 3) {
      res.status(400).json({ error: 'Please enter a question to explain.' });
      return;
    }

    const ai = getGeminiClient();

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `A non-technical student studying "Fundamentals of Database Technologies" is building a Running & Rewards database app and asks:
"${question.trim()}"

Context of their current schema/topic:
${currentContext || 'Running & Rewards relational database with users, point_ledger, reward_items, redemptions, sessions.'}

Respond in plain, everyday English (max 140 words). Use a real-world analogy first, then explain how it protects data in their app, and end with one short tip they can say during their course "Competence Presentation". Avoid dense jargon.`,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      },
    });

    res.json({ answer: (response.text ?? '').trim() });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to answer right now.';
    console.error('[explain-concept]', err);
    res.status(500).json({ error: message });
  }
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SchemaPath server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
