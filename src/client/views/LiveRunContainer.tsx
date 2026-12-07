/**
 * Sprint 4 E9 container (D9.6). Default export, loaded with React.lazy from MainApp, so `@capacitor/geolocation`
 * and this logic stay out of the entry chunk. The Leaflet map is a SECOND lazy chunk, loaded only when the
 * screen reaches a map phase (LiveRunScreen renders `mapSlot` only in acquiring / ready / running / confirm-*).
 */
import { lazy, Suspense } from 'react';
import { LiveRunMapFallback, LiveRunScreen, type RunLogResult } from '../components';
import { useLiveRun } from './useLiveRun';

// Never import LiveRunMap statically: it imports leaflet + react-leaflet + leaflet.css (AC-9.20).
const LiveRunMap = lazy(() => import('../components/LiveRun/LiveRunMap'));

export interface LiveRunContainerProps {
  userId: number;
  onLogged: (result: RunLogResult) => void;
  onExit: () => void;
  onOpenManualLog: () => void;
  onCompleteOnboarding?: () => void;
}

export default function LiveRunContainer(props: LiveRunContainerProps) {
  const { screen, map } = useLiveRun(props);
  return (
    <LiveRunScreen
      {...screen}
      mapSlot={
        <Suspense fallback={<LiveRunMapFallback />}>
          <LiveRunMap track={map.track} position={map.position} follow={map.follow} onUserPan={map.onUserPan} onRecenter={map.onRecenter} />
        </Suspense>
      }
    />
  );
}
