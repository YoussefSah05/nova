import { test } from "node:test";
import assert from "node:assert/strict";
import { checkBudgets, staticClosure } from "./frontend-budget.mjs";

test("static closure counts shared dependencies once, excludes optional imports and handles cycles", () => {
    const manifest = {
        app: {
            file: "app.js",
            imports: ["a", "shared"],
            dynamicImports: ["player"],
        },
        a: { file: "a.js", imports: ["shared"] },
        shared: { file: "shared.js", imports: ["app"] },
        player: { file: "player.js", imports: ["shared"] },
    };
    assert.deepEqual(staticClosure(manifest, ["app"]), ["app", "a", "shared"]);
    assert.throws(
        () => staticClosure(manifest, ["missing"]),
        /Missing build chunk/,
    );
});

test("budgets reject both oversized code and small but eagerly loaded optional features", () => {
    const healthy = {
        startup: { bytes: 415_000, gzipBytes: 133_000, names: ["index"] },
        home: { bytes: 680_000, names: ["index", "HomeSection"] },
        largestChunk: { bytes: 415_000 },
    };
    assert.deepEqual(checkBudgets(healthy), []);
    assert.match(
        checkBudgets({
            ...healthy,
            startup: { ...healthy.startup, bytes: 700_000 },
        }).join(),
        /450 KB/,
    );
    assert.match(
        checkBudgets({
            ...healthy,
            home: { ...healthy.home, names: ["SettingsModal"] },
        }).join(),
        /eagerly loaded by Home/,
    );
    assert.match(
        checkBudgets({
            ...healthy,
            startup: { ...healthy.startup, names: ["PlayerModal"] },
        }).join(),
        /eagerly loaded at startup/,
    );
});
