<script setup>
import { ref, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';
import { useMatrixStore } from '../store/matrix.js';

const store = useMatrixStore();

const histogramCanvasRef = ref(null);
const timelineCanvasRef = ref(null);

const rafId = ref(null);
const canvasScale = ref(1);

const ptp = computed(() => store.ptp);
const histogram = computed(() => ptp.value.histogram);
const offsetHistory = computed(() => ptp.value.offsetHistory);
const risk = computed(() => ptp.value.dropFrameRisk?.level || 'unknown');
const riskReason = computed(() => ptp.value.dropFrameRisk?.reason || '');

const statusClass = computed(() => ({
  'status-ok': risk.value === 'ok',
  'status-warning': risk.value === 'warning',
  'status-critical': risk.value === 'critical',
  'status-unknown': risk.value === 'unknown'
}));

const statusLabel = computed(() => {
  switch (risk.value) {
    case 'ok': return 'PTP 同步 · 正常';
    case 'warning': return 'PTP · 告警';
    case 'critical': return 'PTP · 严重（丢帧风险）';
    default: return 'PTP · 初始化中';
  }
});

const meanUs = computed(() => histogram.value ? (histogram.value.meanNs / 1000).toFixed(2) : '—');
const stdUs = computed(() => histogram.value ? (histogram.value.stdDevNs / 1000).toFixed(2) : '—');
const lastUs = computed(() => ptp.value.lastOffsetNs != null ? (ptp.value.lastOffsetNs / 1000).toFixed(2) : '—');
const sampleCount = computed(() => histogram.value?.count || 0);

function setupCanvasHiDPI(canvas) {
  if (!canvas) return { ctx: null, w: 0, h: 0 };
  const dpr = window.devicePixelRatio || 1;
  canvasScale.value = dpr;
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(10, Math.floor(rect.width));
  const h = Math.max(10, Math.floor(rect.height));
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

function renderHistogram() {
  const canvas = histogramCanvasRef.value;
  const { ctx, w, h } = setupCanvasHiDPI(canvas);
  if (!ctx) return;
  ctx.clearRect(0, 0, w, h);

  const padL = 48, padR = 16, padT = 12, padB = 28;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  ctx.fillStyle = '#0f1729';
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = '#1e2a4a';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padL, padT);
  ctx.lineTo(padL, padT + plotH);
  ctx.lineTo(padL + plotW, padT + plotH);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(41, 121, 255, 0.08)';
  for (let i = 1; i < 5; i++) {
    const x = padL + plotW * i / 5;
    ctx.beginPath();
    ctx.moveTo(x, padT);
    ctx.lineTo(x, padT + plotH);
    ctx.stroke();
  }
  for (let i = 1; i < 4; i++) {
    const y = padT + plotH * i / 4;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
    ctx.stroke();
  }

  const hist = histogram.value;
  if (hist && hist.bins && hist.bins.length > 0) {
    const bins = hist.bins;
    const numBins = bins.length;
    const rangeNs = hist.rangeNs;
    const thresholdNs = 50000;
    const zeroX = padL + plotW / 2;

    const maxCount = bins.reduce((a, b) => Math.max(a, b), 0) || 1;

    for (let i = 0; i < numBins; i++) {
      const count = bins[i];
      if (count <= 0) continue;
      const barW = plotW / numBins;
      const barH = (count / maxCount) * plotH * 0.92;
      const x = padL + (i / numBins) * plotW;
      const y = padT + plotH - barH;
      const centerBin = (numBins - 1) / 2;
      const distFromZero = Math.abs(i - centerBin);
      const distRatio = distFromZero / centerBin;
      const exceeded = Math.abs(i - centerBin) * hist.binNs > thresholdNs;
      let color;
      if (exceeded && count > 0) {
        color = `rgba(255, 45, 85, ${0.35 + 0.55 * (count / maxCount)})`;
      } else {
        const r = Math.round(41 + distRatio * 214);
        const g = Math.round(121 - distRatio * 70);
        const b = Math.round(255 - distRatio * 170);
        const a = 0.3 + 0.6 * (count / maxCount);
        color = `rgba(${r}, ${g}, ${b}, ${a})`;
      }
      ctx.fillStyle = color;
      ctx.fillRect(x + 0.5, y, Math.max(1, barW - 1), barH);
    }

    if (hist.stdDevNs > 0 && hist.meanNs != null) {
      const meanShift = hist.meanNs / rangeNs;
      const meanX = zeroX + meanShift * (plotW / 2);
      const clampX = Math.max(padL, Math.min(padL + plotW, meanX));

      ctx.strokeStyle = '#00e676';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(clampX, padT);
      ctx.lineTo(clampX, padT + plotH);
      ctx.stroke();
      ctx.setLineDash([]);

      const sigma = hist.stdDevNs / rangeNs;
      const halfW = Math.min(plotW / 2, sigma * plotW / 2);
      const grad = ctx.createLinearGradient(clampX - halfW, 0, clampX + halfW, 0);
      grad.addColorStop(0, 'rgba(0, 230, 118, 0)');
      grad.addColorStop(0.5, 'rgba(0, 230, 118, 0.25)');
      grad.addColorStop(1, 'rgba(0, 230, 118, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(Math.max(padL, clampX - halfW), padT, Math.min(plotW, halfW * 2), plotH);

      const points = [];
      const gaussMax = maxCount;
      for (let px = 0; px <= plotW; px += 1) {
        const t = (px / plotW) * 2 - 1;
        const binNs = t * rangeNs;
        const z = (binNs - hist.meanNs) / (hist.stdDevNs || 1);
        const y = Math.exp(-0.5 * z * z) * gaussMax;
        const py = padT + plotH - (y / maxCount) * plotH * 0.92;
        points.push([padL + px, py]);
      }
      ctx.strokeStyle = 'rgba(0, 230, 118, 0.85)';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      for (let i = 0; i < points.length; i++) {
        const [x, y] = points[i];
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    const threshL = zeroX - (thresholdNs / rangeNs) * (plotW / 2);
    const threshR = zeroX + (thresholdNs / rangeNs) * (plotW / 2);
    ctx.strokeStyle = 'rgba(255, 45, 85, 0.55)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(threshL, padT);
    ctx.lineTo(threshL, padT + plotH);
    ctx.moveTo(threshR, padT);
    ctx.lineTo(threshR, padT + plotH);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.fillStyle = '#8fa0c8';
  ctx.font = '10px "SF Mono", Menlo, Consolas, monospace';
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  const labels = [
    { x: padL, text: '-200μs' },
    { x: padL + plotW / 2 - 14, text: '0' },
    { x: padL + plotW - 44, text: '+200μs' }
  ];
  for (const { x, text } of labels) {
    ctx.fillText(text, x, padT + plotH + 8);
  }
  ctx.textAlign = 'right';
  ctx.fillStyle = '#8fa0c8';
  ctx.fillText('N', padL - 6, padT);
}

function renderTimeline() {
  const canvas = timelineCanvasRef.value;
  const { ctx, w, h } = setupCanvasHiDPI(canvas);
  if (!ctx) return;
  ctx.clearRect(0, 0, w, h);

  const padL = 48, padR = 16, padT = 12, padB = 28;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  ctx.fillStyle = '#0f1729';
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = '#1e2a4a';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padL, padT);
  ctx.lineTo(padL, padT + plotH);
  ctx.lineTo(padL + plotW, padT + plotH);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(41, 121, 255, 0.08)';
  for (let i = 1; i < 6; i++) {
    const y = padT + plotH * i / 6;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
    ctx.stroke();
  }

  const zeroY = padT + plotH / 2;
  ctx.strokeStyle = 'rgba(0, 230, 118, 0.35)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padL, zeroY);
  ctx.lineTo(padL + plotW, zeroY);
  ctx.stroke();

  const thresholdNs = 50000;
  const rangeNs = 200000;
  const threshTop = zeroY - (thresholdNs / rangeNs) * (plotH / 2);
  const threshBot = zeroY + (thresholdNs / rangeNs) * (plotH / 2);
  ctx.strokeStyle = 'rgba(255, 45, 85, 0.45)';
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(padL, threshTop);
  ctx.lineTo(padL + plotW, threshTop);
  ctx.moveTo(padL, threshBot);
  ctx.lineTo(padL + plotW, threshBot);
  ctx.stroke();
  ctx.setLineDash([]);

  const history = offsetHistory.value;
  if (history && history.length > 1) {
    const N = history.length;
    const maxPts = Math.max(N, 300);
    ctx.lineWidth = 1.2;
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, 'rgba(41, 121, 255, 0.2)');
    grad.addColorStop(1, 'rgba(41, 121, 255, 0.95)');
    ctx.strokeStyle = grad;
    ctx.beginPath();
    for (let i = 0; i < N; i++) {
      const pt = history[i];
      const x = padL + (i / (maxPts - 1)) * plotW;
      const y = zeroY + (pt.offsetNs / rangeNs) * (plotH / 2);
      const clamped = Math.max(padT, Math.min(padT + plotH, y));
      if (i === 0) ctx.moveTo(x, clamped);
      else ctx.lineTo(x, clamped);
    }
    ctx.stroke();

    const last = history[N - 1];
    const lastX = padL + ((N - 1) / (maxPts - 1)) * plotW;
    const lastY = zeroY + (last.offsetNs / rangeNs) * (plotH / 2);
    const clampedY = Math.max(padT, Math.min(padT + plotH, lastY));
    const exceeded = Math.abs(last.offsetNs) > thresholdNs;
    ctx.fillStyle = exceeded ? '#ff2d55' : '#2979ff';
    ctx.shadowColor = exceeded ? '#ff2d55' : '#2979ff';
    ctx.shadowBlur = 10;
    ctx.beginPath();
    ctx.arc(lastX, clampedY, 3.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
  }

  ctx.fillStyle = '#8fa0c8';
  ctx.font = '10px "SF Mono", Menlo, Consolas, monospace';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'right';
  ctx.fillText('+200μs', padL - 6, padT);
  ctx.fillText('0μs', padL - 6, zeroY);
  ctx.fillText('-200μs', padL - 6, padT + plotH);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#8fa0c8';
  ctx.fillText(`${history?.length || 0} samples · 时间轴 (从左→右)`, padL + plotW / 2, padT + plotH + 8);
}

function render() {
  renderHistogram();
  renderTimeline();
  rafId.value = requestAnimationFrame(render);
}

onMounted(async () => {
  await nextTick();
  if (!store.ptp.histogram) {
    await store.fetchPtp();
  }
  render();
});

onBeforeUnmount(() => {
  if (rafId.value) cancelAnimationFrame(rafId.value);
  rafId.value = null;
});

window.addEventListener('resize', () => {
  nextTick(render);
});

watch(risk, (v, old) => {
  if ((v === 'warning' || v === 'critical') && old !== v && old !== 'warning' && old !== 'critical') {
    try {
      if (Notification && Notification.permission === 'granted') {
        new Notification('PTP 时钟告警', { body: riskReason.value });
      }
    } catch (_) {}
  }
});
</script>

<template>
  <section class="ptp-panel">
    <header class="ptp-header">
      <div class="left">
        <span class="ptp-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="18" height="18">
            <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.5"/>
            <path d="M12 6 V12 L16 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
          </svg>
        </span>
        <div class="title-block">
          <h2 class="ptp-title">PTP · IEEE 1588 时钟抖动分析</h2>
          <p class="ptp-sub" v-if="ptp.grandmaster">
            Grandmaster: <code>{{ ptp.grandmaster.clockIdentity || ptp.grandmaster }}</code>
            <span v-if="ptp.grandmaster.sourceIp">· {{ ptp.grandmaster.sourceIp }}</span>
          </p>
          <p class="ptp-sub" v-else>等待 Grandmaster 报文...</p>
        </div>
      </div>
      <div class="right">
        <div class="status-chip" :class="statusClass">
          <span class="dot"></span>
          <span class="text">{{ statusLabel }}</span>
        </div>
        <button class="reset-btn" @click="store.resetPtpHistogram()" title="重置直方图">
          <svg viewBox="0 0 24 24" width="14" height="14">
            <path d="M3 12a9 9 0 1 1 3 6.7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
            <path d="M3 20 V12 H11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
          </svg>
          重置
        </button>
      </div>
    </header>

    <div class="metrics">
      <div class="metric">
        <span class="k">MEAN μ</span>
        <span class="v">{{ meanUs }}<small>μs</small></span>
      </div>
      <div class="metric">
        <span class="k">STDDEV σ</span>
        <span class="v" :class="{ warn: Number(stdUs) > 50 }">{{ stdUs }}<small>μs</small></span>
      </div>
      <div class="metric">
        <span class="k">LAST</span>
        <span class="v" :class="{ warn: Number(lastUs) > 50 }">{{ lastUs }}<small>μs</small></span>
      </div>
      <div class="metric">
        <span class="k">SAMPLES</span>
        <span class="v">{{ sampleCount.toLocaleString() }}</span>
      </div>
      <div class="metric risk">
        <span class="k">RISK</span>
        <span class="v reason" :class="statusClass" :title="riskReason">{{ riskReason }}</span>
      </div>
    </div>

    <div class="charts">
      <div class="chart">
        <div class="chart-title">
          <span>Offset 直方图 · 100ns/bin</span>
          <span class="chart-note">红色阈值线 = ±50μs（口型同步容差）</span>
        </div>
        <canvas ref="histogramCanvasRef" class="histogram-canvas"></canvas>
      </div>
      <div class="chart">
        <div class="chart-title">
          <span>时间轴偏移 · Offset vs. Time</span>
          <span class="chart-note">红点 = 当前值超出阈值</span>
        </div>
        <canvas ref="timelineCanvasRef" class="timeline-canvas"></canvas>
      </div>
    </div>
  </section>
</template>

<style scoped>
.ptp-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 16px;
  box-shadow: var(--shadow);
}

.ptp-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.left { display: flex; align-items: center; gap: 12px; }
.right { display: flex; align-items: center; gap: 12px; }

.ptp-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px; height: 36px;
  background: rgba(0, 230, 118, 0.1);
  color: var(--green);
  border: 1px solid rgba(0, 230, 118, 0.25);
  border-radius: 6px;
}
.title-block { display: flex; flex-direction: column; gap: 3px; }
.ptp-title {
  font-size: 14px;
  font-weight: 700;
  color: var(--text);
  letter-spacing: 0.5px;
  margin: 0;
}
.ptp-sub {
  font-size: 11px;
  color: var(--text-dim);
  margin: 0;
  font-family: "SF Mono", Menlo, Consolas, monospace;
}
.ptp-sub code {
  background: var(--bg-2);
  border: 1px solid var(--border);
  border-radius: 3px;
  padding: 1px 6px;
  font-size: 10.5px;
  color: var(--text);
}

.status-chip {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 7px 14px;
  border-radius: 4px;
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.8px;
  text-transform: uppercase;
  border: 1px solid var(--border);
  background: var(--bg-2);
  color: var(--text);
}
.status-chip .dot {
  width: 8px; height: 8px; border-radius: 50%;
  background: var(--text-dim);
  box-shadow: 0 0 0 0 transparent;
}
.status-chip.status-ok {
  background: rgba(0, 230, 118, 0.1);
  border-color: rgba(0, 230, 118, 0.3);
  color: var(--green);
}
.status-chip.status-ok .dot {
  background: var(--green);
  box-shadow: 0 0 10px rgba(0, 230, 118, 0.7);
  animation: pulseGreen 2s ease-in-out infinite;
}
.status-chip.status-warning {
  background: rgba(255, 107, 53, 0.1);
  border-color: rgba(255, 107, 53, 0.35);
  color: #ff9b69;
}
.status-chip.status-warning .dot {
  background: var(--accent-2);
  box-shadow: 0 0 10px rgba(255, 107, 53, 0.7);
  animation: pulseOrange 1s ease-in-out infinite;
}
.status-chip.status-critical {
  background: rgba(255, 45, 85, 0.12);
  border-color: rgba(255, 45, 85, 0.45);
  color: var(--accent);
}
.status-chip.status-critical .dot {
  background: var(--accent);
  box-shadow: 0 0 12px rgba(255, 45, 85, 0.9);
  animation: pulseRed 0.6s ease-in-out infinite;
}
.status-chip.status-unknown .dot { background: var(--text-dim); }

@keyframes pulseGreen { 0%,100% { opacity: 1; } 50% { opacity: 0.3; } }
@keyframes pulseOrange { 0%,100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.4; transform: scale(1.3); } }
@keyframes pulseRed { 0%,100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.3; transform: scale(1.6); } }

