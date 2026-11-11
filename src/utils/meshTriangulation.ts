import { ShapeUtils, Vector2 } from 'three';

type Vec3 = [number, number, number];

export function triangulatePolygon3D(vertices: Vec3[]): number[][] {
  if (vertices.length < 3) return [];
  if (vertices.length === 3) return [[0, 1, 2]];
  const normal: Vec3 = [0, 0, 0];
  for (let k = 0; k < vertices.length; k++) {
    const a = vertices[k], b = vertices[(k + 1) % vertices.length];
    normal[0] += (a[1] - b[1]) * (a[2] + b[2]);
    normal[1] += (a[2] - b[2]) * (a[0] + b[0]);
    normal[2] += (a[0] - b[0]) * (a[1] + b[1]);
  }
  const abs = normal.map(Math.abs);
  const drop = abs[0] >= abs[1] && abs[0] >= abs[2] ? 0 : abs[1] >= abs[2] ? 1 : 2;
  const contour = vertices.map((point) => {
    const coords = point.filter((_, axis) => axis !== drop);
    return new Vector2(coords[0], coords[1]);
  });
  const winding = Math.sign(ShapeUtils.area(contour));
  return ShapeUtils.triangulateShape(contour, []).map(([a, b, c]) => {
    const cross = (contour[b].x - contour[a].x) * (contour[c].y - contour[a].y) -
      (contour[b].y - contour[a].y) * (contour[c].x - contour[a].x);
    return Math.sign(cross) === winding ? [a, b, c] : [a, c, b];
  });
}
