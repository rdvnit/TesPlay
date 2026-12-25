import { useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import useScreenPreferences from '../useScreenPreferences';
import { UI_SCALE_STEPS, autoScale, effectiveScale, readUiScale, writeUiScale } from '../ui-scale';
import type { UiScaleChoice } from '../ui-scale';
import { Group, LinkRow, PageError, Row, SelectRow, StepButton, SwitchRow } from './rows';
import useScreenSettings from './useScreenSettings';

const carName = (profile?: string) => profile === 'older' ? 'Older car' : profile === 'newer' ? 'Newer car' : 'Unknown';

export default function ScreenPage({ phone, onFullscreen }: { phone: boolean; onFullscreen: () => void }) {
  const { screen, disabled, error, save } = useScreenSettings(), [local, updateLocal] = useScreenPreferences();
  const [choice, setChoice] = useState<UiScaleChoice>(() => readUiScale());
  const zoom = effectiveScale(choice), percent = `${Math.round(zoom * 100)}%`;
  const setSize = (next: UiScaleChoice) => { setChoice(next); writeUiScale(next); };
  const below = [...UI_SCALE_STEPS].reverse().find(step => step < zoom - 0.001);
  const above = UI_SCALE_STEPS.find(step => step > zoom + 0.001);
  return <>
    <PageError>{error}</PageError>
    <Group title="Size">
      <Row title="Interface size" sub={choice === 'auto' ? `Automatic · ${percent}` : percent}>
        <StepButton aria-label="Make everything smaller" disabled={below === undefined} onClick={() => below !== undefined && setSize(below)}><Minus aria-hidden="true" /></StepButton>
        <StepButton aria-label="Make everything larger" disabled={above === undefined} onClick={() => above !== undefined && setSize(above)}><Plus aria-hidden="true" /></StepButton>
      </Row>
      <SwitchRow title="Set the size automatically" sub={`Corrects Tesla’s browser, which draws everything about 50% larger. On this screen: ${Math.round(autoScale() * 100)}%`} checked={choice === 'auto'} onChange={on => setSize(on ? 'auto' : zoom)} />
      {!phone && <LinkRow title="Open in fullscreen" sub="Through Theater on your Tesla screen" onClick={onFullscreen} />}
    </Group>
    <Group title="Car">
      <SelectRow title="Screen type" sub="Older cars play YouTube up to 720p and converted video at 720p, 30 fps" value={screen?.screenProfile || 'auto'} disabled={disabled} onChange={screenProfile => void save({ screenProfile })}
        options={[['auto', `Automatic · ${carName(screen?.detectedProfile)}`], ['older', 'Older car'], ['newer', 'Newer car']]} />
      <SwitchRow title="Show in car audio controls" sub="Title, artwork, play, pause, next and previous in the car’s media player" checked={local.carAudioControls} onChange={carAudioControls => updateLocal({ carAudioControls })} />
    </Group>
    <Group title="While driving" foot="The driver must not watch. Some places ban any video the driver can see.">
      <SwitchRow title="Keep playing for passengers" checked={local.keepPlayingForPassengers} onChange={keepPlayingForPassengers => updateLocal({ keepPlayingForPassengers })} />
      <SwitchRow title="Show passenger reminder" sub="Before video plays outside Park" checked={local.showPassengerReminder} onChange={showPassengerReminder => updateLocal({ showPassengerReminder })} />
    </Group>
  </>;
}
