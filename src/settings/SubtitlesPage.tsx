import type { Auth } from '../types';
import { normalizeLanguage, playbackLanguages } from '../player-preferences';
import useScreenPreferences from '../useScreenPreferences';
import { SUBTITLE_BACKGROUNDS, SUBTITLE_COLORS, SUBTITLE_SIZES } from '../screen-preferences';
import type { ScreenPreferences } from '../screen-preferences';
import { subtitleBackgroundNames, subtitleColorNames, subtitleSizeNames, subtitleStyle } from '../subtitle-display';
import { Group, PageError, SelectRow } from './rows';
import usePlayerPreferences from './usePlayerPreferences';

export default function SubtitlesPage({ auth }: { auth: Auth }) {
  const { values, disabled, error, save } = usePlayerPreferences(auth), [local, updateLocal] = useScreenPreferences();
  const profile = auth.profiles.find(p => p.id === auth.activeProfileId);
  const audio = normalizeLanguage(values.audioLanguage);
  const subtitles = values.subtitlesEnabled ? normalizeLanguage(values.subtitleLanguage) || 'auto' : 'off';
  const languages = [['', 'Automatic'], ...playbackLanguages, ...(audio && !playbackLanguages.some(([code]) => code === audio) ? [[audio, values.audioLanguage || audio] as const] : [])] as const;
  const subtitleChoices = [['off', 'Off'], ['auto', 'Automatic'], ...playbackLanguages, ...(!['off', 'auto'].includes(subtitles) && !playbackLanguages.some(([code]) => code === subtitles) ? [[subtitles, values.subtitleLanguage || subtitles] as const] : [])] as const;
  return <>
    <PageError>{error}</PageError>
    <Group title="Languages" note={`${profile?.name || 'This profile'}, every screen`} foot="Used when a title offers the language.">
      <SelectRow title="Audio language" value={audio} options={languages} disabled={disabled} onChange={value => void save({ audioLanguage: value || null })} />
      <SelectRow title="Subtitles" value={subtitles} options={subtitleChoices} disabled={disabled}
        onChange={value => void save({ subtitlesEnabled: value !== 'off', subtitleLanguage: ['off', 'auto'].includes(value) ? null : value })} />
    </Group>
    <Group title="Subtitle style" note="This screen">
      <div className="st-caption-sample" style={subtitleStyle(local)} aria-hidden="true"><span>This is how subtitles look</span></div>
      <SelectRow title="Size" value={String(local.subtitleSize)} options={SUBTITLE_SIZES.map(value => [String(value), subtitleSizeNames[value]] as const)}
        onChange={value => updateLocal({ subtitleSize: Number(value) as ScreenPreferences['subtitleSize'] })} />
      <SelectRow title="Colour" value={local.subtitleColor} options={SUBTITLE_COLORS.map(value => [value, subtitleColorNames[value]] as const)} onChange={subtitleColor => updateLocal({ subtitleColor })} />
      <SelectRow title="Background" value={local.subtitleBackground} options={SUBTITLE_BACKGROUNDS.map(value => [value, subtitleBackgroundNames[value]] as const)} onChange={subtitleBackground => updateLocal({ subtitleBackground })} />
    </Group>
  </>;
}
