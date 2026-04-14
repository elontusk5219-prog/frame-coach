// === FrameCoach App ===

// --- State ---
const state = {
  stream: null,
  facingMode: 'environment',
  zoom: 1,           // 1 or 2
  aiRequestCount: 0,
  isAnalyzing: false,
  bubbleTimer: null,
  // F2: Style mode
  styleMode: localStorage.getItem('fc_style') || 'korean', // 'original' | 'korean'
  // F4: AR overlay data from AI
  arOverlay: null, // { frameX, frameY, frameW, frameH, poseType, poseAngle }
  arFadeStart: 0,
};

// --- Performance ---
let frameCount = 0;
let fpsDisplay = 0;
let lowFpsCount = 0;
let filterQuality = 'full'; // 'full' | 'half' — half = process every other pixel

setInterval(() => {
  fpsDisplay = frameCount;
  frameCount = 0;
  // If FPS is low, switch to half-res filtering (still visible, just faster)
  if (fpsDisplay < 15) {
    lowFpsCount++;
    if (lowFpsCount >= 2 && filterQuality === 'full') {
      console.warn(`FPS: ${fpsDisplay} — switching to half-res filter`);
      filterQuality = 'half';
    }
  } else {
    lowFpsCount = 0;
  }
}, 1000);

// --- DOM refs ---
const $ = id => document.getElementById(id);
const video = $('video');
const canvas = $('viewfinder');
const ctx = canvas.getContext('2d', { willReadFrequently: true });
const arCanvas = $('ar-overlay');
const arCtx = arCanvas.getContext('2d');
const permissionScreen = $('permission-screen');
const cameraUI = $('camera-ui');
const aiBubble = $('ai-bubble');
const aiBubbleText = $('ai-bubble-text');
const aiBtn = $('ai-btn');
const shutterBtn = $('shutter-btn');
const flipBtn = $('flip-btn');
const zoomBtn = $('zoom-btn');
const zoomLabel = $('zoom-label');
const flash = $('flash');
const toast = $('toast');
const retryBtn = $('retry-permission');
const styleName = $('style-name');
const styleSwitcher = $('style-switcher');

// --- Camera ---
async function initCamera() {
  try {
    if (state.stream) {
      state.stream.getTracks().forEach(t => t.stop());
    }
    state.stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: state.facingMode,
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
      audio: false,
    });
    video.srcObject = state.stream;
    await video.play();
    permissionScreen.classList.add('hidden');
    cameraUI.classList.remove('hidden');
    resizeCanvas();
    renderLoop();
  } catch (err) {
    console.error('Camera error:', err);
    permissionScreen.classList.remove('hidden');
    cameraUI.classList.add('hidden');
  }
}

function resizeCanvas() {
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  arCanvas.width = window.innerWidth;
  arCanvas.height = window.innerHeight;
}

window.addEventListener('resize', resizeCanvas);

// --- F2: Style Switching ---
function setStyle(mode, showFeedback) {
  state.styleMode = mode;
  localStorage.setItem('fc_style', mode);
  // Update UI
  document.querySelectorAll('.style-option').forEach(el => {
    el.classList.toggle('active', el.dataset.style === mode);
  });
  if (mode === 'korean') {
    styleName.textContent = '✨ 韩女氛围感';
    styleName.style.color = '#E94560';
  } else {
    styleName.textContent = '📷 原相机';
    styleName.style.color = '#fff';
  }
  // Transition flash when switching
  if (showFeedback) {
    canvas.style.transition = 'opacity 0.15s';
    canvas.style.opacity = '0.5';
    setTimeout(() => {
      canvas.style.opacity = '1';
      setTimeout(() => { canvas.style.transition = ''; }, 150);
    }, 100);
    showToast(mode === 'korean' ? '✨ 韩女氛围感' : '📷 原相机');
  }
}

// Swipe gesture on style switcher area
let touchStartX = 0;
let touchStartY = 0;
document.addEventListener('touchstart', e => {
  touchStartX = e.touches[0].clientX;
  touchStartY = e.touches[0].clientY;
}, { passive: true });

