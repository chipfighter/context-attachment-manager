// Compile from one entry, preserving relative imports across sdk/ and plugin/.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";

const sdk = import.meta.dirname;
const dist = join(sdk, "dist");
const config = ts.getParsedCommandLineOfConfigFile(join(sdk, "tsconfig.json"), {}, {
  ...ts.sys,
  onUnRecoverableConfigFileDiagnostic: fail,
});
function fail(...diagnostics) {
  throw new Error(ts.formatDiagnostics(diagnostics, ts.createCompilerHost({})));
}
if (config.errors.length) fail(...config.errors);
const program = ts.createProgram(config.fileNames, config.options);
const outputs = new Map();
const result = program.emit(undefined, (file, body) => outputs.set(resolve(file), body));
if (result.emitSkipped || result.diagnostics.length) fail(...result.diagnostics);

// Type-only imports can pull in extra JS. Follow the emitted JS and declarations
// separately so neither an unused implementation nor a private type gets shipped.
const files = new Map();
function include(file) {
  if (files.has(file)) return;
  const path = relative(dist, file).split(sep).join("/");
  let body = outputs.get(file);
  if (body === undefined || !/^(sdk\/src|plugin\/src\/(core|adapters\/protocols))\//.test(path)) {
    throw new Error(`Unexpected SDK dependency: ${path}`);
  }
  files.set(file, body);
  const declaration = file.endsWith(".d.ts");
  for (const { fileName, pos } of ts.preProcessFile(body, true, true).importedFiles) {
    if (isBuiltin(fileName)) continue;
    if (!fileName.startsWith(".")) throw new Error(`External SDK dependency: ${fileName}`);
    // TypeScript only rewrites extensions in runtime imports. Keep declaration
    // specifiers in sync with the JS, replacing just the module name in quotes.
    const specifier = declaration ? fileName.replace(/\.ts$/, ".js") : fileName;
    if (specifier !== fileName) {
      body = body.slice(0, pos + 1) + specifier + body.slice(pos + 1 + fileName.length);
      files.set(file, body);
    }
    include(resolve(dirname(file), declaration ? specifier.replace(/\.js$/, ".d.ts") : specifier));
  }
}
include(join(dist, "sdk/src/index.js"));
include(join(dist, "sdk/src/index.d.ts"));
rmSync(dist, { recursive: true, force: true });
for (const [file, body] of files) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
}
