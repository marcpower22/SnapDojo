// The browser's Python: one worker, kept between runs, replaced after a timeout, a crash or ■ Stop.
// Student code runs here, never on the server. Only run the signed-in user's own code: Python can reach
// JavaScript, so it can call the API with their session.
window.pyRunner = (() => {
  const TIMEOUT_MS = 5000; // per run, as in PyCharm; loading Python doesn't count
  let worker = null, ready = null, pending = null;

  function stop(reason = 'Stopped') {
    if (worker) worker.terminate();
    worker = ready = null;
    if (pending) { const p = pending; pending = null; p.reject(new Error(reason)); }
  }

  function load() {
    if (ready) return ready;
    worker = new Worker('/py-worker.js', { type: 'module' });
    ready = new Promise((resolve, reject) => {
      pending = { reject };
      const failed = msg => stop(`Python could not load: ${msg}`);
      worker.onerror = e => failed(e.message || 'worker error');
      worker.onmessage = ({ data }) => {
        if (data.type === 'failed') return failed(data.error);
        pending = null; resolve(worker);
      };
    });
    return ready;
  }

  // -> {output, error}; rejects if stopped or Python can't load
  async function run(code, input = '', echo = false) {
    const w = await load();
    input = input.replace(/\r\n?/g, '\n');
    if (input && !input.endsWith('\n')) input += '\n';
    return new Promise((resolve, reject) => {
      const done = (result, restart) => {
        clearTimeout(timer); pending = null;
        if (restart) stop();
        resolve(result);
      };
      const timer = setTimeout(() => done({ output: '', error: `Stopped after ${TIMEOUT_MS / 1000} s (endless loop?)` }, true), TIMEOUT_MS);
      pending = { reject: e => { clearTimeout(timer); reject(e); } };
      w.onmessage = ({ data }) => done({ output: data.output || '', error: data.error || '' }, data.type === 'crashed');
      w.postMessage({ code, input, echo });
    });
  }

  return { run, load, stop };
})();
