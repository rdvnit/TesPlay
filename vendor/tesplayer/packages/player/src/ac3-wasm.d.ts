declare module '@mediabunny/ac3/wasm' {
  export interface Ac3Module {
    HEAPU8: Uint8Array;
    _init_decoder(codec: number): number;
    _configure_decode_packet(context: number, size: number): number;
    _decode_packet(context: number, pts: bigint): number;
    _get_decoded_plane_ptr(context: number, plane: number): number;
    _get_decoded_channels(context: number): number;
    _get_decoded_sample_rate(context: number): number;
    _get_decoded_sample_count(context: number): number;
    _flush_decoder(context: number): void;
    _close_decoder(context: number): void;
  }
  export default function createModule(): Promise<Ac3Module>;
}
