// Simulates every phone's sensor stream off the main thread, so the page
// stays smooth (especially on phones) while the demo prepares an earthquake.

import { LiveSimulation } from '../../src/server/live-sim.js';

self.onmessage = async (e) => {
  const { scenario, nPhones, seed } = e.data;
  const s = new LiveSimulation({ scenario, nPhones, seed });
  await s.prepare((done, total) => self.postMessage({ type: 'progress', done, total }));
  self.postMessage({ type: 'done', phones: s.phones, truths: [...s.truths], messages: s.messages });
};
