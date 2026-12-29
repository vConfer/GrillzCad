/** Cut stones: every ray is followed through the facets, with total reflection, body colour and dispersion. */
import { Color, GLSL3, ShaderMaterial, Vector3, Vector4, type Texture } from 'three'
import { gemGeometry, type Gem } from '../core/gems'
import { GEMSTONES, type GemstoneId } from '../core/materials'

export const MAX_FACETS = 80
/** Facets as planes (normal, distance) of a stone with a diameter of 1. */
export function facets(gem: Gem): Vector4[] {
  const g = gemGeometry(gem, 1), p = g.getAttribute('position').array, out: Vector4[] = []
  const a = new Vector3(), b = new Vector3(), c = new Vector3()
  for (let i = 0; i < p.length; i += 9) {
    a.fromArray(p, i); b.fromArray(p, i + 3); c.fromArray(p, i + 6)
    const n = b.sub(a).cross(c.sub(a))
    if (n.length() < 1e-9) continue
    n.normalize()
    if (!out.some((q) => q.x * n.x + q.y * n.y + q.z * n.z > 0.99999)) out.push(new Vector4(n.x, n.y, n.z, n.dot(a)))
  }
  g.dispose()
  return out
}

export function createGemMaterial(gem: Gem, stone: GemstoneId, metal: Color) {
  const { ior, spread, color } = GEMSTONES[stone], planes = facets(gem).slice(0, MAX_FACETS), count = planes.length
  while (planes.length < MAX_FACETS) planes.push(new Vector4(0, 0, 1, 9))
  return new ShaderMaterial({
    glslVersion: GLSL3,
    uniforms: {
      planes: { value: planes }, count: { value: count }, ior: { value: ior }, spread: { value: spread }, body: { value: new Color(color) }, seat: { value: metal.clone() },
      env: { value: null as Texture | null }, light: { value: 1 }, turn: { value: 0 }, dim: { value: new Color(0.3, 0.3, 0.3) },
      /** -1: all colours along one way; 0, 1, 2: red, green or blue alone, for the sum of many pictures */ wave: { value: -1 },
    },
    vertexShader: /* glsl */`
      out vec3 vAt; out vec3 vView; flat out vec3 vFacet; flat out mat3 vTurn;
      void main() {
        mat4 m = modelMatrix;
        #ifdef USE_INSTANCING
          m = m * instanceMatrix;
        #endif
        mat4 back = inverse(m);
        vAt = position;
        vFacet = normal;
        vTurn = mat3(normalize(m[0].xyz), normalize(m[1].xyz), normalize(m[2].xyz));
        vView = isOrthographic ? mat3(back) * -vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]) : position - (back * vec4(cameraPosition, 1.0)).xyz;
        gl_Position = projectionMatrix * viewMatrix * m * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */`
      precision highp float;
      in vec3 vAt; in vec3 vView; flat in vec3 vFacet; flat in mat3 vTurn;
      uniform vec4 planes[${MAX_FACETS}]; uniform int count; uniform float ior, spread, light, turn, wave; uniform vec3 body, seat, dim; uniform sampler2D env;
      out vec4 outColor;
      vec3 room(vec3 local) {
        vec3 d = vTurn * local;
        return light * textureLod(env, vec2((atan(d.z, d.x) + turn) / 6.2831853 + 0.5, asin(clamp(d.y, -1.0, 1.0)) / 3.1415927 + 0.5), 0.0).rgb;
      }
      // light that leaves through the lower half meets the polished seat and comes back in the colour of the metal
      vec3 beyond(vec3 d) { return d.z > 0.02 ? room(d) : seat * mix(dim, room(vec3(d.xy, -d.z)), 0.35) * 0.8; }
      float fresnel(float c, float n) {               // c: cosine on the side where the light comes from; n: index beyond / index here
        float s = 1.0 - (1.0 - c * c) / (n * n);
        if (s <= 0.0) return 1.0;
        float t = sqrt(s), a = (c - n * t) / (c + n * t), b = (n * c - t) / (n * c + t);
        return 0.5 * (a * a + b * b);
      }
      vec3 inside(vec3 p, vec3 d, float n) {
        vec3 sum = vec3(0.0); float left = 1.0, way = 0.0;
        for (int k = 0; k < 7; k++) {
          float t = 1e3; vec3 q = vec3(0.0, 0.0, 1.0);
          for (int i = 0; i < count; i++) {
            float down = dot(planes[i].xyz, d);
            if (down < 1e-5) continue;
            float at = max(0.0, planes[i].w - dot(planes[i].xyz, p)) / down;
            if (at < t) { t = at; q = planes[i].xyz; }
          }
          p += t * d; way += t;
          float f = fresnel(dot(d, q), 1.0 / n);
          if (f < 1.0) sum += left * (1.0 - f) * beyond(refract(d, -q, n)) * pow(body, vec3(way));
          left *= f;
          if (left < 0.015) break;
          d = reflect(d, q);
        }
        return sum + left * dim * pow(body, vec3(way));
      }
      void main() {
        vec3 d = normalize(vView), n = normalize(vFacet);
        float c = max(0.0, -dot(d, n));
        vec3 back = room(reflect(d, n)), color;
        if (wave < 0.0) { float f = fresnel(c, ior); color = f * back + (1.0 - f) * inside(vAt, refract(d, n, 1.0 / ior), ior); }
        else {
          float i = ior + spread * (wave < 0.5 ? -0.45 : wave < 1.5 ? 0.0 : 0.55), f = fresnel(c, i);
          vec3 only = wave < 0.5 ? vec3(3, 0, 0) : wave < 1.5 ? vec3(0, 3, 0) : vec3(0, 0, 3);
          color = only * (f * back + (1.0 - f) * inside(vAt, refract(d, n, 1.0 / i), i));
        }
        outColor = vec4(min(color, vec3(60.0)), 1.0);
      }`,
  })
}
