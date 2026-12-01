interface CarouselProps {
  /** AC-4: Skip dismisses the carousel and goes to the profile setup form. */
  onSkip: () => void;
  /** Get Started — same destination as Skip (profile setup form). */
  onFinish: () => void;
}

interface CarouselScreen {
  title: string;
  description: string;
  icon: JSX.Element;
}

/**
 * FR-2.2 (AC-3): exactly 3 value-proposition screens — Track Runs,
 * Earn Points, Claim Rewards — rendered as 3 side-by-side feature panels
 * (stacked on smaller viewports), each with a step badge and a Skip
 * control in the footer. AC-4: Skip (and Get Started) advance to the
 * profile setup form, never out of onboarding.
 */
const RUN_ICON = (
  <svg viewBox="0 0 64 64" fill="none">
    <path d="M8 44c10-2 16-10 22-18 5-7 10-10 18-10" stroke="#16A34A" strokeWidth="5" strokeLinecap="round" />
    <circle cx="48" cy="16" r="5" fill="#22C55E" />
    <path d="M6 54h52" stroke="#15803D" strokeWidth="5" strokeLinecap="round" />
    <circle cx="24" cy="44" r="4" fill="#15803D" />
    <circle cx="40" cy="44" r="4" fill="#15803D" />
  </svg>
);

const MEDAL_ICON = (
  <svg viewBox="0 0 64 64" fill="none">
    <path
      d="M22 24h20v22a10 10 0 0 1-10 10 10 10 0 0 1-10-10V24Z"
      stroke="#15803D"
      strokeWidth="4.5"
      strokeLinejoin="round"
    />
    <path d="M22 30h20M32 24v-8M27 19h10" stroke="#15803D" strokeWidth="4.5" strokeLinecap="round" />
    <path
      d="M50 10l2.2 4.6 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5-3.6-3.5 5-.7L50 10Z"
      fill="#22C55E"
    />
  </svg>
);

const GIFT_ICON = (
  <svg viewBox="0 0 64 64" fill="none">
    <rect x="10" y="24" width="44" height="12" rx="3" stroke="#15803D" strokeWidth="4.5" />
    <path
      d="M14 36v14a4 4 0 0 0 4 4h28a4 4 0 0 0 4-4V36"
      stroke="#15803D"
      strokeWidth="4.5"
      strokeLinecap="round"
    />
    <path d="M32 24v30" stroke="#15803D" strokeWidth="4.5" />
    <path
      d="M32 24c-8 0-11-4-11-8 0-3 2-5 5-5 4 0 6 5 6 13Zm0 0c8 0 11-4 11-8 0-3-2-5-5-5-4 0-6 5-6 13Z"
      stroke="#16A34A"
      strokeWidth="4.5"
      strokeLinejoin="round"
    />
  </svg>
);

const SCREENS: CarouselScreen[] = [
  { title: 'Track Runs', description: 'Record every run with GPS tracking and see your pace, distance and history at a glance.', icon: RUN_ICON },
  { title: 'Earn Points', description: 'Every kilometre you run earns points. The further you go, the more you earn.', icon: MEDAL_ICON },
  { title: 'Claim Rewards', description: 'Redeem your points in the reward catalog for discounts and exclusive perks.', icon: GIFT_ICON },
];

export default function Carousel({ onSkip, onFinish }: CarouselProps) {
  return (
    <section className="screen" aria-label="Onboarding value proposition">
      <div className="screen-head">
        <span className="eyebrow">Welcome</span>
        <h1>Welcome to Running &amp; Rewards</h1>
        <p className="sub">
          Turn every kilometre into something tangible. Here is what the app does for you.
        </p>
      </div>

      <div className="carousel-panels" data-testid="carousel-track">
        {SCREENS.map((screen, index) => (
          <article
            key={screen.title}
            className={index === 1 ? 'card feature-panel is-featured' : 'card feature-panel'}
            aria-label={screen.title}
            data-testid="carousel-screen"
          >
            <span className="panel-step" aria-hidden="true">
              {index + 1}
            </span>
            <div className="hero-icon" aria-hidden="true">
              {screen.icon}
            </div>
            <h2>{screen.title}</h2>
            <p>{screen.description}</p>
          </article>
        ))}
      </div>

      <div className="carousel-footer">
        <p className="cta-hint">Takes less than a minute — you can skip the optional parts.</p>
        <div className="carousel-actions">
          {/* AC-4: Skip advances to the profile setup form, never out of onboarding. */}
          <button type="button" className="skip-btn" onClick={onSkip} data-testid="carousel-skip">
            Skip
          </button>
          <button type="button" className="btn btn-primary" onClick={onFinish} data-testid="carousel-next">
            Get Started
          </button>
        </div>
      </div>
    </section>
  );
}
