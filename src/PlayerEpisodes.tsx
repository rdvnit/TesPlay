import { useEffect, useRef, useState } from "react";
import { episodePicker, episodeTitle } from "./episodes";
import { runtime } from "./home-rows";
import { Check, ChevronDown } from "lucide-react";
import { Thumb } from "./design/ui";
import { itemKey, type MediaItem } from "./types";

export default function PlayerEpisodes({ items, current, onSelect }: { items: MediaItem[]; current: MediaItem; onSelect: (item: MediaItem) => void }) {
  const [browsed, setBrowsed] = useState<number | null>(null);
  const { seasons, season, episodes, selected } = episodePicker(items, current, browsed);
  const playingRow = useRef<HTMLButtonElement>(null);
  useEffect(() => { const frame = requestAnimationFrame(() => playingRow.current?.scrollIntoView({ block: "center" })); return () => cancelAnimationFrame(frame); }, []);
  return <>
    <div className="pl-epbar">
      <span className="pl-epbar-label">Season</span>
      {seasons.length > 1 ? <label className="st-pill pl-season"><select aria-label="Season" value={season} onChange={event => setBrowsed(Number(event.target.value))}>
        {seasons.map(number => <option key={number} value={number}>{number ? `Season ${number}` : "Specials"}</option>)}
      </select>{season ? `Season ${season}` : "Specials"}<ChevronDown aria-hidden="true" /></label> : <span className="st-pill pl-season">{season ? `Season ${season}` : "Specials"}</span>}
      <span className="pl-epcount">{episodes.length} {episodes.length === 1 ? "episode" : "episodes"}</span>
    </div>
    <ul className="pl-eps">
      {episodes.map((episode, index) => {
        const playing = !!selected && itemKey(episode) === itemKey(selected);
        const number = episode.episodeNumber ?? index + 1;
        const title = episodeTitle(episode.title);
        const percent = episode.duration && episode.resumeSeconds ? episode.resumeSeconds / episode.duration * 100 : undefined;
        return <li key={itemKey(episode)}>
          <button ref={playing ? playingRow : undefined} type="button" className="pl-ep" aria-current={playing || undefined} onClick={() => onSelect(episode)} aria-label={`${playing ? "Playing now: " : "Play "}episode ${number}, ${title}`}>
            <Thumb src={episode.poster || episode.backdrop} title={title} progress={!playing && percent && !episode.watched ? percent : undefined}>
              {!playing && episode.watched && <div className="corner-r"><span className="tp-pill-time">Watched</span></div>}
            </Thumb>
            <span className="pl-eptext">
              <b>{number}. {title}</b>
              <span className="pl-epmeta">{[episode.publishedAt?.slice(0, 10) || episode.year, runtime(episode.duration)].filter(Boolean).join(" · ")}</span>
              {episode.description && <span className="pl-epdesc">{episode.description}</span>}
            </span>
            {playing && <Check className="pl-epcheck" aria-hidden="true" />}
          </button>
        </li>;
      })}
    </ul>
  </>;
}
