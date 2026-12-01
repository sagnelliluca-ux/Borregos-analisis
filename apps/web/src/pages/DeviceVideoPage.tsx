import { useMemo } from 'react';
import { Link, useParams } from 'react-router-dom';
import { deviceToken } from '../lib/live/device';
import { BrandLogo } from '../components/ui';
import { AnalysisWorkspace } from './AnalysisPage';

/** iPad / phone joined by code: watch the match video, search actions and review clips (read-only). */
export function DeviceVideoPage() {
  const { matchId } = useParams() as { matchId: string };
  const token = useMemo(() => deviceToken(matchId), [matchId]);
  if (!token) {
    return (
      <div className="scout-center" style={{ minHeight: '100dvh' }}>
        <BrandLogo height={48} />
        <h2>Únete al partido</h2>
        <p className="dim">Este dispositivo necesita el código del partido para ver el video.</p>
        <Link className="btn btn-primary" to="/join">Unirse con código</Link>
      </div>
    );
  }
  return (
    <div className="device-video">
      <header className="device-video-top">
        <Link className="btn btn-sm" to={`/scout/${matchId}`}>‹ Scouting</Link>
        <b>Video del partido</b>
        <span className="faint" style={{ fontSize: 12 }}>Solo lectura</span>
      </header>
      <AnalysisWorkspace seasonId={null} initial={{ matchIds: [matchId] }} device={{ matchId, token }} />
    </div>
  );
}
