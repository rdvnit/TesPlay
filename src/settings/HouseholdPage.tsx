import { useState } from 'react';
import { KeyRound } from 'lucide-react';
import Accounts from '../Accounts';
import type { Connection } from '../types';
import { BackButton, Group, IconMark, LinkRow, Row } from './rows';

export default function HouseholdPage({ username, googleSignIn, connections, onToast }: { username: string; googleSignIn: boolean; connections: Connection[]; onToast: (message: string) => void }) {
  const [forgot, setForgot] = useState(false);
  if (forgot) return <>
    <BackButton label="Household accounts" onClick={() => setForgot(false)} />
    <Group title="Forgot a password?" foot="TesPlay can’t send reset links yet, so a reset always happens here, on your phone or on the server.">
      <Row title="Someone in your household" sub="Open Household accounts, choose the person and set a new password there. They are signed out everywhere." />
      <Row title="Your own owner password" sub={<>On the server, run <code className="mono">docker compose exec app node scripts/reset-password.mjs {username}</code>. It prints a new password once and signs you out on every device.</>} />
    </Group>
  </>;
  return <>
    <Accounts googleSignIn={googleSignIn} connections={connections} onToast={onToast} />
    <Group title="Help with signing in">
      <LinkRow title="Forgot a password?" sub="Reset it for someone in your household, or for yourself" leading={<IconMark icon={KeyRound} />} onClick={() => setForgot(true)} />
    </Group>
  </>;
}
