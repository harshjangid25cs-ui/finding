import { useEffect, useRef, type RefObject } from "react";

export interface CardSnapshotData {
  email: string;
  password: string;
  showPassword: boolean;
  isSoundEnabled: boolean;
  isLoading: boolean;
}

interface PaperCurlOverlayProps {
  cardRef: RefObject<HTMLDivElement | null>;
  snapshot: CardSnapshotData;
  /** When true (e.g., error or status banner visible), keep curl minimal so messages & buttons stay fully clear. */
  compact?: boolean;
}

const PAD = 56; // Bleed margin for lifted corner & wall shadow without overlapping footer controls
const CORNER_RAD = 22;
const PI = Math.PI;

const VERT_SRC = `
  attribute vec2 aPos;
  varying vec2 vUv;
  void main() {
    vUv = aPos * 0.5 + 0.5;
    gl_Position = vec4(aPos, 0.0, 1.0);
  }
`;

// Real-time 3D cylindrical page-curl shader (top-down orthographic projection onto a rolling cylinder)
const FRAG_SRC = `
  precision highp float;

  varying vec2 vUv;

  uniform sampler2D uCard;
  uniform vec2 uCanvasSize;
  uniform vec2 uCardSize;
  uniform float uPad;
  uniform float uRadius;
  uniform float uCurlPos;   // Cylinder contact axis distance from top-left along uNormal
  uniform vec2 uNormal;     // Unit vector pointing down-right (toward lifted corner)
  uniform vec2 uTangent;    // Unit vector along fold line
  uniform float uWavePhase;
  uniform float uWaveAmp;
  uniform float uStrength;  // 0 = completely flat, 1 = full curled shading/shadow
  uniform float uCardRad;

  // Signed distance to rounded rectangle [0, W] x [0, H]
  float cardSDF(vec2 p) {
    vec2 halfSize = uCardSize * 0.5;
    vec2 q = abs(p - halfSize) - (halfSize - vec2(uCardRad));
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - uCardRad;
  }

  float cardAlpha(vec2 p) {
    return 1.0 - smoothstep(-0.7, 0.9, cardSDF(p));
  }

  vec4 sampleCard(vec2 p) {
    vec2 uv = vec2(p.x / uCardSize.x, 1.0 - p.y / uCardSize.y);
    float a = cardAlpha(p);
    if (a <= 0.001) return vec4(0.0);
    vec4 col = texture2D(uCard, clamp(uv, 0.0, 1.0));
    return vec4(col.rgb, col.a * a);
  }

  // Exact cylinder contact line so flat HTML (d <= 0) and 3D WebGL roll (d >= 0) meet seamlessly
  float foldDist(vec2 p) {
    return dot(p, uNormal) - uCurlPos;
  }

  // Gentle organic cloth wave applied smoothly to the curled underside & billowing tail
  float clothWave(vec2 p) {
    float t = dot(p, uTangent);
    return sin(t * 0.017 + uWavePhase) * uWaveAmp
         + sin(t * 0.031 - uWavePhase * 0.7) * uWaveAmp * 0.35;
  }

  // Soft warm paper underside with subtle real-world ink bleed-through from the curled front card
  vec3 paperBackColor(vec3 frontRgb, float shade) {
    vec3 ivoryBack = vec3(0.968, 0.949, 0.916); // #F7F2EA warm stationery underside
    vec3 tint = mix(ivoryBack, frontRgb, 0.22); // Subtle ghosting of Sign In button / card ink
    return tint * shade;
  }

  void main() {
    // Pixel coordinate relative to card top-left corner (y grows downward)
    vec2 p = vec2(vUv.x * uCanvasSize.x - uPad, (1.0 - vUv.y) * uCanvasSize.y - uPad);
    float R = max(uRadius, 1.0);
    float d = foldDist(p);
    float tCoord = dot(p, uTangent);
    vec2 pPerp = uTangent * tCoord;
    float cLocal = dot(p, uNormal) - d;

    // Upper-left warm studio key light matching the login page lighting
    vec3 lightDir = normalize(vec3(-0.48, -0.58, 0.66));

    // ---- 1. Wide soft cast shadow on the cream wall from the lifted roll & tail ----
    vec2 wallShift = vec2(-22.0, -26.0) * (0.45 + 0.55 * uStrength);
    float wallShadow = 0.0;
    vec2 ps = p + wallShift;
    float ds = foldDist(ps);
    float ts = dot(ps, uTangent);
    vec2 psPerp = uTangent * ts;
    float cs = dot(ps, uNormal) - ds;

    // Sample shadow footprint of the rolled half and overturned tail
    if (ds <= R) {
      if (ds >= 0.0) {
        float ang = asin(clamp(ds / R, 0.0, 1.0));
        float s1 = cs + R * ang;
        float s2 = cs + R * (3.14159265 - ang);
        float a1 = cardAlpha(psPerp + uNormal * s1);
        float a2 = cardAlpha(psPerp + uNormal * s2);
        wallShadow = max(a1, a2) * (0.35 + 0.65 * smoothstep(0.0, R, ds));
      } else {
        float sTail = cs + R * 3.14159265 + (-ds);
        float aTail = cardAlpha(psPerp + uNormal * sTail);
        wallShadow = aTail * exp(ds / max(42.0, R * 1.45));
      }
    }
    // Also add soft ambient shadow near the lifted gap where the card corner used to sit
    float origArea = cardAlpha(p);
    if (d > -8.0 && origArea > 0.01) {
      float gapFade = smoothstep(-8.0, 26.0, d) * smoothstep(0.0, 18.0, d + 4.0);
      wallShadow = max(wallShadow, origArea * (1.0 - smoothstep(0.0, R * 2.2, d)) * 0.42 * gapFade);
    }

    vec4 outCol = vec4(0.0);
    // Warm umber shadow color (#332717) matching the cream wall palette
    float wallShadowAlpha = clamp(wallShadow * 0.24 * uStrength, 0.0, 0.34);
    if (wallShadowAlpha > 0.001) {
      // Only let wall shadow tint pixels outside the untouched flat HTML card region
      float outsideFlat = (d > 0.0) ? 1.0 : (1.0 - origArea);
      outCol = vec4(vec3(0.20, 0.15, 0.09), wallShadowAlpha * outsideFlat);
    }

    // ---- 2. Soft occlusion shadow cast onto the flat HTML card right beneath the flap ----
    if (d < 0.0 && origArea > 0.001) {
      vec2 psCard = p + vec2(-9.0, -11.0);
      float dsCard = foldDist(psCard);
      float sTailSh = uCurlPos + R * 3.14159265 + max(0.0, -dsCard);
      float tailHits = (dsCard <= R) ? cardAlpha(uTangent * dot(psCard, uTangent) + uNormal * sTailSh) : 0.0;
      float creaseAO = exp(d / max(18.0, R * 0.9)) * 0.28;
      float flapAO = tailHits * exp(d / max(32.0, R * 1.5)) * 0.24;
      float cardShadowAlpha = clamp(max(creaseAO, flapAO) * uStrength * origArea, 0.0, 0.36);
      vec3 shCol = vec3(0.18, 0.13, 0.08);
      outCol.rgb = mix(outCol.rgb, shCol, cardShadowAlpha);
      outCol.a = max(outCol.a, cardShadowAlpha);
    }

    // ---- 3. Front curved roll (0 <= d <= R, angle 0 -> 90 deg) ----
    if (d >= 0.0 && d <= R) {
      float alpha1 = asin(clamp(d / R, 0.0, 1.0));
      float s1 = cLocal + R * alpha1;
      vec4 frontSample = sampleCard(pPerp + uNormal * s1);
      if (frontSample.a > 0.01) {
        vec3 n3 = normalize(vec3(uNormal * sin(alpha1), cos(alpha1)));
        float diff = max(dot(n3, lightDir), 0.0);
        // Smooth cylindrical roll lighting: soft shadow near crest edge, bright highlight on curve
        float shade = 0.72 + 0.34 * diff + 0.06 * cos(alpha1 * 1.2);
        vec3 lit = clamp(frontSample.rgb * shade, 0.0, 1.0);
        outCol.rgb = mix(outCol.rgb, lit, frontSample.a);
        outCol.a = max(outCol.a, frontSample.a);
      }
    }

    // ---- 4. Underside curved back of cylinder (0 <= d <= R, angle 90 -> 180 deg) ----
    if (d >= 0.0 && d <= R) {
      float beta = 3.14159265 - asin(clamp(d / R, 0.0, 1.0));
      float s2 = cLocal + R * beta + clothWave(p) * (1.0 - smoothstep(0.0, R, d));
      vec4 backSample = sampleCard(pPerp + uNormal * s2);
      if (backSample.a > 0.01) {
        // Outward normal on underside of cylinder facing viewer + upper-left light
        vec3 n3 = normalize(vec3(uNormal * sin(beta), -cos(beta)));
        float diff = max(dot(n3, lightDir), 0.0);
        float spec = pow(max(dot(reflect(-lightDir, n3), vec3(0.0, 0.0, 1.0)), 0.0001), 10.0);
        float rollCrest = sin(beta);
        float shade = 0.74 + 0.28 * diff + 0.14 * spec - 0.1 * (1.0 - rollCrest);
        vec3 backLit = clamp(paperBackColor(backSample.rgb, shade), 0.0, 1.0);
        outCol.rgb = mix(outCol.rgb, backLit, backSample.a);
        outCol.a = max(outCol.a, backSample.a);
      }
    }

    // ---- 5. Overturned flat/billowing cloth tail floating past 180 deg (d < 0) ----
    if (d < 0.0) {
      float tailDist = -d;
      float sTail = cLocal + R * 3.14159265 + tailDist;
      vec4 tailSample = sampleCard(pPerp + uNormal * sTail);
      if (tailSample.a > 0.01) {
        // Subtle gentle secondary cloth ripple on the lifted flap
        float tipRipple = sin(tailDist * 0.04 + uWavePhase * 1.1) * 0.055 + clothWave(p) * 0.012;
        vec3 nTail = normalize(vec3(uNormal * (0.18 + tipRipple), 0.96));
        float diff = max(dot(nTail, lightDir), 0.0);
        float spec = pow(max(dot(reflect(-lightDir, nTail), vec3(0.0, 0.0, 1.0)), 0.0001), 8.0);
        // Smooth luminous edge glow toward the lifted corner tip
        float edgeLift = smoothstep(0.0, 95.0, tailDist) * 0.08;
        float shade = 0.78 + 0.24 * diff + 0.1 * spec + edgeLift;
        vec3 tailLit = clamp(paperBackColor(tailSample.rgb, shade), 0.0, 1.0);
        outCol.rgb = mix(outCol.rgb, tailLit, tailSample.a);
        outCol.a = max(outCol.a, tailSample.a);
      }
    }

    gl_FragColor = outCol;
  }
`;

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

