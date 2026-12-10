import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';

const [sourceArg, destinationArg] = process.argv.slice(2);
if (!sourceArg || !destinationArg || process.argv.length !== 4) process.exit(64);
const source = resolve(sourceArg);
const destination = resolve(destinationArg);
if (!isAbsolute(sourceArg) || !isAbsolute(destinationArg) || source === destination || existsSync(destination)) {
  throw new Error('PRODUCT_RUNTIME_STAGING_PATH_INVALID');
}
if (!existsSync(`${source}/src/mcp/http.js`)) throw new Error('PRODUCT_HTTP_ENTRYPOINT_MISSING');
mkdirSync(dirname(destination), { recursive: true });
cpSync(source, destination, { recursive: true, errorOnExist: true, force: false });
rmSync(`${destination}/tests`, { recursive: true, force: true });
rmSync(`${destination}/src/mcp/stdio.js`, { force: true });
if (!existsSync(`${destination}/src/mcp/http.js`) || existsSync(`${destination}/src/mcp/stdio.js`)) {
  throw new Error('PRODUCT_RUNTIME_ENTRYPOINT_ISOLATION_FAILED');
}
