---
title: Development
---

## Architecture

`xeus-quickjs` has two parts:

- **The interpreter** (`src/xinterpreter.cpp`), a [xeus](https://github.com/jupyter-xeus/xeus) interpreter written in C++. It owns the QuickJS runtime, runs the event loop of the cells (promise jobs and timers), handles the interruptions and the comms, and sends the outputs to the frontend.
- **The shared runtime** (`thirdparty/javascript-kernel-runtime`), the single-file build of [`@jupyterlite/javascript-kernel-runtime`](https://github.com/jupyterlite/javascript-kernel/tree/main/packages/javascript-kernel-runtime), the runtime of the JupyterLite JavaScript kernel. It rewrites and runs the cells, formats the values and the errors, defines `console`, `display`, `prompt` and the widgets, and answers the completion and inspection requests.
- **The adapter** (`src/js/runtime.js`), which connects the shared runtime to the native functions of the interpreter. It also defines the globals QuickJS does not have: the timers, `queueMicrotask`, `TextEncoder`, `TextDecoder`, `btoa`, `atob`, `structuredClone`, `performance` and `DOMException`.

Both are embedded in the library at build time.

The native kernel links with the `quickjs` package of conda-forge. For the WebAssembly build, CMake downloads the release tarball of QuickJS and builds it, since emscripten-forge has no QuickJS package. The WebAssembly build links the kernel with xeus-lite instead of xeus-zmq (`src/main_emscripten_kernel.cpp`), and `src/emscripten/pre.js` sends what QuickJS writes on its standard streams to the notebook.

The kernel uses the `xserver_shell_main` server of xeus-zmq: the code runs in the main thread while the control channel has its own thread, so that an interrupt request reaches a busy kernel. The interrupt handler of QuickJS then stops the running code with an uncatchable error. The kernel specification sets `interrupt_mode` to `message`, and `SIGINT` interrupts the code too.

The shared runtime parses the cells with [acorn](https://github.com/acornjs/acorn) and turns each one into an async function: the top-level declarations become properties of the global object, so that the cells can be executed again, and the `import` statements become dynamic imports, loaded by the module loader of QuickJS. QuickJS does not read the `//# sourceURL` comments, so the adapter compiles these functions with the native `compile(source, name)`, under the name of the cell (`In[3]`), for the tracebacks.

A request runs in three steps (`interpreter::handle_request`): the interpreter calls the adapter (`execute`, `commOpened` or `commMessage`), runs the event loop until no promise job and no timer is left, then calls `stop` and `finish`. `stop` fails a cell which still waits for a promise, with the interruption or an `UnsettledTopLevelAwait` error, and `finish` returns the reply of the cell.

The interrupt handler of QuickJS stops the code without running its `finally` blocks. The `interrupt()` of the shared runtime therefore resets the state its callbacks could not restore.

### Updating the shared runtime

The files of `thirdparty/javascript-kernel-runtime` come from the `dist` folder of the package. To update them from a checkout of [jupyterlite/javascript-kernel](https://github.com/jupyterlite/javascript-kernel):

```bash
jlpm install
jlpm build
cp packages/javascript-kernel-runtime/dist/javascript-kernel-runtime.umd.min.js \
   packages/javascript-kernel-runtime/dist/THIRD_PARTY_LICENSES.txt \
   packages/javascript-kernel-runtime/LICENSE \
   ../xeus-quickjs/thirdparty/javascript-kernel-runtime/
```

Or from a release of the package on npm:

```bash
npm pack @jupyterlite/javascript-kernel-runtime
tar -xzf jupyterlite-javascript-kernel-runtime-*.tgz
cp package/dist/javascript-kernel-runtime.umd.min.js package/dist/THIRD_PARTY_LICENSES.txt package/LICENSE \
   thirdparty/javascript-kernel-runtime/
```

Then write the version in `thirdparty/javascript-kernel-runtime/README.md`, and run the tests.

## Building

```bash
pixi run build      # configure and build in build/
pixi run install    # install in the pixi environment
```

## Tests

The tests of the kernel use [jupyter_kernel_test](https://github.com/jupyter/jupyter_kernel_test), and the example notebooks are executed with nbclient:

```bash
pixi run test
```

The cells of the notebooks tagged `interactive` (a prompt, an endless loop to interrupt) are skipped, and the ones tagged `raises-exception` must fail.

The behaviour of the shared runtime itself is tested in its own repository.

### Integration tests

The integration tests run JupyterLab in Chromium with [Playwright](https://playwright.dev) and [Galata](https://github.com/jupyterlab/jupyterlab/tree/main/galata), from the `ui-tests` folder:

```bash
pixi run ui-tests
```

Playwright starts JupyterLab with the configuration of `ui-tests/jupyter_server_test_config.py`.

### JupyterLite

The JupyterLite site is tested with Playwright too, from `ui-tests/lite`:

```bash
pixi run lite-ui-tests
```

### Screencasts

The `ui-tests/screencast` folder records a video of each feature in JupyterLab, in `ui-tests/screencast-results`:

```bash
# All the screencasts
pixi run screencasts

# One screencast
pixi run screencasts -g widgets
```

The scenarios are in `ui-tests/screencast/features.screencast.ts`. The frames are captured with the screencast API of Chromium, and encoded in H.264 with ffmpeg.

The screencast of the README is a tour of the `xeus-quickjs.ipynb` notebook in JupyterLite, in `ui-tests/lite/jupyterlite.screencast.ts`:

```bash
pixi run lite-screencast
```

The **Screencast** workflow records it on GitHub Actions too, and uploads `jupyterlite.mp4` as an artifact. To update the README and the documentation, upload the video in a comment of a pull request on GitHub, and replace the link to the video in `README.md` and in `index.md` with the new one. The link must open without being logged in to GitHub, for the video to play in the documentation.

## Documentation

The documentation is built with [MyST](https://mystmd.org), configured in `myst.yml`. Its home page, `index.md`, shows the README, with the screencast embedded. The example notebooks are executed with the kernel:

```bash
pixi run docs        # build the HTML in _build/html
pixi run docs-serve  # preview the documentation
```