document.addEventListener('touchend', e => {
  const dx = e.changedTouches[0].clientX - touchStartX;
  const dy = e.changedTouches[0].clientY - touchStartY;
  // Only trigger horizontal swipe (not vertical scroll)
  if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
    if (dx < 0 && state.styleMode === 'original') {
      setStyle('korean', true);
    } else if (dx > 0 && state.styleMode === 'korean') {
      setStyle('original', true);
    }
  }
});

// Tap on style options
document.querySelectorAll('.style-option').forEach(el => {
  el.addEventListener('click', () => setStyle(el.dataset.style, true));
});

// --- Filter: 韩女氛围感 ---
// 全部用像素操作实现，不依赖 ctx.filter（iOS Safari 兼容性差）
// 包含：提亮、降对比、加饱和、冷色温、粉色调、高光水光、阴影通透

function applyKoreanFilter(imageData) {
  // Apple Photos 调整范围是 -100 ~ +100，PRD 数值都很小
  // 换算原则：Apple +100 ≈ 极端效果，+13 只是轻微调整
  //
  // PRD 参数：曝光+13, 亮度+10, 对比度-10, 鲜明度+17,
  //          色温-15, 色调+18, 高光+7, 阴影+10
  const d = imageData.data;
  const len = d.length;
  for (let i = 0; i < len; i += 4) {
    let r = d[i], g = d[i + 1], b = d[i + 2];

    // === 曝光+13 → Apple +100≈2EV(4x), +13≈1.065x ===
    // === 亮度+10 → +100≈1.5x midtone, +10≈1.03x ===
    // 合计约 1.09
    r = r * 1.09;
    g = g * 1.09;
    b = b * 1.09;

    // === 对比度 -10 → +100≈2x, -10≈0.97 ===
    r = (r - 128) * 0.97 + 128;
    g = (g - 128) * 0.97 + 128;
    b = (b - 128) * 0.97 + 128;

    // === 鲜明度(Vibrance) +17 → 选择性饱和，弱色更多 ===
    // Apple vibrance +100≈1.5x selective, +17≈1.06x
    const gray = 0.299 * r + 0.587 * g + 0.114 * b;
    // Vibrance: boost less-saturated pixels more
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
    const vibStr = 1.06 + (1 - sat) * 0.04; // low-sat pixels get more boost
    r = gray + (r - gray) * vibStr;
    g = gray + (g - gray) * vibStr;
    b = gray + (b - gray) * vibStr;

    // === 色温 -15 → Apple -100 ≈ full blue shift (~B+50,R-30) ===
    // -15/100 → R-4.5≈-4, B+7.5≈+8
    r = r - 4;
    b = b + 8;

    // === 色调 +18 → Apple +100 ≈ full pink (R+30,G-20) ===
    // +18/100 → R+5, G-4
    r = r + 5;
    g = g - 4;

    // === 高光 +7 → very subtle, lum>180 区域 ===
    // Apple +100 ≈ +60 boost, +7 ≈ +4
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    if (lum > 180) { r += 4; g += 4; b += 4; }

    // === 阴影 +10 → lum<80 区域 ===
    // Apple +100 ≈ +80 boost, +10 ≈ +8
    if (lum < 80) { r += 5; g += 5; b += 5; }

    // Clamp
    d[i]     = r < 0 ? 0 : r > 255 ? 255 : r;
    d[i + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
    d[i + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
  }
  return imageData;
}

// --- F4: AR Overlay Rendering ---
// Pose silhouette paths (simplified SVG-like)
const POSE_SILHOUETTES = {
  standing: drawStandingSilhouette,
  sitting: drawSittingSilhouette,
  leaning: drawLeaningSilhouette,
};

function drawStandingSilhouette(ctx, cx, cy, h, angle) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((angle || 0) * Math.PI / 180);
  const s = h / 200; // scale factor
  ctx.scale(s, s);

  // Head
  ctx.beginPath();
  ctx.arc(0, -75, 14, 0, Math.PI * 2);
  ctx.fill();

  // Neck
  ctx.fillRect(-3, -61, 6, 8);

  // Body (torso)
  ctx.beginPath();
  ctx.moveTo(-18, -53);
  ctx.lineTo(18, -53);
  ctx.lineTo(14, 10);
  ctx.lineTo(-14, 10);
  ctx.closePath();
  ctx.fill();

  // Left arm (slightly away)
  ctx.beginPath();
  ctx.moveTo(-18, -50);
  ctx.quadraticCurveTo(-35, -20, -28, 5);
  ctx.lineTo(-22, 5);
  ctx.quadraticCurveTo(-29, -18, -12, -48);
  ctx.closePath();
  ctx.fill();

  // Right arm (hand on hip)
  ctx.beginPath();
  ctx.moveTo(18, -50);
  ctx.quadraticCurveTo(38, -25, 22, 0);
  ctx.lineTo(18, -2);
  ctx.quadraticCurveTo(32, -23, 12, -48);
  ctx.closePath();
  ctx.fill();

  // Left leg
  ctx.beginPath();
  ctx.moveTo(-12, 10);
  ctx.lineTo(-16, 80);
  ctx.lineTo(-8, 80);
  ctx.lineTo(-4, 10);
  ctx.closePath();
  ctx.fill();

  // Right leg (slightly crossed)
  ctx.beginPath();
  ctx.moveTo(4, 10);
  ctx.lineTo(10, 80);
  ctx.lineTo(18, 80);
  ctx.lineTo(12, 10);
  ctx.closePath();
  ctx.fill();

  // Feet
  ctx.fillRect(-20, 78, 14, 5);
  ctx.fillRect(8, 78, 14, 5);

  ctx.restore();
}

function drawSittingSilhouette(ctx, cx, cy, h, angle) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((angle || 0) * Math.PI / 180);
  const s = h / 160;
  ctx.scale(s, s);

  // Head
  ctx.beginPath();
  ctx.arc(0, -55, 14, 0, Math.PI * 2);
  ctx.fill();

  // Neck
  ctx.fillRect(-3, -41, 6, 8);

  // Body
  ctx.beginPath();
  ctx.moveTo(-18, -33);
  ctx.lineTo(18, -33);
  ctx.lineTo(14, 20);
  ctx.lineTo(-14, 20);
  ctx.closePath();
  ctx.fill();

  // Arms (resting on knees)
  ctx.beginPath();
  ctx.moveTo(-18, -30);
  ctx.quadraticCurveTo(-30, -5, -20, 30);
  ctx.lineTo(-14, 28);
  ctx.quadraticCurveTo(-24, -3, -12, -28);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(18, -30);
  ctx.quadraticCurveTo(30, -5, 20, 30);
  ctx.lineTo(14, 28);
  ctx.quadraticCurveTo(24, -3, 12, -28);
  ctx.closePath();
  ctx.fill();

  // Thighs (horizontal)
  ctx.beginPath();
  ctx.moveTo(-14, 18);
  ctx.lineTo(-30, 35);
  ctx.lineTo(-26, 42);
  ctx.lineTo(-8, 26);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(14, 18);
  ctx.lineTo(30, 35);
  ctx.lineTo(26, 42);
  ctx.lineTo(8, 26);
  ctx.closePath();
  ctx.fill();

  // Lower legs (hanging down)
  ctx.fillRect(-32, 35, 8, 30);
  ctx.fillRect(24, 35, 8, 30);

  ctx.restore();
}

