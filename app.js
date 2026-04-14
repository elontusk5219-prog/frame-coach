// === FrameCoach App ===

// --- State ---
const state = {
  stream: null,
  facingMode: 'environment',
  zoom: 1,
  aiRequestCount: 0,
  isAnalyzing: false,
  bubbleTimer: null,
  styleMode: localStorage.getItem('fc_style') || 'korean',
  previewFadeTimer: null,
  flashOn: false,
};

// --- Performance ---
let frameCount = 0;

// --- DOM refs ---
const $ = id => document.getElementById(id);
const video = $('video');
const canvas = $('viewfinder');
const ctx = canvas.getContext('2d', { willReadFrequently: true });
const permissionScreen = $('permission-screen');
const cameraUI = $('camera-ui');
const aiBubble = $('ai-bubble');
const aiBubbleText = $('ai-bubble-text');
const aiModeTag = $('ai-mode-tag');
const voiceDot = $('voice-dot');
const aiBtn = $('ai-btn');
const shutterBtn = $('shutter-btn');
const flipBtn = $('flip-btn');
const zoomBtn = $('zoom-btn');
const zoomLabel = $('zoom-label');
const flash = $('flash');
const toast = $('toast');
const retryBtn = $('retry-permission');
const miniPreview = $('mini-preview');
const miniFrame = $('mini-frame');
const miniPoseSvg = $('mini-pose-svg');
const miniCaption = $('mini-caption');
const miniSub = $('mini-sub');
const readyBtn = $('ready-btn');
const celebration = $('celebration');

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
}
window.addEventListener('resize', resizeCanvas);

// --- F2: Style Switching ---
function setStyle(mode, showFeedback) {
  state.styleMode = mode;
  localStorage.setItem('fc_style', mode);
  document.querySelectorAll('.slide-option').forEach(el => {
    el.classList.toggle('active', el.dataset.style === mode);
  });
  aiModeTag.textContent = mode === 'korean' ? '韩系摄影师' : '基础指导';
  const title = $('style-title');
  if (title) title.textContent = mode === 'korean' ? '韩女氛围感' : '原相机';
  const nameTop = $('style-name-top');
  if (nameTop) nameTop.textContent = mode === 'korean' ? '韩女氛围感' : '原相机';
  if (showFeedback) {
    canvas.style.transition = 'opacity 0.15s';
    canvas.style.opacity = '0.5';
    setTimeout(() => {
      canvas.style.opacity = '1';
      setTimeout(() => { canvas.style.transition = ''; }, 150);
    }, 100);
    showToast(mode === 'korean' ? '韩女氛围感' : '原相机');
  }
}

// Swipe gesture
let touchStartX = 0, touchStartY = 0;
document.addEventListener('touchstart', e => {
  touchStartX = e.touches[0].clientX;
  touchStartY = e.touches[0].clientY;
}, { passive: true });
document.addEventListener('touchend', e => {
  const dx = e.changedTouches[0].clientX - touchStartX;
  const dy = e.changedTouches[0].clientY - touchStartY;
  if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
    if (dx < 0 && state.styleMode === 'original') setStyle('korean', true);
    else if (dx > 0 && state.styleMode === 'korean') setStyle('original', true);
  }
});

document.querySelectorAll('.slide-option').forEach(el => {
  el.addEventListener('click', () => setStyle(el.dataset.style, true));
});

