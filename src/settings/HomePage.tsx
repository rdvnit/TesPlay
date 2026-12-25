import { useState } from 'react';
import { LayoutList, Tv } from 'lucide-react';
import { errorMessage } from '../api';
import type { Preferences } from '../types';
import { Group, IconMark, LinkRow, PageError, SwitchRow } from './rows';

export default function HomePage({ profileName, hasLiveTv, preferences, preferencesBusy, preferencesReady, onHideYouTubeShorts, onReloadPreferences, onCustomizeHome, onEditLiveTv }: {
  profileName: string; hasLiveTv: boolean; preferences: Preferences; preferencesBusy: boolean; preferencesReady: boolean;
  onHideYouTubeShorts: (value: boolean) => Promise<void>; onReloadPreferences: () => Promise<void>; onCustomizeHome: () => void; onEditLiveTv: () => void;
}) {
  const [error, setError] = useState('');
  return <>
    <PageError>{error}</PageError>
    <Group title="Home" note={`${profileName}, this screen`}>
      <LinkRow title="Customize Home" sub="Choose which rows show, and their order" leading={<IconMark icon={LayoutList} />} onClick={onCustomizeHome} />
    </Group>
    {hasLiveTv && <Group title="Live TV" note={`${profileName}, every screen`}>
      <LinkRow title="Channels and categories" sub="Hide or reorder them" leading={<IconMark icon={Tv} />} onClick={onEditLiveTv} />
    </Group>}
    <Group title="YouTube" note="Your account" foot={<>Hides videos up to three minutes long, including ordinary short uploads. Videos with unknown duration may still appear.{!preferencesReady && !preferencesBusy && <> <button type="button" className="st-link" onClick={() => void onReloadPreferences()}>Retry loading</button></>}</>}>
      <SwitchRow title="Hide YouTube Reels / Shorts" sub="On Home, YouTube, search and your saved lists" checked={!!preferences.hideYouTubeShorts} disabled={preferencesBusy || !preferencesReady}
        onChange={value => { setError(''); void onHideYouTubeShorts(value).catch(e => setError(errorMessage(e))); }} />
    </Group>
  </>;
}
