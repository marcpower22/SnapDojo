# SnapDojo 🧩

A ClassDojo-style classroom for coding with [Snap!](https://snap.berkeley.edu), Logo and Python.

| Folder | What it is |
|---|---|
| [`snapdojo/`](snapdojo/README.md) | The web app (Node) |
| [`snapdojo-pycharm/`](snapdojo-pycharm/README.md) | The PyCharm plugin for Python projects |

## Setup

SnapDojo uses two projects that are not included here. Put them next to `snapdojo/`:

- **Snap! 12.4.0** as `Snap-12.4.0/` ([source](https://github.com/jmoenig/Snap)), or set `SNAP_DIR`
- **jslogo** as `jslogo-main/` ([source](https://github.com/inexorabletash/jslogo)), or set `JSLOGO_DIR`

Then, with Node ≥ 22.9:

```bash
cd snapdojo
npm install
npm start            # http://localhost:3000
```
