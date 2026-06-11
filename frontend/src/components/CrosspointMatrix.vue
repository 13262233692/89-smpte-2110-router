<script setup>
import { computed, ref } from 'vue';
import { useMatrixStore } from '../store/matrix.js';

const store = useMatrixStore();

const hoverCell = ref(null);
const confirmMode = ref(false);
const pendingSwitch = ref(null);

const sources = computed(() => store.sources);
const destinations = computed(() => store.destinations);
const routes = computed(() => store.routes);

function isLocked(sourceId, destinationId) {
  return routes.value.some(r => r.sourceId === sourceId && r.destinationId === destinationId);
}

function isPending(sourceId, destinationId) {
  return store.pending.has(`${sourceId}:${destinationId}`);
}

function getSourceFormatLabel(src) {
  const fmt = src.format || '';
  if (fmt.includes('video')) return 'V';
  if (fmt.includes('audio')) return 'A';
  return '?';
}

function onCellClick(sourceId, destinationId) {
  if (isLocked(sourceId, destinationId)) {
    store.releaseRoute(destinationId);
    return;
  }
  if (confirmMode.value) {
    pendingSwitch.value = { sourceId, destinationId };
  } else {
    store.switchRoute(sourceId, destinationId);
  }
}

function confirmSwitch() {
  if (pendingSwitch.value) {
    store.switchRoute(pendingSwitch.value.sourceId, pendingSwitch.value.destinationId);
    pendingSwitch.value = null;
  }
}

function cancelSwitch() {
  pendingSwitch.value = null;
}

function getRowRoute(destId) {
  return routes.value.find(r => r.destinationId === destId);
}

function formatLockTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return d.toLocaleTimeString('zh-CN', { hour12: false });
}

function enterHover(sourceId, destinationId) {
  hoverCell.value = { sourceId, destinationId };
}

function leaveHover() {
  hoverCell.value = null;
}

const hoveredSource = computed(() => hoverCell.value ? store.getSource(hoverCell.value.sourceId) : null);
const hoveredDest = computed(() => hoverCell.value ? store.getDestination(hoverCell.value.destinationId) : null);
const hoveredRoute = computed(() => {
  if (!hoverCell.value) return null;
  return routes.value.find(r => r.sourceId === hoverCell.value.sourceId && r.destinationId === hoverCell.value.destinationId);
});
</script>

