// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';

// The locked Manifold 3.5.1 glue uses JIT-generated Embind invokers. Replace
// only these JS adapters with closures; WASM and geometry are unchanged.
// Fail closed on dependency upgrades: review the glue before changing this pin.
const GLUE_SHA256 = '860b5c9702a807d1f93b9eb5b4fce15dd1de1af35c508301791986bc4e70c552';

function createJsInvoker(argTypes, isClassMethodFunc, returns, isAsync) {
  const needsDestructorStack = usesDestructorStack(argTypes);
  const argCount = argTypes.length - 2;
  return function (humanName, throwBindingError, invoker, fn, runDestructors,
    fromRetWire, toClassParamWire, ...converters) {
    const callable = function (...args) {
      const destructors = needsDestructorStack ? [] : null;
      const wired = [];
      if (isClassMethodFunc) wired.push(toClassParamWire(destructors, this));
      for (let i = 0; i < argCount; i++) wired.push(converters[i](destructors, args[i]));
      const rv = invoker(fn, ...wired);
      if (needsDestructorStack) runDestructors(destructors);
      else {
        let dtor = argCount;
        const first = isClassMethodFunc ? 1 : 2;
        for (let i = first; i < argTypes.length; i++) {
          if (argTypes[i].destructorFunction !== null) converters[dtor++](wired[i - first]);
        }
      }
      if (returns) return fromRetWire(rv);
    };
    return Object.defineProperty(callable, 'length', { value: argCount });
  };
}

function emvalCreateInvoker(argCount, argTypesPtr, kind) {
  argTypesPtr >>>= 0;
  const [retType, ...argTypes] = emval_lookupTypes(argCount, argTypesPtr);
  const toReturnWire = retType.toWireType.bind(retType);
  const fromPointers = argTypes.map(type => type.readValueFromPointer.bind(type));
  const invoker = function (handle, methodName, destructorsRef, args) {
    const values = fromPointers.map((read, i) => read(args + i * 8));
    let result;
    switch (kind) {
      case 0: result = Emval.toValue(handle)(...values); break;
      case 1: {
        const object = Emval.toValue(handle);
        result = object[getStringOrSymbol(methodName)](...values);
        break;
      }
      case 2: result = Reflect.construct(Emval.toValue(handle), values); break;
      // Emscripten's cast expression evaluates all arguments and returns the last.
      case 3: result = values[values.length - 1]; break;
      default: throw new Error('Unsupported emval invoker kind: ' + kind);
    }
    if (!retType.isVoid) return emval_returnValue(toReturnWire, destructorsRef, result);
  };
  const name = `methodCaller<(${argTypes.map(t => t.name)}) => ${retType.name}>`;
  return emval_addMethodCaller(createNamedFunction(name, invoker));
}

export function adaptManifoldForCsp(source) {
  if (createHash('sha256').update(source).digest('hex') !== GLUE_SHA256) {
    throw new Error('Manifold CSP adapter: unreviewed glue; dependency review required.');
  }
  let result = source.replace(/function createJsInvoker\([\s\S]*?(?=function craftInvokerFunction\()/,
    createJsInvoker.toString());
  result = result.replace(/var __emval_create_invoker=function\([\s\S]*?(?=;function __emval_equals\()/,
    'var __emval_create_invoker=' + emvalCreateInvoker.toString());
  if (/\bnew\s+Function\b|\beval\s*\(/.test(result)) {
    throw new Error('Manifold CSP adapter: dynamic JavaScript remains.');
  }
  return result;
}
