import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import EventEmitter from 'events';

import {
  IgmpGateway,
  onceWithTimeout,
  DisposableListenerRegistry,
  TimeoutError,
  buildIgmpV3Join
} from '../src/igmpGateway.js';
import { CrosspointMatrix } from '../src/crosspointMatrix.js';
import { loadMockData } from '../src/mockData.js';

describe('buildIgmpV3Join', () => {
  test('produces a 16-byte IGMPv3 report for a single group with no sources', () => {
    const buf = buildIgmpV3Join('239.255.10.1', []);
    assert.equal(buf.length, 16);
    assert.equal(buf[0], 0x22);
    assert.equal(buf[6], 0);
    assert.equal(buf[7], 1);
    assert.equal(buf[8], 0x03);
    assert.equal(buf[10], 0);
    assert.equal(buf[11], 0);
    assert.equal(buf[12], 239);
    assert.equal(buf[13], 255);
    assert.equal(buf[14], 10);
    assert.equal(buf[15], 1);
  });

  test('includes correct source count and addresses (2 sources -> 24 bytes)', () => {
    const buf = buildIgmpV3Join('239.255.10.1', ['10.0.1.11', '10.0.1.12']);
    assert.equal(buf.length, 24);
    assert.equal(buf[10], 0);
    assert.equal(buf[11], 2);
    assert.equal(buf[16], 10);
    assert.equal(buf[17], 0);
    assert.equal(buf[18], 1);
    assert.equal(buf[19], 11);
    assert.equal(buf[20], 10);
    assert.equal(buf[21], 0);
    assert.equal(buf[22], 1);
    assert.equal(buf[23], 12);
  });
});

describe('onceWithTimeout', () => {
  test('resolves on first event emission', async () => {
    const ee = new EventEmitter();
    const p = onceWithTimeout(ee, 'x', 200);
    ee.emit('x', 42);
    assert.equal(await p, 42);
    assert.equal(ee.listenerCount('x'), 0);
  });

  test('rejects with TimeoutError and removes listener if event never fires', async () => {
    const ee = new EventEmitter();
    const p = onceWithTimeout(ee, 'y', 50);
    await assert.rejects(p, TimeoutError);
    assert.equal(ee.listenerCount('y'), 0);
  });
});

describe('DisposableListenerRegistry', () => {
  test('tracks and disposes all added listeners', () => {
    const ee = new EventEmitter();
    const reg = new DisposableListenerRegistry(ee);
    const h1 = () => {};
    const h2 = () => {};
    reg.add('a', h1);
    reg.add('a', h2);
    reg.add('b', () => {});
    assert.equal(ee.listenerCount('a'), 2);
    assert.equal(ee.listenerCount('b'), 1);
    assert.equal(reg.size, 3);
    reg.remove('a', h1);
    assert.equal(ee.listenerCount('a'), 1);
    assert.equal(reg.size, 2);
    reg.dispose();
    assert.equal(ee.listenerCount('a'), 0);
    assert.equal(ee.listenerCount('b'), 0);
    assert.equal(reg.size, 0);
  });

  test('does not leak across 1000 add/dispose cycles', () => {
    const ee = new EventEmitter();
    for (let i = 0; i < 1000; i++) {
      const reg = new DisposableListenerRegistry(ee);
      reg.add('ev', () => {});
      reg.add('ev', () => {});
      reg.dispose();
    }
    assert.equal(ee.listenerCount('ev'), 0);
  });
});

describe('IgmpGateway', () => {
  test('join and leave do not accumulate bus listeners over 50 cycles', { timeout: 10000 }, async () => {
    const gw = new IgmpGateway();
    const busListenersBefore = gw.bus.listenerCount();
    for (let i = 0; i < 50; i++) {
      const group = `239.255.${100 + (i % 10)}.${(i % 200) + 1}`;
      await gw.join(group, 5004 + (i % 5));
      await gw.leave(group, 5004 + (i % 5));
    }
    const busListenersAfter = gw.bus.listenerCount();
    assert.equal(busListenersAfter, busListenersBefore);
    assert.equal(gw.diagnosticInfo().subscriptionCount, 0);
    gw.destroy();
  });

  test('concurrent joins on the same group reuse the subscription', async () => {
    const gw = new IgmpGateway();
    const [a, b] = await Promise.all([
      gw.join('239.255.77.77', 6000),
      gw.join('239.255.77.77', 6000)
    ]);
    assert.ok(a.ok);
    assert.ok(b.ok);
    assert.equal(gw.diagnosticInfo().subscriptionCount, 1);
    await gw.leave('239.255.77.77', 6000);
    assert.equal(gw.diagnosticInfo().subscriptionCount, 0);
    gw.destroy();
  });
});

describe('CrosspointMatrix subscribe/dispose pattern', () => {
  test('does not leak matrix listeners over 2000 subscribe-dispose cycles', () => {
    const { sources, destinations } = loadMockData();
    const m = new CrosspointMatrix();
    m.setSources(sources);
    m.setDestinations(destinations);

    const before = m.listenerCount();
    for (let i = 0; i < 2000; i++) {
      const sub = m.subscribe('route:changed', () => {});
      if (i % 2 === 0) sub.off(); else sub.dispose();
    }
    const after = m.listenerCount();
    assert.equal(after, before);
    m.destroy();
  });

  test('200 rapid switches on the same destination do not leak listeners or pending switches', { timeout: 20000 }, async () => {
    const { sources, destinations } = loadMockData();
    const m = new CrosspointMatrix();
    m.setSources(sources);
    m.setDestinations(destinations);

    const srcIds = sources.slice(0, 5).map(s => s.id);
    const destId = destinations[0].id;

    const listenersBefore = m.listenerCount();

    for (let i = 0; i < 200; i++) {
      const srcId = srcIds[i % srcIds.length];
      await m.switch(srcId, destId);
    }

    const diag = m.diagnosticInfo();
    assert.ok(diag.pendingSwitches === 0, `pendingSwitches should be 0, got ${diag.pendingSwitches}`);
    assert.equal(m.listenerCount(), listenersBefore);
    assert.equal(diag.routes, 1);
    assert.ok(diag.igmp.subscriptionCount <= 1);

    await m.release(destId);
    assert.equal(m.diagnosticInfo().routes, 0);
    m.destroy();
  });
});
