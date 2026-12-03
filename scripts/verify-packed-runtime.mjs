import { resolve } from 'node:path';
import { checkRuntimeExports } from './integration/runtime-exports.mjs';

if (!process.argv[2]) throw new Error('Pass the isolated SDK installation directory');
checkRuntimeExports(resolve(process.argv[2]));
