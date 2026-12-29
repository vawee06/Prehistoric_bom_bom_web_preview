import { T_BUILDING } from "../../core/DataTables";
/** Raw port of f.a(int x, int y, int type, boolean requireTerrainClass). */
export type LegacyFootprintCheckInput = {
  readonly map: Int8Array[];
  readonly packedBytes: Int8Array;
  readonly packedOffsets: Int16Array;
  /** f.c/f.d bounds used by the original private b(int,int). */
  readonly mapWidth: number;
  readonly mapHeight: number;
  /** Original private a(int,int), returning the raw 2/1/0 bit-plane class. */
  readonly occupancyClass: (x: number, y: number) => number;
  /** Web option: allow building on explored tiles (class 1) even when not in active vision (0). Class 2 (unexplored) stays blocked. */
  readonly allowExplored?: boolean;
};

export function canPlaceLegacyFootprint(
  input: LegacyFootprintCheckInput,
  x: number,
  y: number,
  type: number,
  requireTerrainClass: boolean,
): boolean {
  const tableBase = input.packedOffsets[T_BUILDING];
  const width = input.packedBytes[tableBase + 104 + type];
  const height = input.packedBytes[tableBase + 130 + type];
  let available = true;

  for (let yy = 0; yy < height; yy += 1) {
    for (let xx = 0; xx < width; xx += 1) {
      const cellX = x + xx;
      const cellY = y + yy;
      if (cellX < 0 || cellY < 0 || cellX >= input.mapWidth || cellY >= input.mapHeight) {
        available = false;
      } else if (input.map[cellY][cellX] !== 0) {
        available = false;
      } else if (requireTerrainClass && input.occupancyClass(cellX, cellY) >= (input.allowExplored ? 2 : 1)) {
        available = false;
      }
    }
  }
  // Not in the original (BUG-061): at least one of the cells its workers stand on (up to 3, tables
  // 20/22/23, as `LegacyNearestCandidateSearch.ts` picks them) must be on the map and free of fixed
  // obstacles and buildings (cell >= 0); otherwise its builders stand beside it for ever.
  const workCells = input.packedBytes[input.packedOffsets[20] + type];
  let reachable = workCells <= 0;
  for (let i = 0; i < workCells && !reachable; i += 1) {
    const workX = x + input.packedBytes[input.packedOffsets[22] + type * 3 + i];
    const workY = y + input.packedBytes[input.packedOffsets[23] + type * 3 + i];
    reachable = workX >= 0 && workY >= 0 && workX < input.mapWidth && workY < input.mapHeight && input.map[workY][workX] >= 0;
  }
  if (!reachable) available = false;
  return available;
}
