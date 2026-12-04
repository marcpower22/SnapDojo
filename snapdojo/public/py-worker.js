// Runs Python (Pyodide: CPython compiled to WebAssembly) off the page's main thread, so the page stays responsive
// and an endless loop can be stopped by ending the worker. Behaves like py/test_runner.py.
import { loadPyodide } from '/pyodide/pyodide.mjs';

const HARNESS = `
import builtins, io, sys, traceback

class _Out(io.StringIO):
    def write(self, s):
        if self.tell() + len(s) > 100_000:
            raise RuntimeError('Too much output (endless loop?)')
        return super().write(s)

def _run(code, stdin_text, echo):
    out = _Out()
    sys.stdin = io.StringIO(stdin_text)
    sys.stdout = sys.stderr = out

    def _input(prompt=''):
        line = sys.stdin.readline()
        if not line:
            raise EOFError('EOF when reading a line (there are no more input lines)')
        line = line[:-1] if line.endswith('\\n') else line
        if echo:  # tests compare only what the program prints, so they leave this off
            out.write(str(prompt) + line + '\\n')
        return line

    real_input, builtins.input = builtins.input, _input
    error = ''
    try:
        exec(compile(code, 'main.py', 'exec'), {'__name__': '__main__', '__builtins__': builtins})
    except SystemExit as e:
        if e.code not in (None, 0):
            error = str(e.code)
    except BaseException as e:
        # drop this harness's frame so the traceback looks like a normal run
        error = ''.join(traceback.format_exception(type(e), e, e.__traceback__.tb_next))
    finally:
        builtins.input = real_input
        sys.stdin, sys.stdout, sys.stderr = sys.__stdin__, sys.__stdout__, sys.__stderr__
    return out.getvalue(), error
`;

let run;
const ready = loadPyodide().then(py => {
  const globals = py.toPy({});
  py.runPython(HARNESS, { globals });
  run = globals.get('_run');
  postMessage({ type: 'ready' });
}).catch(e => postMessage({ type: 'failed', error: e.message }));

onmessage = async ({ data }) => {
  await ready;
  try {
    const result = run(data.code, data.input, data.echo);
    const [output, error] = result.toJs();
    result.destroy();
    postMessage({ type: 'result', output, error });
  } catch (e) { // the interpreter itself crashed (e.g. very deep recursion): it can't be reused
    postMessage({ type: 'crashed', error: e.message });
  }
};
