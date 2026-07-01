import { jsx as _jsx, Fragment as _Fragment, jsxs as _jsxs } from "react/jsx-runtime";
import * as React from 'react';
import CrazyGLWrapper, { useContent, useHeroAnimationFrame, useHeroReady } from '@crazygl/core';
import metadata from './metadata.json';
import './style.css';
/* ─────────────────────────────────────────────────────────────────────────
   Cosmic Marble — procedurally-textured planet.

   Physics statement
     A sphere viewed at fixed perspective. For each fragment we test the
     ray against the sphere; on hit we compute the surface normal, derive
     a lat/long, sample 3D FBM noise at that point (rotated by time) to
     produce cloud bands + land/sea contrast, then add atmosphere
     scattering: a Fresnel-style edge halo simulating Rayleigh scattering.

   Algorithm
     - Bounding-sphere intersection (closed-form, no ray march needed).
     - Surface normal = hit point / radius.
     - 3D FBM noise (multi-step non-linear hash, never fract(sin)) sampled
       at rotated normal → cloud / land mask.
     - Atmosphere = pow(1 - dot(N, V), 4) tinted by atmosphereColor.
     - Star field via PCG2D hash per fragment block.

   References
     - Real-time atmospheric scattering: Rayleigh approximation (Bruneton).
     - Skill catalog: PCG2D for the starfield, multi-step hash for FBM.

   Coordinate spaces
     fragUV — aspect-corrected centred [-aspect/2..aspect/2] × [-0.5..0.5]
     world  — sphere centred at origin, camera along -Z, looking +Z.
   ───────────────────────────────────────────────────────────────────────── */
