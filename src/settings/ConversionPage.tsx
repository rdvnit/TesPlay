import { useCallback, useEffect, useState } from 'react';
import { ArrowRightLeft, AudioLines, Cpu, Film, Layers, Minus, Plus, RefreshCw, Sun } from 'lucide-react';
import { api, errorMessage } from '../api';
import { Busy } from '../components';
import { Group, IconMark, PageError, RadioRow, Row, SelectRow, StepButton, SwitchRow } from './rows';

type Policy = { serverProcessing: 'passthrough' | 'copy' | 'convert'; maxConversions: number; hardwareAcceleration: 'auto' | 'off'; convertHdr: boolean; ffmpegAvailable?: boolean; hardwareEncoder?: string | null; jobs?: number; conversions?: number };
const modes = [
  ['passthrough', 'Pass through only', 'Lowest load. Some IPTV channels may stay silent or stutter on older cars.', ArrowRightLeft],
  ['copy', 'Repackage and convert sound', 'Rewraps video without re-encoding and turns AC-3, E-AC-3 and DTS sound into AAC.', AudioLines],
  ['convert', 'Also convert video', 'Re-encodes HEVC, 4K and 10-bit video to H.264. Heavy without a GPU.', Film],
] as const;

export default function ConversionPage() {
  const [policy, setPolicy] = useState<Policy | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const load = useCallback(async (signal?: AbortSignal) => {
    const next = await api<Policy>('/processing/policy', undefined, undefined, signal);
    if (!signal?.aborted) setPolicy(next);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).catch(e => { if (!controller.signal.aborted) setError(errorMessage(e)); });
    return () => controller.abort();
  }, [load]);
  async function run(action: () => Promise<void>) {
    setBusy(true); setError('');
    try { await action(); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  const save = (patch: Partial<Policy>) => void run(async () => { const saved = await api<Policy>('/processing/policy', patch, 'PATCH'); setPolicy(value => ({ ...value, ...saved })); });
  if (!policy) return error ? <PageError>{error}</PageError> : <Busy label="Loading server settings…" />;
  const conversions = policy.maxConversions;
  return <>
    <PageError>{error}</PageError>
    <Group title="What the server may do" role="radiogroup" foot={policy.ffmpegAvailable === false ? 'FFmpeg isn’t available in this container, so the server can only pass streams through.' : undefined}>
      {modes.map(([id, title, sub, icon]) => <RadioRow key={id} checked={policy.serverProcessing === id} disabled={busy} onSelect={() => save({ serverProcessing: id })}
        title={title} tag={id === 'copy' ? 'Recommended' : undefined} sub={sub} leading={<IconMark icon={icon} />} />)}
    </Group>
    <Group title="Limits and hardware" foot={policy.hardwareEncoder ? `Using ${policy.hardwareEncoder} for conversions.` : 'No GPU found in the container. Conversions use the CPU.'}>
      <Row title="Conversions at the same time" leading={<IconMark icon={Layers} />}>
        <div className="st-step" role="group" aria-label="Conversions at the same time">
          <StepButton aria-label="One fewer conversion at the same time" disabled={busy || conversions <= 0} onClick={() => save({ maxConversions: conversions - 1 })}><Minus aria-hidden="true" /></StepButton>
          <output aria-live="polite">{conversions}</output>
          <StepButton aria-label="One more conversion at the same time" disabled={busy || conversions >= 8} onClick={() => save({ maxConversions: conversions + 1 })}><Plus aria-hidden="true" /></StepButton>
        </div>
      </Row>
      <SelectRow title="Hardware acceleration" leading={<IconMark icon={Cpu} />} value={policy.hardwareAcceleration} disabled={busy} options={[['auto', 'Automatic'], ['off', 'Off']]} onChange={hardwareAcceleration => save({ hardwareAcceleration })} />
      <SwitchRow title="Convert HDR colours for normal screens" sub="Stops HDR films looking grey when the server converts them. Uses more processor power." leading={<IconMark icon={Sun} />} checked={policy.convertHdr} disabled={busy} onChange={convertHdr => save({ convertHdr })} />
    </Group>
    <Group title="Right now">
      <Row title={policy.jobs ? `${policy.jobs} stream${policy.jobs === 1 ? '' : 's'} being processed` : 'Nothing being processed'} sub={policy.jobs ? `${policy.conversions || 0} converting video` : undefined}
        leading={<span className="st-icon" aria-hidden="true"><i className={`st-dot${policy.jobs ? '' : ' is-off'}`} /></span>}>
        <StepButton aria-label="Refresh what the server is doing" disabled={busy} onClick={() => void run(() => load())}><RefreshCw aria-hidden="true" /></StepButton>
      </Row>
    </Group>
  </>;
}