<template>
  <div class="crosspoint-wrapper">
    <div class="matrix-header">
      <div class="status-bar">
        <div class="status-item">
          <span class="label">SOURCES</span>
          <span class="value">{{ sources.length }}</span>
        </div>
        <div class="status-item">
          <span class="label">DESTINATIONS</span>
          <span class="value">{{ destinations.length }}</span>
        </div>
        <div class="status-item">
          <span class="label">ACTIVE ROUTES</span>
          <span class="value active">{{ routes.length }}</span>
        </div>
        <div class="status-item ws">
          <span class="label">WS</span>
          <span class="value" :class="{ online: store.connected, offline: !store.connected }">
            {{ store.connected ? 'LIVE' : 'OFF' }}
          </span>
        </div>
        <div class="spacer"></div>
        <label class="confirm-toggle">
          <input type="checkbox" v-model="confirmMode" />
          <span>确认切换</span>
        </label>
        <div class="last-update">
          <span v-if="store.lastUpdate">{{ formatLockTime(store.lastUpdate) }}</span>
        </div>
      </div>
    </div>

    <div class="matrix-container">
      <div class="matrix-scroll">
        <table class="crosspoint-matrix">
          <thead>
            <tr>
              <th class="corner">
                <div class="corner-inner">
                  <span class="dest-label">DEST ↓</span>
                  <span class="src-label">SRC →</span>
                </div>
              </th>
              <th v-for="src in sources" :key="src.id" class="src-header">
                <div class="src-inner">
                  <span class="fmt" :class="src.format?.includes('audio') ? 'audio' : 'video'">{{ getSourceFormatLabel(src) }}</span>
                  <span class="src-name" :title="src.description">{{ src.label }}</span>
                </div>
              </th>
              <th class="route-col">
                <span>ACTIVE ROUTE</span>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="dest in destinations" :key="dest.id" class="dest-row">
              <td class="dest-header">
                <span class="dest-name" :title="dest.description">{{ dest.label }}</span>
              </td>
              <td
                v-for="src in sources"
                :key="src.id"
                class="cell"
                :class="{
                  locked: isLocked(src.id, dest.id),
                  hovered: hoverCell?.sourceId === src.id && hoverCell?.destinationId === dest.id,
                  pending: isPending(src.id, dest.id),
                  'src-hover': hoverCell?.sourceId === src.id,
                  'dest-hover': hoverCell?.destinationId === dest.id
                }"
                @click="onCellClick(src.id, dest.id)"
                @mouseenter="enterHover(src.id, dest.id)"
                @mouseleave="leaveHover"
              >
                <span class="dot" v-if="isLocked(src.id, dest.id)"></span>
              </td>
              <td class="route-info">
                <template v-if="getRowRoute(dest.id)">
                  <span class="route-src">{{ store.getSource(getRowRoute(dest.id).sourceId)?.label || '—' }}</span>
                  <span class="route-meta">
                    {{ getRowRoute(dest.id).multicast }} · PT{{ getRowRoute(dest.id).payloadType }}
                  </span>
                </template>
                <span v-else class="no-route">— 空闲 —</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="matrix-footer">
      <div class="legend">
        <span class="legend-item"><span class="swatch locked"></span>已锁定 (IGMP JOIN)</span>
        <span class="legend-item"><span class="swatch hover"></span>悬停预览</span>
        <span class="legend-item"><span class="swatch idle"></span>空闲</span>
      </div>
      <div class="hover-detail" v-if="hoveredSource && hoveredDest">
        <template v-if="hoveredRoute">
          <span class="detail-tag locked">LOCKED</span>
          <span class="detail-multicast">{{ hoveredRoute.multicast }}:{{ hoveredRoute.port }}</span>
          <span class="detail-standard">{{ hoveredRoute.standard }}</span>
        </template>
        <template v-else>
          <span class="detail-tag ready">READY</span>
          <span class="detail-src">{{ hoveredSource.label }}</span>
          <span class="detail-arrow">→</span>
          <span class="detail-dest">{{ hoveredDest.label }}</span>
        </template>
      </div>
    </div>

    <div v-if="pendingSwitch" class="confirm-overlay" @click.self="cancelSwitch">
      <div class="confirm-panel">
        <h3>确认路由切换</h3>
        <div class="confirm-body">
          <div class="confirm-row">
            <span class="confirm-label">SOURCE</span>
            <span class="confirm-value">{{ store.getSource(pendingSwitch.sourceId)?.label }}</span>
          </div>
          <div class="confirm-arrow">↓</div>
          <div class="confirm-row">
            <span class="confirm-label">DESTINATION</span>
            <span class="confirm-value">{{ store.getDestination(pendingSwitch.destinationId)?.label }}</span>
          </div>
        </div>
        <div class="confirm-actions">
          <button class="btn cancel" @click="cancelSwitch">取消</button>
          <button class="btn ok" @click="confirmSwitch">确认切换 (IGMP JOIN)</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.crosspoint-wrapper {
  display: flex;
  flex-direction: column;
  height: 100%;
  gap: 0;
}

.matrix-header {
  padding: 14px 20px;
  border-bottom: 1px solid var(--border);
  background: var(--panel);
  flex-shrink: 0;
}

.status-bar {
  display: flex;
  align-items: center;
  gap: 24px;
}

.status-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.status-item .label {
  font-size: 10px;
  letter-spacing: 1.5px;
  color: var(--text-dim);
  text-transform: uppercase;
}
.status-item .value {
  font-size: 20px;
  font-weight: 700;
  color: var(--text);
  font-variant-numeric: tabular-nums;
}
.status-item .value.active { color: var(--green); }
.status-item .value.online { color: var(--green); }
.status-item .value.offline { color: var(--accent); }

