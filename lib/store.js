'use strict';

/**
 * JSON file store with an in-process write queue. This is the default backend
 * and stays fully functional on its own; the Supabase driver in db/supabase.js
 * implements the same capture/redirect interfaces when env keys are present.
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

function readJson(file, fallback) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    if (!text.trim()) return fallback;
    return JSON.parse(text);
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  }
}

function writeJson(file, value) {
  const tmp = file + '.' + process.pid + '.tmp';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n");
  fs.renameSync(tmp, file);
}

/** Serialises async work so two requests never interleave a read/modify/write. */
function createQueue() {
  let tail = Promise.resolve();
  return function run(task) {
    const next = tail.then(task, task);
    tail = next.catch(() => {});
    return next;
  };
}

function createStore(file, fallback) {
  const run = createQueue();
  const initial = () => (typeof fallback === 'function' ? fallback() : fallback);
  return {
    file,
    db: false,
    read() { return readJson(file, initial()); },
    update(mutator) {
      return run(() => {
        const current = readJson(file, initial());
        const next = mutator(current);
        writeJson(file, next === undefined ? current : next);
        return next === undefined ? current : next;
      });
    },
    write(value) { return run(() => writeJson(file, value)); }
  };
}

/** Creates the data directory and any missing files it needs. */
function ensure(dir, names) {
  fs.mkdirSync(dir, { recursive: true });
  for (const name of names) {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) fs.writeFileSync(file, '[]\n');
  }
}

module.exports = { createStore, readJson, writeJson, fsp, ensure };

