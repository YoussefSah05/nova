import { readFile, stat } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));

/** Only static imports execute on entry; dynamic imports belong to later user intent. */
export function staticClosure(manifest, roots) {
    const seen = new Set();
    function visit(key) {
        if (seen.has(key)) return;
        const chunk = manifest[key];
        if (!chunk || typeof chunk.file !== "string")
            throw new Error(`Missing build chunk: ${key}`);
        seen.add(key);
        for (const dependency of chunk.imports ?? []) visit(dependency);
    }
    roots.forEach(visit);
    return [...seen];
}

function namedEntry(manifest, name) {
    const found = Object.entries(manifest).filter(
        ([, chunk]) => chunk.name === name && chunk.isDynamicEntry,
    );
    if (found.length !== 1)
        throw new Error(
            `Expected one deferred ${name} entry; found ${found.length}.`,
        );
    return found[0][0];
}

/** ADR 0016: WebGL scenes and their shared renderer load lazily, with a
 * separate ceiling. The renderer is shared by multiple deferred scenes. */
export const CREATIVE_CHUNK_BYTES = 1_300_000;

export function isCreativeChunk(chunk) {
    return (
        Boolean(chunk.isDynamicEntry) &&
        typeof chunk.src === "string" &&
        chunk.src.startsWith("src/components/nova/") &&
        /Scene\.tsx$/.test(chunk.src)
    );
}

export function checkBudgets(report) {
    const failures = [];
    if ((report.largestCreative?.bytes ?? 0) > CREATIVE_CHUNK_BYTES)
        failures.push("A WebGL scene chunk exceeds 1.3 MB.");
    for (const name of report.creativeNames ?? []) {
        if (report.startup.names.includes(name))
            failures.push(`${name} is eagerly loaded at startup.`);
        if (report.home.names.includes(name))
            failures.push(`${name} is eagerly loaded by Home.`);
    }
    if (report.startup.bytes > 450_000)
        failures.push("Startup JavaScript exceeds 450 KB.");
    if (report.startup.gzipBytes > 145_000)
        failures.push("Startup JavaScript exceeds 145 KB gzip.");
    if (report.home.bytes > 800_000)
        failures.push("Profile + Home JavaScript exceeds 800 KB.");
    if (report.largestChunk.bytes > 500_000)
        failures.push("A JavaScript chunk exceeds 500 KB.");
    for (const name of [
        "ProfileSession",
        "HomeSection",
        "PlayerModal",
        "SettingsModal",
        "CommandPalette",
        "AddSourceModal",
    ]) {
        if (report.startup.names.includes(name))
            failures.push(`${name} is eagerly loaded at startup.`);
    }
    for (const name of [
        "PlayerModal",
        "SettingsModal",
        "CommandPalette",
        "AddSourceModal",
    ]) {
        if (report.home.names.includes(name))
            failures.push(`${name} is eagerly loaded by Home.`);
    }
    return failures;
}

export async function measureBundles(
    dist = path.join(root, "apps/desktop/dist"),
) {
    const manifest = JSON.parse(
        await readFile(path.join(dist, ".vite/manifest.json"), "utf8"),
    );
    const initial = Object.entries(manifest)
        .filter(([, chunk]) => chunk.isEntry)
        .map(([key]) => key);
    if (initial.length === 0)
        throw new Error("No frontend entry in the build manifest.");
    const measure = async (roots) => {
        const keys = staticClosure(manifest, roots);
        const files = [
            ...new Set(
                keys
                    .map((key) => manifest[key].file)
                    .filter((file) => file.endsWith(".js")),
            ),
        ];
        const sizes = await Promise.all(
            files.map(async (file) => {
                const body = await readFile(path.join(dist, file));
                return {
                    file,
                    bytes: body.length,
                    gzipBytes: gzipSync(body).length,
                };
            }),
        );
        return {
            bytes: sizes.reduce((sum, value) => sum + value.bytes, 0),
            gzipBytes: sizes.reduce((sum, value) => sum + value.gzipBytes, 0),
            files,
            names: keys.map((key) => manifest[key].name).filter(Boolean),
        };
    };
    const session = namedEntry(manifest, "ProfileSession");
    const home = namedEntry(manifest, "HomeSection");
    const player = namedEntry(manifest, "PlayerModal");
    const creative = Object.values(manifest).filter(isCreativeChunk);
    const creativeFiles = new Set([
        ...creative.map((chunk) => chunk.file),
        ...Object.values(manifest)
            .map((chunk) => chunk.file)
            .filter((file) =>
                /^assets\/react-three-fiber[^/]*\.js$/.test(file),
            ),
    ]);
    const jsFiles = [
        ...new Set(
            Object.values(manifest)
                .map((chunk) => chunk.file)
                .filter((file) => file.endsWith(".js")),
        ),
    ];
    const chunks = await Promise.all(
        jsFiles.map(async (file) => ({
            file,
            bytes: (await stat(path.join(dist, file))).size,
        })),
    );
    return {
        startup: await measure(initial),
        home: await measure([...initial, session, home]),
        player: await measure([...initial, session, player]),
        totalJsBytes: chunks.reduce((sum, chunk) => sum + chunk.bytes, 0),
        largestChunk: chunks
            .filter((chunk) => !creativeFiles.has(chunk.file))
            .reduce(
                (largest, chunk) =>
                    chunk.bytes > largest.bytes ? chunk : largest,
                { file: "", bytes: 0 },
            ),
        largestCreative: chunks
            .filter((chunk) => creativeFiles.has(chunk.file))
            .reduce(
                (largest, chunk) =>
                    chunk.bytes > largest.bytes ? chunk : largest,
                { file: "", bytes: 0 },
            ),
        creativeNames: creative.map((chunk) => chunk.name).filter(Boolean),
    };
}

if (
    process.argv[1] &&
    import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
    try {
        const report = await measureBundles();
        const failures = checkBudgets(report);
        if (process.argv.includes("--json"))
            console.log(JSON.stringify({ ...report, failures }, null, 2));
        else {
            for (const name of ["startup", "home", "player"]) {
                const value = report[name];
                console.log(
                    `${name}: ${(value.bytes / 1000).toFixed(1)} KB JS / ${(value.gzipBytes / 1000).toFixed(1)} KB gzip`,
                );
            }
            console.log(
                failures.length
                    ? failures.join("\n")
                    : "Frontend import and size budgets passed.",
            );
        }
        if (failures.length) process.exitCode = 1;
    } catch (error) {
        console.error(
            error instanceof Error
                ? error.message
                : "Frontend budget check failed.",
        );
        process.exitCode = 1;
    }
}