.status-item.ws { padding-left: 16px; border-left: 1px solid var(--border); }

.spacer { flex: 1; }

.confirm-toggle {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-dim);
  cursor: pointer;
}
.confirm-toggle input {
  accent-color: var(--accent);
  cursor: pointer;
}

.last-update {
  font-family: "SF Mono", Menlo, Consolas, monospace;
  font-size: 12px;
  color: var(--text-dim);
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: 4px;
}

.matrix-container {
  flex: 1;
  overflow: auto;
  padding: 20px;
}

.matrix-scroll {
  min-width: 100%;
  display: inline-block;
}

.crosspoint-matrix {
  border-collapse: separate;
  border-spacing: 0;
}

.corner {
  background: linear-gradient(135deg, var(--bg-2), var(--panel));
  border: 1px solid var(--border);
  min-width: 220px;
  width: 220px;
  height: 80px;
  position: sticky;
  top: 0;
  left: 0;
  z-index: 3;
}
.corner-inner {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 100%;
  color: var(--text-dim);
  font-size: 10px;
  letter-spacing: 2px;
  text-transform: uppercase;
}

.src-header {
  background: var(--panel);
  border: 1px solid var(--border);
  border-left: none;
  position: sticky;
  top: 0;
  z-index: 2;
  min-width: 72px;
  width: 72px;
  height: 80px;
  padding: 0;
}
.src-header:nth-child(even) { background: var(--bg-2); }
.src-inner {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 6px 4px;
  height: 100%;
}
.src-header .fmt {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 3px;
  font-size: 10px;
  font-weight: 700;
  background: rgba(41, 121, 255, 0.2);
  color: var(--blue);
}
.src-header .fmt.audio { background: rgba(0, 230, 118, 0.15); color: var(--green); }
.src-name {
  font-size: 10px;
  text-align: center;
  color: var(--text);
  font-weight: 600;
  writing-mode: vertical-rl;
  transform: rotate(180deg);
  letter-spacing: 1px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-height: 56px;
}

.route-col {
  position: sticky;
  top: 0;
  background: var(--panel);
  border: 1px solid var(--border);
  border-left: none;
  z-index: 2;
  min-width: 220px;
  font-size: 10px;
  letter-spacing: 1.5px;
  color: var(--text-dim);
  text-transform: uppercase;
}

.dest-row .dest-header {
  background: var(--panel);
  border: 1px solid var(--border);
  border-top: none;
  position: sticky;
  left: 0;
  z-index: 1;
  min-width: 220px;
  width: 220px;
  height: 48px;
  padding: 0 14px;
  text-align: left;
}
.dest-row:nth-child(even) .dest-header { background: var(--bg-2); }
.dest-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
  letter-spacing: 0.5px;
}

.cell {
  border: 1px solid var(--border);
  border-top: none;
  border-left: none;
  background: var(--panel);
  width: 72px;
  height: 48px;
  cursor: pointer;
  position: relative;
  transition: background 80ms ease, border-color 80ms ease;
  display: flex;
  align-items: center;
  justify-content: center;
}
.dest-row:nth-child(even) .cell { background: var(--bg-2); }

.cell .dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--locked);
  box-shadow: 0 0 12px rgba(255, 45, 85, 0.9), 0 0 2px rgba(255, 255, 255, 0.4) inset;
}

.cell:hover {
  background: var(--hover);
  z-index: 1;
}
.cell.src-hover { background: rgba(41, 121, 255, 0.06); }
.cell.dest-hover { background: rgba(41, 121, 255, 0.06); }
.cell.hovered {
  background: rgba(41, 121, 255, 0.18);
  outline: 2px solid var(--blue);
  outline-offset: -2px;
  z-index: 2;
}
.cell.locked {
  background: rgba(255, 45, 85, 0.18);
  border-color: rgba(255, 45, 85, 0.5);
}
.cell.locked .dot { animation: pulse 1.8s ease-in-out infinite; }
.cell.pending {
  background: rgba(255, 107, 53, 0.2);
  border-color: var(--accent-2);
}

