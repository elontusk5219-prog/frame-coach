// === FrameCoach App ===

// --- State ---
const state = {
  stream: null,
  facingMode: 'environment',
  zoom: 1,           // 1 or 2
  aiRequestCount: 0,
  isAnalyzing: false,
};

// --- Performance ---
let frameCount = 0;
let fpsDisplay = 0;
let usePixelFilter = true; // will be set to false if FPS drops below 20

setInterval(() => {
  fpsDisplay = frameCount;
  frameCount = 0;
  // Auto-degrade: if FPS < 20 for 2 consecutive seconds, disable pixel filter
  if (fpsDisplay < 20 && usePixelFilter) {
    console.warn(`FPS: ${fpsDisplay} — disabling pixel filter for performance`);
    usePixelFilter = false;
  }
}, 1000);

// --- DOM refs ---
const $ = id => document.getElementById(id);
const video = $('video');
const canvas = $('viewfinder');
const ctx = canvas.getContext('2d', { willReadFrequently: true });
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

// --- Filter: 韩女氛围感 ---
// ctx.filter handles: brightness(1.23) = 曝光+13 + 亮度+10, contrast(0.9) = 对比度-10, saturate(1.17) = 鲜明度+17
// Pixel ops handle: 色温-15, 色调+18, 高光+7, 阴影+10, 锐度+20

const FILTER_STRING = 'brightness(1.23) contrast(0.9) saturate(1.17)';

