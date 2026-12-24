const SPS = 7;
const FIRST_SLICE = 1;
const LAST_SLICE = 5;

export function carriesSps(annexB: Uint8Array): boolean {
  for (let index = 0; index + 3 < annexB.length; index++) {
    if (annexB[index] !== 0 || annexB[index + 1] !== 0 || annexB[index + 2] !== 1)
      continue;
    const type = (annexB[index + 3] ?? 0) & 31;
    if (type === SPS) return true;
    if (type >= FIRST_SLICE && type <= LAST_SLICE) return false;
    index += 3;
  }
  return false;
}
