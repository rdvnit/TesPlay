import test from 'node:test';
import assert from 'node:assert/strict';
import { plexFacts, jellyfinFacts } from '../server/media-facts.js';

test('Plex facts label ratings only by the source Plex names and keep credits short', () => {
  assert.deepEqual(plexFacts({
    rating: 8.8, ratingImage: 'rottentomatoes://image.rating.ripe',
    audienceRating: 7.43, audienceRatingImage: 'themoviedb://image.rating',
    contentRating: 'de/12', Media: [{ videoResolution: '4k' }],
    Genre: [{ tag: 'Drama' }, { tag: 'Mystery' }], Director: [{ tag: 'Ines Varga' }],
    Role: [{ tag: 'A' }, { tag: 'B' }, { tag: 'C' }, { tag: 'D' }, { tag: 'E' }],
  }), {
    ratings: [{ source: 'rt', value: '88%' }, { source: 'tmdb', value: '7.4' }],
    contentRating: '12', quality: '4K', genres: ['Drama', 'Mystery'], directors: ['Ines Varga'], cast: ['A', 'B', 'C', 'D'],
  });
  assert.deepEqual(plexFacts({ rating: 7.1, Media: [{ videoResolution: '1080' }] }), { ratings: [{ source: 'score', value: '7.1' }], quality: 'HD' });
  assert.deepEqual(plexFacts({ title: 'Nothing known', rating: 0 }), {});
});

test('Jellyfin facts use neutral chips because the API names no rating source', () => {
  assert.deepEqual(jellyfinFacts({ CommunityRating: 6.92, CriticRating: 81, OfficialRating: 'PG-13', Genres: ['Action', 'Comedy'] }), {
    ratings: [{ source: 'score', value: '6.9' }, { source: 'score', value: '81%' }], contentRating: 'PG-13', genres: ['Action', 'Comedy'],
  });
  assert.deepEqual(jellyfinFacts({}), {});
});