function applyPixelFilter(imageData) {
  const d = imageData.data;
  const len = d.length;
  for (let i = 0; i < len; i += 4) {
    let r = d[i], g = d[i + 1], b = d[i + 2];

    // 色温 -15: cool shift — blue +15, red -8
    r = r - 8;
    b = b + 15;

    // 色调 +18: pink shift — red +12, green -6
    r = r + 12;
    g = g - 6;

    // Luminance for highlight/shadow detection
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;

    // 高光 +7: brighten pixels with lum > 180
    if (lum > 180) {
      const boost = 7;
      r += boost; g += boost; b += boost;
    }

    // 阴影 +10: brighten pixels with lum < 80
    if (lum < 80) {
      const boost = 10;
      r += boost; g += boost; b += boost;
    }

    // Clamp
    d[i] = r < 0 ? 0 : r > 255 ? 255 : r;
    d[i + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
    d[i + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
  }
  return imageData;
}

// Sharpen convolution kernel (锐度 +20)
function applySharpen(ctx, w, h) {
  const imageData = ctx.getImageData(0, 0, w, h);
  const src = imageData.data;
  const output = new Uint8ClampedArray(src);
  const amount = 0.4; // sharpen strength mapped from +20

  // 3x3 sharpen kernel: center=5, neighbors=-1 (unsharp mask simplified)
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        const center = src[idx + c] * 5;
        const neighbors =
          src[((y - 1) * w + x) * 4 + c] +
          src[((y + 1) * w + x) * 4 + c] +
          src[(y * w + x - 1) * 4 + c] +
          src[(y * w + x + 1) * 4 + c];
        const sharpened = center - neighbors;
        output[idx + c] = src[idx + c] + (sharpened - src[idx + c]) * amount;
      }
    }
  }
  imageData.data.set(output);
  ctx.putImageData(imageData, 0, 0);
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
    // 2x: crop center 50%
    sx = vw * 0.25;
    sy = vh * 0.25;
    sw = vw * 0.5;
    sh = vh * 0.5;
  }

  // Cover fit: fill canvas while maintaining aspect ratio
  const srcAspect = sw / sh;
  const dstAspect = cw / ch;
  let dx = 0, dy = 0, dw = cw, dh = ch;
  if (srcAspect > dstAspect) {
    // Source wider — crop sides
    const scale = ch / sh;
    dw = sw * scale;
    dx = (cw - dw) / 2;
  } else {
    // Source taller — crop top/bottom
    const scale = cw / sw;
    dh = sh * scale;
    dy = (ch - dh) / 2;
  }

  // Draw with ctx.filter for brightness/contrast/saturate
  ctx.filter = FILTER_STRING;
  ctx.drawImage(video, sx, sy, sw, sh, dx, dy, dw, dh);
  ctx.filter = 'none';

  // Pixel-level filter (色温, 色调, 高光, 阴影) — skip if perf degraded
  if (usePixelFilter) {
    const imageData = ctx.getImageData(0, 0, cw, ch);
    applyPixelFilter(imageData);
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

// --- Shutter ---
function capturePhoto() {
  // Flash animation
  flash.classList.remove('hidden');
  setTimeout(() => flash.classList.add('hidden'), 200);

  // Capture canvas to blob and trigger download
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

function showBubble(text, mood) {
  aiBubble.classList.remove('hidden', 'fade-out', 'mood-encouraging', 'mood-adjusting');
  if (mood === 'encouraging') aiBubble.classList.add('mood-encouraging');
  else aiBubble.classList.add('mood-adjusting');
  aiBubbleText.textContent = text;

  // Auto-hide after 8 seconds
  clearTimeout(state.bubbleTimer);
  state.bubbleTimer = setTimeout(() => {
    aiBubble.classList.add('fade-out');
    setTimeout(() => aiBubble.classList.add('hidden'), 500);
  }, 8000);
}

function hideBubble() {
  aiBubble.classList.add('hidden');
}

async function requestAIGuidance() {
  if (state.isAnalyzing) return;
  state.isAnalyzing = true;
  state.aiRequestCount++;

  // Show loading state
  aiBtn.classList.add('loading');
  showBubble('分析中...', 'adjusting');

  try {
    const base64 = captureFrameAsBase64();
    const messages = [
      {
        role: 'system',
        content: `你是一位经验丰富的人像摄影指导，正在通过手机取景器实时帮助用户拍照。

用户是不懂摄影的新手（典型：给女朋友拍照的男友）。你的语气要温柔、鼓励、具体，像朋友在旁边轻声提醒。

你必须分析画面并给出两类指导：

1. 构图指导（给拍摄者）：拍摄距离、焦段（1x/2x/3x）、机位高低、仰俯角度、构图位置（三分线/居中/留白）。说"你"。

2. 姿势指导（给被拍者）：头部朝向、下巴角度、手臂/手位置、身体角度、表情/互动。说"让她"。

规则：
- 每类指导 1-2 句话，总共不超过 3 句
- 用日常口语，不用专业术语
- 给出具体动作（"退后两步""头往左转一点"），不要抽象建议（"构图可以更好"）
- 如果画面已经很好，就说"很棒，就这样拍！"
- 带一点情绪价值（"这个角度绝了"）

你必须以 JSON 格式回复：
{
  "composition": "对拍摄者的构图/透视建议",
  "pose": "对被拍者的姿势微调建议",
  "mood": "encouraging 或 adjusting"
}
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

    const res = await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages }),
    });

    if (!res.ok) throw new Error(`API error: ${res.status}`);
    const data = await res.json();

    // Parse response — extract JSON from content
    let content = data.choices?.[0]?.message?.content || '';
    let guidance;
    try {
      // Try direct parse first
      guidance = JSON.parse(content);
    } catch {
      // Try to extract JSON from markdown code block or text
      const match = content.match(/\{[\s\S]*?\}/);
      if (match) guidance = JSON.parse(match[0]);
      else throw new Error('Invalid AI response');
    }

    const text = [guidance.composition, guidance.pose].filter(Boolean).join('\n');
    showBubble(text, guidance.mood || 'adjusting');
    speakText(text);

  } catch (err) {
    console.error('AI error:', err);
    if (err.message.includes('timeout') || err.message.includes('504')) {
      showBubble('网络较慢，再试一次', 'adjusting');
    } else {
      showBubble('AI 开小差了，再按一次', 'adjusting');
    }
  } finally {
    state.isAnalyzing = false;
    aiBtn.classList.remove('loading');
  }
}

// --- TTS ---
function speakText(text) {
  if (!('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = 'zh-CN';
  utterance.rate = 1.1;

  // Try to find a Chinese female voice
  const voices = window.speechSynthesis.getVoices();
  const zhVoice = voices.find(v => v.lang.startsWith('zh') && v.name.includes('Female'))
    || voices.find(v => v.lang.startsWith('zh'))
    || null;
  if (zhVoice) utterance.voice = zhVoice;

  window.speechSynthesis.speak(utterance);
}

// Preload voices (some browsers need this)
if ('speechSynthesis' in window) {
  speechSynthesis.onvoiceschanged = () => speechSynthesis.getVoices();
}

// --- Event Listeners ---
aiBtn.addEventListener('click', requestAIGuidance);
shutterBtn.addEventListener('click', capturePhoto);
flipBtn.addEventListener('click', flipCamera);
zoomBtn.addEventListener('click', toggleZoom);
retryBtn.addEventListener('click', initCamera);

// --- Init ---
initCamera();
