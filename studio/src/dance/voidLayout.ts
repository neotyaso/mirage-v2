// Metres relative to the deck. Both the GLB-free fallback and the splat bake use this layout.
export type Slab = [x: number, y: number, z: number, width: number, height: number, depth: number];

export function voidLayout(): Slab[] {
  const slabs: Slab[] = [];
  const slab = (...bounds: Slab) => slabs.push(bounds);
  // The central opening continues into a darker second bay.
  slab(0, 3.6, -16, 20, 7.2, 0.4);
  slab(0, 7.4, -2, 20, 0.4, 28);
  for (const side of [-1, 1]) {
    slab(side * 10, 3.6, -2, 0.4, 7.2, 28);
    slab(side * 6.5, 3.6, -9.6, 7, 7.2, 0.5);
    for (const z of [-4.5, -8.1, -11.7]) slab(side * 3.6, 3.6, z, 0.9, 7.2, 0.9);
    for (const z of [4.5, 0, -4.5]) slab(side * 8.1, 3.6, z, 0.9, 7.2, 1.8);
  }
  for (const z of [2.7, -0.9, -4.5, -8.1, -11.7]) slab(0, 6.75, z, 20, 0.9, 0.9);
  slab(0, 5.4, -9.6, 6, 3.6, 0.5);
  return slabs;
}