function drawLeaningSilhouette(ctx, cx, cy, h, angle) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(((angle || -8)) * Math.PI / 180);
  const s = h / 200;
  ctx.scale(s, s);

  // Head (tilted)
  ctx.beginPath();
  ctx.arc(3, -75, 14, 0, Math.PI * 2);
  ctx.fill();

  // Neck
  ctx.fillRect(-1, -61, 6, 8);

  // Body (slight lean)
  ctx.beginPath();
  ctx.moveTo(-16, -53);
  ctx.lineTo(20, -53);
  ctx.lineTo(16, 10);
  ctx.lineTo(-12, 10);
  ctx.closePath();
  ctx.fill();

  // Left arm (leaning on something)
  ctx.beginPath();
  ctx.moveTo(-16, -48);
  ctx.quadraticCurveTo(-40, -30, -35, -10);
  ctx.lineTo(-29, -12);
  ctx.quadraticCurveTo(-34, -28, -10, -46);
  ctx.closePath();
  ctx.fill();

  // Right arm (relaxed)
  ctx.beginPath();
  ctx.moveTo(20, -48);
  ctx.quadraticCurveTo(32, -20, 24, 8);
  ctx.lineTo(18, 6);
  ctx.quadraticCurveTo(26, -18, 14, -46);
  ctx.closePath();
  ctx.fill();

  // Legs (one crossed)
  ctx.beginPath();
  ctx.moveTo(-10, 10);
  ctx.lineTo(-18, 80);
  ctx.lineTo(-10, 80);
  ctx.lineTo(-2, 10);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(6, 10);
  ctx.lineTo(16, 78);
  ctx.lineTo(24, 80);
  ctx.lineTo(14, 10);
  ctx.closePath();
  ctx.fill();

  // Feet
  ctx.fillRect(-22, 78, 14, 5);
  ctx.fillRect(14, 78, 14, 5);

  ctx.restore();
}