// Draws a crisp retina snapshot of the login card matching Login.tsx layout & colors
function paintCardSnapshot(
  canvas: HTMLCanvasElement,
  W: number,
  H: number,
  data: CardSnapshotData
) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.max(2, Math.round(W * dpr));
  canvas.height = Math.max(2, Math.round(H * dpr));
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, W, H);

  // White card body
  drawRoundedRect(ctx, 0, 0, W, H, CORNER_RAD);
  ctx.fillStyle = "#FFFFFF";
  ctx.fill();
  ctx.strokeStyle = "rgba(242, 236, 226, 0.85)";
  ctx.lineWidth = 1;
  ctx.stroke();

  // Matte brass thumbtack in top-left corner margin
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(18.4, 20.2, 5.5, 5.1, 0, 0, PI * 2);
  ctx.fillStyle = "rgba(46, 37, 22, 0.28)";
  ctx.fill();
  const pinGrad = ctx.createRadialGradient(15.5, 15.5, 0.5, 17.5, 17.5, 6);
  pinGrad.addColorStop(0, "#948356");
  pinGrad.addColorStop(0.58, "#75663E");
  pinGrad.addColorStop(1, "#524628");
  ctx.beginPath();
  ctx.arc(17.5, 17.5, 5.5, 0, PI * 2);
  ctx.fillStyle = pinGrad;
  ctx.fill();
  ctx.restore();

  const padX = 22;
  const innerW = W - padX * 2;
  const boxH = 92;

  // --- Campus Email box ---
  const emailY = 30;
  drawRoundedRect(ctx, padX, emailY, innerW, boxH, 18);
  ctx.fillStyle = "#F4EFE7";
  ctx.fill();
  ctx.strokeStyle = "#CEC3B5";
  ctx.lineWidth = 1;
  ctx.stroke();

  // Speaker toggle circle top-right
  const spX = padX + innerW - 27;
  const spY = emailY + 27;
  ctx.beginPath();
  ctx.arc(spX, spY, 14, 0, PI * 2);
  ctx.fillStyle = data.isSoundEnabled ? "#D8CCB9" : "#E7DFD3";
  ctx.fill();
  ctx.strokeStyle = "#4C4133";
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(spX - 5, spY - 2);
  ctx.lineTo(spX - 2, spY - 2);
  ctx.lineTo(spX + 1.5, spY - 5);
  ctx.lineTo(spX + 1.5, spY + 5);
  ctx.lineTo(spX - 2, spY + 2);
  ctx.lineTo(spX - 5, spY + 2);
  ctx.closePath();
  ctx.stroke();
  if (!data.isSoundEnabled) {
    ctx.beginPath();
    ctx.moveTo(spX + 4, spY - 3);
    ctx.lineTo(spX + 7.5, spY + 3);
    ctx.moveTo(spX + 7.5, spY - 3);
    ctx.lineTo(spX + 4, spY + 3);
    ctx.stroke();
  }

  // Email label
  ctx.fillStyle = "#383024";
  ctx.font = "600 11px Manrope, sans-serif";
  ctx.strokeStyle = "#4E4335";
  ctx.lineWidth = 1.3;
  drawRoundedRect(ctx, padX + 18, emailY + 23, 13, 10, 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(padX + 18.5, emailY + 24.5);
  ctx.lineTo(padX + 24.5, emailY + 29);
  ctx.lineTo(padX + 30.5, emailY + 24.5);
  ctx.stroke();
  ctx.fillText("CAMPUS EMAIL ADDRESS", padX + 37, emailY + 32);

  // Email value / placeholder
  ctx.font = "400 16px Manrope, sans-serif";
  ctx.fillStyle = data.email ? "#3A3227" : "#827564";
  ctx.fillText(
    (data.email || "e.g. yourname@college.edu").slice(0, 32),
    padX + 18,
    emailY + 64
  );

  // --- Password box ---
  const pwY = emailY + boxH + 14;
  drawRoundedRect(ctx, padX, pwY, innerW, boxH, 18);
  ctx.fillStyle = "#F4EFE7";
  ctx.fill();
  ctx.strokeStyle = "#CEC3B5";
  ctx.lineWidth = 1;
  ctx.stroke();

  // Lock icon + label
  ctx.strokeStyle = "#4E4335";
  ctx.lineWidth = 1.3;
  drawRoundedRect(ctx, padX + 19, pwY + 26.5, 10, 7.5, 1.8);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(padX + 24, pwY + 26.5, 3.2, PI, 0);
  ctx.stroke();
  ctx.fillStyle = "#383024";
  ctx.font = "600 11px Manrope, sans-serif";
  ctx.fillText("PASSWORD", padX + 37, pwY + 33);

  // Password value / placeholder
  ctx.font = "400 16px Manrope, sans-serif";
  ctx.fillStyle = data.password ? "#3A3227" : "#827564";
  const pwDisplay = data.password
    ? data.showPassword
      ? data.password.slice(0, 26)
      : "•".repeat(Math.min(20, data.password.length))
    : "Enter your password";
  ctx.fillText(pwDisplay, padX + 18, pwY + 64);

  // Eye icon
  const eyeX = padX + innerW - 26;
  const eyeY = pwY + 54;
  ctx.strokeStyle = "#695D4D";
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(eyeX - 8, eyeY);
  ctx.quadraticCurveTo(eyeX, eyeY - 6.5, eyeX + 8, eyeY);
  ctx.quadraticCurveTo(eyeX, eyeY + 6.5, eyeX - 8, eyeY);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(eyeX, eyeY, 2.3, 0, PI * 2);
  ctx.stroke();

  // --- Forgot password? ---
  const forgotY = pwY + boxH + 22;
  ctx.fillStyle = "#645848";
  ctx.font = "500 12.5px Manrope, sans-serif";
  const forgotText = "Forgot password?";
  const fw = ctx.measureText(forgotText).width;
  const fx = padX + innerW - 4 - fw;
  ctx.fillText(forgotText, fx, forgotY);
  ctx.beginPath();
  ctx.moveTo(fx, forgotY + 2.5);
  ctx.lineTo(fx + fw, forgotY + 2.5);
  ctx.strokeStyle = "#645848";
  ctx.lineWidth = 1;
  ctx.stroke();

  // --- Sign In -> pill button ---
  const btnH = 58;
  const btnY = H - 32 - btnH;
  drawRoundedRect(ctx, padX, btnY, innerW, btnH, btnH / 2);
  ctx.fillStyle = "#524634";
  ctx.fill();

  ctx.fillStyle = "#FFFFFF";
  ctx.font = "500 17.5px Manrope, sans-serif";
  const btnLabel = data.isLoading ? "Signing In..." : "Sign In";
  const bw = ctx.measureText(btnLabel).width;
  const textX = padX + innerW * 0.5 - bw * 0.5 - (data.isLoading ? 0 : 12);
  ctx.fillText(btnLabel, textX, btnY + btnH * 0.5 + 6);
  if (!data.isLoading) {
    const ax = textX + bw + 11;
    const ay = btnY + btnH * 0.5 + 0.5;
    ctx.strokeStyle = "#FFFFFF";
    ctx.lineWidth = 1.9;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(ax + 14, ay);
    ctx.moveTo(ax + 9, ay - 5);
    ctx.lineTo(ax + 14, ay);
    ctx.lineTo(ax + 9, ay + 5);
    ctx.stroke();
  }

  ctx.restore();
}

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  source: string
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    if (import.meta.env.DEV) {
      console.error("PaperCurlOverlay shader error:", gl.getShaderInfoLog(shader));
    }
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export function PaperCurlOverlay({ cardRef, snapshot, compact = false }: PaperCurlOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const snapshotRef = useRef<CardSnapshotData>(snapshot);
  const compactRef = useRef(compact);
  const needsTextureRefreshRef = useRef(true);
  snapshotRef.current = snapshot;
  compactRef.current = compact;

  useEffect(() => {
    needsTextureRefreshRef.current = true;
  }, [
    snapshot.email,
    snapshot.password,
    snapshot.showPassword,
    snapshot.isSoundEnabled,
    snapshot.isLoading,
  ]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const cardEl = cardRef.current;
    if (!canvas || !cardEl) return;

    const gl = canvas.getContext("webgl", {
      alpha: true,
      antialias: true,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
    });
    if (!gl) return;

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) return;

    const prog = gl.createProgram();
    if (!prog) return;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW
    );
    const aPos = gl.getAttribLocation(prog, "aPos");
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    const offscreen = document.createElement("canvas");

    const uCard = gl.getUniformLocation(prog, "uCard");
    const uCanvasSize = gl.getUniformLocation(prog, "uCanvasSize");
    const uCardSize = gl.getUniformLocation(prog, "uCardSize");
    const uPad = gl.getUniformLocation(prog, "uPad");
    const uRadius = gl.getUniformLocation(prog, "uRadius");
    const uCurlPos = gl.getUniformLocation(prog, "uCurlPos");
    const uNormal = gl.getUniformLocation(prog, "uNormal");
    const uTangent = gl.getUniformLocation(prog, "uTangent");
    const uWavePhase = gl.getUniformLocation(prog, "uWavePhase");
    const uWaveAmp = gl.getUniformLocation(prog, "uWaveAmp");
    const uStrength = gl.getUniformLocation(prog, "uStrength");
    const uCardRad = gl.getUniformLocation(prog, "uCardRad");

    gl.uniform1i(uCard, 0);
    gl.uniform1f(uPad, PAD);
    gl.uniform1f(uCardRad, CORNER_RAD);

    let W = cardEl.offsetWidth || 372;
    let H = cardEl.offsetHeight || 368;
    const syncSize = () => {
      W = cardEl.offsetWidth || 372;
      H = cardEl.offsetHeight || 368;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const cw = W + PAD * 2;
      const ch = H + PAD * 2;
      canvas.width = Math.max(2, Math.round(cw * dpr));
      canvas.height = Math.max(2, Math.round(ch * dpr));
      canvas.style.width = `${cw}px`;
      canvas.style.height = `${ch}px`;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(uCanvasSize, cw, ch);
      gl.uniform2f(uCardSize, W, H);
      needsTextureRefreshRef.current = true;
    };
    syncSize();

    const resizeObserver =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncSize) : null;
    resizeObserver?.observe(cardEl);

    const mediaQuery =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    let reducedMotion = Boolean(mediaQuery?.matches);
    const onMotionChange = (e: MediaQueryListEvent) => {
      reducedMotion = e.matches;
    };
    mediaQuery?.addEventListener?.("change", onMotionChange);

    // Slow, dreamy copy of the video wave choreography (~13.5s continuous floating loop):
    // always alive and visibly floating smoothly from the very first frame
    const LOOP_DURATION = 13.5;
    const KEYFRAMES: Array<[number, number]> = [
      [0.0, 0.16],
      [0.14, 0.5],
      [0.26, 0.94],
      [0.4, 0.44],
      [0.52, 0.16],
      [0.64, 0.54],
      [0.76, 0.88],
      [0.88, 0.36],
      [1.0, 0.16],
    ];

    const sampleCurve = (phase: number): number => {
      for (let i = 0; i < KEYFRAMES.length - 1; i++) {
        const [t0, v0] = KEYFRAMES[i];
        const [t1, v1] = KEYFRAMES[i + 1];
        if (phase >= t0 && phase <= t1) {
          const u = (phase - t0) / Math.max(0.0001, t1 - t0);
          const s = u * u * (3 - 2 * u);
          return v0 + (v1 - v0) * s;
        }
      }
      return 0.16;
    };

    const uploadCardTexture = () => {
      paintCardSnapshot(offscreen, W, H, snapshotRef.current);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, offscreen);
      needsTextureRefreshRef.current = false;
    };

    let rafId = 0;
    let lastTs = performance.now();
    // Start mid-swell so the 3D floating curl is immediately visible on load
    let elapsed = LOOP_DURATION * 0.12;
    let curl = 0.42;

    // Build exact clip polygon keeping the untouched HTML region razor-sharp behind the roll
    const updateHtmlClip = (nx: number, ny: number, cPos: number) => {
      // Intersect half-plane dot(p, n) <= cPos with card bounds [0, W] x [0, H]
      const corners: Array<[number, number]> = [
        [0, 0],
        [W, 0],
        [W, H],
        [0, H],
      ];
      const poly: Array<[number, number]> = [];
      const evalD = (x: number, y: number) => x * nx + y * ny - cPos;
      for (let i = 0; i < 4; i++) {
        const [x1, y1] = corners[i];
        const [x2, y2] = corners[(i + 1) % 4];
        const d1 = evalD(x1, y1);
        const d2 = evalD(x2, y2);
        if (d1 <= 0) poly.push([x1, y1]);
        if ((d1 <= 0 && d2 > 0) || (d1 > 0 && d2 <= 0)) {
          const frac = d1 / (d1 - d2);
          poly.push([x1 + (x2 - x1) * frac, y1 + (y2 - y1) * frac]);
        }
      }
      if (poly.length < 3) {
        cardEl.style.clipPath = "none";
        return;
      }
      const pts = poly.map(([x, y]) => `${x.toFixed(1)}px ${y.toFixed(1)}px`).join(", ");
      cardEl.style.clipPath = `polygon(${pts})`;
    };

    const renderFrame = (ts: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
      lastTs = ts;
      elapsed += dt;

      if (needsTextureRefreshRef.current) {
        uploadCardTexture();
      }

      const phase = (elapsed % LOOP_DURATION) / LOOP_DURATION;
      const targetCurl = sampleCurve(phase);
      curl += (targetCurl - curl) * (1 - Math.exp(-dt * 4.5));

      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);

      // Always keep the 3D cylindrical float alive (even when reduced-motion is set on Windows)
      const angle = ((38.5 + Math.sin(elapsed * 0.72) * 3.8) * PI) / 180;
      const nx = Math.cos(angle);
      const ny = Math.sin(angle);
      const tx = -ny;
      const ty = nx;

      const sMax = W * nx + H * ny;
      // Keep the curl decorative in the bottom-right corner so Turnstile, error banner, and Sign In stay clear
      const maxSpanRatio = compactRef.current ? 0.14 : 0.25;
      const peelSpan = sMax * (0.04 + curl * maxSpanRatio);
      const cPos = sMax - peelSpan;
      const cylRadius = compactRef.current ? 14 + curl * 12 : 16 + curl * 20;
      const waveAmp = compactRef.current ? curl * 1.8 : curl * 3.8;

      // Clip flat HTML card right at the cylinder contact axis so zero flat corner pokes through
      updateHtmlClip(nx, ny, cPos + 0.5);

      gl.uniform1f(uRadius, cylRadius);
      gl.uniform1f(uCurlPos, cPos);
      gl.uniform2f(uNormal, nx, ny);
      gl.uniform2f(uTangent, tx, ty);
      gl.uniform1f(uWavePhase, elapsed * 1.1);
      gl.uniform1f(uWaveAmp, waveAmp);
      gl.uniform1f(uStrength, Math.min(1, 0.22 + curl * 1.05));

      gl.drawArrays(gl.TRIANGLES, 0, 6);

      // Keep variable referenced cleanly for future tweaks
      void reducedMotion;

      rafId = window.requestAnimationFrame(renderFrame);
    };

    uploadCardTexture();
    rafId = window.requestAnimationFrame(renderFrame);

    return () => {
      window.cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      mediaQuery?.removeEventListener?.("change", onMotionChange);
      cardEl.style.clipPath = "none";
      gl.deleteTexture(texture);
      gl.deleteBuffer(buf);
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    };
  }, [cardRef]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      style={{ top: -PAD, left: -PAD }}
      className="pointer-events-none absolute z-30 will-change-transform"
    />
  );
}
