import test from 'node:test';
import assert from 'node:assert/strict';
import { plexFileInfo, jellyfinFileInfo, xtreamFileInfo, badges } from '../server/file-info.js';

const plexMovie = {
  ratingKey: '42', type: 'movie', title: 'Synthetic Epic',
  Media: [{
    videoResolution: '4k', container: 'mkv', bitrate: 61234, duration: 9_960_000, width: 3840, height: 1600, videoCodec: 'hevc', videoProfile: 'main 10',
    Part: [{
      file: '/data/movies/Synthetic Epic (2024)/Synthetic.Epic.2024.2160p.UHD.mkv', size: 76_000_000_000, container: 'mkv',
      Stream: [
        { streamType: 1, codec: 'hevc', profile: 'main 10', bitDepth: 10, width: 3840, height: 1600, colorTrc: 'smpte2084', DOVIPresent: true, DOVIProfile: 8, displayTitle: '4K DoVi/HDR10 (HEVC Main 10)' },
        { streamType: 2, codec: 'truehd', channels: 8, audioChannelLayout: '7.1', languageCode: 'eng', language: 'English', displayTitle: 'English (TRUEHD 7.1)', extendedDisplayTitle: 'English (Dolby TrueHD Atmos 7.1)' },
        { streamType: 2, codec: 'ac3', channels: 6, audioChannelLayout: '5.1(side)', languageCode: 'ger', language: 'Deutsch', displayTitle: 'Deutsch (AC3 5.1)' },
        { streamType: 3, codec: 'pgs', languageCode: 'eng', language: 'English' },
        { streamType: 3, codec: 'srt', languageCode: 'ger', language: 'Deutsch', forced: '1' },
      ],
    }],
  }],
};

test('Plex: a 4K Dolby Vision + HDR10 film with TrueHD Atmos 7.1', () => {
  const info = plexFileInfo(plexMovie);
  assert.deepEqual(info, {
    name: 'Synthetic.Epic.2024.2160p.UHD.mkv', container: 'MKV', width: 3840, height: 1600, quality: '4K',
    video: { codec: 'HEVC', profile: 'main 10', bitDepth: 10, dvProfile: 8, hdr: ['DV', 'HDR10'] },
    bitrate: 61234, size: 76_000_000_000, duration: 9960,
    audio: [{ language: 'English', codec: 'TrueHD', channels: '7.1', atmos: true }, { language: 'German', codec: 'AC-3', channels: '5.1' }],
    subtitles: [{ language: 'English', format: 'PGS' }, { language: 'German', format: 'SRT', forced: true }],
  });
  assert.deepEqual(badges(info), ['4K', 'DV', 'HDR10', 'DA', '7.1']);
});

test('Plex: Dolby Vision profile 5 is not HDR10, HDR10+ only when Plex names it, Windows paths keep the file name', () => {
  const stream = extra => ({ Media: [{ Part: [{ file: 'D:\\Films\\Clip.mp4', Stream: [{ streamType: 1, codec: 'hevc', width: 3840, height: 2160, ...extra }] }] }] });
  assert.deepEqual(plexFileInfo(stream({ colorTrc: 'smpte2084', DOVIPresent: '1', DOVIProfile: 5 })).video.hdr, ['DV']);
  assert.deepEqual(plexFileInfo(stream({ colorTrc: 'smpte2084', displayTitle: '4K HDR10+ (HEVC Main 10)' })).video.hdr, ['HDR10+']);
  assert.deepEqual(plexFileInfo(stream({ colorTrc: 'arib-std-b67' })).video.hdr, ['HLG']);
  assert.equal(plexFileInfo(stream({ displayTitle: "4K HDR (HEVC)" })).video?.hdr, undefined);
  assert.equal(plexFileInfo(stream({})).name, 'Clip.mp4');
  assert.deepEqual(badges(plexFileInfo({ Media: [{ videoResolution: '1080' }] })), ['HD']);
  assert.deepEqual(plexFileInfo({ type: 'show' }), {});
});

const jellyfinSource = {
  Id: 'f'.repeat(32), Container: 'mkv,webm', Path: '/media/tv/Synthetic Show/Season 01/Synthetic.Show.S01E01.mkv', Name: 'Synthetic Show S01E01',
  Size: 3_400_000_000, Bitrate: 9_800_000, RunTimeTicks: 28_800_000_000,
  MediaStreams: [
    { Type: 'Video', Codec: 'hevc', Profile: 'Main 10', BitDepth: 10, Width: 1920, Height: 1080, VideoRange: 'HDR', VideoRangeType: 'HDR10Plus', ColorTransfer: 'smpte2084' },
    { Type: 'Audio', Codec: 'eac3', Channels: 6, ChannelLayout: '5.1', Language: 'eng', Profile: 'Dolby Digital Plus', DisplayTitle: 'English - Dolby Digital+ - 5.1 - Default' },
    { Type: 'Audio', Codec: 'aac', Channels: 2, ChannelLayout: 'stereo', Language: 'spa' },
    { Type: 'Subtitle', Codec: 'subrip', Language: 'eng', IsForced: false },
    { Type: 'Subtitle', Codec: 'PGSSUB', Language: 'fre', IsForced: true },
  ],
};

