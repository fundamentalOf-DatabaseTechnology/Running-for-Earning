import type { KeyboardEvent } from 'react';
import { Button } from '../shared/Button';
import { cx } from '../shared/cx';
import type { CarouselSlideIndex } from '../types';

export interface OnboardingCarouselProps {
  /** Controlled slide index (store in the onboarding draft). */
  slide: CarouselSlideIndex;
  onSlideChange: (slide: CarouselSlideIndex) => void;
  /** "Skip": go to the profile form (step 2). Never leaves onboarding (R2.2). */
  onSkip: () => void;
  /** "Next" on the last slide: go to the profile form (step 2). */
  onContinue: () => void;
}

/** BRD FR-2.2 slides (copy from the mockup). */
export const CAROUSEL_SLIDES = [
  {
    title: 'Track Runs',
    body: 'Connect HealthKit or Google Fit to import your outdoor runs and treadmill sessions.',
    gradient: 'from-indigo-600 to-violet-600',
    icon: 'M13 10V3L4 14h7v7l9-11h-7z',
  },
  {
    title: 'Earn Points',
    body: 'Every verified kilometer turns into Running Points, recorded in your transparent points history.',
    gradient: 'from-emerald-500 to-teal-600',
    icon: 'M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z',
  },
  {
    title: 'Claim Rewards',
    body: 'Exchange your points for running socks, hydration gear, race entries and gear vouchers.',
    gradient: 'from-amber-500 to-orange-600',
    icon: 'M12 8v13m0-13V6a2 2 0 112 2h-2zm0 0V5.5A2.5 2.5 0 109.5 8H12zm-7 4h14M5 12a2 2 0 110-4h14a2 2 0 110 4M5 12v7a2 2 0 002 2h10a2 2 0 002-2v-7',
  },
] as const;

/** Step 1 (R2.2): 3-slide carousel with dots, Back/Next and Skip. Arrow keys change slides. */
export function OnboardingCarousel({ slide, onSlideChange, onSkip, onContinue }: OnboardingCarouselProps) {
  const s = CAROUSEL_SLIDES[slide];
  const isLast = slide === 2;

  const go = (i: number) => {
    if (i >= 0 && i <= 2) onSlideChange(i as CarouselSlideIndex);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'ArrowRight') go(slide + 1);
    if (e.key === 'ArrowLeft') go(slide - 1);
  };

  return (
    <section aria-roledescription="carousel" aria-label="Welcome to the app" onKeyDown={onKeyDown} className="space-y-8 p-6 sm:p-10">
      <div className="flex items-center justify-between">
        <span className="rounded-full bg-indigo-50 px-3 py-1 text-xs font-bold uppercase tracking-wider text-indigo-700">Highlight {slide + 1} of 3</span>
        <Button variant="ghost" size="sm" onClick={onSkip}>
          Skip →
        </Button>
      </div>

      <div aria-roledescription="slide" aria-label={`${slide + 1} of 3`} aria-live="polite" className="mx-auto max-w-md space-y-5 py-4 text-center">
        <div className={cx('mx-auto flex h-24 w-24 items-center justify-center rounded-3xl bg-gradient-to-br text-white shadow-xl', s.gradient)} aria-hidden="true">
          <svg className="h-12 w-12" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d={s.icon} />
          </svg>
        </div>
        <h2 className="text-2xl font-extrabold tracking-tight text-slate-900 sm:text-3xl">{s.title}</h2>
        <p className="text-sm leading-relaxed text-slate-600 sm:text-base">{s.body}</p>
      </div>

      <div className="flex flex-col items-center justify-between gap-4 border-t border-slate-100 pt-4 sm:flex-row">
        <div className="flex items-center gap-1">
          {CAROUSEL_SLIDES.map((d, i) => (
            <button
              key={d.title}
              type="button"
              onClick={() => go(i)}
              aria-label={`Go to slide ${i + 1}: ${d.title}`}
              aria-current={i === slide ? 'step' : undefined}
              className="flex h-8 items-center px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <span className={cx('block h-2.5 rounded-full transition-all', i === slide ? 'w-8 bg-indigo-600' : 'w-2.5 bg-slate-300')} />
            </button>
          ))}
        </div>
        <div className="flex w-full items-center gap-2.5 sm:w-auto">
          {slide > 0 ? (
            <Button variant="secondary" onClick={() => go(slide - 1)}>
              ← Back
            </Button>
          ) : null}
          <Button className="flex-1 sm:flex-initial" onClick={() => (isLast ? onContinue() : go(slide + 1))}>
            {isLast ? 'Set Up My Profile →' : 'Next →'}
          </Button>
        </div>
      </div>
    </section>
  );
}