function renderAROverlay() {
  arCtx.clearRect(0, 0, arCanvas.width, arCanvas.height);

  if (!state.arOverlay) return;

  const { frameX, frameY, frameW, frameH, poseType, poseAngle } = state.arOverlay;
  const cw = arCanvas.width;
  const ch = arCanvas.height;

  // Calculate fade (3 seconds after AI response)
  const now = Date.now();
  const elapsed = now - state.arFadeStart;
  let alpha = 1;
  if (elapsed > 5000) {
    // Start fading after 5s, fully gone at 8s
    alpha = Math.max(0, 1 - (elapsed - 5000) / 3000);
  }
  if (alpha <= 0) {
    state.arOverlay = null;
    return;
  }

  // --- Composition Reference Frame ---
  // Convert normalized coords to pixels
  const fx = frameX * cw;
  const fy = frameY * ch;
  const fw = frameW * cw;
  const fh = frameH * ch;

  // Draw guide frame with animated dashes
  arCtx.save();
  arCtx.globalAlpha = alpha * 0.6;
  arCtx.strokeStyle = '#10b981';
  arCtx.lineWidth = 2;
  arCtx.setLineDash([10, 6]);
  arCtx.lineDashOffset = -(now / 50) % 16; // animated dashes

  // Rounded rectangle
  const r = 12;
  arCtx.beginPath();
  arCtx.moveTo(fx + r, fy);
  arCtx.lineTo(fx + fw - r, fy);
  arCtx.arcTo(fx + fw, fy, fx + fw, fy + r, r);
  arCtx.lineTo(fx + fw, fy + fh - r);
  arCtx.arcTo(fx + fw, fy + fh, fx + fw - r, fy + fh, r);
  arCtx.lineTo(fx + r, fy + fh);
  arCtx.arcTo(fx, fy + fh, fx, fy + fh - r, r);
  arCtx.lineTo(fx, fy + r);
  arCtx.arcTo(fx, fy, fx + r, fy, r);
  arCtx.closePath();
  arCtx.stroke();

  // Corner markers (solid, more visible)
  arCtx.setLineDash([]);
  arCtx.lineWidth = 3;
  arCtx.strokeStyle = '#10b981';
  arCtx.globalAlpha = alpha * 0.8;
  const cornerLen = 20;
  // Top-left
  arCtx.beginPath();
  arCtx.moveTo(fx, fy + cornerLen); arCtx.lineTo(fx, fy); arCtx.lineTo(fx + cornerLen, fy);
  arCtx.stroke();
  // Top-right
  arCtx.beginPath();
  arCtx.moveTo(fx + fw - cornerLen, fy); arCtx.lineTo(fx + fw, fy); arCtx.lineTo(fx + fw, fy + cornerLen);
  arCtx.stroke();
  // Bottom-left
  arCtx.beginPath();
  arCtx.moveTo(fx, fy + fh - cornerLen); arCtx.lineTo(fx, fy + fh); arCtx.lineTo(fx + cornerLen, fy + fh);
  arCtx.stroke();
  // Bottom-right
  arCtx.beginPath();
  arCtx.moveTo(fx + fw - cornerLen, fy + fh); arCtx.lineTo(fx + fw, fy + fh); arCtx.lineTo(fx + fw, fy + fh - cornerLen);
  arCtx.stroke();

  // --- Pose Silhouette ---
  const drawFn = POSE_SILHOUETTES[poseType] || POSE_SILHOUETTES.standing;
  const silCx = fx + fw / 2;
  const silCy = fy + fh * 0.45; // center silhouette in upper portion of frame
  const silH = fh * 0.85;

  arCtx.globalAlpha = alpha * 0.25;
  arCtx.fillStyle = '#a78bfa'; // soft purple
  drawFn(arCtx, silCx, silCy, silH, poseAngle || 0);

  // Small label at top of frame
  arCtx.globalAlpha = alpha * 0.5;
  arCtx.font = '11px -apple-system, sans-serif';
  arCtx.fillStyle = '#10b981';
  arCtx.textAlign = 'center';
  arCtx.fillText('站这里 ↓', fx + fw / 2, fy - 8);

  arCtx.restore();
}

