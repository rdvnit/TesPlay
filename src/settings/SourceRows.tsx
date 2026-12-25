import { useState } from 'react';
import type { ReactNode } from 'react';
import { services } from '../catalog';
import ConnectorLogo from '../ConnectorLogo';
import type { Connection } from '../types';
import { BackButton, Group, LinkRow } from './rows';

export const SourceLogo = ({ type }: { type: string }) => <ConnectorLogo type={type} />;
const sourceName = (c: Connection) => c.type === 'youtube' && !c.name ? 'YouTube' : c.name;
export function sourceSummary(c: Connection) {
  const parts = [c.shared && !c.builtIn ? 'Shared with you' : '', c.builtIn ? 'Built in' : '',
    ['xtream', 'm3u'].includes(c.type) && Array.isArray(c.loadedCategories) ? `${c.loadedCategories.length} categories loaded` : c.summary || ''];
  return parts.filter(Boolean).join(' · ');
}
export const SourceStatus = ({ c }: { c: Connection }) => <span className="st-status"><i className={c.configured ? 'ok' : 'warn'} />{c.configured ? 'Connected' : 'Setup needed'}</span>;

export default function SourceList({ connections, busy, rows, after, onTest, onEdit, onCategories, onPlexOptions, onBrowse, onDelete }: {
  connections: Connection[]; busy: boolean; rows?: ReactNode; after?: ReactNode;
  onTest: (c: Connection) => Promise<void>; onEdit: (c: Connection) => Promise<void>; onCategories: (c: Connection) => void;
  onPlexOptions: (c: Connection, mode: 'servers' | 'profiles') => Promise<void>; onBrowse: (c: Connection) => void; onDelete: (c: Connection) => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const open = connections.find(c => c.id === openId);
  if (open) {
    const own = !open.shared;
    const google = open.type === 'drive' || open.type === 'youtube' && open.authMode === 'oauth' && !open.googleDeviceSignIn;
    return <>
      <BackButton label="All sources" onClick={() => setOpenId(null)} />
      <Group title={sourceName(open)} foot={own ? undefined : 'The server owner manages this source.'}>
        <LinkRow title="Browse" sub={sourceSummary(open) || undefined} leading={<SourceLogo type={open.type} />} onClick={() => onBrowse(open)} />
        {own && !open.builtIn && <>
          <LinkRow title="Test the connection" disabled={busy} onClick={() => void onTest(open)} />
          <LinkRow title="Edit" sub="Address, sign-in and options" disabled={busy} onClick={() => void onEdit(open)} />
          {['xtream', 'm3u'].includes(open.type) && <LinkRow title="Choose categories" disabled={busy} onClick={() => onCategories(open)} />}
          {open.type === 'plex' && <>
            <LinkRow title="Choose Plex server" disabled={busy} onClick={() => void onPlexOptions(open, 'servers')} />
            <LinkRow title="Choose Plex profile" sub="Plex Home user whose history and Watchlist you see" disabled={busy} onClick={() => void onPlexOptions(open, 'profiles')} />
          </>}
          {google && <LinkRow title={open.type === 'youtube' ? open.oauthAuthorized ? 'Reconnect Google' : 'Connect Google account' : 'Authorize Google Drive'}
            sub="Finish on this screen" onClick={() => location.assign(`/api/${open.type}/auth?connectionId=${encodeURIComponent(open.id)}`)} />}
          <LinkRow title="Remove source" danger disabled={busy} onClick={() => onDelete(open)} />
        </>}
      </Group>
    </>;
  }
  return <><Group title="Your sources" foot={connections.some(c => ['xtream', 'm3u'].includes(c.type)) ? 'All IPTV connections appear together in one library.' : undefined}>
    {connections.map(c => <LinkRow key={c.id} title={sourceName(c)} sub={sourceSummary(c) || undefined} leading={<SourceLogo type={c.type} />}
      value={<SourceStatus c={c} />} onClick={() => setOpenId(c.id)} />)}
    {!connections.length && <div className="tp-li"><span className="grow"><span>No sources yet.</span></span></div>}
    {rows}
  </Group>{after}</>;
}

export function AddSource({ onAdd, canUseLocal, first }: { onAdd: (type: string) => void; canUseLocal: boolean; first?: ReactNode }) {
  return <Group title="Add a source">
    {first}
    <div className="st-tiles">
      {services.filter(s => s.id !== 'crunchyroll' && (s.id !== 'local' || canUseLocal)).map(s => <button type="button" key={s.id} aria-label={`Add ${s.name}`} onClick={() => onAdd(s.id)}><SourceLogo type={s.id} />{s.name}</button>)}
    </div>
  </Group>;
}
