import type { OrbScene } from "./orb-scenes";

/**
 * Draws the sphere: bands of fine lines on orbits around one center, added up
 * so that they glow where they cross. All motion is computed on the graphics
 * card; per frame only a few numbers change.
 */
const ORBITS = 7;
const STRANDS = 34;
const SEGMENTS = 128;

const VERTEX = `
attribute vec3 p; // position along the orbit, orbit, strand
uniform float time, aspect, radius, dpr, swell, ripple, align, part, broken, light;
uniform vec3 from, to;
varying vec4 color;
float hash(float n) { return fract(sin(n * 78.233) * 43758.5453); }
mat3 turnX(float a) { float s = sin(a), c = cos(a); return mat3(1.,0.,0., 0.,c,s, 0.,-s,c); }
mat3 turnY(float a) { float s = sin(a), c = cos(a); return mat3(c,0.,-s, 0.,1.,0., s,0.,c); }
mat3 turnZ(float a) { float s = sin(a), c = cos(a); return mat3(c,s,0., -s,c,0., 0.,0.,1.); }
void main() {
  float angle = p.x * 6.2831853, orbit = p.y, across = p.z - .5;
  float a = hash(orbit + 1.), b = hash(orbit + 5.7), c = hash(orbit + 9.1);
  // The band narrows and crosses itself twice on its way round, which makes the bright knots.
  float twist = sin(angle + a * 6.28 + time * .3) * .7 + .28 * sin(angle * 2. - b * 6.28 - time * .2);
  float width = mix(.74, .2, align) * twist;
  vec3 q = normalize(vec3(cos(angle), sin(angle), across * width * 1.5));
  q = turnY(mix(b * 6.28 + time * .11, (b - .5) * .5, align)) * turnX(mix(a * 6.28 + time * .08, 1.2 + (a - .5) * .6, align)) * turnZ(c * 6.28 + time * .13) * q;
  float wave = sin(angle * 4. + time * 4.2 + orbit) * .5 + sin(angle * 7. - time * 5.4 + orbit * 2.) * .32 + sin(angle * 2. + time * 6.6) * .3;
  float calm = (sin(q.x * 2.1 + time * .6) + cos(q.y * 2.4 - time * .5) + sin(q.z * 2. + time * .45)) * .34;
  float beat = .6 + .4 * sin(time * 2.7) * sin(time * 1.6 + 1.);
  q *= .86 + .14 * c + across * twist * .16 + calm * swell + wave * ripple * beat * .13;
  float side = mod(orbit, 2.) * 2. - 1.;
  q = mix(q, q * .7 + vec3(side * .52, 0., 0.), part);
  float edge = sin(3.14159 * p.z);
  float travel = pow(.5 + .5 * sin(angle - time * .8 + orbit * 2.1 + across), 2.2);
  float alpha = (.035 + .36 * travel) * (.08 + .92 * edge * edge);
  alpha *= mix(1., smoothstep(.15, .5, sin(angle * 15. + orbit * 11. + floor(p.z * 34.) * 2.1 + time * .4)), broken);
  float depth = smoothstep(-1.2, 1.1, q.z);
  float near = 1. / (1. - q.z * .18);
  gl_Position = vec4(q.x * near * radius / aspect, q.y * near * radius, 0., 1.);
  color = vec4(mix(from, to, clamp(travel * .85 + across * .3 + .1, 0., 1.)), alpha * (.2 + .9 * depth) * light);
}`;
const FRAGMENT = `precision mediump float; varying vec4 color; void main() { gl_FragColor = vec4(color.rgb * color.a, color.a * .35); }`;

type Numbers = Omit<OrbScene, "from" | "to">;
const NUMBERS = ["flow", "swell", "ripple", "align", "part", "broken", "size", "light"] as const satisfies readonly (keyof Numbers)[];
const rgb = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

export interface OrbRenderer {
  /** Eases towards the scene and draws one frame. `instant`: jumps there, for reduced motion. */
  draw(scene: OrbScene, seconds: number, instant: boolean): void;
  resize(size: number, dpr: number): void;
  dispose(): void;
}

/** Null if the browser has no usable WebGL. */
export function createOrbRenderer(canvas: HTMLCanvasElement): OrbRenderer | null {
  if (typeof WebGLRenderingContext === "undefined") return null;
  const gl = canvas.getContext("webgl", { alpha: true, antialias: true, premultipliedAlpha: true, powerPreference: "low-power" });
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);

  const points = new Float32Array(ORBITS * STRANDS * (SEGMENTS + 1) * 3);
  const lines = new Uint16Array(ORBITS * STRANDS * SEGMENTS * 2);
  let at = 0, line = 0;
  for (let o = 0; o < ORBITS; o++) for (let s = 0; s < STRANDS; s++) for (let i = 0; i <= SEGMENTS; i++) {
    const index = at / 3;
    points.set([i / SEGMENTS, o, (s + 0.5) / STRANDS], at);
    at += 3;
    if (i < SEGMENTS) { lines[line++] = index; lines[line++] = index + 1; }
  }
  const pointBuffer = gl.createBuffer(), lineBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, pointBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, lineBuffer);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, lines, gl.STATIC_DRAW);
  const p = gl.getAttribLocation(program, "p");
  gl.enableVertexAttribArray(p);
  gl.vertexAttribPointer(p, 3, gl.FLOAT, false, 0, 0);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE);
  const uniform = (name: string) => gl.getUniformLocation(program, name);
  const u = { time: uniform("time"), aspect: uniform("aspect"), radius: uniform("radius"), from: uniform("from"), to: uniform("to"), swell: uniform("swell"), ripple: uniform("ripple"), align: uniform("align"), part: uniform("part"), broken: uniform("broken"), light: uniform("light") };

  let now: (Numbers & { from: number[]; to: number[] }) | null = null;
  let time = 14;
  let scale = 1;
  return {
    draw(scene, seconds, instant) {
      const from = rgb(scene.from), to = rgb(scene.to);
      if (!now || instant) now = { ...scene, from, to };
      else {
        const k = 1 - Math.exp(-seconds * 4.5);
        for (const key of NUMBERS) now[key] += (scene[key] - now[key]) * k;
        for (let i = 0; i < 3; i++) {
          now.from[i]! += (from[i]! - now.from[i]!) * k;
          now.to[i]! += (to[i]! - now.to[i]!) * k;
        }
        time += seconds * now.flow;
      }
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(u.time, time);
      gl.uniform1f(u.aspect, 1);
      gl.uniform1f(u.radius, 0.66 * now.size);
      gl.uniform3fv(u.from, now.from);
      gl.uniform3fv(u.to, now.to);
      for (const key of ["swell", "ripple", "align", "part", "broken"] as const) gl.uniform1f(u[key], now[key]);
      // The same lines are packed closer on a small sphere, so each is drawn fainter.
      gl.uniform1f(u.light, now.light * scale);
      gl.drawElements(gl.LINES, lines.length, gl.UNSIGNED_SHORT, 0);
    },
    resize(size, dpr) {
      canvas.width = canvas.height = Math.max(1, Math.round(size * dpr));
      scale = Math.min(1.15, Math.max(0.35, size / 420)) * (dpr > 1.5 ? 1.2 : 1);
      gl.viewport(0, 0, canvas.width, canvas.height);
    },
    dispose() {
      gl.deleteBuffer(pointBuffer);
      gl.deleteBuffer(lineBuffer);
      gl.deleteProgram(program);
    },
  };
}