// --- Render Loop ---
let lastFrameTime = 0;
const TARGET_FPS = 30;
const FRAME_INTERVAL = 1000 / TARGET_FPS;

function renderLoop(timestamp) {
  requestAnimationFrame(renderLoop);
  if (timestamp - lastFrameTime < FRAME_INTERVAL) return;
  lastFrameTime = timestamp;

  if (!video.videoWidth) return;

  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const cw = canvas.width;
  const ch = canvas.height;

  // Calculate crop for zoom + cover fit
  let sx = 0, sy = 0, sw = vw, sh = vh;
  if (state.zoom === 2) {
    sx = vw * 0.25;
    sy = vh * 0.25;
    sw = vw * 0.5;
    sh = vh * 0.5;
  }

  const srcAspect = sw / sh;
  const dstAspect = cw / ch;
  let dx = 0, dy = 0, dw = cw, dh = ch;
  if (srcAspect > dstAspect) {
    const scale = ch / sh;
    dw = sw * scale;
    dx = (cw - dw) / 2;
  } else {
    const scale = cw / sw;
    dh = sh * scale;
    dy = (ch - dh) / 2;
  }

  // Draw video frame (no ctx.filter — not reliable on iOS Safari)
  ctx.drawImage(video, sx, sy, sw, sh, dx, dy, dw, dh);

  // F2: Apply 韩女氛围感 filter via pixel manipulation
  if (state.styleMode === 'korean') {
    if (filterQuality === 'half') {
      // Half-res: scale down, filter, scale back up (2x faster)
      const hw = Math.round(cw / 2);
      const hh = Math.round(ch / 2);
      const tmpCanvas = document.createElement('canvas');
      tmpCanvas.width = hw; tmpCanvas.height = hh;
      const tmpCtx = tmpCanvas.getContext('2d');
      tmpCtx.drawImage(canvas, 0, 0, hw, hh);
      const imageData = tmpCtx.getImageData(0, 0, hw, hh);
      applyKoreanFilter(imageData);
      tmpCtx.putImageData(imageData, 0, 0);
      ctx.drawImage(tmpCanvas, 0, 0, cw, ch);
    } else {
      const imageData = ctx.getImageData(0, 0, cw, ch);
      applyKoreanFilter(imageData);
      ctx.putImageData(imageData, 0, 0);
    }
  }

  // F4: Render AR overlay
  renderAROverlay();

  frameCount++;
}

// --- Zoom ---
function toggleZoom() {
  state.zoom = state.zoom === 1 ? 2 : 1;
  zoomLabel.textContent = state.zoom + 'x';
}

// --- Flip Camera ---
async function flipCamera() {
  state.facingMode = state.facingMode === 'environment' ? 'user' : 'environment';
  await initCamera();
}

