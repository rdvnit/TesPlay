import { useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '../api';
import type { Auth, Preferences, PlayerPreferences } from '../types';
import { defaultPlayerPreferences, normalizeLanguage, playbackLanguages, playbackQualities } from '../player-preferences';
import useScreenPreferences from '../useScreenPreferences';
import type { ScreenPreferences } from '../screen-preferences';
import { saveScreenSettings } from '../screen-capabilities';
import type { ScreenSettings } from '../screen-capabilities';
import { Minus, Plus } from 'lucide-react';
import { Group, MiniButton, RadioRow, Row, SelectRow, SwitchRow } from './rows';
import { SKIP_SECONDS, SPONSOR_SEGMENTS, SUBTITLE_BACKGROUNDS, SUBTITLE_COLORS, SUBTITLE_SIZES } from '../screen-preferences';
import { subtitleBackgroundNames, subtitleColorNames, subtitleSizeNames, subtitleStyle } from '../subtitle-display';
import { UI_SCALE_STEPS, autoScale, effectiveScale, readUiScale, writeUiScale } from '../ui-scale';
import type { UiScaleChoice } from '../ui-scale';

const YOUTUBE_SIZE_KEY = 'tesplay:youtube-max-height';
const youtubeSizes = [['auto', 'Automatic'], ['1080', 'Up to 1080p'], ['720', 'Up to 720p'], ['480', 'Up to 480p']] as const;
type YouTubeSize = typeof youtubeSizes[number][0];
function readYouTubeSize(): YouTubeSize {
  try { const value = localStorage.getItem(YOUTUBE_SIZE_KEY); return youtubeSizes.some(([id]) => id === value) ? value as YouTubeSize : 'auto'; } catch { return 'auto'; }
}
const routes = [
  ['auto', 'Automatic', 'Picks per title: this screen when it can play the file easily, the server when that’s smoother.'],
  ['browser', 'Prefer this screen', 'The server only steps in when this screen can’t play a stream at all.'],
  ['server', 'Prefer the server', 'The server repackages or converts streams whenever its settings allow.'],
] as const;
const sponsorNames = { off: 'Off', button: 'Show a Skip button', auto: 'Skip automatically' };
const carName = (profile?: string) => profile === 'older' ? 'Older car' : profile === 'newer' ? 'Newer car' : 'Unknown';

export default function PlaybackTab({ auth, preferences, preferencesBusy, preferencesReady, onHideYouTubeShorts, hasMediaServer, onPlexDirectPlay, onReloadPreferences }: {
  auth: Auth; preferences: Preferences; preferencesBusy: boolean; preferencesReady: boolean;
  onAutoplay: (value: boolean) => Promise<void>; onHideYouTubeShorts: (value: boolean) => Promise<void>; hasMediaServer: boolean; onPlexDirectPlay: (value: boolean) => Promise<void>; onReloadPreferences: () => Promise<void>;
}) {
  const profile = auth.profiles.find(p => p.id === auth.activeProfileId);
  const [screen, setScreen] = useState<ScreenSettings | null>(null), [screenBusy, setScreenBusy] = useState(false);
  const [player, setPlayer] = useState<PlayerPreferences | null>(null), [playerBusy, setPlayerBusy] = useState(false);
  const [local, updateLocal] = useScreenPreferences(), [youtubeSize, setYouTubeSize] = useState(readYouTubeSize);
  const [error, setError] = useState('');
  const identity = `${auth.user?.id}:${auth.activeProfileId}`, currentIdentity = useRef(identity);
  currentIdentity.current = identity;
  useEffect(() => {
    const controller = new AbortController();
    void api<ScreenSettings>('/processing/screen', undefined, undefined, controller.signal).then(setScreen).catch(e => { if (!controller.signal.aborted) setError(errorMessage(e)); });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setPlayer(null);
    void api<PlayerPreferences>('/player/preferences', undefined, undefined, controller.signal).then(setPlayer).catch(e => { if (!controller.signal.aborted) setError(errorMessage(e)); });
    return () => controller.abort();
  }, [identity]);
  async function saveScreen(patch: Partial<Pick<ScreenSettings, 'route' | 'screenProfile'>>) {
    setScreenBusy(true); setError('');
    try { setScreen(await saveScreenSettings(patch)); } catch (e) { setError(errorMessage(e)); } finally { setScreenBusy(false); }
  }
  async function savePlayer(patch: Partial<PlayerPreferences>) {
    const requested = identity;
    setPlayerBusy(true); setError('');
    try { const saved = await api<PlayerPreferences>('/player/preferences', patch, 'PATCH'); if (currentIdentity.current === requested) setPlayer(saved); }
    catch (e) { if (currentIdentity.current === requested) setError(errorMessage(e)); }
    finally { setPlayerBusy(false); }
  }
  const toggle = (key: keyof ScreenPreferences) => (value: boolean) => updateLocal({ [key]: value });
  const run = (action: () => Promise<void>) => void action().catch(e => setError(errorMessage(e)));
  const values = player || defaultPlayerPreferences;
  const audio = normalizeLanguage(values.audioLanguage);
  const subtitles = values.subtitlesEnabled ? normalizeLanguage(values.subtitleLanguage) || 'auto' : 'off';
  const languages = [['', 'Automatic'], ...playbackLanguages, ...(audio && !playbackLanguages.some(([code]) => code === audio) ? [[audio, values.audioLanguage || audio] as const] : [])] as const;
  const subtitleChoices = [['off', 'Off'], ['auto', 'Automatic'], ...playbackLanguages, ...(!['off', 'auto'].includes(subtitles) && !playbackLanguages.some(([code]) => code === subtitles) ? [[subtitles, values.subtitleLanguage || subtitles] as const] : [])] as const;
  const profileName = profile?.name || 'this profile';

  return <>
    <p className="st-lead">Most of these apply to this screen only.</p>
    {error && <p className="form-error" role="alert">{error}</p>}
    <Group title="Playback route" role="radiogroup" foot={routes.find(([id]) => id === (screen?.route || 'auto'))?.[2]}>
      {routes.map(([id, label]) => <RadioRow key={id} title={label} checked={(screen?.route || 'auto') === id} disabled={!screen || screenBusy} onSelect={() => void saveScreen({ route: id })} />)}
    </Group>
    {hasMediaServer && <Group title="Your media servers" foot={preferences.plexDirectPlay !== false ? 'Nothing is converted. If this screen can’t play a file, TesPlay tells you why.' : 'Plex, Jellyfin, Emby or Silo converts a file when this screen can’t play it, or when you choose a lower quality.'}>
      <SwitchRow title="Direct Play only" sub="Original quality, for your account on every screen" checked={preferences.plexDirectPlay !== false} disabled={preferencesBusy || !preferencesReady} onChange={value => run(() => onPlexDirectPlay(value))} />
    </Group>}
    <ScreenSize />
    <Group title="Screen" foot={screen?.effectiveProfile === 'older' ? 'Older cars play YouTube up to 720p and converted video at 720p, 30 fps.' : 'Newer cars play up to 1080p.'}>
      <SelectRow title="Screen type" value={screen?.screenProfile || 'auto'} disabled={!screen || screenBusy} onChange={screenProfile => void saveScreen({ screenProfile })}
        options={[['auto', `Automatic · ${carName(screen?.detectedProfile)} detected`], ['older', 'Older car'], ['newer', 'Newer car']]} />
      <SelectRow title="Default quality" sub={`For ${profileName}, on every screen`} value={values.qualityId} disabled={!player || playerBusy}
        options={playbackQualities} onChange={qualityId => void savePlayer({ qualityId })} />
      <SelectRow title="YouTube picture size" sub="Largest YouTube picture on this screen." value={youtubeSize} options={youtubeSizes}
        onChange={value => { setYouTubeSize(value); try { localStorage.setItem(YOUTUBE_SIZE_KEY, value); } catch {} }} />
    </Group>
    <Group title="Picture and sound">
      <SwitchRow title="Show playback stats" checked={local.showStats} onChange={toggle('showStats')} />
      <SwitchRow title="Show in car audio controls" sub="Title, artwork, play, pause, next and previous in the car’s media player" checked={local.carAudioControls} onChange={toggle('carAudioControls')} />
    </Group>
    <Group title="Player controls" foot={<>The skip length also applies to the back and forward buttons and the arrow keys. With Skip sponsors on, your TesPlay server asks SponsorBlock, an outside service, where the sponsor parts are. It isn’t told who is watching or exactly which video. Uses SponsorBlock data under <a href="https://creativecommons.org/licenses/by-nc-sa/4.0/" target="_blank" rel="noreferrer">CC BY-NC-SA 4.0</a> from <a href="https://sponsor.ajay.app" target="_blank" rel="noreferrer">sponsor.ajay.app</a>.</>}>
      <SelectRow title="Double-tap skips" value={String(local.skipSeconds)} options={SKIP_SECONDS.map(value => [String(value), `${value} seconds`] as const)}
        onChange={value => updateLocal({ skipSeconds: Number(value) as ScreenPreferences['skipSeconds'] })} />
      <SwitchRow title="Hold to speed up" sub="Hold the picture to play at 2×, let go for normal speed" checked={local.holdToSpeedUp} onChange={toggle('holdToSpeedUp')} />
      <SwitchRow title="Show skip buttons" sub="Skip Intro, and the next episode at the credits, from Plex, Jellyfin and Emby" checked={local.showSkipButtons} onChange={toggle('showSkipButtons')} />
      <SelectRow title="Skip sponsors on YouTube" sub="Paid promotions and creators’ own plugs" value={local.sponsorSegments} options={SPONSOR_SEGMENTS.map(value => [value, sponsorNames[value]] as const)}
        onChange={sponsorSegments => updateLocal({ sponsorSegments })} />
    </Group>
    <Group title="Subtitle size and style">
      <div className="st-caption-sample" style={subtitleStyle(local)} aria-hidden="true"><span>This is how subtitles look</span></div>
      <SelectRow title="Size" value={String(local.subtitleSize)} options={SUBTITLE_SIZES.map(value => [String(value), subtitleSizeNames[value]] as const)}
        onChange={value => updateLocal({ subtitleSize: Number(value) as ScreenPreferences['subtitleSize'] })} />
      <SelectRow title="Colour" value={local.subtitleColor} options={SUBTITLE_COLORS.map(value => [value, subtitleColorNames[value]] as const)} onChange={subtitleColor => updateLocal({ subtitleColor })} />
      <SelectRow title="Background" value={local.subtitleBackground} options={SUBTITLE_BACKGROUNDS.map(value => [value, subtitleBackgroundNames[value]] as const)} onChange={subtitleBackground => updateLocal({ subtitleBackground })} />
    </Group>
    <Group title="While driving" foot="The driver must not watch. Some places ban any video the driver can see.">
      <SwitchRow title="Keep playing for passengers" checked={local.keepPlayingForPassengers} onChange={toggle('keepPlayingForPassengers')} />
      <SwitchRow title="Show passenger reminder" sub="Before video plays outside Park" checked={local.showPassengerReminder} onChange={toggle('showPassengerReminder')} />
    </Group>
    <Group title={`Language and subtitles for ${profileName}`} foot="Used when a title offers the language. Saved to your profile on every screen.">
      <SelectRow title="Audio language" value={audio} options={languages} disabled={!player || playerBusy} onChange={value => void savePlayer({ audioLanguage: value || null })} />
      <SelectRow title="Subtitles" value={subtitles} options={subtitleChoices} disabled={!player || playerBusy}
        onChange={value => void savePlayer({ subtitlesEnabled: value !== 'off', subtitleLanguage: ['off', 'auto'].includes(value) ? null : value })} />
    </Group>
    <Group title="Your account" foot={<>Videos up to three minutes long are hidden, including ordinary short uploads. Videos with unknown duration may still appear.{!preferencesReady && !preferencesBusy && <> <button type="button" className="st-link" onClick={() => void onReloadPreferences()}>Retry loading</button></>}</>}>
      <SwitchRow title="Play the next episode" sub="Continue when an episode ends, on this screen" checked={local.playNextEpisode} onChange={toggle('playNextEpisode')} />
      <SwitchRow title="Hide YouTube Reels / Shorts" sub="On Home, YouTube, search and your saved lists" checked={!!preferences.hideYouTubeShorts} disabled={preferencesBusy || !preferencesReady} onChange={value => run(() => onHideYouTubeShorts(value))} />
    </Group>
  </>;
}

function ScreenSize() {
  const [choice, setChoice] = useState<UiScaleChoice>(() => readUiScale());
  const zoom = effectiveScale(choice);
  const set = (next: UiScaleChoice) => { setChoice(next); writeUiScale(next); };
  const below = [...UI_SCALE_STEPS].reverse().find(step => step < zoom - 0.001);
  const above = UI_SCALE_STEPS.find(step => step > zoom + 0.001);
  const percent = `${Math.round(zoom * 100)}%`;
  return <Group title="Screen size" foot="Tesla's updated browser shows everything about 50% larger. Automatic brings back the usual size on a Tesla screen; elsewhere it stays at 100%.">
    <Row title="Interface size" sub={choice === 'auto' ? `Automatic · ${percent}` : percent}>
      <MiniButton aria-label="Make everything smaller" title="Smaller" disabled={below === undefined} onClick={() => below !== undefined && set(below)}><Minus aria-hidden="true" /></MiniButton>
      <MiniButton aria-label="Make everything larger" title="Larger" disabled={above === undefined} onClick={() => above !== undefined && set(above)}><Plus aria-hidden="true" /></MiniButton>
    </Row>
    <SwitchRow title="Automatic" sub={`On this screen: ${Math.round(autoScale() * 100)}%`} checked={choice === 'auto'} onChange={on => set(on ? 'auto' : zoom)} />
  </Group>;
}
