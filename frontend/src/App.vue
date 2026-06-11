<script setup>
import { onMounted, onBeforeUnmount } from 'vue';
import CrosspointMatrix from './components/CrosspointMatrix.vue';
import PtpHistogram from './components/PtpHistogram.vue';
import { useMatrixStore } from './store/matrix.js';

const store = useMatrixStore();

onMounted(async () => {
  await Promise.all([store.fetchMatrix(), store.fetchPtp()]);
  store.connectWebSocket();
  try {
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }
  } catch (_) {}
});

onBeforeUnmount(() => {
  store.closeWebSocket();
});
</script>

<template>
  <div class="app">
    <header class="app-header">
      <div class="brand">
        <div class="logo">
          <svg viewBox="0 0 24 24" width="22" height="22">
            <rect x="2" y="2" width="20" height="20" rx="2" fill="none" stroke="#2979ff" stroke-width="1.5"/>
            <path d="M2 8 L22 8" stroke="#ff2d55" stroke-width="1.5"/>
            <path d="M8 8 L8 22" stroke="#ff2d55" stroke-width="1.5"/>
            <circle cx="8" cy="8" r="2.5" fill="#00e676"/>
            <circle cx="4" cy="5" r="1.2" fill="#2979ff"/>
            <circle cx="16" cy="5" r="1.2" fill="#2979ff"/>
            <circle cx="4" cy="16" r="1.2" fill="#2979ff"/>
          </svg>
        </div>
        <div class="title-block">
          <h1 class="app-title">SMPTE ST 2110 · IP Studio Matrix</h1>
          <p class="app-sub">NMOS IS-04/05 · IGMP v3 · IEEE 1588 PTP · 10Gbps 无压缩视音频调度</p>
        </div>
      </div>
      <div class="header-right">
        <span class="sys-tag">国家级广播电视台 · 一号演播厅</span>
      </div>
    </header>
    <main class="app-main">
      <div class="matrix-pane">
        <CrosspointMatrix />
      </div>
      <div class="ptp-pane">
        <PtpHistogram />
      </div>
    </main>
  </div>
</template>

<style scoped>
.app {
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--bg);
}

.app-header {
  padding: 12px 22px;
  border-bottom: 1px solid var(--border);
  background: linear-gradient(180deg, rgba(41, 121, 255, 0.05), transparent), var(--panel);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
}

.brand {
  display: flex;
  align-items: center;
  gap: 14px;
}

.logo {
  width: 38px;
  height: 38px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg-2);
  border: 1px solid var(--border);
  border-radius: 6px;
}

.title-block {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.app-title {
  font-size: 15px;
  font-weight: 700;
  color: var(--text);
  letter-spacing: 0.5px;
  margin: 0;
}

.app-sub {
  font-size: 10.5px;
  color: var(--text-dim);
  letter-spacing: 0.8px;
  font-family: "SF Mono", Menlo, Consolas, monospace;
  margin: 0;
}

.header-right {
  display: flex;
  align-items: center;
  gap: 12px;
}

.sys-tag {
  display: inline-flex;
  align-items: center;
  padding: 5px 12px;
  background: rgba(255, 45, 85, 0.1);
  color: var(--accent);
  border: 1px solid rgba(255, 45, 85, 0.3);
  border-radius: 4px;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 1px;
}

.app-main {
  flex: 1;
  overflow: auto;
  display: grid;
  grid-template-columns: minmax(0, 1.8fr) minmax(0, 1fr);
  grid-template-rows: 1fr;
  gap: 14px;
  padding: 14px;
}

.matrix-pane {
  overflow: auto;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 6px;
  box-shadow: var(--shadow);
  display: flex;
  flex-direction: column;
}

.ptp-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

@media (max-width: 1400px) {
  .app-main {
    grid-template-columns: 1fr;
    grid-template-rows: auto auto;
  }
}
</style>
