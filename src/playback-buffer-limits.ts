export function playbackBufferLimits(userAgent: string) {
  return /Tesla|QtCarBrowser/i.test(userAgent)
    ? {maxAudioSeconds:8,maxVideoFrames:8,decodeLookaheadMs:1500,maxPacketBufferBytes:67108864}
    : {maxAudioSeconds:16,maxVideoFrames:24,decodeLookaheadMs:4000,maxPacketBufferBytes:167772160};
}