.reset-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 12px;
  border: 1px solid var(--border);
  background: var(--bg-2);
  color: var(--text-dim);
  border-radius: 4px;
  font-size: 11.5px;
  font-weight: 600;
  transition: all 100ms ease;
}
.reset-btn:hover { background: var(--border); color: var(--text); }

.metrics {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 10px;
}
.metric {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 14px;
  background: var(--bg-2);
  border: 1px solid var(--border);
  border-radius: 4px;
}
.metric.k {
  font-size: 9.5px;
  letter-spacing: 1.6px;
  text-transform: uppercase;
  color: var(--text-dim);
  font-weight: 600;
}
.metric.v {
  font-size: 18px;
  font-weight: 700;
  color: var(--text);
  font-variant-numeric: tabular-nums;
  font-family: "SF Mono", Menlo, Consolas, monospace;
}
.metric.v small {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-dim);
  margin-left: 3px;
}
.metric.v.warn { color: var(--accent); }
.metric.risk .v.reason {
  font-size: 11px;
  font-family: inherit;
  letter-spacing: 0;
  line-height: 1.35;
  max-height: 40px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.metric.risk .v.status-ok { color: var(--green); }
.metric.risk .v.status-warning { color: var(--accent-2); }
.metric.risk .v.status-critical { color: var(--accent); }

.charts {
  display: grid;
  grid-template-columns: 1.2fr 1fr;
  gap: 14px;
}
.chart {
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--bg-2);
  border: 1px solid var(--border);
  border-radius: 5px;
  padding: 10px 10px 6px 10px;
}
.chart-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10.5px;
  color: var(--text-dim);
  letter-spacing: 0.8px;
  text-transform: uppercase;
  padding: 0 4px;
}
.chart-note {
  font-size: 10px;
  letter-spacing: 0.2px;
  text-transform: none;
  opacity: 0.75;
}
.histogram-canvas, .timeline-canvas {
  width: 100%;
  height: 220px;
  border-radius: 3px;
  display: block;
}

@media (max-width: 1100px) {
  .charts { grid-template-columns: 1fr; }
  .metrics { grid-template-columns: repeat(3, 1fr); }
}
@media (max-width: 720px) {
  .metrics { grid-template-columns: repeat(2, 1fr); }
}
</style>
