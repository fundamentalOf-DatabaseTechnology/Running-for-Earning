import { useState } from 'react';

interface CarouselProps {
  /** AC-4: Skip Carousel advances to the profile form (never out of onboarding). */
  onSkip: () => void;
  /** Last slide's "Set Up Profile →" — also advances to the profile form. */
  onFinish: () => void;
}

interface Slide {
  pill: string;
  title: string;
  body: string;
  gradientClass: string;
  icon: JSX.Element;
}

/*
 * Slide copy from the StrideRewards design (CAROUSEL_SLIDES), used verbatim
 * except slide 1: the design's "Connect HealthKit or Google Fit…" wording is
 * mobile-specific, so the recorded web mapping applies (no HealthKit/Google
 * Fit on web) while keeping the design's tone.
 */
const SLIDES: Slide[] = [
  {
    pill: 'Highlight 1 of 3',
    title: 'Track Runs',
    body: "Connect your device's activity tracking to automatically import every outdoor and treadmill session.",
    gradientClass: 'ob-icon-indigo',
    icon: (
      <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
      </svg>
    ),
  },
  {
    pill: 'Highlight 2 of 3',
    title: 'Earn Points',
    body: 'Every verified kilometre converts directly into points recorded in your point ledger.',
    gradientClass: 'ob-icon-emerald',
    icon: (
      <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
        />
      </svg>
    ),
  },
  {
    pill: 'Highlight 3 of 3',
    title: 'Claim Rewards',
    body: 'Exchange earned points for performance running gear, race entries and exclusive vouchers.',
    gradientClass: 'ob-icon-amber',
    icon: (
      <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M12 8v13m0-13V6a2 2 0 112 2h-2zm0 0V5.5A2.5 2.5 0 109.5 8H12zm-7 4h14M5 12a2 2 0 110-4h14a2 2 0 110 4M5 12v7a2 2 0 002 2h10a2 2 0 002-2v-7"
        />
      </svg>
    ),
  },
];

/**
 * FR-2.2 (AC-3): exactly 3 value-prop highlights — Track Runs, Earn Points,
 * Claim Rewards — shown one at a time (single-panel carousel per the
 * StrideRewards design) with dots + Back/Next navigation, and "Skip
 * Carousel" always available top-right (AC-4: advances to the profile form).
 */
export default function Carousel({ onSkip, onFinish }: CarouselProps) {
  const [slide, setSlide] = useState(0);
  const current = SLIDES[slide];
  const isLast = slide === SLIDES.length - 1;

  return (
    <div className="ob-stage">
      <div className="ob-carousel-top">
        <span className="ob-pill" data-testid="carousel-pill">
          {current.pill}
        </span>
        {/* AC-4: Skip advances to the profile form, never out of onboarding. */}
        <button type="button" className="ob-skip" data-testid="carousel-skip" onClick={onSkip}>
          Skip Carousel →
        </button>
      </div>

      <div className="ob-carousel-body" data-testid="carousel-slide">
        <div className={`ob-icon-tile ${current.gradientClass}`} aria-hidden="true">
          {current.icon}
        </div>
        <h2>{current.title}</h2>
        <p>{current.body}</p>
      </div>

      <div className="ob-footer">
        <div className="ob-dots" role="tablist" aria-label="Carousel position">
          {SLIDES.map((s, index) => (
            <button
              key={s.title}
              type="button"
              role="tab"
              aria-selected={index === slide}
              aria-label={`Go to ${s.title}`}
              className={index === slide ? 'ob-dot active' : 'ob-dot'}
              data-testid={`carousel-dot-${index}`}
              onClick={() => setSlide(index)}
            />
          ))}
        </div>
        <div className="ob-nav">
          <button
            type="button"
            className="btn-outline"
            data-testid="carousel-back"
            onClick={() => setSlide((i) => Math.max(0, i - 1))}
            disabled={slide === 0}
          >
            ← Back
          </button>
          <button type="button" className="btn-primary" data-testid="carousel-next" onClick={() => (isLast ? onFinish() : setSlide(slide + 1))}>
            {isLast ? 'Set Up Profile →' : 'Next Benefit →'}
          </button>
        </div>
      </div>
    </div>
  );
}
