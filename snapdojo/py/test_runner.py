# SnapDojo test runner (same as the PyCharm plugin's; the server uses it to check bug-hunt variants).
# Runs a student's program exactly like `python main.py`, except that input() prompts are
# not printed: a test compares only what the program prints, like the SnapDojo web terminal.
import builtins
import os
import runpy
import sys
import traceback


def _quiet_input(prompt=''):
    sys.stdout.flush()
    line = sys.stdin.readline()
    if not line:
        raise EOFError('EOF when reading a line (the test has no more input lines)')
    return line[:-1] if line.endswith('\n') else line


def main():
    path = os.path.abspath(sys.argv[1])
    sys.argv = sys.argv[1:]
    sys.path[0] = os.path.dirname(path)
    builtins.input = _quiet_input
    try:
        runpy.run_path(path, run_name='__main__')
    except SystemExit:
        raise
    except BaseException:
        etype, value, tb = sys.exc_info()
        # hide this runner's own frames so the traceback looks like a normal run
        while tb is not None and os.path.abspath(tb.tb_frame.f_code.co_filename) != path:
            tb = tb.tb_next
        sys.stdout.flush()
        traceback.print_exception(etype, value, tb)
        sys.exit(1)


main()