// --- Filter: 韩女氛围感 (calibrated to Apple Photos scale) ---
function applyKoreanFilter(imageData) {
  const d = imageData.data;
  const len = d.length;
  for (let i = 0; i < len; i += 4) {
    let r = d[i], g = d[i + 1], b = d[i + 2];

    // 曝光+13 + 亮度+10 → ×1.09
    r = r * 1.09; g = g * 1.09; b = b * 1.09;

    // 对比度 -10 → ×0.97
    r = (r - 128) * 0.97 + 128;
    g = (g - 128) * 0.97 + 128;
    b = (b - 128) * 0.97 + 128;

    // 鲜明度(Vibrance) +17
    const gray = 0.299 * r + 0.587 * g + 0.114 * b;
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
    const vibStr = 1.06 + (1 - sat) * 0.04;
    r = gray + (r - gray) * vibStr;
    g = gray + (g - gray) * vibStr;
    b = gray + (b - gray) * vibStr;

    // 色温 -15 → R-4, B+8
    r = r - 4; b = b + 8;

    // 色调 +18 → R+5, G-4
    r = r + 5; g = g - 4;

    // 高光 +7 / 阴影 +10
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    if (lum > 180) { r += 4; g += 4; b += 4; }
    if (lum < 80) { r += 5; g += 5; b += 5; }

    d[i]     = r < 0 ? 0 : r > 255 ? 255 : r;
    d[i + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
    d[i + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
  }
  return imageData;
}

// --- F4: Mini Preview Card with SVG Pose ---
// 16 pose SVGs from UI design doc (dashed amber stick figures)
const POSE_SVGS = {
  // Standing poses
  standing_hands_up: `<circle class="mp-line" cx="30" cy="9" r="5.5"/><line class="mp-face" x1="30" y1="3.5" x2="30" y2="14.5"/><line class="mp-face" x1="24.5" y1="9" x2="35.5" y2="9"/><line class="mp-line" x1="30" y1="14.5" x2="30" y2="18"/><line class="mp-line" x1="23" y1="20" x2="37" y2="20"/><line class="mp-line" x1="24" y1="20" x2="25.5" y2="45"/><line class="mp-line" x1="36" y1="20" x2="34.5" y2="45"/><line class="mp-line" x1="25.5" y1="45" x2="34.5" y2="45"/><line class="mp-line" x1="23" y1="20" x2="19" y2="14"/><line class="mp-line" x1="19" y1="14" x2="25" y2="8"/><line class="mp-line" x1="37" y1="20" x2="41" y2="14"/><line class="mp-line" x1="41" y1="14" x2="35" y2="8"/><line class="mp-line" x1="27" y1="45" x2="26" y2="62"/><line class="mp-line" x1="26" y1="62" x2="27" y2="77"/><line class="mp-line" x1="33" y1="45" x2="34" y2="62"/><line class="mp-line" x1="34" y1="62" x2="33" y2="77"/><circle class="mp-joint" cx="23" cy="20" r="1.1"/><circle class="mp-joint" cx="37" cy="20" r="1.1"/><circle class="mp-joint" cx="26" cy="62" r="1.1"/><circle class="mp-joint" cx="34" cy="62" r="1.1"/>`,

  standing_hand_hip: `<circle class="mp-line" cx="30" cy="9" r="5.5"/><line class="mp-face" x1="30" y1="3.5" x2="30" y2="14.5"/><line class="mp-face" x1="24.5" y1="9" x2="35.5" y2="9"/><line class="mp-line" x1="30" y1="14.5" x2="30" y2="18"/><line class="mp-line" x1="22" y1="20" x2="38" y2="20"/><line class="mp-line" x1="23" y1="20" x2="25" y2="45"/><line class="mp-line" x1="37" y1="20" x2="35" y2="45"/><line class="mp-line" x1="25" y1="45" x2="35" y2="45"/><line class="mp-line" x1="22" y1="20" x2="18" y2="35"/><line class="mp-line" x1="38" y1="20" x2="42" y2="30"/><line class="mp-line" x1="42" y1="30" x2="36" y2="42"/><line class="mp-line" x1="27" y1="45" x2="25" y2="62"/><line class="mp-line" x1="25" y1="62" x2="26" y2="77"/><line class="mp-line" x1="33" y1="45" x2="35" y2="62"/><line class="mp-line" x1="35" y1="62" x2="34" y2="77"/><circle class="mp-joint" cx="22" cy="20" r="1.1"/><circle class="mp-joint" cx="38" cy="20" r="1.1"/><circle class="mp-joint" cx="25" cy="62" r="1.1"/><circle class="mp-joint" cx="35" cy="62" r="1.1"/>`,

  standing_lean: `<circle class="mp-line" cx="32" cy="9" r="5.5"/><line class="mp-face" x1="35" y1="3.5" x2="35" y2="14.5"/><line class="mp-face" x1="26.5" y1="9" x2="37.5" y2="9"/><line class="mp-line" x1="32" y1="14.5" x2="31" y2="18"/><line class="mp-line" x1="22" y1="21" x2="38" y2="19"/><line class="mp-line" x1="23" y1="21" x2="26" y2="45"/><line class="mp-line" x1="37" y1="19" x2="34" y2="44"/><line class="mp-line" x1="22" y1="21" x2="16" y2="40"/><line class="mp-line" x1="16" y1="40" x2="14" y2="42"/><line class="mp-line" x1="38" y1="19" x2="40" y2="36"/><line class="mp-line" x1="27" y1="45" x2="24" y2="62"/><line class="mp-line" x1="24" y1="62" x2="25" y2="77"/><line class="mp-line" x1="33" y1="44" x2="36" y2="62"/><line class="mp-line" x1="36" y1="62" x2="35" y2="77"/><circle class="mp-joint" cx="22" cy="21" r="1.1"/><circle class="mp-joint" cx="38" cy="19" r="1.1"/>`,

  // Sitting poses
  sitting_legs_crossed: `<circle class="mp-line" cx="30" cy="9" r="5.5"/><line class="mp-face" x1="30" y1="3.5" x2="30" y2="14.5"/><line class="mp-face" x1="24.5" y1="9" x2="35.5" y2="9"/><line class="mp-line" x1="30" y1="14.5" x2="30" y2="18"/><line class="mp-line" x1="22" y1="20" x2="38" y2="20"/><line class="mp-line" x1="24" y1="20" x2="26" y2="42"/><line class="mp-line" x1="36" y1="20" x2="34" y2="42"/><line class="mp-line" x1="22" y1="20" x2="18" y2="35"/><line class="mp-line" x1="38" y1="20" x2="42" y2="28"/><line class="mp-line" x1="42" y1="28" x2="36" y2="14"/><line class="mp-line" x1="27" y1="42" x2="35" y2="52"/><line class="mp-line" x1="35" y1="52" x2="24" y2="68"/><line class="mp-line" x1="33" y1="42" x2="38" y2="55"/><line class="mp-line" x1="38" y1="55" x2="42" y2="68"/>`,

  sitting_look_away: `<circle class="mp-line" cx="32" cy="9" r="5.5"/><line class="mp-face" x1="36" y1="3.5" x2="36" y2="14.5"/><line class="mp-face" x1="27" y1="9" x2="39" y2="9"/><line class="mp-line" x1="32" y1="14.5" x2="30" y2="18"/><line class="mp-line" x1="22" y1="21" x2="38" y2="21"/><line class="mp-line" x1="24" y1="21" x2="26" y2="44"/><line class="mp-line" x1="36" y1="21" x2="34" y2="44"/><line class="mp-line" x1="22" y1="21" x2="20" y2="38"/><line class="mp-line" x1="20" y1="38" x2="28" y2="42"/><line class="mp-line" x1="38" y1="21" x2="40" y2="38"/><line class="mp-line" x1="40" y1="38" x2="34" y2="42"/><line class="mp-line" x1="28" y1="45" x2="26" y2="64"/><line class="mp-line" x1="33" y1="45" x2="35" y2="64"/>`,

  // Squatting
  squatting_hug: `<circle class="mp-line" cx="30" cy="14" r="5.5"/><line class="mp-face" x1="30" y1="8.5" x2="30" y2="19.5"/><line class="mp-face" x1="24.5" y1="14" x2="35.5" y2="14"/><line class="mp-line" x1="30" y1="19.5" x2="30" y2="24"/><line class="mp-line" x1="22" y1="27" x2="38" y2="27"/><line class="mp-line" x1="24" y1="27" x2="26" y2="46"/><line class="mp-line" x1="36" y1="27" x2="34" y2="46"/><line class="mp-line" x1="22" y1="27" x2="18" y2="42"/><line class="mp-line" x1="18" y1="42" x2="28" y2="54"/><line class="mp-line" x1="38" y1="27" x2="42" y2="42"/><line class="mp-line" x1="42" y1="42" x2="32" y2="54"/><line class="mp-line" x1="27" y1="46" x2="20" y2="58"/><line class="mp-line" x1="20" y1="58" x2="25" y2="72"/><line class="mp-line" x1="33" y1="46" x2="40" y2="58"/><line class="mp-line" x1="40" y1="58" x2="35" y2="72"/>`,

  // Interactive
  holding_cup: `<circle class="mp-line" cx="30" cy="9" r="5.5"/><line class="mp-face" x1="30" y1="5" x2="30" y2="14"/><line class="mp-face" x1="25" y1="10" x2="35" y2="10"/><line class="mp-line" x1="30" y1="14.5" x2="30" y2="18"/><line class="mp-line" x1="22" y1="20" x2="38" y2="20"/><line class="mp-line" x1="24" y1="20" x2="26" y2="44"/><line class="mp-line" x1="36" y1="20" x2="34" y2="44"/><line class="mp-line" x1="22" y1="20" x2="20" y2="14"/><line class="mp-line" x1="20" y1="14" x2="27" y2="10"/><line class="mp-line" x1="38" y1="20" x2="40" y2="14"/><line class="mp-line" x1="40" y1="14" x2="33" y2="10"/><rect class="mp-prop" x="27" y1="10" y="9" width="6" height="7" rx="1"/><line class="mp-line" x1="27" y1="45" x2="26" y2="62"/><line class="mp-line" x1="26" y1="62" x2="27" y2="77"/><line class="mp-line" x1="33" y1="45" x2="34" y2="62"/><line class="mp-line" x1="34" y1="62" x2="33" y2="77"/>`,

  touch_ear: `<circle class="mp-line" cx="32" cy="9" r="5.5"/><line class="mp-face" x1="36" y1="3.5" x2="36" y2="14.5"/><line class="mp-face" x1="27" y1="9" x2="39" y2="9"/><line class="mp-line" x1="32" y1="14.5" x2="30" y2="18"/><line class="mp-line" x1="22" y1="20" x2="38" y2="20"/><line class="mp-line" x1="24" y1="20" x2="26" y2="44"/><line class="mp-line" x1="36" y1="20" x2="34" y2="44"/><line class="mp-line" x1="38" y1="20" x2="44" y2="12"/><line class="mp-line" x1="44" y1="12" x2="38" y2="6"/><circle class="mp-joint" cx="38" cy="6" r="1.1"/><line class="mp-line" x1="22" y1="20" x2="18" y2="36"/><line class="mp-line" x1="27" y1="45" x2="26" y2="62"/><line class="mp-line" x1="26" y1="62" x2="27" y2="77"/><line class="mp-line" x1="33" y1="45" x2="34" y2="62"/><line class="mp-line" x1="34" y1="62" x2="33" y2="77"/>`,
};

const SVG_DEFS = `<defs><style>.mp-line{fill:none;stroke:#FFD96B;stroke-width:1.2;stroke-dasharray:2.2 1.8;stroke-linecap:round;stroke-linejoin:round;}.mp-face{fill:none;stroke:#FFD96B;stroke-width:0.7;}.mp-joint{fill:#FF9FB1;}.mp-prop{fill:none;stroke:#E94560;stroke-width:1;stroke-dasharray:1.5 1.5;}</style></defs>`;

// Map AI pose types to SVG keys
const POSE_MAP = {
  'standing': 'standing_hand_hip',
  'standing_hands_up': 'standing_hands_up',
  'standing_lean': 'standing_lean',
  'sitting': 'sitting_legs_crossed',
  'sitting_look_away': 'sitting_look_away',
  'squatting': 'squatting_hug',
  'holding_cup': 'holding_cup',
  'touch_ear': 'touch_ear',
  'leaning': 'standing_lean',
};

function showMiniPreview(data) {
  // data: { cropType, poseType, distance, zoom, position }
  clearTimeout(state.previewFadeTimer);
  miniPreview.classList.remove('hidden', 'fade-out');

  // Set frame aspect ratio
  miniFrame.className = 'mini-frame';
  if (data.cropType === 'closeup') miniFrame.classList.add('closeup');
  else if (data.cropType === 'halfbody') miniFrame.classList.add('halfbody');
  else miniFrame.classList.add('fullbody');

  // Set SVG pose
  const svgKey = POSE_MAP[data.poseType] || 'standing_hand_hip';
  const svgContent = POSE_SVGS[svgKey] || POSE_SVGS.standing_hand_hip;
  miniPoseSvg.innerHTML = SVG_DEFS + svgContent;

  // Update viewbox based on crop
  if (data.cropType === 'closeup') {
    miniPoseSvg.setAttribute('viewBox', '15 0 30 40');
  } else {
    miniPoseSvg.setAttribute('viewBox', '0 0 60 80');
  }

  // Set caption
  const cropLabels = { fullbody: '全身 · 3:4', halfbody: '半身 · 4:5', closeup: '近景 · 5:4' };
  miniCaption.textContent = cropLabels[data.cropType] || '全身 · 3:4';

  const pos = data.position || '中';
  miniSub.textContent = `${data.distance || '2m'} · ${data.zoom || '1'}x · ${pos}`;

  // Fade out after 8s
  state.previewFadeTimer = setTimeout(() => {
    miniPreview.classList.add('fade-out');
    setTimeout(() => miniPreview.classList.add('hidden'), 800);
  }, 8000);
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

  const vw = video.videoWidth, vh = video.videoHeight;
  const cw = canvas.width, ch = canvas.height;

  let sx = 0, sy = 0, sw = vw, sh = vh;
  if (state.zoom === 2) {
    sx = vw * 0.25; sy = vh * 0.25; sw = vw * 0.5; sh = vh * 0.5;
  }

  const srcAspect = sw / sh, dstAspect = cw / ch;
  let dx = 0, dy = 0, dw = cw, dh = ch;
  if (srcAspect > dstAspect) {
    const scale = ch / sh; dw = sw * scale; dx = (cw - dw) / 2;
  } else {
    const scale = cw / sw; dh = sh * scale; dy = (ch - dh) / 2;
  }

  ctx.drawImage(video, sx, sy, sw, sh, dx, dy, dw, dh);

  // Apply filter in korean mode (always full-res, no half-res downscale)
  if (state.styleMode === 'korean') {
    const imageData = ctx.getImageData(0, 0, cw, ch);
    applyKoreanFilter(imageData);
    ctx.putImageData(imageData, 0, 0);
  }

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

// --- Flash Toggle ---
function toggleFlash() {
  state.flashOn = !state.flashOn;
  const btn = $('flash-toggle-btn');
  btn.classList.toggle('active', state.flashOn);
  // Try to toggle actual torch if available
  if (state.stream) {
    const track = state.stream.getVideoTracks()[0];
    if (track && track.getCapabilities && track.getCapabilities().torch) {
      track.applyConstraints({ advanced: [{ torch: state.flashOn }] }).catch(() => {});
    }
  }
}

// --- Shutter ---
function capturePhoto() {
  // Screen flash (always for visual feedback, brighter if flash is "on")
  flash.classList.remove('hidden');
  setTimeout(() => flash.classList.add('hidden'), state.flashOn ? 300 : 200);

  canvas.toBlob(blob => {
    if (!blob) { showToast('保存失败'); return; }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    a.download = `FrameCoach_${ts}.jpg`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast('已保存');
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

  // Highlight key phrases with hint class
  let html = text.replace(/\n/g, '<br>');
  // Wrap text in 「」 with hint style
  html = html.replace(/「([^」]+)」/g, '<span class="hint">$1</span>');
  aiBubbleText.innerHTML = html;

  // Voice dot animation
  voiceDot.classList.toggle('pulsing', !persist);

  clearTimeout(state.bubbleTimer);
  if (!persist) {
    state.bubbleTimer = setTimeout(() => {
      aiBubble.classList.add('fade-out');
      setTimeout(() => aiBubble.classList.add('hidden'), 500);
    }, 8000);
  }
}

async function requestAIGuidance() {
  if (state.isAnalyzing) return;
  state.isAnalyzing = true;
  state.aiRequestCount++;

  aiBtn.classList.add('loading');
  hideReadyButton();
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
1. 构图指导（给拍摄者）：拍摄距离、焦段（1x/2x）、机位高低、仰俯角度、构图位置。说"你"。
2. 姿势指导（给被拍者）：头部朝向、下巴角度、手臂/手位置、身体角度、表情。说"让她"。

规则：
- 每类 1-2 句，总共不超过 3 句
- 用日常口语，不用专业术语
- 给具体动作，不要抽象建议
- 画面已经很好就说"很棒，就这样拍！"
- 关键动作用「」括起来，如：「退后两步」「头往左转一点」
- 带情绪价值

${styleContext}

你必须以 JSON 格式回复：
{
  "composition": "对拍摄者的构图建议",
  "pose": "对被拍者的姿势建议",
  "mood": "encouraging 或 adjusting",
  "preview": {
    "cropType": "fullbody 或 halfbody 或 closeup",
    "poseType": "standing 或 standing_hands_up 或 standing_lean 或 sitting 或 sitting_look_away 或 squatting 或 holding_cup 或 touch_ear 或 leaning",
    "distance": "推荐拍摄距离如 1m/2m/3m",
    "zoom": "推荐焦段 1 或 2",
    "position": "推荐构图位置: 左/中/右"
  }
}
只返回 JSON，不要其他内容。`
      },
      {
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${base64}` } },
          { type: 'text', text: `当前焦段：${state.zoom}x\n第 ${state.aiRequestCount} 次请求。` }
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
    console.log('AI raw:', content);
    let guidance;
    try { guidance = JSON.parse(content); } catch {
      const m = content.match(/```(?:json)?\s*([\s\S]*?)```/) || content.match(/\{[\s\S]*"composition"[\s\S]*\}/);
      if (m) guidance = JSON.parse(m[1] ? m[1].trim() : m[0]);
      else throw new Error('无法解析: ' + content.slice(0, 60));
    }

    // Show AI bubble
    const text = [guidance.composition, guidance.pose].filter(Boolean).join('\n');
    lastAIText = text;
    voiceDot.classList.remove('pulsing');
    showBubble(
      text + '\n<span style="opacity:0.5;font-size:10px;margin-top:3px;display:inline-block;">点击气泡听语音</span>',
      guidance.mood || 'adjusting',
      true
    );

    // Show mini preview card (F4) — only if AI returned real preview data
    if (guidance.preview && guidance.preview.poseType) {
      showMiniPreview(guidance.preview);
    }

    // Show "摆好了" button
    showReadyButton();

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

// --- "摆好了" Flow ---
const PRAISE_PHRASES = [
  '绝了，就这样！',
  '太好看了，完美！',
  '真棒，这个pose绝了！',
  '超级好看！',
  '就是这个感觉！',
  '太美了，不许动！',
];

function showReadyButton() {
  readyBtn.classList.remove('hidden');
  aiBtn.classList.add('shifted');
}

function hideReadyButton() {
  readyBtn.classList.add('hidden');
  aiBtn.classList.remove('shifted');
}

function onReadyTapped() {
  // 1. Pick a random praise
  const praise = PRAISE_PHRASES[Math.floor(Math.random() * PRAISE_PHRASES.length)];

  // 2. Speak it (user gesture → TTS works on iOS!)
  speakText(praise);

  // 3. Show celebration animation
  celebration.classList.remove('hidden');
  $('celebration-text').textContent = praise.split('，')[0] + '!';

  // 4. Hide ready button + mini preview
  hideReadyButton();
  miniPreview.classList.add('hidden');

  // 5. Auto-capture after a beat (let them hold the pose)
  setTimeout(() => {
    capturePhoto();
    // 6. Hide celebration
    setTimeout(() => {
      celebration.classList.add('hidden');
    }, 600);
  }, 800);
}

// --- TTS ---
let lastAIText = '';

function speakText(text) {
  if (!('speechSynthesis' in window)) return;
  // Clean hint markers
  const clean = text.replace(/「/g, '').replace(/」/g, '');
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(clean);
  u.lang = 'zh-CN'; u.rate = 1.05; u.volume = 1;
  const voices = window.speechSynthesis.getVoices();
  const zh = voices.find(v => v.lang.startsWith('zh-CN')) || voices.find(v => v.lang.startsWith('zh'));
  if (zh) u.voice = zh;
  window.speechSynthesis.speak(u);
}

if ('speechSynthesis' in window) {
  speechSynthesis.onvoiceschanged = () => speechSynthesis.getVoices();
}

// --- Event Listeners ---
aiBtn.addEventListener('click', requestAIGuidance);
shutterBtn.addEventListener('click', capturePhoto);
flipBtn.addEventListener('click', flipCamera);
zoomBtn.addEventListener('click', toggleZoom);
retryBtn.addEventListener('click', initCamera);

aiBubble.addEventListener('click', (e) => {
  e.stopPropagation();
  if (lastAIText) speakText(lastAIText);
});

readyBtn.addEventListener('click', onReadyTapped);
$('flash-toggle-btn').addEventListener('click', toggleFlash);

// --- Init ---
setStyle(state.styleMode);
initCamera();
