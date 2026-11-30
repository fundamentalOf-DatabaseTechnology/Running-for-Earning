import { useState } from 'react';

interface CarouselProps {
  /** AC-4: Skip dismisses the carousel and goes to the profile setup form. */
  onSkip: () => void;
  /** Advance to the profile setup form after the last screen. */
  onFinish: () => void;
}

interface CarouselScreen {
  title: string;
  description: string;
}

/**
 * FR-2.2 (AC-3): exactly 3 value-proposition screens — Track Runs,
 * Earn Points, Claim Rewards — with a Skip option on every screen.
 * Web mapping of "swipeable": previous/next controls move through the
 * horizontally arranged screens (all three stay in the DOM).
 */
const SCREENS: CarouselScreen[] = [
  {
    title: 'Track Runs',
    description: 'Record every run with GPS tracking and see your pace, distance and history at a glance.',
  },
  {
    title: 'Earn Points',
    description: 'Every kilometre you run earns points. The further you go, the more you earn.',
  },
  {
    title: 'Claim Rewards',
    description: 'Redeem your points in the reward catalog for discounts and exclusive perks.',
  },
];

export default function Carousel({ onSkip, onFinish }: CarouselProps) {
  const [index, setIndex] = useState(0);
  const isLast = index === SCREENS.length - 1;

  return (
    <section aria-label="Onboarding value proposition">
      <header>
        <button type="button" onClick={onSkip} data-testid="carousel-skip">
          Skip
        </button>
      </header>

      {/* All three screens are rendered; the strip is translated so the
          current screen is the one in view (swipe equivalent on web). */}
      <div style={{ overflow: 'hidden' }}>
        <div
          data-testid="carousel-track"
          style={{ display: 'flex', transition: 'transform 0.2s', transform: `translateX(-${index * 100}%)` }}
        >
          {SCREENS.map((screen) => (
            <article
              key={screen.title}
              aria-label={screen.title}
              data-testid="carousel-screen"
              style={{ flex: '0 0 100%' }}
            >
              <h2>{screen.title}</h2>
              <p>{screen.description}</p>
            </article>
          ))}
        </div>
      </div>

      <div role="tablist" aria-label="Carousel position">
        {SCREENS.map((screen, i) => (
          <span
            key={screen.title}
            role="tab"
            aria-selected={i === index}
            aria-label={`Screen ${i + 1} of ${SCREENS.length}`}
            data-testid="carousel-dot"
          />
        ))}
      </div>

      <footer>
        <button
          type="button"
          onClick={() => setIndex((i) => Math.max(0, i - 1))}
          disabled={index === 0}
          data-testid="carousel-back"
        >
          Back
        </button>
        {isLast ? (
          <button type="button" onClick={onFinish} data-testid="carousel-next">
            Get Started
          </button>
        ) : (
          <button type="button" onClick={() => setIndex((i) => i + 1)} data-testid="carousel-next">
            Next
          </button>
        )}
      </footer>
    </section>
  );
}
