import path from "node:path";

const ISOLATED_FOLDER = "modules";

const VALID_TYPES = new Set([
  "custom-source",
  "manga-provider",
  "anime-torrent-provider",
  "onlinestream-provider",
  "plugin",
]);

// What seanime's marketplace reads.
const MARKETPLACE_FIELDS = [
  "id",
  "name",
  "description",
  "author",
  "manifestURI",
  "icon",
  "type",
  "language",
  "lang",
  "website",
] as const;

interface Manifest {
  id: string;
  type: string;
  manifestURI: string;
  payloadURI: string;
  [k: string]: unknown;
}

const discovery = () => {
  const glob = new Bun.Glob("src/*/*/code.ts");
  return Array.from(glob.scanSync());
};

// Validated against this, so payloadURI can't drift from manifestURI.
const derivePayloadURI = (manifestURI: string) =>
  manifestURI.replace(/manifest\.json$/, "code.js");

const loadAndValidateManifest = async (entryDir: string): Promise<Manifest> => {
  const manifestPath = path.join(entryDir, "manifest.json");
  const file = Bun.file(manifestPath);
  if (!(await file.exists())) {
    throw new Error(`Missing manifest.json in ${entryDir}`);
  }

  const manifest = (await file.json()) as Manifest;

  if (!VALID_TYPES.has(manifest.type)) {
    throw new Error(
      `${manifestPath}: invalid type "${manifest.type}" — expected one of ${[...VALID_TYPES].join(", ")}`,
    );
  }
  if (!manifest.manifestURI?.endsWith("manifest.json")) {
    throw new Error(`${manifestPath}: manifestURI must end with manifest.json`);
  }
  const expectedPayload = derivePayloadURI(manifest.manifestURI);
  if (manifest.payloadURI !== expectedPayload) {
    throw new Error(
      `${manifestPath}: payloadURI must be the sibling code.js (${expectedPayload}), got ${manifest.payloadURI}`,
    );
  }

  return manifest;
};

const buildEntry = async (
  entryPath: string,
  manifestId: string,
  manifestName: string,
  manifestIcon: string,
) => {
  const entryDir = path.dirname(entryPath);

  // The globals declared type-only in types/augment.d.ts.
  const define = {
    __MANIFEST_ID__: JSON.stringify(manifestId),
    __MANIFEST_NAME__: JSON.stringify(manifestName),
    __MANIFEST_ICON__: JSON.stringify(manifestIcon),
  };

  const glob = new Bun.Glob(`./${ISOLATED_FOLDER}/*.ts`);
  const scannedFiles = Array.from(glob.scanSync({ cwd: entryDir }));
  const isolatedContents: Record<string, string> = {};

  await Promise.all(
    scannedFiles.map(async (file) => {
      const filePath = path.join(entryDir, file);
      const result = await Bun.build({
        entrypoints: [filePath],
        target: "browser",
        format: "esm",
        define,
        // As string literals, so the markup survives goja's per-callback
        // .toString() instead of becoming an asset path.
        loader: { ".svg": "text", ".html": "text" },
      });
      const output = await result.outputs[0]?.text();
      if (!output) throw new Error(`No output found for ${file}`);
      isolatedContents[path.normalize(file)] = output;
    }),
  );

  const isolatedPattern = path.join(entryDir, ISOLATED_FOLDER, ".*");

  const result = await Bun.build({
    entrypoints: [entryPath],
    target: "browser",
    format: "esm",
    define,
    loader: { ".svg": "text" },
    plugins: [
      {
        name: "isolate-modules",
        setup(build) {
          build.onLoad(
            { filter: new RegExp(isolatedPattern), namespace: "file" },
            (args) => {
              const relative = path.normalize(
                path.relative(entryDir, args.path),
              );

              // Any other "export" substring in a module (string, comment,
              // identifier) adds a part and fails the count check below.
              const contentParts = isolatedContents[relative]?.split("export");
              const content = contentParts?.[0]?.trim();
              if (!content) throw new Error(`No content found for ${relative}`);

              const exports = contentParts?.[1]?.trim();
              const exportNames =
                exports
                  ?.replace(/^\s*{\s*|\s*}\s*;?\s*$/g, "")
                  .split(",")
                  .map((s) => s.trim()) || [];

              const moduleName = exportNames[0];
              if (!moduleName || exportNames.length !== 1)
                throw new Error(`Unexpected number of exports for ${relative}`);

              // A self-contained function, NOT an IIFE closure: seanime
              // serializes each callback via .toString() and re-evals it in an
              // isolated runtime, so a closure doesn't cross over. With
              // `(() => { class Helper{}; return fn })()`, fn.toString() omits
              // Helper → `ReferenceError: Helper is not defined`. Declaring
              // everything inside the registered function's body carries it.
              const formatted = `export const ${moduleName} = (...args) => {${content}\nreturn ${moduleName}(...args);};`;
              return { contents: formatted, loader: "js" };
            },
          );
        },
      },
    ],
  });

  let output = await result.outputs[0]?.text();
  output = output?.split("export")?.[0];
  if (!output) throw new Error(`No output found for ${entryPath}`);

  const outputFile = Bun.file(
    entryPath.replace(path.extname(entryPath), ".js"),
  );
  await Bun.write(outputFile, output);
};

const writeMarketplace = async (manifests: Manifest[]) => {
  const entries = manifests
    .map((m) =>
      Object.fromEntries(
        MARKETPLACE_FIELDS.map((f) => [f, (m[f] as string) ?? ""]),
      ),
    )
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  await Bun.write("marketplace.json", `${JSON.stringify(entries, null, 2)}\n`);
};

const main = async () => {
  const extensions = discovery();
  const manifests: Manifest[] = [];

  for (const entryPath of extensions) {
    const entryDir = path.dirname(entryPath);
    const manifest = await loadAndValidateManifest(entryDir);
    await buildEntry(
      entryPath,
      manifest.id,
      String(manifest.name ?? manifest.id),
      String(manifest.icon ?? ""),
    );
    manifests.push(manifest);
    console.log(`built ${manifest.id.padEnd(24)} ${entryDir}`);
  }

  await writeMarketplace(manifests);
  console.log(`wrote marketplace.json (${manifests.length} entries)`);
};

main();
