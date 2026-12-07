/***************************************************************************
* Copyright (c) 2026, Jeremy Tuloup                                        *
*                                                                          *
* Distributed under the terms of the BSD 3-Clause License.                 *
*                                                                          *
* The full license is in the file LICENSE, distributed with this software. *
****************************************************************************/

// The JavaScript side of xeus-quickjs.
//
// This script evaluates to a function, called once by the interpreter with
// the native functions of the kernel and the runtime shared with the
// JupyterLite JavaScript kernel (@jupyterlite/javascript-kernel-runtime),
// which runs the cells and provides console, display, the widgets, the
// completion and the inspection. It adds the globals QuickJS does not have
// (timers, encoders...), connects the runtime to the natives and returns the
// object the interpreter calls to handle the requests of the Jupyter
// protocol.
(function (native, runtime) {
'use strict';

const global = globalThis;
const { setDoc } = runtime;

function defineGlobal(name, value) {
  Object.defineProperty(global, name, { value, writable: true, configurable: true, enumerable: false });
}

function safe(f, fallback) {
  try {
    return f();
  } catch (e) {
    return fallback;
  }
}

/**********
 * Base64 *
 **********/

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function bytesToBase64(bytes) {
  const chunks = [];
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    chunks.push(BASE64[(n >> 18) & 63] + BASE64[(n >> 12) & 63] + BASE64[(n >> 6) & 63] + BASE64[n & 63]);
  }
  const remaining = bytes.length - i;
  if (remaining === 1) {
    const n = bytes[i] << 16;
    chunks.push(BASE64[(n >> 18) & 63] + BASE64[(n >> 12) & 63] + '==');
  } else if (remaining === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    chunks.push(BASE64[(n >> 18) & 63] + BASE64[(n >> 12) & 63] + BASE64[(n >> 6) & 63] + '=');
  }
  return chunks.join('');
}

function base64ToBytes(text) {
  const clean = String(text).replace(/[\t\n\f\r ]/g, '').replace(/=+$/, '');
  if (clean.length % 4 === 1 || /[^A-Za-z0-9+/]/.test(clean)) {
    throw new DOMException('The string to be decoded is not correctly encoded.', 'InvalidCharacterError');
  }
  const bytes = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let buffer = 0;
  let bits = 0;
  let j = 0;
  for (const char of clean) {
    buffer = (buffer << 6) | BASE64.indexOf(char);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[j++] = (buffer >> bits) & 0xff;
    }
  }
  return bytes;
}

