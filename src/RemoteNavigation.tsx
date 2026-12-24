import { LayoutGrid, Search, Upload } from "lucide-react";

export type RemoteTab = "remote" | "library" | "search" | "video";

const RemoteIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="7" y="2.5" width="10" height="19" rx="5" /><circle cx="12" cy="8.5" r="2" /><path d="M12 14v.01M12 17.5v.01" />
  </svg>
);
const destinations = [
  { id: "remote", label: "Remote", Icon: RemoteIcon },
  { id: "library", label: "Library", Icon: LayoutGrid },
  { id: "search", label: "Search", Icon: Search },
  { id: "video", label: "Your video", Icon: Upload },
] as const;

export default function RemoteNavigation({ current, onSelect }: { current: RemoteTab; onSelect: (tab: RemoteTab) => void }) {
  return (
    <nav className="rm-tabs glass" aria-label="Phone remote">
      {destinations.map(({ id, label, Icon }) => (
        <button type="button" key={id} className={`rm-tab${current === id ? " is-on" : ""}`}
          aria-current={current === id ? "page" : undefined} onClick={() => onSelect(id)}>
          <Icon aria-hidden="true" />
          {label}
        </button>
      ))}
    </nav>
  );
}
