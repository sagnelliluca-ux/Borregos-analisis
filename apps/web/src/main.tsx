import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MatchReportPage } from './pages/MatchReportPage';
import { CameraPage } from './pages/CameraPage';
import { OverlayPage } from './pages/OverlayPage';
import { BrowserRouter, Link, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@fontsource-variable/inter';
import { ApiError } from './lib/api';
import { AuthProvider, useAuth } from './lib/auth';
import { SeasonProvider } from './lib/season';
import { applyTheme } from './lib/theme';
import { Splash } from './components/ui';
import { AuthPage } from './pages/AuthPage';
import { Layout } from './pages/Layout';
import { DashboardPage } from './pages/DashboardPage';
import { TeamsPage } from './pages/TeamsPage';
import { TeamDetailPage } from './pages/TeamDetailPage';
import { PlayersPage } from './pages/PlayersPage';
import { PlayerDetailPage } from './pages/PlayerDetailPage';
import { SettingsPage } from './pages/SettingsPage';
import { MatchesPage } from './pages/MatchesPage';
import { LiveMatchPage } from './pages/LiveMatchPage';
import { JoinPage } from './pages/JoinPage';
import { ScoutController } from './pages/ScoutController';
import { SystemPage } from './pages/SystemPage';
import { AnalysisPage } from './pages/AnalysisPage';
import { VideoLibraryPage } from './pages/VideoLibraryPage';
import { DeviceVideoPage } from './pages/DeviceVideoPage';
import { TrainingPage } from './pages/vision/TrainingPage';
import { LabelEditor } from './pages/vision/LabelEditor';
import { VisionPlayerPage } from './pages/vision/VisionPlayerPage';
import './styles.css';

applyTheme();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
    },
  },
});

function Root() {
  const { user, loading } = useAuth();
  const location = useLocation();
  // Phones and tablets join a match with a code/QR and need no account.
  if (location.pathname.startsWith('/join')) return <Routes><Route path="/join" element={<JoinPage />} /></Routes>;
  // Phone camera (https) and OBS scoreboard: joined with the match code, no account.
  if (location.pathname.startsWith('/camera')) return <Routes><Route path="/camera" element={<CameraPage />} /><Route path="/camera/:matchId" element={<CameraPage />} /></Routes>;
  if (location.pathname.startsWith('/overlay')) return <Routes><Route path="/overlay" element={<OverlayPage />} /><Route path="/overlay/:matchId" element={<OverlayPage />} /></Routes>;
  if (location.pathname.startsWith('/scout/')) return <Routes><Route path="/scout/:matchId" element={<ScoutController />} /><Route path="/scout/:matchId/video" element={<DeviceVideoPage />} /></Routes>;
  if (loading) return <Splash />;
  if (!user) return <AuthPage />;
  // The match report is a printable sheet: no navigation chrome.
  if (/^\/matches\/[^/]+\/report/.test(location.pathname)) return <Routes><Route path="/matches/:id/report" element={<MatchReportPage />} /></Routes>;
  // The label editor uses the whole screen (image as large as possible, keyboard first).
  if (location.pathname.startsWith('/vision/label/')) return <Routes><Route path="/vision/label/:frameId" element={<LabelEditor />} /></Routes>;
  return (
    <SeasonProvider>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<DashboardPage />} />
          <Route path="teams" element={<TeamsPage />} />
          <Route path="teams/:id" element={<TeamDetailPage />} />
          <Route path="players" element={<PlayersPage />} />
          <Route path="players/:id" element={<PlayerDetailPage />} />
          <Route path="matches" element={<MatchesPage />} />
          <Route path="matches/:id/live" element={<LiveMatchPage />} />
          <Route path="analysis" element={<AnalysisPage />} />
          <Route path="videos" element={<VideoLibraryPage />} />
          <Route path="videos/:id/vision" element={<VisionPlayerPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="system" element={<SystemPage />} />
          <Route path="vision/training" element={<TrainingPage />} />
          <Route path="*" element={<div className="page"><h1>Página no encontrada</h1><Link className="link" to="/">Volver al inicio</Link></div>} />
        </Route>
      </Routes>
    </SeasonProvider>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthProvider><Root /></AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
