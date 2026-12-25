import { lazy, Suspense, useEffect, useState } from "react";
import { ArrowLeft, Search } from "lucide-react";
import { Busy, Empty } from "./components";
import ConnectorLogo from "./ConnectorLogo";
import GlobalSearch from "./GlobalSearch";
import type { Connection, Library, MediaItem, Starred } from "./types";
import { isIptv } from "./iptv-library";
const LibraryBrowser = lazy(() => import("./LibraryBrowser"));
const YouTube = lazy(() => import("./YouTube"));
const RemoteEpisodes = lazy(() => import("./RemoteEpisodes"));
export default function RemoteLibrary({
  connections,
  library,
  hideYouTubeShorts = false,
  onOpen,
  onFavorite,
  onStar,
  mode = "library",
  onClearQueue,
  onRemoveQueue,
}: {
  connections: Connection[];
  library: Library;
  hideYouTubeShorts?: boolean;
  onOpen: (item: MediaItem) => void;
  onFavorite: (item: MediaItem) => void;
  onStar: (value: Starred) => void;
  mode?: "library" | "search";
  onClearQueue: () => void;
  onRemoveQueue: (item: MediaItem) => void;
}) {
  const [source, setSource] = useState<Connection | null>(
      () => connections[0] || null,
    ),
    [parent, setParent] = useState<MediaItem | undefined>(),
    [channel, setChannel] = useState<
      { id: string; title: string } | undefined
    >(),
    [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const firstIptv = connections.find(isIptv);
  const sources = connections.filter(
    (c) => !isIptv(c) || c.id === firstIptv?.id,
  );
  useEffect(() => {
    if (!source && connections.length) setSource(connections[0]);
  }, [source, connections]);
  const open = (item: MediaItem) => {
    if (item.type === "folder" || item.type === "series") {
      setSource(connections.find((c) => c.id === item.connectionId) || null);
      setParent(item);
      setQuery("");
      setSearch("");
    } else onOpen(item);
  };
  return (
    <section className="remote-library" aria-label={mode === "search" ? "Search the screen's library" : "Screen library"}>
      <h1 className="ph-h1">{mode === "search" ? "Search" : "Library"}</h1>
      {mode === "search" && <form
        className="inline-search"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(search.trim());
        }}
      >
        <Search size={18} />
        <input
          aria-label="Search screen library"
          placeholder="Search all your content"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            if (!e.target.value) setQuery("");
          }}
        />
        <button className="button ghost small">Search</button>
      </form>}
      {mode === "library" && <nav
        className="remote-source-buttons"
        aria-label="Screen content sources"
      >
        {sources.map((c) => (
          <button
            aria-pressed={
              source?.id === c.id || (isIptv(c) && !!source && isIptv(source))
            }
            key={c.id}
            onClick={() => {
              setSource(c);
              setParent(undefined);
              setChannel(undefined);
              setSearch("");
              setQuery("");
            }}
          >
            <ConnectorLogo type={c.type} />
            <span>
              {isIptv(c) ? "IPTV" : c.type === "youtube" ? "YouTube" : c.name}
            </span>
          </button>
        ))}
      </nav>}
      <Suspense fallback={<Busy label="Loading your library…" />}>
        {query ? (
          <GlobalSearch
            query={query}
            connections={connections}
            library={library}
            hideYouTubeShorts={hideYouTubeShorts}
            onOpen={open}
            onFavorite={onFavorite}
            onChannel={(c, value) => {
              setSource(c);
              setChannel(value);
              setQuery("");
              setSearch("");
            }}
          />
        ) : mode === "search" && !parent && !channel ? (
          <p className="ph-lead">Search every connected library, then pick a title to play it on the car.</p>
        ) : source?.type === "youtube" ? (
          <YouTube
            key={`${source.id}:${channel?.id || ""}`}
            connections={connections}
            initialConnectionId={source.id}
            initialChannel={channel}
            library={library}
            hideYouTubeShorts={hideYouTubeShorts}
            onOpen={open}
            onFavorite={onFavorite}
            onStar={onStar}
            onConnect={() => {}}
            onClearQueue={onClearQueue}
            onRemoveQueue={onRemoveQueue}
          />
        ) : source &&
          parent &&
          (parent.type === "series" ||
            (parent.type === "folder" && !!parent.seriesId)) ? (
          <section>
            <div className="remote-series-heading">
              <button
                type="button"
                className="icon-button"
                aria-label="Back to library"
                onClick={() => setParent(undefined)}
              >
                <ArrowLeft size={20} />
              </button>
              <h2>{parent.title}</h2>
            </div>
            <RemoteEpisodes
              key={`${source.id}:${parent.id}`}
              item={parent}
              onSelect={onOpen}
            />
          </section>
        ) : source ? (
          <LibraryBrowser
            key={`${source.id}:${parent?.id || ""}`}
            mode="catalog"
            selectedConnection={source}
            initialParent={parent}
            connections={connections}
            library={library}
            hideYouTubeShorts={hideYouTubeShorts}
            query=""
            onOpen={open}
            onBrowseSeries={(item) => setParent(item)}
            onFavorite={onFavorite}
            onStar={onStar}
            onConnect={() => {}}
            onYouTube={() =>
              setSource(connections.find((c) => c.type === "youtube") || null)
            }
            onGuide={() => {}}
          />
        ) : (
          <Empty title="Select a source">
            Choose a library above. Titles play on the paired screen.
          </Empty>
        )}
      </Suspense>
    </section>
  );
}
