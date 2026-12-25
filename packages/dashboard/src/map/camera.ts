export type V3 = [number, number, number];

export interface Camera {
  eye: V3;
  forward: V3;
  right: V3;
  up: V3;
  /** Half the width and height of the view at distance 1. */
  half: [number, number];
  distance: number;
  /** Column-major, ready for the GPU. */
  projection: number[];
}

interface Look {
  target: V3;
  yaw: number;
  pitch: number;
  distance: number;
  half: [number, number];
}

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function unit(a: V3): V3 {
  const length = Math.sqrt(dot(a, a));
  return [a[0] / length, a[1] / length, a[2] / length];
}

/** An eye that circles something and always looks at it. */
export function look({ target, yaw, pitch, distance, half }: Look): Camera {
  const eye: V3 = [
    target[0] + distance * Math.sin(yaw) * Math.cos(pitch),
    target[1] + distance * Math.sin(pitch),
    target[2] + distance * Math.cos(yaw) * Math.cos(pitch),
  ];
  const forward = unit([target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]]);
  const right = unit(cross(forward, [0, 1, 0]));
  const up = cross(right, forward);
  const near = 0.1;
  const far = 100;
  const [x, y] = [1 / half[0], 1 / half[1]];
  const [a, b] = [far / (near - far), (near * far) / (near - far)];
  const ends = [-dot(right, eye), -dot(up, eye), dot(forward, eye)] as const;
  const projection: number[] = [];
  for (let axis = 0; axis < 3; axis++) {
    const [r, u, f] = [right[axis] ?? 0, up[axis] ?? 0, forward[axis] ?? 0];
    projection.push(x * r, y * u, -a * f, f);
  }
  projection.push(x * ends[0], y * ends[1], a * ends[2] + b, -ends[2]);
  return { eye, forward, right, up, half, distance, projection };
}

/** A point on screen, from (0, 0) at the top left to (1, 1), and how much closer than the middle of the view it is. */
export function place(camera: Camera, point: V3): { x: number; y: number; scale: number; ahead: boolean } {
  const m = camera.projection;
  const row = (n: number) => (m[n] ?? 0) * point[0] + (m[n + 4] ?? 0) * point[1] + (m[n + 8] ?? 0) * point[2] + (m[n + 12] ?? 0);
  const depth = row(3);
  const w = Math.max(depth, 0.1);
  return { x: (row(0) / w + 1) / 2, y: (1 - row(1) / w) / 2, scale: camera.distance / w, ahead: depth > 0.1 };
}