const VERT = `#version 300 es
in vec2 a_position;
void main() { gl_Position = vec4(a_position, 0.0, 1.0); }`;
const FRAG = `#version 300 es
precision highp float;
out vec4 outColor;

uniform vec2  u_resolution;
uniform float u_time;
uniform vec2  u_input;
uniform float u_inputActive;

uniform vec3  u_deep;
uniform vec3  u_cloud;
uniform vec3  u_land;
uniform vec3  u_atmosphere;
uniform vec3  u_bg;
uniform float u_transparent;
uniform float u_planetSize;
uniform float u_rotateSpeed;
uniform float u_atmStrength;
uniform float u_cloudFreq;
uniform float u_starDensity;
uniform float u_centerX;

float hash21(vec2 p) {
	p = fract(p * vec2(123.34, 456.21));
	p += dot(p, p + 45.32);
	return fract(p.x * p.y);
}
float vNoise(vec3 p) {
	vec3 i = floor(p), f = fract(p);
	f = f * f * (3.0 - 2.0 * f);
	float a = hash21(i.xy + i.z * 17.0);
	float b = hash21(i.xy + i.z * 17.0 + vec2(1.0, 0.0));
	float c = hash21(i.xy + i.z * 17.0 + vec2(0.0, 1.0));
	float d = hash21(i.xy + i.z * 17.0 + vec2(1.0, 1.0));
	float e = hash21(i.xy + (i.z + 1.0) * 17.0);
	float g = hash21(i.xy + (i.z + 1.0) * 17.0 + vec2(1.0, 0.0));
	float h = hash21(i.xy + (i.z + 1.0) * 17.0 + vec2(0.0, 1.0));
	float k = hash21(i.xy + (i.z + 1.0) * 17.0 + vec2(1.0, 1.0));
	float ab = mix(a, b, f.x); float cd = mix(c, d, f.x);
	float eg = mix(e, g, f.x); float hk = mix(h, k, f.x);
	return mix(mix(ab, cd, f.y), mix(eg, hk, f.y), f.z);
}
float fbm3(vec3 p) {
	float v = 0.0, a = 0.55;
	for (int i = 0; i < 5; i++) {
		v += a * vNoise(p);
		p = p * 2.07 + vec3(13.1, -7.7, 4.3);
		a *= 0.5;
	}
	return v;
}

float pcgStar(uvec2 v) {
	v = v * 1664525u + 1013904223u;
	v.x += v.y * 1664525u; v.y += v.x * 1664525u; v ^= (v >> 16u);
	v.x += v.y * 1664525u; v.y += v.x * 1664525u; v ^= (v >> 16u);
	return float(v.x) * (1.0 / 4294967295.0);
}

void main() {
	vec2 res = u_resolution;
	vec2 fragUV = (gl_FragCoord.xy - 0.5 * res) / min(res.x, res.y);

	// Background colour + star field.
	// Star-flecked deep-space backdrop. Skipped in transparent mode —
	// the planet sphere is the subject and the page bg shows through.
	vec3 col = (u_transparent > 0.5) ? vec3(0.0) : u_bg;
	if (u_transparent < 0.5) {
		vec2 blocks = floor(gl_FragCoord.xy * 0.7);
		float s = pcgStar(uvec2(blocks));
		float bright = step(0.998, s);
		float twinkle = pcgStar(uvec2(blocks) ^ uvec2(uint(u_time * 0.6)));
		col += vec3(0.92, 0.95, 1.0) * bright * (0.4 + 0.6 * twinkle) * u_starDensity;
	}

	// Sphere intersection. Planet centred at (centerX*depth, 0, 0) so the
	// horizontal-position slider moves it across the frame. Camera at
	// (0, 0, 3) looking -Z. centerX is in fragUV units; convert to world
	// X by multiplying by depth (≈ 3 / fovScale_y). For our setup that's
	// ≈ centerX * 1.875.
	vec3 ro = vec3(0.0, 0.0, 3.0);
	vec3 rd = normalize(vec3(fragUV * 1.6, -1.6));
	// Slight pointer parallax — camera shifts a touch with cursor.
	if (u_inputActive > 0.5) {
		vec2 ptr = (u_input - 0.5) * 2.0;
		ro.xy += ptr * 0.18;
	}
	vec3 planetCentre = vec3(u_centerX * 1.875, 0.0, 0.0);
	vec3 L = ro - planetCentre;
	float R = u_planetSize;
	float b = dot(rd, -L);
	float c = dot(L, L) - R * R;
	float disc = b * b - c;
	if (disc < 0.0) {
		// No hit — show bg (with possible vignette). Transparent mode
		// outputs alpha 0 so the page bg shows through.
		if (u_transparent < 0.5) {
			float r = length(fragUV);
			col *= 1.0 - smoothstep(0.55, 1.45, r) * 0.5;
		}
		outColor = vec4(col, u_transparent > 0.5 ? 0.0 : 1.0);
		return;
	}
	float t = b - sqrt(disc);
	if (t <= 0.0) {
		outColor = vec4(col, u_transparent > 0.5 ? 0.0 : 1.0);
		return;
	}

	vec3 p = ro + rd * t;
	vec3 N = normalize(p - planetCentre);

	// Rotate normal around Y axis for slow planet rotation. Sample FBM in
	// world space using the rotated normal.
	float ang = u_time * u_rotateSpeed;
	float ca = cos(ang), sa = sin(ang);
	vec3 rotN = vec3(N.x * ca + N.z * sa, N.y, -N.x * sa + N.z * ca);

	float clouds = fbm3(rotN * u_cloudFreq);
	float land = fbm3(rotN * (u_cloudFreq * 0.6) + vec3(11.0, 7.3, 3.1));

	// Mix: deep ocean → land → cloud highlights.
	vec3 surf = u_deep;
	surf = mix(surf, u_land, smoothstep(0.45, 0.62, land));
	surf = mix(surf, u_cloud, smoothstep(0.52, 0.78, clouds));

	// Lighting: directional sun from upper-front-right.
	vec3 sunDir = normalize(vec3(0.55, 0.50, 0.65));
	float ndl = max(0.0, dot(N, sunDir));
	float ambient = 0.18;
	surf *= ambient + (1.0 - ambient) * ndl;

	// Specular on dark (ocean) areas — water surfaces glint.
	float oceanMask = 1.0 - smoothstep(0.45, 0.62, land);
	vec3 H = normalize(-rd + sunDir);
	float spec = pow(max(0.0, dot(N, H)), 80.0) * oceanMask;
	surf += vec3(1.0, 0.97, 0.9) * spec * 0.7;

	// Atmosphere scattering — rim glow that wraps onto the lit edge.
	vec3 V = -rd;
	float rim = pow(1.0 - max(0.0, dot(N, V)), 4.0);
	surf += u_atmosphere * rim * u_atmStrength * (0.5 + 0.5 * ndl);

	col = surf;

	// Outer atmosphere halo — visible just past the silhouette.
	float dCenter = length(fragUV - vec2(u_centerX, 0.0));
	float silhouette = R / 1.6;   // approximate sphere on-screen radius
	float halo = smoothstep(silhouette + 0.06, silhouette - 0.005, dCenter)
	           - smoothstep(silhouette - 0.005, silhouette - 0.05, dCenter);
	col += u_atmosphere * max(0.0, halo) * u_atmStrength * 0.5;

	// Vignette + grain — only when there's a bg to darken/textur. With
	// transparent on, the planet itself stays untouched.
	if (u_transparent < 0.5) {
		float r = length(fragUV);
		col *= 1.0 - smoothstep(0.6, 1.4, r) * 0.45;
		uvec2 g = uvec2(gl_FragCoord.xy) ^ uvec2(uint(u_time * 71.41) * 7919u);
		g = g * 1664525u + 1013904223u; g ^= (g >> 16u);
		col += (float(g.x & 0xFFu) / 255.0 - 0.5) * 0.012;
	}

	outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;
function parseHex(hex) {
    const h = hex.replace('#', '');
    const f = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
    const n = parseInt(f, 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
function compile(gl, type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        console.error('[cosmic-marble]', gl.getShaderInfoLog(s));
        throw new Error('compile');
    }
    return s;
}
function CosmicMarbleHero(props) {
    const { size, input, reducedMotion, deepColor = '#1a3aa6', cloudColor = '#dee5ff', landColor = '#7a3a1a', atmosphereColor = '#5cb8ff', bgColor = '#04030d', planetSize = 0.8, rotateSpeed = 0.06, atmosphereStrength = 1, cloudFrequency = 1.6, starDensity = 1, centerX = 0, transparent = false, } = props;
    const content = useContent(props);
    useHeroReady(props);
    const canvasRef = React.useRef(null);
    const glRef = React.useRef(null);
    const programRef = React.useRef(null);
    const uRef = React.useRef({});
    React.useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas)
            return;
        const gl = canvas.getContext('webgl2', { antialias: false, alpha: true, premultipliedAlpha: false });
        if (!gl)
            return;
        glRef.current = gl;
        try {
            const prog = gl.createProgram();
            gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
            gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
            gl.linkProgram(prog);
            if (!gl.getProgramParameter(prog, gl.LINK_STATUS))
                throw new Error('link');
            programRef.current = prog;
            const buf = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, buf);
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
            const loc = gl.getAttribLocation(prog, 'a_position');
            gl.enableVertexAttribArray(loc);
            gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
            for (const n of ['u_resolution', 'u_time', 'u_input', 'u_inputActive', 'u_deep', 'u_cloud', 'u_land', 'u_atmosphere', 'u_bg', 'u_planetSize', 'u_rotateSpeed', 'u_atmStrength', 'u_cloudFreq', 'u_starDensity', 'u_centerX', 'u_transparent']) {
                uRef.current[n] = gl.getUniformLocation(prog, n);
            }
            gl.useProgram(prog);
        }
        catch { }
    }, []);
    React.useEffect(() => {
        const c = canvasRef.current, gl = glRef.current;
        if (!c || !gl)
            return;
        const dpr = Math.min(size.dpr, 2);
        const w = Math.max(1, Math.floor(size.width * dpr));
        const h = Math.max(1, Math.floor(size.height * dpr));
        if (c.width !== w)
            c.width = w;
        if (c.height !== h)
            c.height = h;
        gl.viewport(0, 0, w, h);
    }, [size.width, size.height, size.dpr]);
    const eff = reducedMotion ? 0 : rotateSpeed;
    useHeroAnimationFrame(props.rootRef, ({ elapsed }) => {
        const gl = glRef.current, prog = programRef.current, c = canvasRef.current;
        if (!gl || !prog || !c)
            return;
        const u = uRef.current;
        const [dR, dG, dB] = parseHex(deepColor);
        const [cR, cG, cB] = parseHex(cloudColor);
        const [lR, lG, lB] = parseHex(landColor);
        const [aR, aG, aB] = parseHex(atmosphereColor);
        const [bR, bG, bB] = parseHex(bgColor);
        gl.uniform2f(u.u_resolution, c.width, c.height);
        gl.uniform1f(u.u_time, elapsed);
        gl.uniform2f(u.u_input, input.x, input.y);
        gl.uniform1f(u.u_inputActive, input.active ? 1 : 0);
        gl.uniform3f(u.u_deep, dR, dG, dB);
        gl.uniform3f(u.u_cloud, cR, cG, cB);
        gl.uniform3f(u.u_land, lR, lG, lB);
        gl.uniform3f(u.u_atmosphere, aR, aG, aB);
        gl.uniform3f(u.u_bg, bR, bG, bB);
        gl.uniform1f(u.u_planetSize, planetSize);
        gl.uniform1f(u.u_rotateSpeed, eff);
        gl.uniform1f(u.u_atmStrength, atmosphereStrength);
        gl.uniform1f(u.u_cloudFreq, cloudFrequency);
        gl.uniform1f(u.u_starDensity, starDensity);
        gl.uniform1f(u.u_centerX, centerX);
        gl.uniform1f(u.u_transparent, transparent ? 1 : 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    });
    return (_jsxs(_Fragment, { children: [_jsx("crazygl-stage", { style: { background: transparent ? 'transparent' : bgColor }, children: _jsx("canvas", { ref: canvasRef, className: "crazygl-cosmic-canvas", "aria-hidden": "true" }) }), _jsx("crazygl-content", { children: content.node })] }));
}
export default function CosmicMarble(props) {
    return _jsx(CrazyGLWrapper, { hero: CosmicMarbleHero, metadata: metadata, ...props });
}
export { metadata };