// --- Shutter ---
function capturePhoto() {
  // Flash animation
  flash.classList.remove('hidden');
  setTimeout(() => flash.classList.add('hidden'), 200);

  // Capture ONLY the viewfinder canvas (not AR overlay)
  canvas.toBlob(blob => {
    if (!blob) {
      showToast('保存失败，请长按截图');
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    a.download = `FrameCoach_${ts}.jpg`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast('已保存 ✓');
  }, 'image/jpeg', 0.95);
}

// --- Toast ---
function showToast(msg) {
  toast.textContent = msg;
  toast.classList.remove('hidden', 'fade-out');
  setTimeout(() => {
    toast.classList.add('fade-out');
    setTimeout(() => toast.classList.add('hidden'), 300);
  }, 1500);
}

// --- AI Guidance ---
function captureFrameAsBase64() {
  const tempCanvas = document.createElement('canvas');
  const scale = 720 / Math.max(canvas.width, canvas.height);
  tempCanvas.width = Math.round(canvas.width * scale);
  tempCanvas.height = Math.round(canvas.height * scale);
  const tmpCtx = tempCanvas.getContext('2d');
  tmpCtx.drawImage(canvas, 0, 0, tempCanvas.width, tempCanvas.height);
  return tempCanvas.toDataURL('image/jpeg', 0.7).split(',')[1];
}

function showBubble(text, mood, persist) {
  aiBubble.classList.remove('hidden', 'fade-out', 'mood-encouraging', 'mood-adjusting');
  if (mood === 'encouraging') aiBubble.classList.add('mood-encouraging');
  else aiBubble.classList.add('mood-adjusting');
  aiBubbleText.innerHTML = text.replace(/\n/g, '<br>');

  clearTimeout(state.bubbleTimer);
  if (!persist) {
    state.bubbleTimer = setTimeout(() => {
      aiBubble.classList.add('fade-out');
      setTimeout(() => aiBubble.classList.add('hidden'), 500);
    }, 8000);
  }
}

function hideBubble() {
  aiBubble.classList.add('hidden');
}

async function requestAIGuidance() {
  if (state.isAnalyzing) return;
  state.isAnalyzing = true;
  state.aiRequestCount++;

  // Clear previous AR overlay
  state.arOverlay = null;

  aiBtn.classList.add('loading');
  showBubble('分析中...', 'adjusting');

  const progressTimer = setTimeout(() => {
    if (state.isAnalyzing) showBubble('AI 正在认真看你的画面，稍等...', 'adjusting');
  }, 5000);
  const progressTimer2 = setTimeout(() => {
    if (state.isAnalyzing) showBubble('快好了，马上给你建议...', 'adjusting');
  }, 15000);

  try {
    const base64 = captureFrameAsBase64();
    const styleContext = state.styleMode === 'korean'
      ? '当前风格：韩女氛围感（冷白、水光感、通透），请从韩系摄影师视角给建议。'
      : '当前风格：原相机基线（无滤镜），请给基础的构图和姿势建议。';

    const messages = [
      {
        role: 'system',
        content: `你是一位经验丰富的人像摄影指导，正在通过手机取景器实时帮助用户拍照。

用户是不懂摄影的新手（典型：给女朋友拍照的男友）。你的语气要温柔、鼓励、具体，像朋友在旁边轻声提醒。

你必须分析画面并给出两类指导：

1. 构图指导（给拍摄者）：拍摄距离、焦段（1x/2x）、机位高低、仰俯角度、构图位置（三分线/居中/留白）。说"你"。

2. 姿势指导（给被拍者）：头部朝向、下巴角度、手臂/手位置、身体角度、表情/互动。说"让她"。

规则：
- 每类指导 1-2 句话，总共不超过 3 句
- 用日常口语，不用专业术语
- 给出具体动作（"退后两步""头往左转一点"），不要抽象建议
- 如果画面已经很好，就说"很棒，就这样拍！"
- 带一点情绪价值（"这个角度绝了"）

${styleContext}

你必须以 JSON 格式回复（严格遵守，不要有多余文字）：
{
  "composition": "对拍摄者的构图/透视建议",
  "pose": "对被拍者的姿势微调建议",
  "mood": "encouraging 或 adjusting",
  "overlay": {
    "frameX": 0.0到1.0之间的数字,表示被拍者理想位置的左边界(占画面宽度比例),
    "frameY": 0.0到1.0之间的数字,表示理想位置的上边界(占画面高度比例),
    "frameW": 0.0到1.0之间的数字,表示理想框宽(占画面宽度比例),
    "frameH": 0.0到1.0之间的数字,表示理想框高(占画面高度比例),
    "poseType": "standing 或 sitting 或 leaning",
    "poseAngle": -15到15之间的数字,剪影的微旋转角度
  }
}

overlay字段说明：
- frameX/Y/W/H定义一个矩形区域,表示被拍者理想应该站的位置
- 三分线右侧构图: frameX约0.55, frameW约0.35
- 三分线左侧构图: frameX约0.1, frameW约0.35
- 居中构图: frameX约0.3, frameW约0.4
- 全身: frameY约0.05, frameH约0.9
- 半身: frameY约0.1, frameH约0.6
- poseType根据你建议的姿势选
只返回 JSON，不要其他内容。`
      },
      {
        role: 'user',
        content: [
          {
            type: 'image_url',
            image_url: { url: `data:image/jpeg;base64,${base64}` }
          },
          {
            type: 'text',
            text: `当前焦段：${state.zoom}x\n这是用户的第 ${state.aiRequestCount} 次请求指导。请分析画面并给出拍摄建议。`
          }
        ]
      }
    ];

    const basePath = window.location.pathname.replace(/\/[^/]*$/, '');
    const res = await fetch(basePath + '/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages }),
    });

    if (!res.ok) throw new Error(`API error: ${res.status}`);
    const data = await res.json();

    let content = data.choices?.[0]?.message?.content || '';
    console.log('AI raw response:', content);
    let guidance;
    try {
      guidance = JSON.parse(content);
    } catch {
      const codeBlockMatch = content.match(/```(?:json)?\s*([\s\S]*?)```/);
      if (codeBlockMatch) {
        guidance = JSON.parse(codeBlockMatch[1].trim());
      } else {
        const jsonMatch = content.match(/\{[\s\S]*"composition"[\s\S]*\}/);
        if (jsonMatch) guidance = JSON.parse(jsonMatch[0]);
        else throw new Error('无法解析AI响应: ' + content.slice(0, 60));
      }
    }

    // F4: Set AR overlay data
    if (guidance.overlay) {
      const o = guidance.overlay;
      state.arOverlay = {
        frameX: Math.max(0, Math.min(1, o.frameX || 0.3)),
        frameY: Math.max(0, Math.min(1, o.frameY || 0.05)),
        frameW: Math.max(0.1, Math.min(0.8, o.frameW || 0.4)),
        frameH: Math.max(0.1, Math.min(0.95, o.frameH || 0.8)),
        poseType: o.poseType || 'standing',
        poseAngle: o.poseAngle || 0,
      };
      state.arFadeStart = Date.now();
    }

    const text = [guidance.composition, guidance.pose].filter(Boolean).join('\n');
    lastAIText = text;
    showBubble(
      text + '\n<span style="opacity:0.6;font-size:12px;margin-top:4px;display:inline-block;">👆 点击气泡听语音播报</span>',
      guidance.mood || 'adjusting',
      true
    );

  } catch (err) {
    console.error('AI error:', err);
    const msg = err.message || String(err);
    if (msg.includes('timeout') || msg.includes('504')) {
      showBubble('网络较慢，再试一次', 'adjusting');
    } else {
      showBubble('AI 开小差了，再试一次', 'adjusting');
    }
  } finally {
    clearTimeout(progressTimer);
    clearTimeout(progressTimer2);
    state.isAnalyzing = false;
    aiBtn.classList.remove('loading');
  }
}

// --- TTS ---
let lastAIText = '';

function speakText(text) {
  if (!('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = 'zh-CN';
  utterance.rate = 1.05;
  utterance.volume = 1;
  const voices = window.speechSynthesis.getVoices();
  const zhVoice = voices.find(v => v.lang.startsWith('zh-CN'))
    || voices.find(v => v.lang.startsWith('zh'))
    || null;
  if (zhVoice) utterance.voice = zhVoice;
  window.speechSynthesis.speak(utterance);
}

// Preload voices
if ('speechSynthesis' in window) {
  speechSynthesis.onvoiceschanged = () => speechSynthesis.getVoices();
}

// --- Event Listeners ---
aiBtn.addEventListener('click', requestAIGuidance);
shutterBtn.addEventListener('click', capturePhoto);
flipBtn.addEventListener('click', flipCamera);
zoomBtn.addEventListener('click', toggleZoom);
retryBtn.addEventListener('click', initCamera);

// Tap AI bubble to hear voice
aiBubble.addEventListener('click', (e) => {
  e.stopPropagation();
  if (lastAIText) speakText(lastAIText);
});

// --- Init ---
setStyle(state.styleMode); // apply saved style
initCamera();