@keyframes pulse {
  0%, 100% { box-shadow: 0 0 12px rgba(255, 45, 85, 0.9), 0 0 2px rgba(255, 255, 255, 0.4) inset; }
  50% { box-shadow: 0 0 20px rgba(255, 45, 85, 1), 0 0 4px rgba(255, 255, 255, 0.6) inset; }
}

.route-info {
  border: 1px solid var(--border);
  border-top: none;
  border-left: none;
  background: var(--panel);
  padding: 0 14px;
  min-width: 220px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
  font-family: "SF Mono", Menlo, Consolas, monospace;
}
.dest-row:nth-child(even) .route-info { background: var(--bg-2); }
.route-src { font-size: 12px; font-weight: 600; color: var(--green); }
.route-meta { font-size: 10px; color: var(--text-dim); }
.no-route { font-size: 12px; color: var(--text-dim); }

.matrix-footer {
  padding: 12px 20px;
  border-top: 1px solid var(--border);
  background: var(--panel);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-shrink: 0;
}
.legend {
  display: flex;
  gap: 18px;
  align-items: center;
}
.legend-item {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--text-dim);
}
.swatch {
  width: 14px;
  height: 14px;
  border-radius: 3px;
  border: 1px solid var(--border);
}
.swatch.locked {
  background: rgba(255, 45, 85, 0.25);
  border-color: rgba(255, 45, 85, 0.5);
  box-shadow: 0 0 6px rgba(255, 45, 85, 0.4);
}
.swatch.hover {
  background: rgba(41, 121, 255, 0.18);
  border-color: var(--blue);
}
.swatch.idle {
  background: var(--panel);
}

.hover-detail {
  display: flex;
  align-items: center;
  gap: 10px;
  font-family: "SF Mono", Menlo, Consolas, monospace;
  font-size: 11px;
}
.detail-tag {
  padding: 3px 8px;
  border-radius: 3px;
  font-weight: 700;
  letter-spacing: 1px;
}
.detail-tag.locked { background: rgba(255, 45, 85, 0.2); color: var(--accent); }
.detail-tag.ready { background: rgba(0, 230, 118, 0.15); color: var(--green); }
.detail-multicast { color: var(--text); }
.detail-standard { color: var(--text-dim); }
.detail-src { color: var(--text); font-weight: 600; }
.detail-arrow { color: var(--text-dim); }
.detail-dest { color: var(--text); font-weight: 600; }

.confirm-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.7);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 100;
  animation: fadein 120ms ease;
}
@keyframes fadein {
  from { opacity: 0; }
  to { opacity: 1; }
}
.confirm-panel {
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 6px;
  width: 420px;
  padding: 24px;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.6);
}
.confirm-panel h3 {
  font-size: 16px;
  font-weight: 700;
  color: var(--text);
  margin-bottom: 20px;
  letter-spacing: 1px;
}
.confirm-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 24px;
}
.confirm-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 16px;
  background: var(--bg-2);
  border: 1px solid var(--border);
  border-radius: 4px;
}
.confirm-label {
  font-size: 10px;
  letter-spacing: 1.5px;
  color: var(--text-dim);
  text-transform: uppercase;
}
.confirm-value {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}
.confirm-arrow {
  text-align: center;
  font-size: 18px;
  color: var(--accent);
  font-weight: 700;
}
.confirm-actions {
  display: flex;
  gap: 10px;
  justify-content: flex-end;
}
.btn {
  padding: 10px 18px;
  border-radius: 4px;
  border: 1px solid var(--border);
  background: var(--bg-2);
  color: var(--text);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.5px;
  transition: all 100ms ease;
}
.btn:hover { background: var(--border); }
.btn.ok {
  background: var(--accent);
  border-color: var(--accent);
  color: white;
}
.btn.ok:hover { background: #e02247; }
</style>
