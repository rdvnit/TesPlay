const tags = (list, limit) => {
  const names = (Array.isArray(list) ? list : list ? [list] : []).map(x => String(x?.tag ?? '').trim()).filter(Boolean);
  return names.length ? [...new Set(names)].slice(0, limit) : undefined;
};
const score = value => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
};
function plexRating(value, image, audience) {
  const n = score(value);
  if (n === null || n > 10) return null;
  const source = String(image || '').split('://')[0];
  if (source === 'rottentomatoes') return { source: audience ? 'rt-audience' : 'rt', value: `${Math.round(n * 10)}%` };
  if (source === 'imdb') return { source: 'imdb', value: n.toFixed(1) };
  if (source === 'themoviedb') return { source: 'tmdb', value: n.toFixed(1) };
  return { source: 'score', value: n.toFixed(1) };
}
const quality = resolution => {
  const r = String(resolution ?? '').toLowerCase();
  if (r === '4k' || Number(r) >= 2000) return '4K';
  if (['1080', '720'].includes(r)) return 'HD';
  if (r === 'sd' || ['480', '576'].includes(r)) return 'SD';
  return undefined;
};
const compact = facts => Object.fromEntries(Object.entries(facts).filter(([, v]) => v !== undefined && !(Array.isArray(v) && !v.length)));

export function plexFacts(x) {
  const listed = (Array.isArray(x.Rating) ? x.Rating : x.Rating ? [x.Rating] : []).map(r => plexRating(r?.value, r?.image, r?.type === 'audience'));
  const ratings = [...new Map([...listed, plexRating(x.rating, x.ratingImage, false), plexRating(x.audienceRating, x.audienceRatingImage, true)].filter(Boolean).map(r => [r.source, r])).values()];
  const age = String(x.contentRating || '').split('/').pop().trim();
  return compact({
    ratings,
    contentRating: age ? age.slice(0, 16) : undefined,
    quality: quality(Array.isArray(x.Media) ? x.Media[0]?.videoResolution : undefined),
    genres: tags(x.Genre, 3),
    directors: tags(x.Director, 2),
    cast: tags(x.Role, 4),
  });
}

export function jellyfinFacts(x) {
  const ratings = [];
  const community = score(x.CommunityRating), critic = score(x.CriticRating);
  if (community !== null && community <= 10) ratings.push({ source: 'score', value: community.toFixed(1) });
  if (critic !== null && critic <= 100) ratings.push({ source: 'score', value: `${Math.round(critic)}%` });
  const age = String(x.OfficialRating || '').trim();
  return compact({ ratings, contentRating: age ? age.slice(0, 16) : undefined, genres: Array.isArray(x.Genres) ? x.Genres.map(String).filter(Boolean).slice(0, 3) : undefined });
}