test('Jellyfin: an HDR10+ episode with E-AC-3 5.1', () => {
  const info = jellyfinFileInfo(jellyfinSource);
  assert.deepEqual(info, {
    name: 'Synthetic.Show.S01E01.mkv', container: 'MKV', width: 1920, height: 1080, quality: 'HD',
    video: { codec: 'HEVC', profile: 'Main 10', bitDepth: 10, hdr: ['HDR10+'] },
    bitrate: 9800, size: 3_400_000_000, duration: 2880,
    audio: [{ language: 'English', codec: 'E-AC-3', channels: '5.1' }, { language: 'Spanish', codec: 'AAC', channels: 'Stereo' }],
    subtitles: [{ language: 'English', format: 'SRT' }, { language: 'French', format: 'PGS', forced: true }],
  });
  assert.deepEqual(badges(info), ['HD', 'HDR10+', '5.1']);
});

test('Jellyfin and Emby: range types map exactly; Atmos from the profile; URLs never become a file name', () => {
  const range = video => jellyfinFileInfo({ MediaStreams: [{ Type: 'Video', Width: 3840, Height: 2160, ...video }] }).video?.hdr;
  assert.deepEqual(range({ VideoRangeType: 'DOVIWithHDR10' }), ['DV', 'HDR10']);
  assert.deepEqual(range({ VideoRangeType: 'DOVIWithHLG' }), ['DV', 'HLG']);
  assert.deepEqual(range({ VideoRangeType: 'DOVISomethingNew', ColorTransfer: 'smpte2084' }), ['DV']);
  assert.equal(range({ VideoRangeType: 'DOVIInvalid' }), undefined);
  assert.equal(range({ VideoRangeType: 'SDR' }), undefined);
  assert.equal(range({ VideoRange: 'HDR' }), undefined);
  assert.deepEqual(range({ ColorTransfer: 'smpte2084' }), ['HDR10']);
  assert.deepEqual(range({ ExtendedVideoType: 'DolbyVision' }), ['DV']);
  assert.equal(range({ ColorTransfer: 'smpte2084', DvProfile: 5 }), undefined);
  assert.equal(jellyfinFileInfo({ Container: 'mov,mp4,m4a', MediaStreams: [] }).container, undefined);
  assert.equal(jellyfinFileInfo({ Container: 'mkv', MediaStreams: [] }).container, 'MKV');
  const atmos = jellyfinFileInfo({ Path: 'http://203.0.113.5/stream.mkv?api_key=secret', MediaStreams: [{ Type: 'Audio', Codec: 'truehd', Channels: 8, Profile: 'Dolby TrueHD + Dolby Atmos' }] });
  assert.equal(atmos.name, undefined);
  assert.deepEqual(badges(atmos), ['DA', '7.1']);
  assert.deepEqual(jellyfinFileInfo(undefined), {});
});

test('Xtream: a 1080p H.264 film with stereo AAC', () => {
  const info = xtreamFileInfo({
    duration_secs: 6120, duration: '01:42:00', bitrate: 4520,
    video: { index: 0, codec_name: 'h264', profile: 'High', width: 1920, height: 1080, pix_fmt: 'yuv420p', color_transfer: 'bt709' },
    audio: { index: 1, codec_name: 'aac', profile: 'LC', channels: 2, channel_layout: 'stereo', tags: { language: 'eng' } },
  }, 'mkv');
  assert.deepEqual(info, {
    container: 'MKV', width: 1920, height: 1080, quality: 'HD', video: { codec: 'H.264', profile: 'High' },
    bitrate: 4520, duration: 6120, audio: [{ language: 'English', codec: 'AAC', channels: 'Stereo' }],
  });
  assert.deepEqual(badges(info), ['HD']);
  const dv = xtreamFileInfo({ video: { codec_name: 'hevc', width: 3840, height: 2160, pix_fmt: 'yuv420p10le', color_transfer: 'smpte2084', side_data_list: [{ side_data_type: 'DOVI configuration record', dv_profile: 8 }] },
    audio: { codec_name: 'eac3', channels: 6, channel_layout: '5.1(side)', profile: 'Dolby Digital Plus + Dolby Atmos' } });
  assert.deepEqual(dv.video, { codec: 'HEVC', bitDepth: 10, dvProfile: 8, hdr: ['DV', 'HDR10'] });
  assert.deepEqual(badges(dv), ['4K', 'DV', 'HDR10', 'DA', '5.1']);
});

test('missing fields: panels and servers that state nothing produce no rows and no badges', () => {
  for (const info of [xtreamFileInfo([], 'mp4'), xtreamFileInfo({ video: [], audio: '', bitrate: '0', duration_secs: 0 }, 'mkv'), xtreamFileInfo(undefined),
    jellyfinFileInfo({ MediaStreams: [] }), plexFileInfo({ Media: [{ Part: [{}] }] })]) {
    assert.deepEqual(info, {});
    assert.deepEqual(badges(info), []);
  }
  assert.deepEqual(badges({}), []);
  assert.deepEqual(badges(xtreamFileInfo({ video: { codec_name: 'mpeg2video', width: 720, height: 576 }, audio: { codec_name: 'mp2', channels: 3 } })), ['SD']);
});
