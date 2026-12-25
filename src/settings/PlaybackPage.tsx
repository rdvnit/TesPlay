import { useState } from 'react';
import { errorMessage } from '../api';
import type { Auth, Preferences } from '../types';
import { playbackQualities } from '../player-preferences';
import useScreenPreferences from '../useScreenPreferences';
import { SKIP_SECONDS, SPONSOR_SEGMENTS } from '../screen-preferences';
import type { ScreenPreferences } from '../screen-preferences';
import { Group, PageError, RadioRow, SelectRow, SwitchRow } from './rows';
import usePlayerPreferences from './usePlayerPreferences';
import useScreenSettings from './useScreenSettings';

const YOUTUBE_SIZE_KEY = 'tesplay:youtube-max-height';
const youtubeSizes = [['auto', 'Automatic'], ['1080', 'Up to 1080p'], ['720', 'Up to 720p'], ['480', 'Up to 480p']] as const;
type YouTubeSize = typeof youtubeSizes[number][0];
function readYouTubeSize(): YouTubeSize {
  try { const value = localStorage.getItem(YOUTUBE_SIZE_KEY); return youtubeSizes.some(([id]) => id === value) ? value as YouTubeSize : 'auto'; } catch { return 'auto'; }
}
const routes = [
  ['auto', 'Automatic', 'Picks the smoothest way for each title'],
  ['browser', 'Prefer this screen', 'The server only steps in when this screen can’t play it'],
  ['server', 'Prefer the server', 'The server repackages or converts whenever it may'],
] as const;
const sponsorNames = { off: 'Off', button: 'Show a Skip button', auto: 'Skip automatically' };
const EVERY_SCREEN = 'Every screen';

export default function PlaybackPage({ auth, preferences, preferencesBusy, preferencesReady, hasMediaServer, onPlexDirectPlay }: {
  auth: Auth; preferences: Preferences; preferencesBusy: boolean; preferencesReady: boolean; hasMediaServer: boolean; onPlexDirectPlay: (value: boolean) => Promise<void>;
}) {
  const profile = auth.profiles.find(p => p.id === auth.activeProfileId);
  const player = usePlayerPreferences(auth), { screen, ...route } = useScreenSettings();
  const [local, updateLocal] = useScreenPreferences(), [youtubeSize, setYouTubeSize] = useState(readYouTubeSize), [error, setError] = useState('');
  const toggle = (key: keyof ScreenPreferences) => (value: boolean) => updateLocal({ [key]: value });
  return <>
    <PageError>{error || player.error || route.error}</PageError>
    <Group title="Quality">
      <SelectRow title="Default quality" tag={EVERY_SCREEN} sub={`For ${profile?.name || 'this profile'}`} value={player.values.qualityId} disabled={player.disabled}
        options={playbackQualities} onChange={qualityId => void player.save({ qualityId })} />
      <SelectRow title="YouTube picture size" value={youtubeSize} options={youtubeSizes}
        onChange={value => { setYouTubeSize(value); try { localStorage.setItem(YOUTUBE_SIZE_KEY, value); } catch {} }} />
      {hasMediaServer && <SwitchRow title="Direct Play only" tag={EVERY_SCREEN}
        sub={preferences.plexDirectPlay !== false ? 'Original quality from Plex, Jellyfin, Emby and Silo. Nothing is converted.' : 'Plex, Jellyfin, Emby or Silo converts a file when this screen can’t play it, or when you choose a lower quality.'}
        checked={preferences.plexDirectPlay !== false} disabled={preferencesBusy || !preferencesReady}
        onChange={value => { setError(''); void onPlexDirectPlay(value).catch(e => setError(errorMessage(e))); }} />}
    </Group>
    <Group title="Next episode and skipping" foot={<>With Skip sponsors on, your TesPlay server asks SponsorBlock, an outside service, where the sponsor parts are. It isn’t told who is watching or exactly which video. Uses SponsorBlock data under <a href="https://creativecommons.org/licenses/by-nc-sa/4.0/" target="_blank" rel="noreferrer">CC BY-NC-SA 4.0</a> from <a href="https://sponsor.ajay.app" target="_blank" rel="noreferrer">sponsor.ajay.app</a>.</>}>
      <SwitchRow title="Play the next episode" sub="Continue when an episode ends" checked={local.playNextEpisode} onChange={toggle('playNextEpisode')} />
      <SwitchRow title="Show skip buttons" sub="Skip Intro, and the next episode at the credits, from Plex, Jellyfin and Emby" checked={local.showSkipButtons} onChange={toggle('showSkipButtons')} />
      <SelectRow title="Skip sponsors on YouTube" sub="Paid promotions and creators’ own plugs" value={local.sponsorSegments} options={SPONSOR_SEGMENTS.map(value => [value, sponsorNames[value]] as const)}
        onChange={sponsorSegments => updateLocal({ sponsorSegments })} />
    </Group>
    <Group title="Player controls">
      <SelectRow title="Double-tap skips" sub="Also for the back and forward buttons and the arrow keys" value={String(local.skipSeconds)} options={SKIP_SECONDS.map(value => [String(value), `${value} seconds`] as const)}
        onChange={value => updateLocal({ skipSeconds: Number(value) as ScreenPreferences['skipSeconds'] })} />
      <SwitchRow title="Hold to speed up" sub="Hold the picture to play at 2×, let go for normal speed" checked={local.holdToSpeedUp} onChange={toggle('holdToSpeedUp')} />
      <SwitchRow title="Show playback stats" checked={local.showStats} onChange={toggle('showStats')} />
    </Group>
    <Group title="Who prepares the video" role="radiogroup">
      {routes.map(([id, label, sub]) => <RadioRow key={id} title={label} sub={sub} checked={(screen?.route || 'auto') === id} disabled={route.disabled} onSelect={() => void route.save({ route: id })} />)}
    </Group>
  </>;
}