function toBytes(data) {
  if (data instanceof Uint8Array) {
    return data;
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
}

/**********
 * Timers *
 **********/

// Timers run in the event loop of the cell which created them: a cell is done
// when its code completed and all its timers have fired, like a script.
const timers = new Map();
let timerCount = 0;

function addTimer(callback, delay, args, repeat) {
  if (typeof callback !== 'function') {
    throw new TypeError('The "callback" argument must be a function');
  }
  delay = Number(delay);
  if (!(delay >= 1 && delay <= 2147483647)) {
    delay = repeat ? 1 : 0;
  }
  const id = ++timerCount;
  timers.set(id, { callback, args, due: native.now() + delay, repeat: repeat ? delay : 0 });
  return id;
}

function clearTimer(id) {
  timers.delete(Number(id));
}

/**********************
 * Other web globals *
 **********************/

const isMap = value => value instanceof Map;
const isSet = value => value instanceof Set;
const isDate = value => value instanceof Date;
const isRegExp = value => value instanceof RegExp;
const isError = value => value instanceof Error;
const isArrayBuffer = value => value instanceof ArrayBuffer;

class DOMException extends Error {
  constructor(message = '', name = 'Error') {
    super(message);
    Object.defineProperty(this, 'name', { value: name, writable: true, configurable: true });
  }
}

class TextEncoder {
  get encoding() {
    return 'utf-8';
  }

  encode(input = '') {
    const text = String(input);
    const bytes = [];
    for (const char of text) {
      let code = char.codePointAt(0);
      if (code >= 0xd800 && code <= 0xdfff) {
        code = 0xfffd;
      }
      if (code < 0x80) {
        bytes.push(code);
      } else if (code < 0x800) {
        bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      } else if (code < 0x10000) {
        bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      } else {
        bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      }
    }
    return new Uint8Array(bytes);
  }
}

class TextDecoder {
  constructor(label = 'utf-8') {
    if (!/^utf-?8$/i.test(label)) {
      throw new RangeError(`The "${label}" encoding is not supported`);
    }
  }

  get encoding() {
    return 'utf-8';
  }

  decode(input) {
    if (input === undefined) {
      return '';
    }
    const bytes = toBytes(input);
    if (bytes === null) {
      throw new TypeError('The input must be an ArrayBuffer or a typed array');
    }
    const chunks = [];
    let codes = [];
    let i = 0;
    while (i < bytes.length) {
      const byte = bytes[i];
      let code = 0xfffd;
      let size = 1;
      if (byte < 0x80) {
        code = byte;
      } else if (byte >= 0xc2 && byte < 0xe0 && i + 1 < bytes.length) {
        code = ((byte & 0x1f) << 6) | (bytes[i + 1] & 0x3f);
        size = 2;
      } else if (byte >= 0xe0 && byte < 0xf0 && i + 2 < bytes.length) {
        code = ((byte & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f);
        size = 3;
      } else if (byte >= 0xf0 && byte < 0xf5 && i + 3 < bytes.length) {
        code = ((byte & 0x07) << 18) | ((bytes[i + 1] & 0x3f) << 12) | ((bytes[i + 2] & 0x3f) << 6) | (bytes[i + 3] & 0x3f);
        size = 4;
      }
      codes.push(code);
      i += size;
      if (codes.length >= 8192) {
        chunks.push(String.fromCodePoint(...codes));
        codes = [];
      }
    }
    chunks.push(String.fromCodePoint(...codes));
    return chunks.join('');
  }
}

function btoa(data) {
  const text = String(data);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code > 0xff) {
      throw new DOMException('Invalid character', 'InvalidCharacterError');
    }
    bytes[i] = code;
  }
  return bytesToBase64(bytes);
}

function atob(data) {
  const bytes = base64ToBytes(data);
  let text = '';
  for (const byte of bytes) {
    text += String.fromCharCode(byte);
  }
  return text;
}

function structuredClone(value, seen = new Map()) {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'function' || typeof value === 'symbol') {
      throw new DOMException(`${String(value)} could not be cloned.`, 'DataCloneError');
    }
    return value;
  }
  if (seen.has(value)) {
    return seen.get(value);
  }
  let copy;
  if (Array.isArray(value)) {
    copy = [];
    seen.set(value, copy);
    value.forEach((item, i) => {
      copy[i] = structuredClone(item, seen);
    });
    return copy;
  }
  if (isDate(value)) {
    return new Date(value.getTime());
  }
  if (isRegExp(value)) {
    return new RegExp(value.source, value.flags);
  }
  if (isArrayBuffer(value)) {
    return value.slice(0);
  }
  if (ArrayBuffer.isView(value)) {
    return new value.constructor(value);
  }
  if (isMap(value)) {
    copy = new Map();
    seen.set(value, copy);
    for (const [key, item] of value) {
      copy.set(structuredClone(key, seen), structuredClone(item, seen));
    }
    return copy;
  }
  if (isSet(value)) {
    copy = new Set();
    seen.set(value, copy);
    for (const item of value) {
      copy.add(structuredClone(item, seen));
    }
    return copy;
  }
  if (isError(value)) {
    copy = new Error(value.message);
    copy.name = value.name;
    return copy;
  }
  copy = {};
  seen.set(value, copy);
  for (const [key, item] of Object.entries(value)) {
    copy[key] = structuredClone(item, seen);
  }
  return copy;
}

const timeOrigin = native.now();
const performance = {
  timeOrigin: Date.now(),
  now() {
    return native.now() - timeOrigin;
  }
};

/***********
 * Globals *
 ***********/

// The runtime wraps the timers which exist when it starts
defineGlobal('setTimeout', setDoc(function setTimeout(callback, delay = 0, ...args) {
  return addTimer(callback, delay, args, false);
}, 'Calls a function after a delay in milliseconds.\n\nsetTimeout(callback, delay?, ...args) returns an id for clearTimeout.\n\n' +
   'The cell runs until all its timers have fired.'));
