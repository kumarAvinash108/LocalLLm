/**
 * Node ESM resolver hook that understands Metro/TypeScript-style imports:
 * extensionless specifiers ("./fileParser") and directory imports
 * ("../types" -> "../types/index.ts").
 *
 * Used to run the pure-TypeScript offline file parser tests under plain
 * `node --experimental-strip-types` without adding a bundler dependency.
 */
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (err) {
    const isPath = specifier.startsWith('.') || specifier.startsWith('/');
    if (!isPath || !context.parentURL) throw err;

    const p = fileURLToPath(new URL(specifier, context.parentURL));
    const candidates = [`${p}.ts`, `${p}.tsx`, `${p}/index.ts`, `${p}/index.tsx`];
    for (const c of candidates) {
      if (existsSync(c)) {
        // No `format` — let the default load hook infer module-typescript
        // so Node's type stripping still applies.
        return { url: pathToFileURL(c).href, shortCircuit: true };
      }
    }
    throw err;
  }
}
