/* ==========================================================================
   VoxFlow Local Persistence & Reactive Store
   ========================================================================== */

import { createDefaultState } from './data.js';

const STORAGE_KEY = 'voxflow_android_state_v2';

function mergeDeep(target, source) {
  if (!source || typeof source !== 'object') return target;
  const output = Array.isArray(target) ? [...target] : { ...target };
  for (const key of Object.keys(source)) {
    const val = source[key];
    if (Array.isArray(val)) {
      output[key] = [...val];
    } else if (val && typeof val === 'object' && target[key] && typeof target[key] === 'object' && !Array.isArray(target[key])) {
      output[key] = mergeDeep(target[key], val);
    } else if (val !== undefined) {
      output[key] = val;
    }
  }
  return output;
}

class VoxStore {
  constructor() {
    this.state = this.load();
    this.listeners = new Set();
  }

  load() {
    const defaults = createDefaultState();
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaults;
      const parsed = JSON.parse(raw);
      return mergeDeep(defaults, parsed);
    } catch {
      return defaults;
    }
  }

  save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // Ignore quota errors in private browsing
    }
  }

  getState() {
    return this.state;
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  notify(reason = 'update') {
    this.save();
    for (const fn of this.listeners) {
      try {
        fn(this.state, reason);
      } catch (err) {
        console.error('Store listener error:', err);
      }
    }
  }

  update(mutator, reason = 'update') {
    mutator(this.state);
    this.notify(reason);
  }

  resetAll() {
    this.state = createDefaultState();
    this.notify('reset');
  }
}

export const store = new VoxStore();