defineGlobal('setInterval', setDoc(function setInterval(callback, delay = 0, ...args) {
  return addTimer(callback, delay, args, true);
}, 'Calls a function repeatedly, every delay milliseconds.\n\nsetInterval(callback, delay?, ...args) returns an id for clearInterval.\n\n' +
   'The cell runs until the interval is cleared, or until the kernel is interrupted.'));
defineGlobal('setImmediate', function setImmediate(callback, ...args) {
  return addTimer(callback, 0, args, false);
});
defineGlobal('clearTimeout', function clearTimeout(id) {
  clearTimer(id);
});
defineGlobal('clearInterval', function clearInterval(id) {
  clearTimer(id);
});
defineGlobal('clearImmediate', function clearImmediate(id) {
  clearTimer(id);
});
defineGlobal('queueMicrotask', function queueMicrotask(callback) {
  if (typeof callback !== 'function') {
    throw new TypeError('The "callback" argument must be a function');
  }
  Promise.resolve().then(() => callback());
});
defineGlobal('DOMException', DOMException);
defineGlobal('TextEncoder', TextEncoder);
defineGlobal('TextDecoder', TextDecoder);
defineGlobal('btoa', btoa);
defineGlobal('atob', atob);
defineGlobal('structuredClone', function (value) {
  return structuredClone(value);
});
if (typeof global.performance === 'undefined') {
  defineGlobal('performance', performance);
}

/***********
 * Runtime *
 ***********/

// The header of the request being handled, and the reply of its cell
let request = {};
let reply = null;
let executing = false;
// The error of the interrupt handler of QuickJS, thrown outside of a cell
let interruption = null;

const json = value => JSON.stringify(value);

// Comm buffers are passed to the interpreter as ArrayBuffers
function toArrayBuffers(buffers) {
  return (buffers || []).map(buffer => {
    const bytes = toBytes(buffer);
    if (bytes === null) {
      throw new TypeError('Comm buffers must be ArrayBuffers or typed arrays');
    }
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  });
}

function send(message) {
  switch (message.type) {
    case 'stream':
      native.publishStream(message.bundle.name, message.bundle.text);
      break;
    case 'display_data':
      native.displayData(json(message.bundle.data), json(message.bundle.metadata), json(message.bundle.transient));
      break;
    case 'update_display_data':
      native.updateDisplayData(json(message.bundle.data), json(message.bundle.metadata), json(message.bundle.transient));
      break;
    case 'clear_output':
      native.clearOutput(Boolean(message.bundle.wait));
      break;
    case 'execute_result':
      native.publishExecutionResult(message.bundle.execution_count, json(message.bundle.data), json(message.bundle.metadata));
      break;
    case 'execute_error':
      native.publishError(message.bundle.ename, message.bundle.evalue, json(message.bundle.traceback));
      break;
    case 'comm_open':
      native.commOpen(message.content.target_name, message.content.comm_id, json(message.content.data),
                      json(message.metadata), toArrayBuffers(message.buffers));
      break;
    case 'comm_msg':
      native.commSend(message.content.comm_id, json(message.content.data), json(message.metadata),
                      toArrayBuffers(message.buffers));
      break;
    case 'comm_close':
      native.commClose(message.content.comm_id, json(message.content.data), json(message.metadata),
                       toArrayBuffers(message.buffers));
      break;
  }
}

// The outputs of the callbacks of another cell, like the observer of a
// widget, go to that cell
function onOutput(message) {
  const header = message.parentHeader;
  if (!header || header.msg_id === request.msg_id) {
    send(message);
    return;
  }
  native.setParentHeader(json(header));
  try {
    send(message);
  } finally {
    native.setParentHeader(json(request));
  }
}

function interruptError() {
  const error = new Error('interrupted');
  error.name = 'InternalError';
  error.stack = '';
  return error;
}

const isInterruption = error =>
  safe(() => error instanceof Error && error.name === 'InternalError' && error.message === 'interrupted', false);

const executor = new runtime.JavaScriptExecutor(global, new runtime.ExecutorConfig({
  // The imports are loaded by the module loader of QuickJS
  magicImports: { enabled: false }
}));
// QuickJS does not read the sourceURL comments: the cells are compiled under
// their name, for the tracebacks
executor.compile = (parameters, body, name) =>
  native.compile(`(async function (${parameters.join(', ')}) {\n${body}\n})`, name);

