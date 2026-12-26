import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

// Maps TypeScript bundler-style `.js` relative imports to `.ts` source files during Node native test runs.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && specifier.endsWith('.js') && context.parentURL) {
      const candidateUrl = new URL(`${specifier.slice(0, -3)}.ts`, context.parentURL);
      if (fs.existsSync(fileURLToPath(candidateUrl))) {
        return { url: candidateUrl.href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
});