const evaluator = new runtime.JavaScriptRuntimeEvaluator({
  globalScope: global,
  executor,
  onOutput,
  requestInput(prompt, password) {
    const value = native.inputRequest(prompt, password);
    if (value === undefined) {
      throw new runtime.StdinNotImplementedError();
    }
    return value;
  },
  now: native.now,
  readFile: path => new Uint8Array(native.readFile(path)),
  promiseState(value) {
    const state = native.promiseState(value);
    return state[0] < 0 ? null : state;
  },
  onCommTargetRegistered: native.commRegisterTarget,
  // The timers keep the cell running: the outputs are sent at once
  scheduler: null,
  flushInterval: 0
});
// The interrupt handler of QuickJS stops the loops
executor.loopGuard = null;

defineGlobal('print', setDoc(function print(...args) {
  console.log(...args);
}, 'Prints values to the standard output, same as console.log.'));

/**********
 * Kernel *
 **********/

function startRequest() {
  request = JSON.parse(native.parentHeader());
  interruption = null;
}

return {
  execute(code, executionCount, silent, storeHistory, userExpressions) {
    startRequest();
    reply = null;
    executing = true;
    evaluator
      .execute(code, executionCount, undefined, request, {
        silent,
        storeHistory,
        userExpressions: JSON.parse(userExpressions)
      })
      .then(
        content => {
          reply = content;
        },
        error => {
          reply = { status: 'error', ...executor.formatError(error) };
        }
      );
  },

  // Called when the event loop is done: fail the cell still waiting for a
  // promise, and clear the timers left by an interruption.
  stop(interrupted) {
    if (interrupted) {
      timers.clear();
      evaluator.interrupt(interruption || interruptError());
    } else if (executing && reply === null) {
      const error = new Error('the cell is waiting for a promise which can not be resolved anymore');
      error.name = 'UnsettledTopLevelAwait';
      error.stack = '';
      evaluator.interrupt(error);
    }
  },

  // Called after the jobs of stop(): returns the reply of the cell, if any.
  finish(interrupted) {
    const wasExecuting = executing;
    executing = false;
    if (wasExecuting && interrupted && (reply === null || reply.status === 'ok')) {
      // The cell was done, the interruption stopped its timers
      const { ename, evalue, traceback } = executor.formatError(interruption || interruptError());
      onOutput({ type: 'execute_error', bundle: { ename, evalue, traceback } });
      reply = { status: 'error', ename, evalue, traceback };
    }
    evaluator.flushOutputs();
    const content = reply;
    reply = null;
    return wasExecuting ? json(content) : undefined;
  },

  nextTimerDelay() {
    if (timers.size === 0) {
      return -1;
    }
    let due = Infinity;
    for (const timer of timers.values()) {
      due = Math.min(due, timer.due);
    }
    return Math.max(0, due - native.now());
  },

  runNextTimer() {
    const now = native.now();
    let nextId = null;
    let next = null;
    for (const [id, timer] of timers) {
      if (timer.due <= now && (next === null || timer.due < next.due)) {
        nextId = id;
        next = timer;
      }
    }
    if (next === null) {
      return false;
    }
    if (next.repeat) {
      next.due = now + next.repeat;
    } else {
      timers.delete(nextId);
    }
    try {
      next.callback.apply(global, next.args);
    } catch (error) {
      evaluator.reportUncaught(error);
    }
    return true;
  },

  reportUncaught(error, inPromise) {
    if (isInterruption(error)) {
      // Reported once, as the error of the cell
      interruption = error;
      return;
    }
    evaluator.reportUncaught(error, inPromise);
  },

  complete(code, cursorPosition) {
    return json(evaluator.complete(code, cursorPosition));
  },

  inspect(code, cursorPosition, detailLevel) {
    return json(evaluator.inspect(code, cursorPosition, detailLevel));
  },

  isComplete(code) {
    return json(evaluator.isComplete(code));
  },

  commOpened(targetName, commId, data, buffers) {
    startRequest();
    evaluator.handleCommOpen(commId, targetName, JSON.parse(data), buffers, undefined, request);
  },

  commMessage(commId, data, buffers, isClose) {
    startRequest();
    if (isClose) {
      evaluator.handleCommClose(commId, JSON.parse(data), buffers, undefined, request);
    } else {
      evaluator.handleCommMsg(commId, JSON.parse(data), buffers, undefined, request);
    }
  }
};
})
